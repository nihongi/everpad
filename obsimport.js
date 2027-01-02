'use strict';
/*
 * Obsidian の保管庫(上のフォルダのどこかに .obsidian があるフォルダ)の Markdown をインポートするとき、Obsidian だけの書き方を
 * EverPad の書き方に直す。EverPad の表示に Obsidian の書き方は足さない(取り込んだメモは、EverPad のふつうの書き方だけになる)。
 *
 *   ![[a.png]]・![[a.png|300]]・![説明|300](a.png)  →  添付の画像(![…](attach:…) か、大きさがあれば <img … width>)
 *   ![[資料.pdf]]・![説明](資料.pdf)                →  その場に表示する PDF ![資料.pdf](attach:…)
 *   [[資料.pdf]]・[説明](資料.pdf)                    →  添付のファイルへのリンク [資料.pdf](attach:…)
 *   [[メモ]]・[[メモ#見出し|別名]]・![[メモ]]・[説明](メモ.md)  →  一緒に取り込んだメモへのリンク(メモができてから画面の側で
 *                                                         [文字](note:…) にする。一緒に取り込んでいなければ、ただの文字)
 *   > [!tip]- 題  →  > [!TIP] と、次の行に > **題**(Obsidian の種類を EverPad の5種類にまとめる。たたむ印 + - は外す)
 *   ==強調== → <mark>強調</mark>、%%コメント%% → <!-- コメント -->、^[文中の脚注] → [^n] と最後に脚注の中身、
 *   行末の ^abc123(ブロックの目印。Obsidian では見えない)は外す
 *   本文が見出しで始まらず、フロントマターに title も無ければ、先頭に「# ファイル名」(Obsidian ではファイル名がタイトル)
 *   opts.tags なら、本文の #タグ をフロントマターの tags にも足す(設定。本文はそのまま)
 *
 * 添付にするファイルは保管庫の中だけから探す: メモのフォルダからの相対パス → 保管庫からの相対パス → ファイル名(保管庫の中を探す。
 * 同じ名前が複数あれば、メモと同じフォルダのもの、無ければパスのいちばん短いもの)。. で始まるフォルダ(.obsidian・.trash など)と
 * シンボリックリンクは見ない。1つ 50MB まで、合わせて 200 個・500MB まで(mdimages.js と同じ)。
 * コードブロック・コード表記・数式・フロントマターの中は書き換えない。
 * ここでは本文を書き換えて、取り込むファイルの一覧を返すだけ(ファイルは、メモができてから main.js が添付にする)。
 */
const fs = require('fs');
const path = require('path');
const { attachmentId, MAX_ATTACH } = require('./store');
const C = require('./renderer/core');

const IMG = /\.(png|jpe?g|gif|webp|bmp|avif)$/i;
const MAX_FILES = 200;
const MAX_TOTAL = 500 * 1024 * 1024;
const MAX_SCAN = 50000;   // 保管庫の中で名前を探すときに見るファイルの数
// 書き換えの途中だけ使う印(取り込む前に必ず取り除く)
const OPEN = String.fromCharCode(1), CLOSE = String.fromCharCode(2), LINK = String.fromCharCode(3), FN = String.fromCharCode(4);
const ZWJ = String.fromCharCode(0x200d), VS16 = String.fromCharCode(0xfe0f);
// 本文の #タグ(Obsidian と同じく、文字・数字・_・-・/・絵文字。数字だけのものはタグにしない)
const TAG_RE = new RegExp('(^|[\\s(\\[{,;' + String.fromCharCode(0x3001, 0x3002, 0xff08, 0xff0c) + '])#([\\p{L}\\p{N}\\p{M}_/\\-\\p{Extended_Pictographic}\\p{Emoji_Modifier}' + ZWJ + VS16 + ']+)', 'gu');

// Obsidian のコールアウトの種類(別名も) → EverPad の注意書き。知らない種類は Obsidian と同じく note にする
const CALLOUT = {
  note: 'NOTE', info: 'NOTE', todo: 'NOTE', abstract: 'NOTE', summary: 'NOTE', tldr: 'NOTE', example: 'NOTE', quote: 'NOTE', cite: 'NOTE',
  tip: 'TIP', hint: 'TIP', success: 'TIP', check: 'TIP', done: 'TIP', question: 'TIP', help: 'TIP', faq: 'TIP',
  important: 'IMPORTANT',
  warning: 'WARNING', attention: 'WARNING',
  caution: 'CAUTION', failure: 'CAUTION', fail: 'CAUTION', missing: 'CAUTION', danger: 'CAUTION', error: 'CAUTION', bug: 'CAUTION'
};
const GITHUB_ALERTS = ['note', 'tip', 'important', 'warning', 'caution'];

