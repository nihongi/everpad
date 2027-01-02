'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const O = require('../obsimport');
const C = require('../renderer/core');

const LINK = String.fromCharCode(3);
const src = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const PNG = fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.png'));

/* 試験用の保管庫(一時フォルダの中)。files: { 相対パス: 中身 } */
function vault(files, opts) {
  const v = fs.mkdtempSync(path.join(os.tmpdir(), 'everpad-obs-'));
  if (!opts || opts.obsidian !== false) fs.mkdirSync(path.join(v, '.obsidian'));
  for (const [rel, body] of Object.entries(files || {})) {
    const p = path.join(v, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  return fs.realpathSync(v);
}
const clean = v => fs.rmSync(v, { recursive: true, force: true });
const conv = (v, rel, text, opts) => {
  const file = path.join(v, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return O.convert(text, file, O.findVault(file), opts);
};
// 本文から、付け足した「# 名前」を除いた所
const body = t => t.replace(/^# [^\n]*\n\n?/, '');

test('Obsidian の取り込み: 保管庫は、上のフォルダのどこかに .obsidian があるときだけ', () => {
  const v = vault({ 'a/b/n.md': 'x' });
  try {
    assert.strictEqual(O.findVault(path.join(v, 'a', 'b', 'n.md')), v);
    assert.strictEqual(O.findVault(path.join(v, 'n.md')), v);
  } finally { clean(v); }
  const w = vault({ 'n.md': 'x' }, { obsidian: false });
  try { assert.strictEqual(O.findVault(path.join(w, 'n.md')), null); } finally { clean(w); }
  // main.js は保管庫の中のファイルだけを obsimport で直し、ほかはこれまでどおり mdimages
  const m = src('main.js');
  assert.match(m, /const vault = obsImport\.findVault\(file\);\n\s*const li = vault\n\s*\? obsImport\.convert\(/);
  assert.match(m, /: mdImages\.localImages\(r\.text, file\);/);
});

test('Obsidian の取り込み: ![[…]] の画像・ファイルを、保管庫の中から探して添付にする', () => {
  const v = vault({ 'Pasted image 1.png': PNG, 'assets/chart.png': Buffer.concat([PNG, Buffer.from([1])]), 'assets/資料.pdf': 'pdf', '.trash/gone.png': PNG });
  try {
    const r = conv(v, 'notes/n.md', '# n\n\n![[Pasted image 1.png]] ![[chart.png|300]] ![[assets/chart.png|200x100]] ![[資料.pdf#page=3]] [[資料.pdf|資料]] ![[gone.png]]');
    const ids = Object.fromEntries(r.files.map(f => [path.relative(v, f.path).replace(/\\/g, '/'), f.id]));
    assert.deepStrictEqual(Object.keys(ids).sort(), ['Pasted image 1.png', 'assets/chart.png', 'assets/資料.pdf']);
    const b = body(r.text);
    assert.ok(b.includes('![Pasted image 1.png](attach:' + ids['Pasted image 1.png'] + ')'), b);
    assert.ok(b.includes('<img src="attach:' + ids['assets/chart.png'] + '" alt="chart.png" width="300">'), b);
    assert.ok(b.includes('width="200" height="100">'), b);
    assert.ok(b.includes(' ![資料.pdf](attach:' + ids['assets/資料.pdf'] + ') [資料](attach:'), b);   // 埋め込んだ PDF は、その場に表示する
    // . で始まるフォルダ(.trash)は探さない。見つからないファイルは名前の文字にする
    assert.ok(/ gone\.png$/.test(b), b);
    // EverPad の表示で、添付の画像になる
    assert.match(C.md(b), /<img class="att-img" data-att="[^"]+" alt="chart\.png" width="300"/);
  } finally { clean(v); }
});

test('Obsidian の取り込み: ふつうの書き方の画像・リンクも、保管庫の中なら ../ でも添付にする(保管庫の外は取り込まない)', () => {
  const v = vault({ 'assets/c.png': PNG, 'assets/d.pdf': 'x', 'Pasted image.png': PNG });
  fs.writeFileSync(path.join(path.dirname(v), 'everpad-obs-outside.png'), PNG);
  try {
    const r = conv(v, 'notes/n.md', '# n\n\n![説明|120](../assets/c.png) ![](Pasted%20image.png) ![外](../../everpad-obs-outside.png) <img src="../assets/c.png" width="50"> [資料](../assets/d.pdf) [web](https://example.com/a.png)');
    const b = body(r.text);
    assert.match(b, /^<img src="attach:[0-9a-f]{16}\.png" alt="説明" width="120"> !\[Pasted image\.png\]\(attach:[0-9a-f]{16}\.png\) !\[外\]\(\.\.\/\.\.\/everpad-obs-outside\.png\) <img src="attach:[0-9a-f]{16}\.png" width="50"> \[資料\]\(attach:[0-9a-f]{16}\.pdf\) \[web\]\(https:\/\/example\.com\/a\.png\)$/, b);
    assert.strictEqual(r.files.length, 3);
  } finally { clean(v); fs.rmSync(path.join(path.dirname(v), 'everpad-obs-outside.png'), { force: true }); }
});

test('Obsidian の取り込み: メモへのリンクは印にして、行き先を探す(画面が、作ったメモへのリンクか文字にする)', () => {
  const v = vault({ 'notes/Other.md': '# Other', 'deep/Other2.md': '# 2' });
  try {
    const file = path.join(v, 'notes', 'n.md');
    const r = conv(v, 'notes/n.md', '# n\n\n[[Other]] [[Other#Head|別名]] ![[Other2]] [[Missing]] [[#Local]] [md](Other.md) [[Other#^abc]] | [[Other\\|表]] |');
    // 印の番号は、本文の中の順に並べ直して比べる
    const order = [...r.text.matchAll(new RegExp(LINK + '(\\d+)' + LINK, 'g'))].map(m => r.links[+m[1]]);
    assert.deepStrictEqual(order.map(l => l.display), ['Other', '別名', 'Other2', 'Missing', 'Local', 'md', 'Other', '表']);
    assert.deepStrictEqual(order.map(l => { const p = O.resolveNote(l.target, file, v); return p && path.relative(v, p).replace(/\\/g, '/'); }),
      ['notes/Other.md', 'notes/Other.md', 'deep/Other2.md', null, null, 'notes/Other.md', 'notes/Other.md', 'notes/Other.md']);
    // 画面の側: 行き先のメモがあればリンク、無ければ文字。印は必ず消す
    const links = r.links.map(l => ({ display: l.display, to: l.target === 'Missing' || !l.target ? -1 : 0 }));
    const out = C.obsNoteLinks(r.text, links, k => (k === 0 ? 'abcdef01' : null));
    assert.strictEqual(body(out), '[Other](note:abcdef01) [別名](note:abcdef01) [Other2](note:abcdef01) Missing Local [md](note:abcdef01) [Other](note:abcdef01) | [表](note:abcdef01) |');
    assert.ok(!C.obsNoteLinks('a' + LINK + '9' + LINK + 'b' + LINK, [], () => null).includes(LINK));
    assert.strictEqual(C.obsNoteLinks('x' + LINK + '0' + LINK, [{ display: 'a[b]', to: 0 }], () => 'abcdef01'), 'x[ab](note:abcdef01)');
  } finally { clean(v); }
});

test('Obsidian の取り込み: コールアウトを EverPad の5種類の注意書きにする(題は太字の1行、たたむ印は外す)', () => {
  const v = vault({});
  try {
    const r = conv(v, 'n.md', '# n\n\n> [!tip]- 題\n> 本文\n\n> [!note]\n> そのまま\n\n> [!info]\n> > [!bug] 中\n\n> [!faq]\n> q\n\n> [!danger] d\n\n> [!custom]\n> c\n\n> 引用\n> [!note] 途中の行');
    assert.strictEqual(body(r.text), '> [!TIP]\n> **題**\n> 本文\n\n> [!note]\n> そのまま\n\n> [!NOTE]\n> > [!CAUTION]\n> > **中**\n\n> [!TIP]\n> q\n\n> [!CAUTION]\n> **d**\n\n> [!NOTE]\n> c\n\n> 引用\n> [!note] 途中の行');
    assert.match(C.md(body(r.text)), /^<blockquote class="alert alert-tip" data-alert="tip">/);
    assert.deepStrictEqual(['abstract', 'tldr', 'todo', 'example', 'cite'].map(k => O.CALLOUT[k]), ['NOTE', 'NOTE', 'NOTE', 'NOTE', 'NOTE']);
    assert.deepStrictEqual(['hint', 'success', 'done', 'help'].map(k => O.CALLOUT[k]), ['TIP', 'TIP', 'TIP', 'TIP']);
    assert.deepStrictEqual(['important', 'warning', 'attention', 'caution', 'fail', 'missing', 'error'].map(k => O.CALLOUT[k]), ['IMPORTANT', 'WARNING', 'WARNING', 'CAUTION', 'CAUTION', 'CAUTION', 'CAUTION']);
  } finally { clean(v); }
});

test('Obsidian の取り込み: ==強調==・%%コメント%%・^[文中の脚注]・ブロックの目印(コードと数式の中は変えない)', () => {
  const v = vault({});
  try {
    const t = '# n\n\n==強調== `==code==` a == b $a==b$ %%隠す%% 見える\n文^[中に [括弧]] と^[二つ目]。[^1]\n\n[^1]: もとの脚注\n\n段落 ^abc-123\n\n| a |\n|---|\n| b |\n^tbl\n\n前 %%始め\n途中\n終わり%% 後\n\n```\n==no== %%no%% ^[no]\n```\n\n$$\na %% b\n$$\n閉じない %% コメント';
    const b = body(conv(v, 'n.md', t).text);
    assert.strictEqual(b, '<mark>強調</mark> `==code==` a == b $a==b$ <!--隠す--> 見える\n文[^2] と[^3]。[^1]\n\n[^1]: もとの脚注\n\n段落\n\n| a |\n|---|\n| b |\n\n\n前\n<!--始め\n途中\n終わり-->\n後\n\n```\n==no== %%no%% ^[no]\n```\n\n$$\na %% b\n$$\n閉じない %% コメント\n\n[^2]: 中に [括弧]\n[^3]: 二つ目\n');
    const h = C.md(b);
    assert.ok(!/隠す|始め|途中/.test(h), h);
    assert.match(h, /<mark>強調<\/mark>/);
    assert.match(h, /<p>後<\/p>/);
    assert.ok(!h.includes('^abc'), h);
  } finally { clean(v); }
});

test('Obsidian の取り込み: 本文が見出しで始まらなければ「# ファイル名」を入れる(見出し・title があれば入れない)', () => {
  const v = vault({});
  try {
    assert.strictEqual(conv(v, 'My Note.md', 'ただの段落\n二行目').text, '# My Note\n\nただの段落\n二行目');
    assert.strictEqual(conv(v, 'A.md', '---\naliases: [x]\n---\n本文').text, '---\naliases: [x]\n---\n\n# A\n\n本文');
    assert.strictEqual(conv(v, 'B.md', '\n## 見出し\n本文').text, '\n## 見出し\n本文');
    assert.strictEqual(conv(v, 'C.md', '---\ntitle: 題\n---\n本文').text, '---\ntitle: 題\n---\n本文');
    assert.strictEqual(conv(v, 'D.md', '').text, '# D\n');
    assert.strictEqual(C.titleOf(conv(v, 'E.md', '---\ntags: [a]\n---\n段落').text), 'E');
  } finally { clean(v); }
});

test('Obsidian の取り込み: 設定がオンなら、本文の #タグ をフロントマターの tags にも足す(書き方は、いまの tags に合わせる)', () => {
  const v = vault({});
  try {
    const t = '# n\n\n#仕事 本文 #a/b #1984 #y1984 [x](u#frag) `#code` #😀 #既存';
    assert.strictEqual(conv(v, 'n.md', t).text, t);   // 既定はオフ
    assert.strictEqual(conv(v, 'n.md', t, { tags: true }).text, '---\ntags:\n  - 仕事\n  - a/b\n  - y1984\n  - 😀\n  - 既存\n---\n\n' + t);
    assert.strictEqual(O.addTags('---\ntags: [既存]\n---\n本文', ['既存', '新']), '---\ntags: [既存, 新]\n---\n本文');
    assert.strictEqual(O.addTags('---\ntags: []\n---\n本文', ['新']), '---\ntags: [新]\n---\n本文');
    assert.strictEqual(O.addTags('---\ntags: a, b\n---\n', ['c']), '---\ntags: a, b, c\n---\n');
    assert.strictEqual(O.addTags('---\ntags:\n    - a\nx: 1\n---\n', ['b']), '---\ntags:\n    - a\n    - b\nx: 1\n---\n');
    assert.strictEqual(O.addTags('---\nx: 1\n---\n本文', ['b']), '---\nx: 1\ntags:\n  - b\n---\n本文');
    assert.deepStrictEqual(C.frontMatter(O.addTags('---\ntags:\n  - A\n---\n', ['a', 'B'])).tags.map(x => x.name), ['A', 'B']);
  } finally { clean(v); }
});

test('Obsidian の取り込み: 画面と設定につながっている', () => {
  const app = src('renderer/app.js'), main = src('main.js');
  // 先にメモをすべて作ってから、メモへのリンクを直す
  assert.match(app, /const madeBy = new Map\(\);/);
  assert.match(app, /it\.obs \? obsNoteLinks\(it\.text \|\| '', it\.links, k => \(madeBy\.get\(k\) \|\| \{\}\)\.id \|\| null\) : it\.text/);
  // 行き先のパスは画面に渡さない(番号だけ)
  assert.match(main, /Object\.defineProperty\(item, 'linkPaths'/);
  assert.match(main, /l\.to = p && keyOf\.has\(p\) \? keyOf\.get\(p\) : -1;/);
  // 設定(既定はオフ)
  assert.match(main, /return \{ obsTags: c\.obsTags === true \};/);
  assert.match(main, /key === 'obsTags' && typeof value === 'boolean'/);
  assert.match(app, /check\(im, T\('setObsTags'\), T\('setObsTagsHint'\), P\.import && P\.import\.obsTags, v => setPref\('obsTags', v\)\);/);
  assert.ok(JSON.parse(src('package.json')).build.files.includes('obsimport.js'));
});
