'use strict';
/* 貼り付けた整形された文書(HTML)を、EverPad の Markdown にする。
   ほかのアプリ(Web ページ・Word・Excel・Google ドキュメントなど)からのコピーと、EverPad のプレビューからのコピーの両方を読む。
   EverPad のプレビューの部分(数式・図・メモへのリンク・添付・絵文字・アラート・脚注・フロントマター)は、
   プレビューが持たせた data-* などから、元の書き方に戻す。
   HTML のタグはメモに入れない(できるのは Markdown の文字だけ)。色・文字の大きさ・フォント・下線などは、Markdown に無いので外す。
   読むのは { tag, attrs, children } と { text } の木(画面では DOMParser の結果を fromDom で、テストでは docexport.js の parseMarkup で作る)。
   画像のうち data: のもの(画像そのもの)と、Word・Excel が一時ファイルに置いたもの(file:…/msohtmlclip…)は、
   images に入れて本文には目印(\u0000番号\u0000)を置く。添付にするのは画面側(app.js)。
   EverPad のプレビューの添付は、元のメモを atts に入れる(別のメモに貼ったとき、画面側がファイルをコピーする) */
(function (root) {
  const BLOCK = new Set(['#root', 'html', 'body', 'p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'table',
    'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'hr', 'section', 'article', 'header', 'footer', 'main', 'nav', 'aside', 'figure',
    'figcaption', 'dl', 'dt', 'dd', 'address', 'details', 'summary', 'center', 'form', 'fieldset', 'legend']);
  const SKIP = new Set(['script', 'style', 'head', 'title', 'meta', 'link', 'noscript', 'template', 'button', 'select', 'option', 'textarea',
    'iframe', 'object', 'embed', 'canvas', 'video', 'audio', 'svg', 'colgroup', 'col', 'area', 'map', 'base']);
  const MAX_NODES = 50000, MAX_DEPTH = 200;

  const attr = (n, k) => (n.attrs && n.attrs[k] != null ? String(n.attrs[k]) : '');
  const hasCls = (n, c) => (' ' + attr(n, 'class') + ' ').replace(/\s+/g, ' ').indexOf(' ' + c + ' ') >= 0;
  const styleOf = n => attr(n, 'style').toLowerCase().replace(/\s+/g, '');
  const kids = n => n.children || [];
  const textOf = n => (n.text != null ? n.text : kids(n).map(textOf).join(''));
  const find = (n, pred) => { for (const c of kids(n)) { if (c.tag && pred(c)) return c; const f = c.tag ? find(c, pred) : null; if (f) return f; } return null; };
  const hidden = n => { const st = styleOf(n); return /display:none|visibility:hidden/.test(st) || /mso-list:ignore/.test(st) || n.attrs && n.attrs.hidden != null; };
  // 制御文字は捨てる(EverPad の Markdown の読み取りが、内部の目印に使っている)
  const clean = s => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');

  /* ---------- 文字のエスケープ: 書いた文字が Markdown の記号として読まれないようにする(必要なときだけ) ---------- */
  function escapeText(s, ctx) {
    s = clean(s);
    // \ の後に ASCII の記号があるとエスケープになるので、その \ は重ねる
    s = s.replace(/\\(?=[!-/:-@[-`{-~$])/g, '\\\\');
    if ((s.match(/\*/g) || []).length >= 2) s = s.replace(/\*/g, '\\*');
    if ((s.match(/`/g) || []).length >= 2) s = s.replace(/`/g, '\\`');
    if ((s.match(/\$/g) || []).length >= 2) s = s.replace(/\$/g, '\\$');
    s = s.replace(/~~/g, '\\~\\~');
    s = s.replace(/\[(?=\^|[^\]]*\]\()/g, '\\[');   // [ は、リンク([…](…))と脚注([^…])になるときだけ
    s = s.replace(/(?<![A-Za-z0-9\\]):([a-z0-9_+-]+):(?![A-Za-z0-9])/g, '\\:$1:');   // 絵文字のショートコードにしない
    // 文字の <div> や <!-- は、メモの中の HTML(タグ・コメント)にしない。&copy; のような文字参照も、文字のままにする
    s = s.replace(/<(?=[A-Za-z/!?])/g, '\\<');
    s = s.replace(/&(?=#[0-9]{1,7};|#[xX][0-9a-fA-F]{1,6};|[A-Za-z][A-Za-z0-9]{1,31};)/g, '\\&');
    if (ctx && ctx.table) s = s.replace(/\|/g, '\\|');
    if (ctx && ctx.linkText) s = s.replace(/(?<!\\)\]/g, '\\]');   // リンクの文字の中
    return s;
  }
  // 行の初めにあると見出し・引用・リスト・区切り線になる書き方を、文字のままにする
  function escLineStart(l) {
    return l.replace(/^(\s*)(#{1,6})(?=\s|$)/, '$1\\$2')
      .replace(/^(\s*)>/, '$1\\>')
      .replace(/^(\s*)([-+])(?=\s)/, '$1\\$2')
      .replace(/^(\s*)(\d{1,9})([.)])(?=\s)/, '$1$2\\$3')
      .replace(/^(\s*)([-_])((?:\s*\2){2,}\s*)$/, '$1\\$2$3');
  }
  const fenceFor = (s, ch) => { let n = 3; const re = ch === '`' ? /`+/g : /~+/g; for (const m of s.match(re) || []) n = Math.max(n, m.length + 1); return ch.repeat(n); };
  const codeSpan = s => { s = clean(s).replace(/\n/g, ' '); let n = 1; for (const m of s.match(/`+/g) || []) n = Math.max(n, m.length + 1); const t = '`'.repeat(n); const pad = /^`|`$/.test(s) ? ' ' : ''; return t + pad + s + pad + t; };
  const urlPart = u => u.replace(/[\s()<>]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
  const attachName = s => String(s || '').replace(/[[\]()|*_`<>\\\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  // 添付の元のメモ: プレビューが持たせた data-att-note か、画像の everpad-file://f/<メモID>/<ファイルID>
  function attachFrom(n, ctx) {
    let note = attr(n, 'data-att-note');
    if (!note) { const m = attr(n, 'src').match(/^everpad-file:\/\/f\/([^/?#]+)\//); if (m) { try { note = decodeURIComponent(m[1]); } catch (e) { note = ''; } } }
    if (note) ctx.atts.push({ note: note, file: attr(n, 'data-att') });
  }
  // Word・Excel がコピーした画像の一時ファイル(Windows の一時フォルダの msohtmlclip…\01\clip_image001.png)
  const OFFICE_CLIP_RE = /^file:\/\/\/.+\/msohtmlclip\d*\/\d+\/clip_image\d+\.(png|jpe?g|gif|bmp)$/i;

  /* ---------- 文中(インライン): 文字を、太字・斜体・取り消し線の印を付けた「かたまり」の並びにしてから、Markdown にする ---------- */
  function boldOf(n, b) {
    const t = n.tag, st = styleOf(n), m = st.match(/font-weight:([a-z0-9]+)/);
    if (m) return /^(bold|bolder|[6-9]00)$/.test(m[1]) ? true : /^(normal|lighter|[1-5]00)$/.test(m[1]) ? false : b;
    return t === 'b' || t === 'strong' ? true : b;
  }
  function italicOf(n, i) {
    const t = n.tag, st = styleOf(n), m = st.match(/font-style:([a-z]+)/);
    if (m) return m[1] === 'italic' || m[1] === 'oblique' ? true : m[1] === 'normal' ? false : i;
    return t === 'i' || t === 'em' || t === 'cite' || t === 'dfn' || t === 'var' ? true : i;
  }
  const strikeOf = (n, s) => (n.tag === 's' || n.tag === 'del' || n.tag === 'strike' || /text-decoration(-line)?:[^;]*line-through/.test(styleOf(n)) ? true : s);

  // 数式: EverPad のプレビュー(data-tex)、KaTeX・MathML(LaTeX の注釈)から LaTeX を取り出す
  function texOf(n) {
    if (n.attrs && n.attrs['data-tex'] != null) return attr(n, 'data-tex');
    const a = find(n, c => c.tag === 'annotation' && /tex/i.test(attr(c, 'encoding')));
    return a ? textOf(a).trim() : null;
  }
  const inlineMath = (tex, display) => {
    tex = tex.trim();
    if (display) return '$$' + tex.replace(/\n+/g, ' ') + '$$';
    return /\n|^\s|\s$/.test(tex) || tex.indexOf('$') >= 0 ? '\\(' + tex.replace(/\n+/g, ' ') + '\\)' : '$' + tex + '$';
  };

  // n の中身をかたまり(out)にする。f は今の印 { b, i, s }
  function inl(n, f, out, ctx) {
    if (n.text != null) { out.push({ t: n.text.replace(/[\t\n\r\f ]+/g, ' ').replace(/ /g, ' '), b: f.b, i: f.i, s: f.s }); return; }
    const t = n.tag;
    if (!t || SKIP.has(t) || hidden(n)) return;
    if (t === 'br') { out.push({ br: true }); return; }
    // EverPad のプレビューの部分
    if (hasCls(n, 'math') && n.attrs['data-tex'] != null) { out.push({ raw: inlineMath(attr(n, 'data-tex'), hasCls(n, 'math-display')) }); return; }
    if (hasCls(n, 'katex') || t === 'math') { const tex = texOf(n); if (tex != null) { out.push({ raw: inlineMath(tex, hasCls(n, 'katex-display') || attr(n, 'display') === 'block') }); return; } }
    if (hasCls(n, 'katex-display')) { const k = find(n, c => hasCls(c, 'katex')); const tex = k && texOf(k); if (tex != null) { out.push({ raw: inlineMath(tex, true) }); return; } }
    if (t === 'a' && hasCls(n, 'note-link') && attr(n, 'data-note')) {
      ctx.linkText = (ctx.linkText || 0) + 1;
      const s = emit(runs(n, {}, ctx), ctx).replace(/\n+/g, ' ').trim();
      ctx.linkText--;
      out.push({ raw: '[' + (s || attr(n, 'data-note')) + '](note:' + attr(n, 'data-note') + ')' });
      return;
    }
    if (t === 'img' && attr(n, 'data-att')) {
      attachFrom(n, ctx);
      // opts.html: 表示の幅があれば、メモに書ける HTML の <img>(幅は EverPad の表示が読む)
      const w = attr(n, 'width').trim();
      // EverPad のプレビューで大きさを決めてある画像(sized)は、いつも残す
      if ((ctx.html || hasCls(n, 'sized')) && /^\d{1,4}%?$/.test(w) && w !== '0') { out.push({ raw: '<img src="attach:' + attr(n, 'data-att') + '" alt="' + attachName(attr(n, 'alt')).replace(/"/g, '') + '" width="' + w + '">' }); return; }
      out.push({ raw: '![' + attachName(attr(n, 'alt')) + '](attach:' + attr(n, 'data-att') + ')' });
      return;
    }
    if (hasCls(n, 'pdf-box')) return;   // その場に表示している PDF の枠(書き方は、前にあるリンクが持つ)
    if (t === 'a' && hasCls(n, 'att-pdf') && attr(n, 'data-att') && (attr(n, 'data-w') || attr(n, 'data-h'))) {   // 枠の大きさを決めた PDF
      attachFrom(n, ctx);
      const size = k => (/^\d{1,4}%?$/.test(attr(n, 'data-' + k[0])) ? ' ' + k + '="' + attr(n, 'data-' + k[0]) + '"' : '');
      out.push({ raw: '<img src="attach:' + attr(n, 'data-att') + '" alt="' + (attachName(attr(n, 'title')) || 'PDF').replace(/"/g, '') + '"' + size('width') + size('height') + '>' });
      return;
    }
    if (t === 'a' && hasCls(n, 'att-file') && attr(n, 'data-att')) { attachFrom(n, ctx); out.push({ raw: (hasCls(n, 'att-pdf') ? '!' : '') + '[' + (attachName(attr(n, 'title') || textOf(n).replace(/^📎\s*/, '')) || 'file') + '](attach:' + attr(n, 'data-att') + ')' }); return; }
    if (hasCls(n, 'link-other') && attr(n, 'data-target')) { out.push({ raw: '[' + emit(runs(n, {}, ctx), ctx).replace(/\n+/g, ' ').trim() + '](' + urlPart(attr(n, 'data-target')) + ')' }); return; }
    if (hasCls(n, 'emoji') && /^:[a-z0-9_+-]+:$/.test(attr(n, 'title'))) { out.push({ raw: attr(n, 'title') }); return; }
    if (t === 'sup' && hasCls(n, 'fnref')) { const a = find(n, c => c.tag === 'a'); out.push({ raw: '[^' + ((a && attr(a, 'data-fn')) || textOf(n).trim()) + ']' }); return; }
    // opts.html: 上付き・下付きは、メモに書ける HTML の <sup>・<sub> のまま(x² が x2 にならないように)
    if (ctx.html && (t === 'sup' || t === 'sub')) {
      const s = emit(runs(n, f, ctx), ctx).replace(/\n+/g, ' ').trim();
      if (s) out.push({ raw: '<' + t + '>' + s + '</' + t + '>' });
      return;
    }
    if (hasCls(n, 'fnback') || hasCls(n, 'alert-title')) return;
    if (t === 'code' || t === 'kbd' || t === 'samp' || t === 'tt') { const s = textOf(n); if (s) out.push({ code: s }); return; }
    if (t === 'img') {
      const src = attr(n, 'src').trim(), alt = attr(n, 'alt').replace(/\s+/g, ' ').trim();
      if (/^data:image\/(png|jpe?g|gif|webp|bmp|avif);base64,/i.test(src) || OFFICE_CLIP_RE.test(src)) { ctx.images.push(src); out.push({ raw: '\u0000' + (ctx.images.length - 1) + '\u0000' }); }
      // インターネットの画像は読み込まず、リンクにする(覚えて知らせる)。文字のあるリンクの中では、リンクの前に出してあるので出さない
      else if (/^https?:\/\//i.test(src)) { ctx.remote.add(src); if (!ctx.noRemoteImg) out.push({ raw: '[' + (escapeText(alt, ctx) || ctx.imageLabel) + '](' + urlPart(src) + ')' }); }
      else if (alt) out.push({ t: alt, b: f.b, i: f.i, s: f.s });
      return;
    }
    if (t === 'input') return;
    if (t === 'a') {
      const href = attr(n, 'href').trim();
      // 文字が無く、インターネットの画像1枚だけのリンク(Web ページで、画像が大きい画像やページへのリンクになっているもの):
      // リンクの中にリンクを作らず、画像の代わりの文字で、リンク先(リンク先が使えなければ画像)への1つのリンクにする
      const imgs = [];
      const walkImgs = x => { for (const c of kids(x)) if (c.tag === 'img') imgs.push(c); else if (c.tag) walkImgs(c); };
      walkImgs(n);
      const lone = imgs.length === 1 && !textOf(n).trim() ? imgs[0] : null;
      if (lone && /^https?:\/\//i.test(attr(lone, 'src').trim())) {
        const src = attr(lone, 'src').trim(), alt = attr(lone, 'alt').replace(/\s+/g, ' ').trim();
        ctx.remote.add(src);
        out.push({ raw: '[' + (escapeText(alt, ctx) || ctx.imageLabel) + '](' + urlPart(/^https?:\/\//i.test(href) ? href : src) + ')' });
        return;
      }
      // 文字と、インターネットの画像のあるリンク: 画像は、リンクの前に画像へのリンクとして出し、リンクの中には入れない
      const remoteImgs = imgs.filter(x => /^https?:\/\//i.test(attr(x, 'src').trim()));
      const mixed = remoteImgs.length > 0 && !!textOf(n).trim();
      if (mixed) {
        for (const x of remoteImgs) {
          const src = attr(x, 'src').trim(), alt = attr(x, 'alt').replace(/\s+/g, ' ').trim();
          ctx.remote.add(src);
          out.push({ raw: '[' + (escapeText(alt, ctx) || ctx.imageLabel) + '](' + urlPart(src) + ') ' });
        }
        ctx.noRemoteImg = (ctx.noRemoteImg || 0) + 1;
      }
      const inner = runs(n, f, ctx);
      if (mixed) ctx.noRemoteImg--;
      // リンクの文字の ] はエスケープする(リンクが途中で切れないように)。中の画像(![名前](attach:…))などの記法は、そのまま
      ctx.linkText = (ctx.linkText || 0) + 1;
      const text = emit(inner, ctx).replace(/\n+/g, ' ').trim();
      ctx.linkText--;
      // 表示の文字が URL そのもの(EverPad の自動リンクも)なら、URL だけを書く(EverPad がリンクにする)
      if (/^https?:\/\//i.test(href) && (text === href || text + '/' === href) && !/\s/.test(href)) { out.push({ raw: href }); return; }
      if (text && (/^(https?:|mailto:)/i.test(href) || /^#[^\s]/.test(href) || /^note:[A-Za-z0-9_-]{6,64}$/.test(href))) { out.push({ raw: '[' + text + '](' + urlPart(href) + ')' }); return; }
      out.push(...inner);
      return;
    }
    const g = { b: boldOf(n, f.b), i: italicOf(n, f.i), s: strikeOf(n, f.s) };
    const block = BLOCK.has(t);
    if (block && out.length) out.push({ br: true });
    for (const c of kids(n)) inl(c, g, out, ctx);
    if (block) out.push({ br: true });
  }
  const runs = (n, f, ctx) => { const out = []; for (const c of kids(n)) inl(c, f, out, ctx); return out; };

  // かたまりの並び → Markdown の文字(改行は \n。行の初めのエスケープは、段落にするときに行う)
  function emit(list, ctx) {
    let s = '';
    for (let k = 0; k < list.length; k++) {
      const r = list[k];
      if (r.br) {
        if (!ctx.inline) { s += '\n'; continue; }
        // 表のセル: 改行はセルの中の改行(表ごとの貼り付けでは <br>、セルの編集欄では改行)。続く改行は1つにまとめ、初めには付けない
        while (k + 1 < list.length && list[k + 1].br) k++;
        if (/\S/.test(s) && k + 1 < list.length) s += ctx.table ? '<br>' : '\n';
        continue;
      }
      if (r.raw != null) { s += r.raw; continue; }
      if (r.code != null) { s += codeSpan(r.code); continue; }
      // 同じ印の文字はまとめる
      let t = r.t;
      while (k + 1 < list.length && list[k + 1].t != null && list[k + 1].b === r.b && list[k + 1].i === r.i && list[k + 1].s === r.s) t += list[++k].t;
      const m = t.match(/^(\s*)([\s\S]*?)(\s*)$/);
      const inner = escapeText(m[2], ctx);
      if (!inner || (!r.b && !r.i && !r.s)) { s += m[1] + inner + m[3]; continue; }
      const mk = r.b && r.i ? '***' : r.b ? '**' : r.i ? '*' : '';
      const st = r.s ? '~~' : '';
      s += m[1] + st + mk + inner + mk + st + m[3];
    }
    return s.replace(/ {2,}/g, ' ').replace(/ *\n */g, '\n');
  }

  /* ---------- かたまり(ブロック) ---------- */
  const para = s => s.split('\n').map(l => escLineStart(l.trim())).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  // 箇条書きの項目のしるし(Word のリストの段落も)
  const wordListItem = n => n.tag === 'p' && (/^MsoListParagraph/i.test(attr(n, 'class')) || /mso-list:l\d/.test(styleOf(n)));
  /* Word の箇条書きの段落の、段の深さ(mso-list:l0 level2 lfo1)と、番号付きかどうか。
     番号は mso-list:Ignore の中の「しるしの文字」で見分ける(1. ・1.1・a)・(1)・① なら番号付き。
     Wingdings・Symbol のしるしや、・ o § などは箇条書き)。番号の数字が読めれば、その番号から始める */
  function wordLevel(n) {
    const m = styleOf(n).match(/mso-list:l\d+level(\d+)/);
    let mark = '', symbol = false;
    const walk = (x, sym) => {
      for (const c of kids(x)) {
        if (!c.tag) continue;
        const s = sym || /font-family:[^;]*(wingdings|symbol|webdings)/.test(styleOf(c));
        if (/mso-list:ignore/.test(styleOf(c))) { mark = textOf(c); symbol = s; return true; }
        if (walk(c, s)) return true;
      }
      return false;
    };
    walk(n, false);
    const k = mark.normalize('NFKC').replace(/[\s ]+/g, '');
    const ordered = !symbol && (/^[([]?\d+(\.\d+)*[.)\]]?$/.test(k) || /^[([]?[^\s.()[\]]{1,3}[.)\]]$/.test(k));
    const d = ordered && k.match(/(\d{1,9})[.)\]]?$/);
    return { level: Math.min(9, m ? +m[1] : 1), ordered: ordered, num: d ? +d[1] : null };
  }
  /* 段のある項目のしるしと字下げ。st は続いている項目の段ごとの { ordered, width, n }。
     入れ子は、上の段のしるしの幅(- は2、1. は3)だけ字下げする。段が飛んだときは1段ずつにする */
  function levelMark(st, lv) {
    const d = Math.min(lv.level - 1, st.length);
    const prev = st[d];
    const n = lv.ordered ? (lv.num != null ? lv.num : prev && prev.ordered ? prev.n + 1 : 1) : 0;
    const marker = lv.ordered ? n + '. ' : '- ';
    let indent = 0;
    for (let k = 0; k < d; k++) indent += st[k].width;
    st.length = d;
    st.push({ ordered: lv.ordered, width: marker.length, n: n });
    return { indent: indent, marker: marker };
  }

  function children(n, ctx) {
    const out = [];
    let buf = [];
    const flush = () => { const s = para(emit(buf, ctx)); if (s) out.push(s); buf = []; };
    for (const c of kids(n)) {
      const k = kind(c);
      if (k === 'inline') { inl(c, {}, buf, ctx); continue; }
      flush();
      out.push(...(k === 'wrap' ? children(c, ctx) : block(c, ctx)));
    }
    flush();
    return out;
  }
  const isSpecialBlock = n => (hasCls(n, 'diagram') && n.attrs['data-src'] != null) || (n.tag === 'math' && attr(n, 'display') === 'block');
  // 中にかたまりを含むか(Google ドキュメントは、全体を <b style="font-weight:normal"> で囲んでコピーする)
  const hasBlock = n => kids(n).some(c => c.tag && !SKIP.has(c.tag) && (BLOCK.has(c.tag) || isSpecialBlock(c) || hasBlock(c)));
  // 'block'(かたまり)、'wrap'(かたまりを囲んだ文中の要素。中身をかたまりとして読む)、'inline'(文中)
  const kind = c => (c.text != null ? 'inline' : BLOCK.has(c.tag) || isSpecialBlock(c) ? 'block' : !SKIP.has(c.tag) && hasBlock(c) ? 'wrap' : 'inline');
  // 並びをつなぐ。箇条書きの項目どうし({ item })は改行1つ、ほかは空行。
  // Word の箇条書きの段落({ item, lv, body })は、続いている間の段と番号から、しるしと字下げを決める
  function join(list) {
    let s = '', prevItem = false, st = [];
    for (const b of list) {
      const item = typeof b === 'object';
      let v = item ? b.item : b;
      if (!v) continue;
      if (!item || !prevItem) st = [];
      if (item && b.lv) { const r = levelMark(st, b.lv); v = ' '.repeat(r.indent) + r.marker + b.body; }
      s += (s ? (item && prevItem ? '\n' : '\n\n') : '') + v;
      prevItem = item;
    }
    return s;
  }

  // かたまりの揃え(align か style の text-align)。中央と右だけ
  const alignOf = n => { const a = attr(n, 'align').toLowerCase(), m = styleOf(n).match(/text-align:(center|right)/); return m ? m[1] : a === 'center' || a === 'right' ? a : ''; };
  function block(n, ctx) {
    const t = n.tag;
    if (SKIP.has(t) || hidden(n) || hasCls(n, 'pe-tail') || hasCls(n, 'alert-title')) return [];
    /* opts.html: 中央揃え・右揃えのかたまりは <div align="…"> で囲む(中は空行で分けるので、Markdown のまま。GitHub と同じ書き方)。
       リスト・引用・表の中では囲まない(Markdown の形が崩れるため)。同じ揃えの中では、もう一度は囲まない */
    const al = ctx.html && !ctx.noAlign ? alignOf(n) : '';
    if (al && al !== ctx.align) {
      const was = ctx.align;
      ctx.align = al;
      const s = join(blockInner(n, ctx));
      ctx.align = was;
      return s ? ['<div align="' + al + '">\n\n' + s + '\n\n</div>'] : [];
    }
    return blockInner(n, ctx);
  }
  // リスト・引用の中を読む間は、揃えで囲まない
  function noAlign(ctx, fn) { ctx.noAlign = (ctx.noAlign || 0) + 1; try { return fn(); } finally { ctx.noAlign--; } }
  function blockInner(n, ctx) {
    const t = n.tag;
    // EverPad のプレビューの部分
    if (hasCls(n, 'fm')) return [frontMatter(n)];
    if (hasCls(n, 'diagram') && n.attrs['data-src'] != null) { const src = attr(n, 'data-src'); const fe = fenceFor(src, '`'); return [fe + 'mermaid\n' + src + '\n' + fe]; }
    if (hasCls(n, 'math') && n.attrs['data-tex'] != null) return ['$$\n' + attr(n, 'data-tex').trim() + '\n$$'];
    if (t === 'math' && attr(n, 'display') === 'block') { const tex = texOf(n); return tex != null ? ['$$\n' + tex + '\n$$'] : []; }
    if (t === 'blockquote' && hasCls(n, 'alert') && attr(n, 'data-alert')) return [quote(['[!' + attr(n, 'data-alert').toUpperCase() + ']'].concat(join(children(n, ctx)).split('\n')))];
    if (t === 'section' && hasCls(n, 'footnotes')) return [footnotes(n, ctx)];
    if (/^h[1-6]$/.test(t)) { const s = emit(runs(n, {}, ctx), ctx).replace(/\n+/g, ' ').trim(); return s ? ['#'.repeat(+t[1]) + ' ' + s] : []; }
    if (t === 'hr') return ['---'];
    if (t === 'pre') return [codeBlock(n)];
    // GitHub のコード: <div class="highlight highlight-source-js"><pre>…</pre></div>(言語は外側の div にある)
    if (t === 'div') { const m = attr(n, 'class').match(/(?:^|\s)highlight-source-([A-Za-z0-9_+#.-]+)/), p = m && find(n, c => c.tag === 'pre'); if (p) return [codeBlock(p, m[1])]; }
    if (t === 'ul' || t === 'ol') { const s = noAlign(ctx, () => list(n, ctx, 0)); return s ? [s] : []; }
    if (t === 'li') { const s = noAlign(ctx, () => item(n, ctx, 0, '- ')); return s ? [s] : []; }
    if (t === 'blockquote') { const s = noAlign(ctx, () => join(children(n, ctx))); return s ? [quote(s.split('\n'))] : []; }
    if (t === 'table') { const s = table(n, ctx); return s ? [s] : []; }
    if (wordListItem(n)) { const s = emit(runs(n, {}, ctx), ctx).replace(/\n+/g, ' ').trim(); return s ? [{ item: '- ' + s, lv: wordLevel(n), body: s }] : []; }
    return children(n, ctx);
  }
  const quote = lines => lines.map(l => (l ? '> ' + l : '>')).join('\n');

  function codeBlock(n, lang) {
    const text = clean(pre(n)).replace(/\n$/, '');
    // 言語: <pre class="language-js">・<code class="language-js">(lang は外側で分かったもの)。EverPad は表示に使わないが、書いたまま残す
    const code = find(n, c => c.tag === 'code');
    const cl = attr(n, 'class') + ' ' + (code ? attr(code, 'class') : '');
    const m = cl.match(/(?:^|\s)(?:language|lang)-([A-Za-z0-9_+#.-]+)/);
    const fe = fenceFor(text, '`');
    return fe + (lang || (m ? m[1] : '')) + '\n' + text + '\n' + fe;
  }
  const pre = n => (n.text != null ? n.text : n.tag === 'br' ? '\n' : SKIP.has(n.tag) ? '' : kids(n).map(pre).join('') + (n.tag === 'div' || n.tag === 'p' ? '\n' : ''));

  function list(n, ctx, ind) {
    const ordered = n.tag === 'ol';
    let k = parseInt(attr(n, 'start'), 10);
    if (!(k >= 0)) k = 1;
    // 入れ子を、項目の aria-level だけで表した平らなリスト(Google ドキュメントなど)は、段の深さで字下げする
    const lvs = kids(n).filter(c => c.tag === 'li').map(c => parseInt(attr(c, 'aria-level'), 10)).filter(x => x >= 1 && x <= 9);
    const base = lvs.length ? Math.min(...lvs) : 0, flat = lvs.some(x => x !== base), st = [];
    const lines = [];
    for (const c of kids(n)) {
      if (!c.tag) { if (c.text.trim()) lines.push(' '.repeat(ind) + (ordered ? k++ + '. ' : '- ') + escapeText(c.text.trim(), ctx)); continue; }
      if (c.tag === 'ul' || c.tag === 'ol') { const s = list(c, ctx, ind + 2); if (s) lines.push(s); continue; }   // ul の中に直接ある ul(よくある崩れた形)
      if (flat) {
        const lv = Math.min(9, parseInt(attr(c, 'aria-level'), 10) || base);
        const r = levelMark(st, { level: lv - base + 1, ordered: ordered, num: ordered && !st.length ? k : null });
        const s = item(c, ctx, ind + r.indent, r.marker);
        if (s) lines.push(s);
        continue;
      }
      const s = item(c, ctx, ind, ordered ? k + '. ' : '- ');
      if (ordered) k++;
      if (s) lines.push(s);
    }
    return lines.join('\n');
  }
  // 項目 1つ: 「しるし + 最初の行」、続きの行と入れ子のリストは、しるしの幅だけ字下げする
  function item(n, ctx, ind, marker) {
    const pad = ' '.repeat(ind + marker.length);
    const cb = (kids(n).find(c => c.tag === 'input' && attr(c, 'type').toLowerCase() === 'checkbox')) || (() => { const p = kids(n).find(c => c.tag === 'p' || c.tag === 'label'); return p && kids(p).find(c => c.tag === 'input' && attr(c, 'type').toLowerCase() === 'checkbox'); })();
    const text = [], nested = [];
    let buf = [];
    const flush = () => { const s = emit(buf, ctx).trim(); if (s) text.push(...s.split('\n')); buf = []; };
    for (const c of kids(n)) {
      if (kind(c) === 'inline') { inl(c, {}, buf, ctx); continue; }
      flush();
      if (c.tag === 'ul' || c.tag === 'ol') { const s = list(c, ctx, ind + marker.length); if (s) nested.push(s); continue; }
      if (c.tag === 'pre') { nested.push(codeBlock(c).split('\n').map(l => pad + l).join('\n')); continue; }
      // そのほかの段落などは、項目の続きの行にする(EverPad の項目の中には、見出しや表は書けない)
      for (const b of children({ children: [c] }, ctx)) text.push(...(typeof b === 'object' ? b.item : b).split('\n'));
    }
    flush();
    const lines = text.map(l => l.trim()).filter(l => l);
    if (!lines.length && !nested.length && !cb) return '';
    const check = cb ? (cb.attrs.checked != null ? '[x] ' : '[ ] ') : '';
    const out = [' '.repeat(ind) + marker + check + (lines.shift() || '')];
    for (const l of lines) out.push(pad + escLineStart(l));
    return out.concat(nested).join('\n');
  }

  /* 表: 結合したセルは MultiMarkdown の書き方にする(横は「||」、縦は「^^」)。見出しの行は <thead> の行、無ければ先頭から続く
     すべて <th> の行、それも無ければ、1行目のセルがすべて太字(空のセルは除く)なら1行目。どれでもなければ空の見出しの行を足し、
     コピーした行はすべて本文にする。見出しと本文をまたぐ縦の結合は、本文の側を空のセルにする。表題(<caption>)は表のすぐ上の「[表題]」の行。
     列の配置は、その列の本文のセルでいちばん多い配置。それと違うセルは、空白でセルだけの配置にする(両側に2つで中央、左に2つで右寄せ、右に2つで左寄せ) */
  function table(n, ctx) {
    const head = [], body = [], foot = [];
    let caption = '';
    const walk = (x, sec) => {
      for (const c of kids(x)) {
        if (c.tag === 'tr') (sec === 'h' ? head : sec === 'f' ? foot : body).push(c);
        else if (c.tag === 'thead' || c.tag === 'tbody' || c.tag === 'tfoot') walk(c, c.tag[1]);
        else if (c.tag === 'caption') caption = emit(runs(c, {}, ctx), ctx).trim();
      }
    };
    walk(n, 'b');
    const tctx = Object.assign({}, ctx, { inline: true, table: true });
    const cellsOf = r => kids(r).filter(c => c.tag === 'td' || c.tag === 'th');
    const trs = head.concat(body, foot).filter(r => cellsOf(r).length);
    if (!trs.length) return '';
    // セルの中身。セル自体の文字飾り(Google スプレッドシートの style、Excel のクラス)も中身に付ける
    const textOf = c => emit(runs(c, { b: boldOf(c, false), i: italicOf(c, false), s: strikeOf(c, false) }, tctx), tctx).replace(/(?:\s*<br>)+\s*$/, '').trim();
    const BOLD_RE = /^\*\*(?!\*)([\s\S]*?[^*])\*\*$/;
    let nh = head.filter(r => cellsOf(r).length).length, boldHead = false;
    if (!nh) {
      while (nh < trs.length - 1 && cellsOf(trs[nh]).every(c => c.tag === 'th')) nh++;
      // 1行目のセルがすべて太字(セルの文字飾りか、中身全体が **…**)なら、見出しの行
      if (!nh && trs.length > 1) {
        const first = cellsOf(trs[0]).map(c => ({ c: c, t: textOf(c) })).filter(x => x.t);
        if (first.length && first.every(x => boldOf(x.c, false) || (BOLD_RE.test(x.t) && x.t.slice(2, -2).indexOf('**') < 0))) { nh = 1; boldHead = true; }
      }
    }
    // HTML の表と同じく、上から続く結合で埋まった場所を飛ばして、行×列に置く
    const own = trs.map(() => []);
    trs.forEach((r, ri) => {
      let col = 0;
      const end = ri < nh ? nh : trs.length;
      for (const c of cellsOf(r)) {
        while (own[ri][col]) col++;
        const cs = Math.max(1, Math.min(50, parseInt(attr(c, 'colspan'), 10) || 1));
        const rv = parseInt(attr(c, 'rowspan'), 10);
        const rs = Math.max(1, Math.min(trs.length - ri, rv === 0 ? end - ri : rv || 1));
        const cl = attr(c, 'class').match(/\bal-([lcr])\b/), al = (cl && cl[1]) || ({ left: 'l', center: 'c', right: 'r' })[(attr(c, 'align') || (styleOf(c).match(/text-align:(left|center|right)/) || [])[1] || '').toLowerCase()] || '';
        let text = textOf(c);
        if (boldHead && ri === 0 && BOLD_RE.test(text)) text = text.slice(2, -2);   // 見出しの行は太字で出るので、** は外す
        const x = { r: ri, c: col, cs: cs, text: text, al: al, mark: !!attr(c, 'data-al') };
        for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) own[ri + i][col + j] = x;
        col += cs;
      }
    });
    const cols = Math.max(...own.map(r => r.length));
    // 列の配置: その列の本文の、結合していないセルでいちばん多い配置(本文が無ければ見出し)。EverPad の data-al(セルだけの配置)は数えない
    const colAlign = Array.from({ length: cols }, (_, k) => {
      const count = {};
      let best = '', most = 0;
      for (const part of [[nh, trs.length], [0, nh]]) {
        for (let ri = part[0]; ri < part[1]; ri++) {
          const x = own[ri][k];
          if (!x || x.r !== ri || x.c !== k || x.cs !== 1 || x.mark || !x.text) continue;
          count[x.al] = (count[x.al] || 0) + 1;
          if (count[x.al] > most) { most = count[x.al]; best = x.al; }
        }
        if (most) break;
      }
      return best;
    });
    // セルの書き方: 結合の左上は中身(「^^」だけなら \^^)、横の続きは null(「||」)、上からの続きは「^^」(見出しと本文をまたぐときは空のセル)。
    // 列と違う配置を指定したセルは空白で配置を書く。空のセルは空白2つ
    const seg = (x, v) => {
      if (!v) return '  ';
      // 配置の指定が無いセル(見出しのセルなど)は、列の配置に従う
      const al = x.al, col = colAlign[x.c] || 'l';
      if (!al || al === col) return ' ' + v + ' ';
      return al === 'c' ? '  ' + v + '  ' : al === 'r' ? '  ' + v + ' ' : ' ' + v + '  ';
    };
    const row = ri => {
      let line = '|';
      for (let k = 0; k < cols; k++) {
        const x = own[ri][k];
        let v;
        if (!x) v = '  ';
        else if (x.r === ri && x.c === k) v = seg(x, x.text === '^^' ? '\\^^' : x.text);
        else if (x.r === ri) v = null;
        else if ((x.r < nh) !== (ri < nh)) v = '  ';
        else v = k === x.c ? ' ^^ ' : null;
        line += v === null ? '|' : v + '|';
      }
      return line;
    };
    const delim = '| ' + Array.from({ length: cols }, (_, k) => ({ c: ':---:', r: '---:' })[colAlign[k]] || '---').join(' | ') + ' |';
    const lines = [];
    // 見出しの行が無い表: 空の見出しの行を足す(EverPad と GitHub は細い行で出す)
    if (!nh) lines.push('|' + '  |'.repeat(cols), delim);
    for (let ri = 0; ri < trs.length; ri++) { lines.push(row(ri)); if (ri === nh - 1) lines.push(delim); }
    const cap = caption.replace(/\s*\n\s*/g, ' ');
    return (cap ? '[' + (cap[0] === '^' ? '\\' : '') + cap + ']\n' : '') + lines.join('\n');
  }
  /* <style> の中の、クラスの文字飾り(Excel は太字・配置などを、セルのクラスで指定する)を、表のセルの style に足す。
     tree は fromDom・parseMarkup の木、css は <style> の中身。セル(td・th)のほかは変えない */
  function applyClassStyles(tree, css) {
    const rules = {};
    String(css || '').replace(/<!--|-->/g, '').replace(/([^{}]+)\{([^}]*)\}/g, (m, sel, decl) => {
      for (const one of sel.split(',')) {
        const k = /^\s*(?:td|th)?\.([\w-]+)\s*$/.exec(one);
        if (k) rules[k[1]] = (rules[k[1]] || '') + decl.replace(/\s+/g, ' ').trim() + ';';
      }
      return m;
    });
    if (!Object.keys(rules).length) return tree;
    const walk = x => {
      if (!x || !x.tag) return;
      if ((x.tag === 'td' || x.tag === 'th') && x.attrs && x.attrs.class) {
        const add = x.attrs.class.split(/\s+/).map(c => rules[c] || '').join('');
        if (add) x.attrs.style = add + (x.attrs.style || '');
      }
      for (const c of x.children || []) walk(c);
    };
    walk(tree);
    return tree;
  }

  /* ---------- 配置用の表(貼り付け) ----------
     昔の Web ページは、段組みや余白のために枠の無い表を使い、その中に本物の表を入れていることがある。そのままでは中の表が
     1つのセルにつぶれるので、配置用の表を外して、セルの中身を順に並べる。
     貼り付ける表は Excel などの本物の表のことが多いので、確実なときだけ外す: ページの作者が配置用と書いているもの、中に本物の表があるもの、
     枠なしの1行だけの段組み。セルが1つの表や、空のセルの多い表は外さない。ただし、外すと決めた表の中にあって、中身のあるセルが1つまでの表
     (inside。節の題名や余白)は、一緒に外す(保存した Web ページのインポートは webpage.js で、もう少し広く見る)。
     見出しのセル・見出しの行・表題・枠線のある表と、中身のあるセルが2つ以上並ぶ行が2行以上ある表は外さない */
  // Word・Excel・Google スプレッドシート・LibreOffice などからのコピー(配置用の表を探さない)
  const fromOffice = html => /urn:schemas-microsoft-com:office|<meta[^>]+(?:ProgId|Microsoft|LibreOffice|OpenOffice)|\bmso-|class\s*=\s*["']?Mso|google-sheets-html-origin/i.test(String(html || ''));
  function tableRows(t) {
    const rows = [];
    for (const c of kids(t)) { if (c.tag === 'tr') rows.push(c); else if (c.tag === 'thead' || c.tag === 'tbody' || c.tag === 'tfoot') rows.push(...kids(c).filter(r => r.tag === 'tr')); }
    return rows;
  }
  const rowCells = r => kids(r).filter(c => c.tag === 'td' || c.tag === 'th');
  const LINE_RE = /border[a-z-]*:[^;]*(solid|double|dotted|dashed|groove|ridge|inset|outset)/;
  function isLayoutTable(t, inside) {
    if (/^(presentation|none)$/i.test(attr(t, 'role').trim())) return true;
    const rows = tableRows(t), cells = rows.flatMap(rowCells);
    if (kids(t).some(c => c.tag === 'thead' || c.tag === 'caption') || cells.some(c => c.tag === 'th')) return false;
    const border = attr(t, 'border').trim();
    if ((t.attrs && t.attrs.border != null && border !== '0') || [t].concat(cells).some(n => LINE_RE.test(styleOf(n)))) return false;
    // 中に本物の表(セルが2つ以上)がある。配置用の表は、内側から先に外してある
    const full = n => kids(n).some(c => (c.tag ? c.tag === 'img' || full(c) : !!String(c.text || '').trim()));
    if (inside) return cells.filter(full).length <= 1;
    if (rows.filter(r => rowCells(r).filter(full).length > 1).length > 1) return false;
    if (find(t, c => c.tag === 'table' && tableRows(c).flatMap(rowCells).length > 1)) return true;
    return border === '0' && rows.length === 1 && !!find(t, c => /^(h[1-6]|ul|ol|hr|blockquote|pre)$/.test(c.tag));
  }
  function unwrapLayoutTables(n, inside) {
    if (!n || !n.children) return n;
    n.children = n.children.map(c => {
      if (!c.tag) return c;
      if (inside && c.tag === 'table' && !isLayoutTable(c, true)) return c;   // 本物の表の中は変えない
      unwrapLayoutTables(c, inside);   // 内側の表から
      if (c.tag !== 'table' || !(inside || isLayoutTable(c))) return c;
      if (!inside) unwrapLayoutTables(c, true);
      return { tag: 'div', attrs: {}, children: kids(c).filter(x => x.tag === 'caption').concat(tableRows(c).filter(r => !hidden(r)).flatMap(rowCells)).filter(x => !hidden(x)).map(x => ({ tag: 'div', attrs: {}, children: x.children })) };
    });
    return n;
  }

  // EverPad のプレビューのフロントマター(キーと値の並び。tags は札のボタンの data-tag)
  function frontMatter(n) {
    const lines = [];
    const rows = []; const walk = x => { for (const c of kids(x)) { if (c.tag && hasCls(c, 'fm-row')) rows.push(c); else if (c.tag) walk(c); } }; walk(n);
    for (const r of rows) {
      const k = find(r, c => hasCls(c, 'fm-k')), v = find(r, c => hasCls(c, 'fm-v'));
      const key = k ? textOf(k).trim() : '';
      if (!key) continue;
      if (hasCls(r, 'fm-tags')) {
        const tags = []; const w = x => { for (const c of kids(x)) { if (c.tag && attr(c, 'data-tag')) tags.push(attr(c, 'data-tag')); else if (c.tag) w(c); } }; if (v) w(v);
        lines.push(key + ': ' + tags.map(t => (/[,#"'[\]{}:]|^\s|\s$/.test(t) ? JSON.stringify(t) : t)).join(', '));
      } else lines.push(key + ': ' + (v ? textOf(v).replace(/\s+/g, ' ').trim() : ''));
    }
    return lines.length ? '---\n' + lines.join('\n') + '\n---' : '';
  }
  // EverPad のプレビューの脚注の一覧 → [^n]: 注(2段落目からは字下げした続きの行)
  function footnotes(n, ctx) {
    const out = [];
    const walk = x => { for (const c of kids(x)) { if (c.tag === 'li' && attr(c, 'data-fn')) out.push(fn(c)); else if (c.tag) walk(c); } };
    const fn = li => { const parts = children(li, ctx).map(b => (typeof b === 'object' ? b.item : b)); const lines = join(parts).split('\n'); return '[^' + attr(li, 'data-fn') + ']: ' + lines.map((l, k) => (k ? '  ' + l : l)).join('\n'); };
    walk(n);
    return out.join('\n');
  }

  /* ---------- 入口 ---------- */
  /* 整形があるか(見出し・太字・斜体・取り消し線・リスト・表・引用・コード・区切り線・リンク・画像・チェックボックス・数式・EverPad の部分)。
     色やフォントだけの HTML(コードエディタからのコピーなど)は、今までどおり文字として貼るため */
  function isRich(tree) {
    let count = 0;
    const rich = n => {
      if (++count > MAX_NODES) return false;
      if (n.text != null || SKIP.has(n.tag) || hidden(n)) return false;
      const t = n.tag;
      if (/^h[1-6]$/.test(t) || ['ul', 'ol', 'table', 'blockquote', 'pre', 'code', 'hr', 'kbd', 's', 'del', 'strike', 'math'].includes(t)) return true;
      if ((t === 'b' || t === 'strong' || t === 'i' || t === 'em') && textOf(n).trim() && (boldOf(n, false) || italicOf(n, false))) return true;
      if (t === 'a' && /^(https?:|mailto:|note:)/i.test(attr(n, 'href').trim())) return true;
      if (t === 'img' && (/^(data:image\/|https?:)/i.test(attr(n, 'src').trim()) || OFFICE_CLIP_RE.test(attr(n, 'src').trim()))) return true;
      if (t === 'input' && attr(n, 'type').toLowerCase() === 'checkbox') return true;
      if (['math', 'diagram', 'note-link', 'att-img', 'att-file', 'emoji', 'alert', 'fm', 'fnref', 'katex', 'link-other'].some(c => hasCls(n, c))) return true;
      if (t === 'span' && textOf(n).trim() && (boldOf(n, false) || italicOf(n, false) || strikeOf(n, false))) return true;
      if (wordListItem(n)) return true;
      return kids(n).some(rich);
    };
    return rich(tree);
  }
  // 文字があるか(画像だけのコピーは、今までどおり添付にするため)
  const hasText = tree => /\S/.test(textOf({ children: [tree] }).replace(/ /g, ' '));

  /* tree → { md, images, atts }。opts.inline: プレビューの表のセルの編集欄(見出しやリストは作らず、段落や改行の区切りは
     セルの中の改行。書き込むときに <br> になる)。
     opts.html: 中央揃え・右揃え(<div align>)、上付き・下付き(<sup>・<sub>)、添付の画像の幅(<img width>)を、メモに書ける HTML で残す
     (Evernote からの取り込みで使う。貼り付けでは使わない)。
     images: 画像そのもの(data:)と Word・Excel の一時ファイル(file:)。atts: 添付の元のメモ [{ note, file }] */
  function toMarkdown(tree, opts) {
    // remote: リンクにしたインターネットの画像の URL。表のセルなどで ctx を写しても、同じ Set を使う(同じ画像を2回数えない)
    const ctx = { images: [], atts: [], remote: new Set(), inline: !!(opts && opts.inline), imageLabel: (opts && opts.imageLabel) || 'image', html: !!(opts && opts.html) };
    let md;
    if (ctx.inline) md = emit(runs(tree, {}, ctx), ctx).replace(/[ \t]*\n\s*/g, '\n').trim();
    else md = join(children(tree, ctx)).replace(/\n{3,}/g, '\n\n').trim();
    // remote: リンクにしたインターネットの画像の数
    return { md: md, images: ctx.images, atts: ctx.atts, remote: ctx.remote.size };
  }

  /* 画面: DOM の節 → 木(大きすぎる・深すぎるものは null) */
  function fromDom(node, max) {
    let count = 0;
    const conv = (x, depth) => {
      if (++count > (max || MAX_NODES)) throw new Error('too large');
      if (x.nodeType === 3) return { text: x.nodeValue };
      if (x.nodeType !== 1) return null;
      const attrs = {};
      for (const a of x.attributes) attrs[a.name.toLowerCase()] = a.value;
      const out = { tag: x.nodeName.toLowerCase(), attrs: attrs, children: [] };
      if (depth < MAX_DEPTH) for (const c of x.childNodes) { const k = conv(c, depth + 1); if (k) out.children.push(k); }
      return out;
    };
    try { return conv(node, 0); } catch (e) { return null; }
  }

  /* ---------- ブラウザから落としたリンク(app.js のドロップ) ---------- */
  // text/uri-list の最初の URL(# の行は注釈)。http・https・mailto だけ
  function dropUrl(list) {
    for (const l of String(list || '').split(/\r?\n/)) {
      const u = l.trim();
      if (!u || u[0] === '#') continue;
      return u.length <= 4096 && /^(https?:\/\/[^\s]|mailto:[^\s])/i.test(u) && !/[\u0000-\u001f\u007f]/.test(u) ? u : '';
    }
    return '';
  }
  // 落とした HTML(ページの中のリンク)から、その URL の <a> の文字(無ければ最初のリンクの文字、画像だけなら代わりの文字)
  function anchorTitle(tree, url) {
    if (!tree) return '';
    const links = [];
    const walk = n => { for (const c of kids(n)) { if (!c.tag) continue; if (c.tag === 'a' && attr(c, 'href')) links.push(c); walk(c); } };
    walk(tree);
    const a = links.find(x => attr(x, 'href').trim() === url) || links.find(x => /^(https?:|mailto:)/i.test(attr(x, 'href').trim()));
    if (!a) return '';
    const t = textOf(a).replace(/\s+/g, ' ').trim();
    if (t) return t;
    const img = find(a, c => c.tag === 'img' && attr(c, 'alt').trim());
    return img ? attr(img, 'alt').trim() : '';
  }
  // インターネットのショートカット(.url)の中の URL([InternetShortcut] の URL=)
  function shortcutUrl(content) {
    const m = String(content || '').match(/^\s*URL\s*=\s*(\S.*?)\s*$/im);
    return m ? dropUrl(m[1]) : '';
  }
  // [タイトル](URL) の書き方。タイトルが無いか URL と同じなら、URL だけ(EverPad がリンクにする)。ctx.table: 表のセルの中
  function linkMd(url, title, ctx) {
    url = String(url || '').trim();
    let t = clean(String(title || '')).replace(/\s+/g, ' ').trim();
    if ([...t].length > 300) t = [...t].slice(0, 300).join('').trim() + '…';
    if (/^mailto:/i.test(url) && (!t || t === url)) t = url.slice(7);
    if (!t || t === url || t + '/' === url || t === url + '/') return urlPart(url);
    // ] はエスケープする(リンクが途中で切れないように)。[ はそのまま(EverPad のリンクの文字の中では普通の文字。
    // \[ と \] がそろうと数式になるので、escapeText が付けた \[ も戻す)
    return '[' + escapeText(t, ctx).replace(/(?<!\\)\\\[/g, '[').replace(/(?<!\\)\]/g, '\\]') + '](' + urlPart(url) + ')';
  }

  const api = { toMarkdown, isRich, hasText, fromDom, applyClassStyles, fromOffice, unwrapLayoutTables, escapeText, escLineStart, dropUrl, anchorTitle, shortcutUrl, linkMd };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HtmlMd = api;
})(typeof window !== 'undefined' ? window : this);
