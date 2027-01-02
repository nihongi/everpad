'use strict';
/* ブラウザで保存した Web ページ(webimport.js が読んだ HTML)を、EverPad のメモの本文(Markdown)にする。
   - HTML は DOMParser で読む。この文書では、スクリプトは動かず、画像なども読み込まれない(インターネットに接続しない)
   - 「本文だけ」は、同梱した Mozilla の Readability(Firefox のリーダー表示と同じ仕組み)で本文を選び出す。
     Web ページをインポートするときに、初めて読み込む(起動を遅くしない)
   - Markdown にするのは、貼り付けと同じ htmlmd.js
   - 画像は、保存したファイルの中にあるもの(resolve が添付の名前を返したもの)を添付に、無いものをリンクにする */
(function (root) {
  const MAX_IMAGES = 2000, MAX_NODES = 400000;
  // 選び出した本文が MIN_TEXT より短いか、SHORT_TEXT より短くてページの文字の2割も無ければ、見分けられなかったことにする
  const MIN_TEXT = 100, SHORT_TEXT = 500;
  let loading = null;
  function loadReadability() {
    if (typeof Readability !== 'undefined') return Promise.resolve(true);
    if (!loading) {
      loading = new Promise(resolve => {
        const s = document.createElement('script');
        s.src = 'vendor/readability/Readability.js';
        s.onload = () => resolve(typeof Readability !== 'undefined');
        s.onerror = () => resolve(false);
        document.head.appendChild(s);
      });
    }
    return loading;
  }

  /* ---------- 文字だけの処理(テストできる) ---------- */
  // srcset → URL の並び(大きいものから)
  function srcsetUrls(s) {
    const out = [];
    for (const m of String(s || '').matchAll(/([^,\s](?:\S*[^,\s])?)(?:\s+([\d.]+)[wx])?(?=\s*(?:,|$))/g)) out.push({ u: m[1], n: +m[2] || 1 });
    return out.sort((a, b) => b.n - a.n).map(x => x.u);
  }
  const isHttp = u => /^https?:\/\//i.test(u || '');
  // 相対の URL を、元のページの URL から決める。決められなければ ''
  function absUrl(u, base) {
    u = String(u || '').trim();
    if (!u) return '';
    try { return new URL(u, isHttp(base) ? base : undefined).href; } catch (e) { return ''; }
  }
  // 画像の候補: 大きいものから。遅れて読み込む画像は、本当の URL を data-src などに持っている
  const LAZY = ['data-src', 'data-original', 'data-lazy-src', 'data-lazy', 'data-actualsrc'];
  function imageRefs(img, base) {
    const list = [...srcsetUrls(img.srcset), ...(img.sources || []).flatMap(srcsetUrls), ...srcsetUrls(img.lazySrcset), ...(img.lazy || []), img.src].filter(x => x);
    const out = [];
    for (const u of list) for (const x of [u, /^(data|cid):/i.test(u) ? '' : absUrl(u, base)]) if (x && !out.includes(x)) out.push(x);
    return out.slice(0, 20);
  }

  // 題名: 「記事の題名 - サイト名」の前の部分が、ページの大見出し(h1)と同じなら、大見出しだけにする
  function shortTitle(title, h1s) {
    const h = h1s.filter(x => x && title.startsWith(x) && /^\s*[-|:/»·–—|:・]/.test(title.slice(x.length))).sort((a, b) => b.length - a.length)[0];
    return h || title;
  }

  /* ---------- 文書の下ごしらえ ---------- */
  // MHTML に <template shadowrootmode> として入っている Web コンポーネントの中身を、ふつうの要素にする
  function flattenShadow(doc) {
    for (let k = 0; k < 20; k++) {
      const ts = [...doc.querySelectorAll('template[shadowrootmode], template[shadowmode]')];
      if (!ts.length) return;
      for (const t of ts) {
        const host = t.parentNode, frag = t.content;
        t.remove();
        if (!host || !frag) continue;
        for (const slot of [...frag.querySelectorAll('slot')]) {
          const name = slot.getAttribute('name') || '';
          const kids = [...host.childNodes].filter(c => (c.nodeType === 1 ? c.getAttribute('slot') || '' : '') === name);
          if (kids.some(c => c.nodeType === 1 || c.nodeValue.trim())) slot.replaceWith(...kids); else slot.replaceWith(...slot.childNodes);
        }
        host.replaceChildren(doc.importNode(frag, true));
      }
    }
  }
  // 数式: LaTeX を持っているもの(KaTeX や Wikipedia の MathML、MathJax の <script type="math/tex">)を、htmlmd.js が読める形にする
  function prepareMath(doc) {
    const span = (tex, display) => { const s = doc.createElement('span'); s.className = 'math' + (display ? ' math-display' : ''); s.setAttribute('data-tex', tex); s.textContent = tex; return s; };
    for (const m of doc.querySelectorAll('math')) {
      const a = m.querySelector('annotation[encoding*="tex" i]');
      let tex = a ? a.textContent : '';
      if (!tex.trim() && m.dataset.mw) { try { tex = JSON.parse(m.dataset.mw).body.extsrc; } catch (e) { tex = ''; } }   // 今の Wikipedia
      if (!String(tex || '').trim()) tex = m.getAttribute('alttext') || '';   // arXiv の HTML 版など
      tex = String(tex || '').trim().replace(/^\{\\displaystyle\s+([\s\S]*)\}$/, '$1').trim();
      if (!tex) continue;
      // 数式の全体(KaTeX の .katex、以前の Wikipedia の .mwe-math-element。代わりの画像も中にある)ごと置き換える
      const box = m.closest('.katex-display') || m.closest('.katex') || m.closest('.mwe-math-element') || m;
      box.replaceWith(span(tex, m.getAttribute('display') === 'block' || box.classList.contains('katex-display')));
    }
    const js = doc.querySelectorAll('script[type^="math/tex"]');
    if (js.length) for (const el of doc.querySelectorAll('.MathJax, .MathJax_Preview, .MathJax_Display, .MathJax_SVG, .MathJax_CHTML')) el.remove();
    for (const s of js) if (s.textContent.trim()) s.replaceWith(span(s.textContent.trim(), /mode=display/.test(s.type)));
  }
  // EverPad のプレビューだけが使う目印。ほかのサイトが同じ名前を使っていると、中身が別のものとして読まれるので外す
  const OUR_CLASSES = ['math', 'math-display', 'fm', 'fm-row', 'fm-tags', 'diagram', 'note-link', 'att-file', 'att-pdf', 'pdf-box', 'att-img', 'link-other', 'emoji', 'alert', 'alert-title', 'fnref', 'fnback', 'footnotes', 'pe-tail', 'al-l', 'al-c', 'al-r'];
  const OUR_DATA = ['data-att', 'data-att-note', 'data-tex', 'data-src', 'data-note', 'data-target', 'data-alert', 'data-fn', 'data-tag', 'data-al'];
  function dropMarks(doc) {
    for (const el of doc.querySelectorAll('*')) {
      if (el.classList && el.classList.length) for (const c of OUR_CLASSES) el.classList.remove(c);
      for (const a of OUR_DATA) if (el.hasAttribute(a) && !(a === 'data-src' && el.tagName === 'IMG')) el.removeAttribute(a);
    }
  }
  const NOISE = '.mw-editsection, a.headerlink, a.anchor, a.anchorjs-link';   // 見出しに付く「編集」や # の印

  /* SVG(EverPad の画像の形式ではない)を PNG にする。画像として読むので、SVG の中のスクリプトは動かず、外のものも読み込まない。
     → { url: PNG の data:, w: 表示の幅 }。描けないものと、何も描いていないもの(仮の画像)は null */
  async function svgToPng(b64, width) {
    const img = new Image();
    const ok = await new Promise(resolve => { img.onload = () => resolve(true); img.onerror = () => resolve(false); setTimeout(() => resolve(false), 5000); img.src = 'data:image/svg+xml;base64,' + b64; });
    if (!ok) return null;
    const nw = img.naturalWidth || 300, nh = img.naturalHeight || 150;
    const w = Math.min(1600, width || nw), k = Math.min(2, 3200 / w, 3200 / Math.max(1, w * nh / nw));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(w * nh / nw * k));
    try {
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0, c.width, c.height);
      const px = g.getImageData(0, 0, c.width, c.height).data;
      let seen = false;
      for (let i = 3; i < px.length && !seen; i += 4) seen = px[i] > 0;
      return seen ? { url: c.toDataURL('image/png'), w: Math.round(w) } : null;
    } catch (e) { return null; }
  }
  async function placeImages(doc, base, resolve) {
    // SingleFile は、同じ画像を CSS の変数(--sf-img-1)に1つだけ置き、画像の背景として指すことがある
    const vars = {};
    for (const s of doc.querySelectorAll('style')) for (const m of s.textContent.matchAll(/(--sf-img-\d+)\s*:\s*url\(\s*["']?(data:[^"')]+)/g)) vars[m[1]] = m[2];
    // <object>・<embed> の SVG の図は、<img> と同じに扱う
    for (const o of doc.querySelectorAll('object[type="image/svg+xml"][data], embed[type="image/svg+xml"][src]')) {
      const im = doc.createElement('img');
      im.setAttribute('src', o.getAttribute('data') || o.getAttribute('src'));
      im.setAttribute('alt', (o.getAttribute('aria-label') || o.getAttribute('title') || o.textContent).replace(/\s+/g, ' ').trim().slice(0, 200));
      if (o.getAttribute('width')) im.setAttribute('width', o.getAttribute('width'));
      o.replaceWith(im);
    }
    const imgs = [...doc.querySelectorAll('img')].slice(0, MAX_IMAGES);
    const refs = imgs.map(el => {
      const g = a => el.getAttribute(a) || '', pic = el.closest('picture');
      const v = /var\((--sf-img-\d+)\)/.exec(g('style'));
      const list = imageRefs({ src: g('src'), srcset: g('srcset'), lazySrcset: g('data-srcset'), lazy: LAZY.map(g), sources: pic ? [...pic.querySelectorAll('source')].map(s => s.getAttribute('srcset') || '') : [] }, base);
      return v && vars[v[1]] ? [vars[v[1]]].concat(list) : list;
    });
    const got = imgs.length ? await resolve(refs) : [];
    const pngs = [];
    for (let k = 0; k < imgs.length; k++) {
      if (!got[k] || !got[k].svg) continue;
      const w = imgs[k].getAttribute('width') || '';
      const p = pngs.length < 200 ? await svgToPng(got[k].svg, /^\d+$/.test(w) ? +w : 0) : null;
      if (p) pngs.push({ k: k, p: p });
      got[k] = null;
    }
    if (pngs.length) (await resolve(pngs.map(x => [x.p.url]))).forEach((r, i) => { if (r && r.id) got[pngs[i].k] = { id: r.id, w: pngs[i].p.w }; });
    imgs.forEach((el, k) => {
      const r = got[k], w = el.getAttribute('width') || '', h = el.getAttribute('height') || '';
      const dot = v => /^[0-2](px)?$/.test(v);
      const small = /^\d+$/.test(w) ? +w : (r && r.w) || 0;
      // 見えない画像(アクセスを数えるためのものなど)と、飾りの小さなアイコン(代わりの文字が無い)は入れない
      if ((r && r.tiny) || (dot(w) && dot(h)) || (small && small <= 32 && !(el.getAttribute('alt') || '').trim())) { el.remove(); return; }
      for (const a of [...el.attributes]) if (!['alt', 'src', 'width', 'class'].includes(a.name)) el.removeAttribute(a.name);
      el.classList.remove('lazy', 'lazyload', 'lazyloaded');
      // 幅は、アイコンのような小さい画像だけに残す(大きい画像は、メモの幅に合わせて縮むので要らない)
      if (r && r.w) el.setAttribute('width', String(r.w));   // SVG は2倍の大きさの PNG にしたので、いつも幅を書く
      else if (!(small > 2 && small <= 200)) el.removeAttribute('width');
      if (r && r.id) { el.setAttribute('data-att', r.id); el.setAttribute('src', 'everpad-web:' + r.id); return; }   // src が無い画像は Readability が消すので、仮の値を入れる
      const far = refs[k].filter(isHttp);
      const src = absUrl(el.getAttribute('src'), base);
      if (isHttp(src) && !/^data:/i.test(el.getAttribute('src') || '')) el.setAttribute('src', src);
      else if (far.length) el.setAttribute('src', far[0]);
      else el.removeAttribute('src');
    });
  }
  /* 配置用の表: 昔のページは、段組みや余白のために枠の無い表を使い、その中に本物の表を入れていることがある。
     そのままでは、中の表が1つのセルにつぶれるので、配置用の表は外して、セルの中身を順に並べる。
     見出しのセル(th)・表題のある表は、本物の表として残す */
  function isLayoutTable(t) {
    const role = (t.getAttribute('role') || '').toLowerCase();
    if (role === 'presentation' || role === 'none') return true;
    const cells = [...t.rows].flatMap(r => [...r.cells]);
    if (t.caption || t.tHead || cells.some(c => c.tagName === 'TH')) return false;
    if (cells.length <= 1) return true;
    // 中に本物の表がある(配置用の表は、内側から先に外してある)
    if (t.querySelector('table')) return true;
    const border = t.getAttribute('border'), full = c => !!c.textContent.trim() || !!c.querySelector('img, object, embed, video, svg');
    if (parseInt(border, 10) > 0 || (border === '' && t.hasAttribute('border'))) return false;
    // どの行も、中身のあるセルが1つまで(ほかは余白のためのセル)
    if ([...t.rows].every(r => [...r.cells].filter(full).length <= 1)) return true;
    // 枠なしと書いてあり、1行だけで、見出しや段落などのかたまりが入っている(段組み)
    return border === '0' && t.rows.length === 1 && !!t.querySelector('h1, h2, h3, h4, h5, h6, ul, ol, hr, blockquote, pre, p + p');
  }
  function unwrapLayoutTables(doc) {
    for (const t of [...doc.querySelectorAll('table')].reverse()) {   // 内側の表から
      if (!isLayoutTable(t)) continue;
      const box = doc.createElement('div');
      for (const c of [...(t.caption ? [t.caption] : []), ...[...t.rows].flatMap(r => [...r.cells])]) { const d = doc.createElement('div'); d.append(...c.childNodes); box.append(d); }
      t.replaceWith(box);
    }
  }
  /* 見出しのセル(th)を使っていない表で、1行目だけがすべて中央揃えなら、見出しの行にする
     (下の行に、どのセルも中央揃えでない列が1つはあること。すべて中央揃えの表は変えない) */
  function markHeadRow(t) {
    const rows = [...t.rows], first = rows[0] ? [...rows[0].cells] : [];
    if (rows.length < 2 || first.length < 2 || t.tHead || t.querySelector('th')) return;
    const center = c => /text-align:\s*center/i.test(c.getAttribute('style') || '') || /^center$/i.test(c.getAttribute('align') || c.parentNode.getAttribute('align') || '');
    if (!first.every(c => center(c) && c.colSpan === 1 && c.rowSpan === 1 && c.textContent.trim())) return;
    const body = rows.slice(1).filter(r => r.cells.length === first.length);
    if (!body.length || !first.some((c, k) => body.every(r => !center(r.cells[k])))) return;
    for (const c of first) { const h = c.ownerDocument.createElement('th'); for (const a of [...c.attributes]) h.setAttribute(a.name, a.value); h.append(...c.childNodes); c.replaceWith(h); }
  }
  function tidy(doc, base) {
    const here = isHttp(base) ? base.split('#')[0] : '';
    for (const a of doc.querySelectorAll('a[href]')) {
      const raw = a.getAttribute('href').trim(), url = raw[0] === '#' ? '' : absUrl(raw, base);
      // 同じページの中へのリンク(目次・注の番号)は、メモでは行き先が無いので文字だけにする
      if (/^(https?|mailto):/i.test(url) && !(here && url.indexOf('#') > 0 && url.split('#')[0] === here)) a.setAttribute('href', url); else a.removeAttribute('href');
    }
    for (const el of doc.querySelectorAll('[align], [style*="text-align"]')) {
      const al = (/text-align:\s*(left|center|right)/i.exec(el.getAttribute('style') || '') || [])[1] || el.getAttribute('align') || '';
      if (el.tagName === 'TD' || el.tagName === 'TH') { if (/^(left|center|right)$/i.test(al)) el.classList.add('al-' + al[0].toLowerCase()); } else if (el.style) el.style.textAlign = '';
      el.removeAttribute('align');
    }
  }

  // 選び出した本文が、短すぎないか。記事の一覧のようなページでは、関係のない短い部分だけが選ばれることがある
  function textLen(el) {
    const b = el.cloneNode(true);
    for (const x of b.querySelectorAll('script, style, noscript, template, select, textarea, button')) x.remove();
    return b.textContent.replace(/\s+/g, ' ').trim().length;
  }
  function enough(el, doc) {
    const len = textLen(el);
    return len >= MIN_TEXT && (len >= SHORT_TEXT || len >= textLen(doc.body) / 5);
  }

  /* o: { html, url, mode: 'main'(本文だけ)| 'all'(ページ全体), imageLabel, resolve(候補の並びの並び) → [{ id } | { tiny } | null] }
     → { title, url, md, remote: リンクにした画像の数, whole: 本文を見分けられず、ページ全体にした }。読めなければ null */
  async function convert(o) {
    const doc = new DOMParser().parseFromString(o.html, 'text/html');
    const attrOf = (sel, a) => { const e = doc.querySelector(sel); return e ? (e.getAttribute(a) || '').trim() : ''; };
    const url = [o.url, attrOf('link[rel="canonical"]', 'href'), attrOf('meta[property="og:url"]', 'content')].find(isHttp) || '';
    const baseTag = doc.querySelector('base[href]');
    const base = (baseTag && absUrl(baseTag.getAttribute('href'), url)) || url;
    if (baseTag) baseTag.remove();
    // EverPad が書き出した HTML・MHTML は、プレビューの目印を使って元の書き方に戻す
    const ours = /^EverPad\b/.test(attrOf('meta[name="generator"]', 'content')) ? doc.querySelector('main.md') : null;
    if (ours) { for (const el of doc.querySelectorAll('[data-att]')) el.removeAttribute('data-att'); }
    else { flattenShadow(doc); dropMarks(doc); prepareMath(doc); for (const el of doc.querySelectorAll(NOISE)) el.remove(); unwrapLayoutTables(doc); for (const t of doc.querySelectorAll('table')) markHeadRow(t); }
    await placeImages(doc, base, o.resolve);
    if (!ours) tidy(doc, base);

    const h1s = [...doc.querySelectorAll('h1')].map(h => h.textContent.replace(/\s+/g, ' ').trim());
    let title = (doc.title || '').trim(), el = ours || doc.body, whole = false;
    if (!ours && o.mode === 'main') {
      let art = null;
      if (await loadReadability()) {
        try { art = new Readability(doc.cloneNode(true), { keepClasses: true, serializer: x => x }).parse(); } catch (e) { art = null; }
      }
      if (art && art.content && enough(art.content, doc)) { el = art.content; title = (art.title || title).trim(); }
      else whole = true;
    }
    if (!title) { const h = doc.querySelector('h1'); title = h ? h.textContent : ''; }
    title = shortTitle(title.replace(/\s+/g, ' ').trim(), h1s);
    for (const i of el.querySelectorAll('img[data-att]')) i.removeAttribute('src');
    const tree = HtmlMd.fromDom(el, MAX_NODES);
    if (!tree) return null;
    const r = HtmlMd.toMarkdown(tree, { html: true, imageLabel: o.imageLabel });
    const mark = new RegExp(String.fromCharCode(0) + '\\d+' + String.fromCharCode(0), 'g');   // 取り込めなかった埋め込みの画像
    // 表のセルの中のリストは、間に空の行ができるので詰める
    const md = r.md.replace(mark, '').split('\n').map(l => (l[0] === '|' ? l.replace(/<br>(?:\s*<br>)+/g, '<br>') : l)).join('\n');
    return { title: title, url: url, md: md, remote: r.remote, whole: whole, ours: !!ours };
  }

  /* メモの本文: 題名の見出し、元のページと保存した日時の行、中身 */
  function noteText(r, line) {
    if (r.ours) return r.md;
    const t = HtmlMd.escapeText(r.title, {});
    // 中身が題名と同じ見出しで始まるときは、重ねない
    const m = /^#{1,2} (.*)(?:\n|$)/.exec(r.md);
    const body = t && m && m[1].trim() === t ? r.md.slice(m[0].length).trim() : r.md;
    return [t ? '# ' + t : '', line || '', body].filter(x => x).join('\n\n');
  }

  const api = { convert, noteText, shortTitle, srcsetUrls, absUrl, imageRefs };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WebPage = api;
})(typeof window !== 'undefined' ? window : this);