function inside(child, parent) {
  const rel = path.relative(parent, child);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/* mdFile を含む保管庫のフォルダ(.obsidian のフォルダがある、いちばん近い上のフォルダ。実際のパス)。無ければ null */
function findVault(mdFile) {
  let d;
  try { d = fs.realpathSync(path.dirname(mdFile)); } catch (e) { return null; }
  for (;;) {
    try { if (fs.statSync(path.join(d, '.obsidian')).isDirectory()) return d; } catch (e) { /* 無い */ }
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

/* 保管庫の中のファイルの一覧(小文字の名前 → パスの並び)。同じ保管庫から何件も取り込むときは cache で使い回す */
function vaultIndex(vault, cache) {
  if (cache && cache.has(vault)) return cache.get(vault);
  const byName = new Map();
  const stack = [vault];
  let n = 0;
  while (stack.length && n < MAX_SCAN) {
    const dir = stack.pop();
    let list;
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
    for (const d of list) {
      if (d.name.startsWith('.')) continue;
      const p = path.join(dir, d.name);
      if (d.isDirectory()) stack.push(p);
      else if (d.isFile()) {
        const k = d.name.toLowerCase();
        if (!byName.has(k)) byName.set(k, []);
        byName.get(k).push(p);
        if (++n >= MAX_SCAN) break;
      }
    }
  }
  const idx = { byName: byName };
  if (cache) cache.set(vault, idx);
  return idx;
}

/* 参照(パスかファイル名)を、保管庫の中のファイルの実際のパスにする。見つからなければ null */
function resolveFile(ref, noteDir, vault, getIdx) {
  let r = String(ref || '').trim().replace(/\\/g, '/');
  if (!r || /^[a-z][a-z0-9+.-]*:/i.test(r) || r.startsWith('//')) return null;
  r = r.replace(/^\/+/, '');   // 「/フォルダ/a.png」は保管庫からのパス
  if (!r) return null;
  const real = p => {
    try { const x = fs.realpathSync(p); return inside(x, vault) && fs.statSync(x).isFile() ? x : null; } catch (e) { return null; }
  };
  const hit = real(path.resolve(noteDir, r)) || real(path.resolve(vault, r));
  if (hit) return hit;
  const want = r.toLowerCase().replace(/^(\.\.?\/)+/, '');
  const list = (getIdx().byName.get(want.split('/').pop()) || []).filter(p => {
    if (!want.includes('/')) return true;
    const rel = path.relative(vault, p).replace(/\\/g, '/').toLowerCase();
    return rel === want || rel.endsWith('/' + want);
  });
  if (!list.length) return null;
  const pick = list.find(p => path.dirname(p) === noteDir) || list.slice().sort((a, b) => a.length - b.length || (a < b ? -1 : 1))[0];
  return real(pick);
}

/* 行をコードブロック・数式のかたまり・フロントマターとそれ以外に分けて、それ以外の行だけ fn(line, i) で書き換える */
function mapLines(text, fn) {
  const lines = text.split('\n');
  const fmn = C.frontMatterLines(lines);
  let fence = null, math = false;
  for (let i = fmn; i < lines.length; i++) {
    const ln = lines[i];
    if (fence) { if (C.fenceCloses(ln, fence)) fence = null; continue; }
    if (math) { if (/\$\$\s*$/.test(ln)) math = false; continue; }
    const f = C.FENCE_OPEN.test(ln) && ln.match(C.FENCE_OPEN_RE);
    if (f) { fence = f[1]; continue; }
    const t = ln.trim();
    if (t.startsWith('$$') && !/\$\$\s*$/.test(t.slice(2))) { math = true; continue; }
    lines[i] = fn(ln, i, lines);
  }
  return lines.join('\n');
}

/* 1行を、コード表記(`…`)・数式($…$、$$…$$)と、それ以外に分ける。[{ t, raw }](raw はそのまま残す所) */
function splitInline(line) {
  const out = [];
  let buf = '', i = 0;
  const push = (t, raw) => { if (buf) { out.push({ t: buf, raw: false }); buf = ''; } if (t) out.push({ t: t, raw: raw }); };
  while (i < line.length) {
    const c = line[i];
    if (c === '\\' && i + 1 < line.length) { buf += line.slice(i, i + 2); i += 2; continue; }
    if (c === '`') {
      let n = 0;
      while (line[i + n] === '`') n++;
      const run = '`'.repeat(n);
      let j = i + n, close = -1;
      while ((j = line.indexOf(run, j)) >= 0) {
        let m = 0;
        while (line[j + m] === '`') m++;
        if (m === n) { close = j; break; }
        j += m;
      }
      if (close < 0) { buf += run; i += n; continue; }
      push(line.slice(i, close + n), true);
      i = close + n;
      continue;
    }
    if (c === '$') {
      const d = line[i + 1] === '$' ? '$$' : '$';
      const close = line.indexOf(d, i + d.length);
      if (close > i + d.length && (d === '$$' || (!/\s/.test(line[i + 1]) && !/\s/.test(line[close - 1]) && line[close - 1] !== '\\'))) {
        push(line.slice(i, close + d.length), true);
        i = close + d.length;
        continue;
      }
    }
    buf += c;
    i++;
  }
  push('', false);
  return out;
}

const escAttr = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const label = s => String(s).replace(/[[\]]/g, '').trim();   // リンクの文字には [ ] を入れない
// 大きさ(300 か 300x200)
const sizeOf = s => { const m = /^\s*(\d{1,4})(?:x(\d{1,4}))?\s*$/.exec(String(s || '')); return m ? { w: m[1], h: m[2] || '' } : null; };
// ファイルらしい参照(拡張子があって .md でない)
const looksFile = t => /\.[A-Za-z0-9]{1,8}$/.test(t) && !/\.md$/i.test(t);
// [[対象#見出し|別名]] を分ける(表の中の \| も区切り)
function wikiParts(inner) {
  const m = /^(.*?)(?:\\?\|(.*))?$/.exec(inner);
  let target = m[1].trim(), sub = '';
  const alias = m[2] != null ? m[2].trim() : '';
  const h = target.indexOf('#');
  if (h >= 0) { sub = target.slice(h + 1).trim(); target = target.slice(0, h).trim(); }
  return { target: target, sub: sub, alias: alias };
}
// メモへのリンクの文字: 別名、無ければ「メモ名 > 見出し」(ブロックの目印 ^… は出さない)
function linkDisplay(w) {
  if (w.alias) return w.alias;
  const name = w.target.replace(/\.md$/i, '').split('/').pop();
  const sub = w.sub && !w.sub.startsWith('^') ? w.sub.split('#').map(s => s.trim()).filter(Boolean).join(' > ') : '';
  return name ? name + (sub ? ' > ' + sub : '') : sub;
}

/* 本文の #タグ を、フロントマターの tags に足す(もうあるタグは足さない。書き方は、いまの tags に合わせる) */
function addTags(text, names) {
  const fm = C.frontMatter(text);
  const have = new Set((fm ? fm.tags : []).map(t => C.tagKey(t.name)));
  const add = [];
  for (const n of names) { const k = C.tagKey(n); if (k && !have.has(k)) { have.add(k); add.push(n); } }
  if (!add.length) return text;
  // YAML で特別な意味のある文字を含む名前(フォルダの名前など)は、引用符で囲む(EverPad は引用符を外して読む)
  const q = n => (/[:#,[\]{}&*!|>'"%@`]/.test(n) || /^[\s?-]|\s$/.test(n) ? '"' + n.replace(/"/g, '') + '"' : n);
  const list = ind => add.map(n => '\n' + ind + '- ' + q(n)).join('');
  if (!fm) return '---\ntags:' + list('  ') + '\n---\n' + (text && !/^\s*\n/.test(text) ? '\n' : '') + text;
  const e = fm.entries.find(x => x.tags);
  if (!e) return text.slice(0, fm.close) + 'tags:' + list('  ') + '\n' + text.slice(fm.close);
  const at = fm.tagsAt;
  if (e.value[0] === '[') return text.slice(0, at) + (/\[\s*$/.test(text.slice(0, at)) ? '' : ', ') + add.map(q).join(', ') + text.slice(at);
  if (e.value) return text.slice(0, at) + ', ' + add.map(q).join(', ') + text.slice(at);
  const im = e.more.map(l => /^([ \t]*)-/.exec(l)).find(Boolean);
  return text.slice(0, at) + list(im ? im[1] : '  ') + text.slice(at);
}

/* 印にしたコメント(OPEN … CLOSE)を <!-- … --> にする。1行に収まるものはその場で、行をまたぐものは <!-- を行の始めに置く
   (EverPad では、行の途中から始まって次の行に続くコメントは隠れないため)。閉じた行の後ろの文は、次の行にする */
function fixComments(text) {
  if (!text.includes(OPEN)) return text;
  const out = [];
  let open = false;   // 前の行から続くコメントの中
  for (const line of text.split('\n')) {
    if (!line.includes(OPEN) && !line.includes(CLOSE)) { out.push(line); continue; }
    const toks = line.split(new RegExp('(' + OPEN + '|' + CLOSE + ')'));
    let buf = '', inl = false, after = false;
    for (let k = 0; k < toks.length; k++) {
      const t = toks[k];
      if (t === OPEN) {
        if (toks.indexOf(CLOSE, k + 1) > 0) { buf += '<!--'; inl = true; }
        else { if (buf.trim()) out.push(buf.replace(/[ \t]+$/, '')); buf = '<!--'; open = true; }
      } else if (t === CLOSE) {
        if (inl) { buf += '-->'; inl = false; }
        else { out.push(buf + '-->'); buf = ''; open = false; after = true; }
      } else {
        buf += open || inl ? t.split('-->').join('- ->') : after && !buf ? t.replace(/^[ \t]+/, '') : t;
      }
    }
    if (buf || open) out.push(buf);
  }
  return out.join('\n');
}

/* text(mdFile の中身)を書き換える。opts: { tags: 本文の #タグ をフロントマターにも足す, cache: 保管庫の一覧を使い回す Map }。
   返すのは { text, files: [{ path, name, id }], links: [{ target, display }], missing: [見つからない・取り込めないファイルの参照] }。
   text の中のメモへのリンクは LINK 番号 LINK の印になっている(links の番号。画面の側で obsNoteLinks がリンクか文字にする) */
function convert(text, mdFile, vault, opts) {
  opts = opts || {};
  const src = String(text);
  let noteDir;
  try { noteDir = fs.realpathSync(path.dirname(mdFile)); } catch (e) { noteDir = vault; }
  let idx = null;
  const getIdx = () => idx || (idx = vaultIndex(vault, opts.cache));
  const files = [], byPath = new Map(), links = [], notes = [], tags = [], missing = [];
  let total = 0;
  // 添付にするファイル(実際のパス) → 添付の名前(取り込めなければ null)
  const take = p => {
    if (byPath.has(p)) return byPath.get(p);
    let id = null;
    try {
      const st = fs.statSync(p);
      if (st.isFile() && st.size <= MAX_ATTACH && files.length < MAX_FILES && total + st.size <= MAX_TOTAL) {
        const name = path.basename(p);
        id = attachmentId(name, fs.readFileSync(p));
        files.push({ path: p, name: name, id: id });
        total += st.size;
      }
    } catch (e) { id = null; }
    byPath.set(p, id);
    return id;
  };
  const find = ref => { const p = resolveFile(ref, noteDir, vault, getIdx); const id = p ? take(p) : null; return id ? { p: p, id: id } : null; };
  const image = (id, alt, size) => size
    ? '<img src="attach:' + id + '" alt="' + escAttr(alt) + '" width="' + size.w + '"' + (size.h ? ' height="' + size.h + '"' : '') + '>'
    : '![' + label(alt) + '](attach:' + id + ')';
  const fileLink = (id, text) => '[' + (label(text) || 'file') + '](attach:' + id + ')';
  const fileEmbed = (id, p, text) => (/\.pdf$/i.test(p) ? '!' : '') + fileLink(id, text);   // PDF は、EverPad でもその場に表示する
  const noteLink = w => { links.push({ target: w.target, display: linkDisplay(w) }); return LINK + (links.length - 1) + LINK; };
  // 参照を、パスの部分と #… に分けて、%xx を戻す
  const refParts = ref => {
    let r = String(ref).trim().replace(/^<|>$/g, ''), sub = '';
    if (/^[a-z][a-z0-9+.-]*:/i.test(r) || r.startsWith('//') || r.startsWith('#') || !r) return null;
    const h = r.indexOf('#');
    if (h >= 0) { sub = r.slice(h + 1); r = r.slice(0, h); }
    r = r.split('?')[0];
    try { r = decodeURIComponent(r); sub = decodeURIComponent(sub); } catch (e) { /* そのまま */ }
    return { r: r, sub: sub };
  };

  // ![[…]](埋め込み): 画像は画像、ほかのファイルはリンク、メモはメモへのリンク
  const embed = inner => {
    const w = wikiParts(inner);
    if (w.target && looksFile(w.target)) {
      const name = w.target.split('/').pop(), hit = find(w.target);
      if (hit && IMG.test(hit.p)) { const size = sizeOf(w.alias); return image(hit.id, size || !w.alias ? name : w.alias, size); }
      if (hit) return fileEmbed(hit.id, hit.p, w.alias && !sizeOf(w.alias) ? w.alias : name);
      missing.push(w.target);
      return w.alias && !sizeOf(w.alias) ? w.alias : name;
    }
    return noteLink(w);
  };
  // [[…]]: ファイルならファイルへのリンク、メモならメモへのリンク
  const wiki = inner => {
    const w = wikiParts(inner);
    if (w.target && looksFile(w.target)) {
      const text = w.alias || w.target.split('/').pop(), hit = find(w.target);
      if (!hit) missing.push(w.target);
      return hit ? fileLink(hit.id, text) : text;
    }
    return noteLink(w);
  };
  // コード表記・数式・コメントの外の文
  const conv = (s, last) => {
    s = s
      .replace(/!\[\[([^\]\n]+?)\]\]/g, (m, inner) => embed(inner))
      .replace(/\[\[([^\]\n]+?)\]\]/g, (m, inner) => wiki(inner))
      // ![説明](パス "題")。説明が「説明|300」「300」なら大きさ
      .replace(/!\[([^\]\n]*)\]\(\s*(<[^>\n]*>|[^\s)]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g, (m, alt, ref) => {
        const q = refParts(ref);
        const hit = q && find(q.r);
        if (!hit) { if (q && q.r) missing.push(q.r); return m; }
        const name = path.basename(hit.p);
        let a = alt, size = null;
        const bar = alt.lastIndexOf('|');
        if (bar >= 0 && sizeOf(alt.slice(bar + 1))) { size = sizeOf(alt.slice(bar + 1)); a = alt.slice(0, bar); }
        else if (sizeOf(alt)) { size = sizeOf(alt); a = ''; }
        return IMG.test(hit.p) ? image(hit.id, a.trim() || name, size) : fileEmbed(hit.id, hit.p, a.trim() || name);
      })
      // [説明](パス): .md ならメモへのリンク、ほかのファイルなら添付へのリンク
      .replace(/(?<![!\]\\])\[([^\]\n]*)\]\(\s*(<[^>\n]*>|[^\s)]+)\s*\)/g, (m, text, ref) => {
        const q = refParts(ref);
        if (!q) return m;
        if (/\.md$/i.test(q.r)) return noteLink({ target: q.r.replace(/\.md$/i, ''), sub: q.sub, alias: text.trim() });
        if (!looksFile(q.r)) return m;
        const hit = find(q.r);
        if (!hit) missing.push(q.r);
        return hit ? fileLink(hit.id, text.trim() || path.basename(hit.p)) : m;
      })
      // <img src="パス" …>
      .replace(/(<img\b[^>]*?\bsrc\s*=\s*)("([^"]*)"|'([^']*)'|([^\s"'>]+))/gi, (m, head, all, a, b, c) => {
        const q = refParts(a != null ? a : b != null ? b : c);
        const hit = q && IMG.test(q.r) && find(q.r);
        return hit ? head + '"attach:' + hit.id + '"' : m;
      })
      // ==強調==
      .replace(/(?<![=\\])==(?=[^\s=])([^\n]*?[^\s=\\])==(?!=)/g, '<mark>$1</mark>');
    // ^[文中の脚注](中の [ ] は数える)
    let out = '', i = 0;
    for (;;) {
      const a = s.indexOf('^[', i);
      if (a < 0) break;
      let depth = 0, end = -1;
      for (let j = a + 1; j < s.length; j++) {
        if (s[j] === '\\') { j++; continue; }
        if (s[j] === '[') depth++;
        else if (s[j] === ']' && --depth === 0) { end = j; break; }
      }
      if (end < 0) break;
      const body = s.slice(a + 2, end).trim();
      if (body) { notes.push(body); out += s.slice(i, a) + FN + (notes.length - 1) + FN; }
      else out += s.slice(i, end + 1);
      i = end + 1;
    }
    s = out + s.slice(i);
    // 行末のブロックの目印(^abc123)
    if (last) s = s.replace(/(^|[ \t])\^[A-Za-z0-9-]+[ \t]*$/, '');
    // 本文の #タグ(設定がオンのとき)
    if (opts.tags) for (const m of s.matchAll(TAG_RE)) { const t = m[2].replace(/\/+$/, ''); if (/[^\d/]/.test(t) && t.length <= 100) tags.push(t); }
    return s;
  };

  // 1. コールアウト(引用の1行目の [!種類])
  let t = mapLines(src, (ln, i, lines) => {
    const m = /^((?:[ \t]*>)+)[ \t]*\[!([A-Za-z][\w-]*)\]([+-]?)[ \t]*(.*?)[ \t]*$/.exec(ln);
    if (!m) return ln;
    const depth = (m[1].match(/>/g) || []).length;
    const prev = i > 0 ? /^((?:[ \t]*>)*)/.exec(lines[i - 1])[1] : '';
    if ((prev.match(/>/g) || []).length >= depth) return ln;   // 引用の途中の行
    const type = m[2].toLowerCase();
    if (GITHUB_ALERTS.includes(type) && !m[3] && !m[4]) return ln;   // EverPad でもそのまま注意書きになる
    const q = m[1].replace(/[ \t]+$/, '') + ' ';
    return q + '[!' + (CALLOUT[type] || 'NOTE') + ']' + (m[4] ? '\n' + q + '**' + m[4] + '**' : '');
  });
  // 2. リンク・埋め込み・強調・脚注・ブロックの目印・コメント
  let inCom = false;
  t = mapLines(t, ln => {
    const segs = splitInline(ln);
    return segs.map((g, k) => {
      if (g.raw) return g.t;
      const parts = g.t.split('%%');
      return parts.map((p, j) => {
        let pre = '';
        if (j > 0) { pre = inCom ? CLOSE : OPEN; inCom = !inCom; }
        return pre + (inCom ? p : conv(p, k === segs.length - 1 && j === parts.length - 1));
      }).join('');
    }).join('');
  });
  // 閉じていないコメントは、%% のまま残す(書いた文を隠してしまわないため)
  if (inCom) { const k = t.lastIndexOf(OPEN); t = t.slice(0, k) + '%%' + t.slice(k + 1); }
  t = fixComments(t);
  // 3. 文中の脚注を、最後にまとめる(番号は、もとからある脚注の番号と重ならないように)
  if (notes.length) {
    const used = new Set([...t.matchAll(/\[\^([^\]\s]+)\]/g)].map(m => m[1]));
    const names = [];
    for (let n = 1; names.length < notes.length; n++) if (!used.has(String(n))) names.push(String(n));
    t = t.replace(new RegExp(FN + '(\\d+)' + FN, 'g'), (m, k) => '[^' + names[+k] + ']');
    t = t.replace(/\s*$/, '') + '\n\n' + notes.map((b, k) => '[^' + names[k] + ']: ' + b).join('\n') + '\n';
  }
  // 4. タイトル: 本文が見出しで始まらず、フロントマターに title も無ければ「# ファイル名」
  const fm = C.frontMatter(t);
  const hasTitle = fm && fm.entries.some(e => e.key.toLowerCase() === 'title' && String(e.value || '').trim());
  const at = fm ? fm.next : 0;
  const first = t.slice(at).split('\n').find(l => l.trim());
  const name = path.basename(mdFile).replace(/\.(md|markdown)$/i, '');
  if (!hasTitle && name && !(first && /^ {0,3}#{1,6}(\s|$)/.test(first))) {
    const body = t.slice(at).replace(/^\s*\n/, '');
    t = t.slice(0, at) + (fm ? '\n' : '') + '# ' + name + '\n' + (body ? '\n' + body : '');
  }
  // 5. 本文の #タグ をフロントマターにも
  if (opts.tags && tags.length) t = addTags(t, tags);
  return { text: t, files: files, links: links, missing: missing };
}

/* メモへのリンクの行き先(links の target)を、保管庫の中の .md の実際のパスにする。無ければ null */
function resolveNote(target, mdFile, vault, cache) {
  if (!target) return null;
  let noteDir;
  try { noteDir = fs.realpathSync(path.dirname(mdFile)); } catch (e) { return null; }
  let idx = null;
  const getIdx = () => idx || (idx = vaultIndex(vault, cache));
  return resolveFile(/\.md$/i.test(target) ? target : target + '.md', noteDir, vault, getIdx);
}

module.exports = { findVault, convert, resolveNote, addTags, CALLOUT };
