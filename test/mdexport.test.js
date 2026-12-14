'use strict';
/* 「エクスポート」の「Markdown…」(mdexport.js): 添付を相対パスにし、GitHub などで見やすい書き方に変える。
   GitHub での見え方は、GitHub の Markdown の API で確かめた(2026-12)。ここでは、その形に変わることを確かめる */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const M = require('../mdexport');
const C = require('../renderer/core');
const I18N = require('../renderer/i18n');

const ID = '0123456789abcdef.png', ID2 = 'fedcba9876543210.pdf';
const url = id => ({ [ID]: 'images/a.png', [ID2]: 'images/b.pdf' }[id] || null);
const gh = (...lines) => M.convert(lines.join('\n'), { compat: true, url: url, name: () => '名前.png' }).split('\n');
const obs = (...lines) => M.convert(lines.join('\n'), { mode: 'obsidian', url: url, name: () => '名前.png' }).split('\n');
const raw = (...lines) => M.convert(lines.join('\n'), { compat: false, url: url }).split('\n');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');

test('添付: 画像・ファイル・<img> を相対パスにする。コードの中は変えない', () => {
  const src = ['![図](attach:' + ID + ') と [資料](attach:' + ID2 + ')', '', '<img src="attach:' + ID + '" alt="図" width="300">', '', '`![図](attach:' + ID + ')`', '',
    '> ```', '> ![図](attach:' + ID + ')', '> ```', '', '- [![図](attach:' + ID + ')](https://example.com)'];
  const want = ['![図](images/a.png) と [資料](images/b.pdf)', '', '<img src="images/a.png" alt="図" width="300">', '', src[4], '', src[6], src[7], src[8], '', '- [![図](images/a.png)](https://example.com)'];
  assert.deepStrictEqual(raw(...src), want);
  assert.deepStrictEqual(gh(...src), want);
});

test('添付: 書き出さないものは、書き方を変えるなら名前の文字だけ、変えないなら attach: のまま', () => {
  const x = '00112233445566aa.png', src = ['![図](attach:' + x + ')と[資料](attach:' + x + ')', '', '![](attach:' + x + ')', '', '<img src="attach:' + x + '">'];
  assert.deepStrictEqual(gh(...src), ['図と資料', '', '名前.png', '', '名前.png']);
  assert.deepStrictEqual(raw(...src), src);
});

test('書き方を変えないとき: 添付の参照のほかは、1文字も変わらない', () => {
  const t = read('README.md');
  assert.strictEqual(M.convert(t, { compat: false, url: url }), t);
});

test('段落の改行は空白2つ。GitHub で見出しやリストに読まれる行は文字のまま', () => {
  assert.deepStrictEqual(gh('一行目', '  二行目', '', '      字下げ'), ['一行目  ', '二行目', '', '字下げ']);
  assert.deepStrictEqual(gh('署名', '--'), ['署名  ', '\\--']);
  assert.deepStrictEqual(gh('本文', '---', '次'), ['本文', '', '---', '次']);       // 本文の下の --- は、GitHub では見出しになる
  assert.deepStrictEqual(gh('---', '本文'), ['***', '本文']);                        // ファイルの最初の --- は、フロントマターになる
  assert.deepStrictEqual(gh('---', 'title: 題', '---', 'あ', 'い'), ['---', 'title: 題', '---', 'あ  ', 'い']);
});

test('表・引用・リストのすぐ下の文は、空の行で分ける', () => {
  assert.deepStrictEqual(gh('| a | b |', '|---|---|', '| 1 | 2 |', '次'), ['| a | b |', '|---|---|', '| 1 | 2 |', '', '次']);
  assert.deepStrictEqual(gh('> a', '> b', '次'), ['> a  ', '> b', '', '次']);
  assert.deepStrictEqual(gh('- a', '次'), ['- a', '', '次']);
  assert.deepStrictEqual(gh('文', '4. 四'), ['文', '', '4. 四']);                    // 1 以外からの番号は、段落のすぐ下ではリストにならない
  assert.deepStrictEqual(gh('> [!NOTE]', '> a', '> b'), ['> [!NOTE]', '> a  ', '> b']);
});

test('リスト: 入れ子と続きの字下げを、GitHub で同じに読まれる深さにする', () => {
  assert.deepStrictEqual(gh('1. 一', '  - 子', '    - 孫', '2. 二', '   続き', '', '   段落', '   ```js', '   x', '   ```'),
    ['1. 一', '   - 子', '     - 孫', '2. 二  ', '   続き', '', '   段落', '   ```js', '   x', '   ```']);
  assert.deepStrictEqual(gh('- [x] した', '- [ ] する'), ['- [x] した', '- [ ] する']);
});

test('表: 結合・複数の見出し・セルだけの配置は HTML に、題名は太字の行に。ふつうの表はそのまま', () => {
  assert.deepStrictEqual(gh('[売上][uriage]', '| 品 |  期間  ||', '| ^^ | 上 | 下 |', '|:--|--:|--:|', '| **り** | 1<2 | a<br>b |'), [
    '<a name="uriage"></a>**売上**', '', '<table>', '<tr>', '<th rowspan="2" align="left">品</th>', '<th colspan="2" align="center">期間</th>', '</tr>',
    '<tr>', '<th align="right">上</th>', '<th align="right">下</th>', '</tr>',
    '<tr>', '<td>', '', '**り**', '', '</td>', '<td align="right">', '', '1<2', '', '</td>', '<td align="right">a<br>b</td>', '</tr>', '</table>']);
  assert.deepStrictEqual(gh('[題]', '| a | b |', '|---|---|', '| 1 | 2 |'), ['**題**', '', '| a | b |', '|---|---|', '| 1 | 2 |']);
  // HTML の表のセルの頭の - や 1. は、リストにならない。** は太字のまま
  const h = gh('| a || b |', '|---|---|---|', '| - `x` | 1. `y` | **z** |').join('\n');
  assert.match(h, /\n\\- `x`\n/);
  assert.match(h, /\n1\\\. `y`\n/);
  assert.match(h, /\n\*\*z\*\*\n/);
});

test('数式: \\( \\) と \\[ \\] を $ に。GitHub で壊れる式だけ、壊れない書き方に', () => {
  assert.deepStrictEqual(gh('式 \\(a+b\\) と $x_1 + x_2$ と $\\mathrm{CO_2}$'), ['式 $a+b$ と $x_1 + x_2$ と $\\mathrm{CO_2}$']);
  assert.deepStrictEqual(gh('集合 $\\{ x \\}$ と \\[a\\,b\\]'), ['集合 $`\\{ x \\}`$ と $`\\displaystyle a\\,b`$']);
  assert.deepStrictEqual(gh('\\[', 'x^2', '\\]'), ['$$', 'x^2', '$$']);
  assert.deepStrictEqual(gh('前', '$$', 'a \\\\ b', '$$', '後'), ['前', '', '```math', 'a \\\\ b', '```', '', '後']);
  assert.deepStrictEqual(gh('$$', 'a', '- b', '$$')[0], '```math');                   // - の行は、GitHub ではリストになる
  assert.ok(!M.texAtRisk('\\frac{a}{b} \\to \\alpha_1'));
  assert.ok(M.texAtRisk('\\bar{x}_1 + \\bar{y}_2'));                                  // _ が斜体に読まれる
  // 数式と同じ行の \$ は <span> で囲む。数式の無い行はそのまま
  assert.deepStrictEqual(gh('\\$5 と $x$', '', '\\$5'), ['<span>$</span>5 と $x$', '', '\\$5']);
  assert.deepStrictEqual(raw('\\(a\\,b\\) と $\\{x\\}$ と \\$5'), ['\\(a\\,b\\) と $\\{x\\}$ と \\$5']);
});

test('脚注の続きは字下げ4つ。他のメモへのリンクは名前だけ', () => {
  assert.deepStrictEqual(gh('a[^1]', '', '[^1]: 一', '二', '', '  三', '', '終わり'), ['a[^1]', '', '[^1]: 一  ', '    二', '', '    三', '', '終わり']);
  assert.deepStrictEqual(gh('[別のメモ](note:20261120-090000-a1)を見る'), ['別のメモを見る']);
});

test('変換したものを EverPad で読み直しても、同じ見た目になる(README とヘルプの例)', () => {
  const H = require('../renderer/help-content');
  // 結合したセルなどの表は HTML に変わるので、その例は除く。数式の書き方の違いも除く
  const same = src => {
    const a = C.md(src), b = C.md(M.convert(src, { compat: true }));
    if (a === b) return;
    let i = 0;
    while (a[i] === b[i]) i++;
    assert.fail(a.slice(i - 60, i + 80) + '\n---\n' + b.slice(i - 60, i + 80));
  };
  for (const l of ['ja', 'en']) {
    // 絵文字の書き方(:smile:)は絵文字の文字に変わるので、その例も除く
    for (const s of H[l].sections) if (s.src && !/attach:|note:|\$|:[a-z0-9_+-]+:/.test(s.src) && !/\^\^|\|\||^\[.+\]$/m.test(s.src)) same(s.src);
  }
});

test('絵文字の書き方は、GitHub 向けでも Obsidian 向けでも絵文字の文字にする。書いたままでは変えない', () => {
  assert.deepStrictEqual(gh('晴れ :sunny: :+1: と :not_an_emoji: と `:smile:`'), ['晴れ ☀️ 👍 と :not_an_emoji: と `:smile:`']);
  assert.deepStrictEqual(obs(':tada:'), ['🎉']);
  assert.deepStrictEqual(raw(':tada:'), [':tada:']);
});

test('Obsidian 向け: 数式はいつも $ と $$。数式のある行の \\$ はそのまま(Obsidian 1.15.1 で確かめた)', () => {
  assert.deepStrictEqual(obs('集合 $\\{ x \\}$ と \\(a\\,b\\) と \\[y\\]、\\$5'), ['集合 $\\{ x \\}$ と $a\\,b$ と $\\displaystyle y$、\\$5']);
  assert.deepStrictEqual(obs('$$', 'a \\\\ b', '- c', '$$'), ['$$', 'a \\\\ b', '- c', '$$']);
  assert.deepStrictEqual(obs('\\[', 'x', '\\]'), ['$$', 'x', '$$']);
  // 改行・リスト・脚注は GitHub 向けと同じ
  assert.deepStrictEqual(obs('一', '二', '', '1. 一', '  - 子'), gh('一', '二', '', '1. 一', '  - 子'));
});

test('Obsidian 向け: HTML の表のセルは HTML で書き、空の行を入れない', () => {
  const x = '00112233445566aa.pdf';
  const t = obs('[売上]', '| a || b |', '|---|---|---|', '| **x** $y_1$ \\(z\\) | - z <b>q</b> | <ul><li>p</li></ul> [n](note:20261120-090000-a1) ![i](attach:' + ID + ') [f](attach:' + ID2 + ') [g](attach:' + x + ') :+1: a&b<c |', '| # h | 1. o | [l](https://example.com) [r](LICENSE) |');
  assert.deepStrictEqual(t, ['**売上**', '', '<table>', '<tr>', '<th colspan="2" align="left">a</th>', '<th align="left">b</th>', '</tr>', '<tr>',
    '<td><strong>x</strong> $y_1$ $z$</td>', '<td>- z <b>q</b></td>',
    '<td><ul><li>p</li></ul> n <img src="images/a.png" alt="i"> <a href="images/b.pdf">f</a> g 👍 a&amp;b&lt;c</td>', '</tr>', '<tr>',
    '<td># h</td>', '<td>1. o</td>', '<td><a href="https://example.com">l</a> <a href="LICENSE">r</a></td>', '</tr>', '</table>']);
  assert.deepStrictEqual(t.map((l, i) => (l === '' ? i : -1)).filter(i => i >= 0), [1], '空の行は表題の下だけ(表の中には無い)');
});

test('本文の添付の一覧: 出てくる順に1つずつ。コードの中は数えない', () => {
  const t = ['[b](attach:' + ID2 + ') ![a.png](attach:' + ID + ')', '![もう一度](attach:' + ID + ')', '```', '![x](attach:00112233445566aa.png)', '```', '<img alt="h" src="attach:1111111111111111.jpg">'].join('\n');
  assert.deepStrictEqual(M.attachments(t), [{ id: ID2, name: 'b', image: false }, { id: ID, name: 'a.png', image: true }, { id: '1111111111111111.jpg', name: 'h', image: true }]);
});

test('ファイルの名前: 空白や記号は -。名前が無ければ記号から作る。Windows で使えない名前は避ける', () => {
  const n = (name, id, image) => M.fileName({ id: id || ID, name: name, image: image !== false });
  assert.strictEqual(n('画面の例.png'), '画面の例.png');
  assert.strictEqual(n('my shot (1).PNG'), 'my-shot-1.png');
  assert.strictEqual(n('図 1: 全体'), '図-1-全体.png');
  assert.strictEqual(n('写真.jpeg'), '写真.png');
  assert.strictEqual(n(''), 'image-01234567.png');
  assert.strictEqual(n('../..\\x', ID2, false), 'x.pdf');
  assert.strictEqual(n('CON'), '_CON.png');
  assert.strictEqual(n('v1.2 資料', ID2, false), 'v1.2-資料.pdf');
});

test('フォルダの名前と相対パス', () => {
  assert.strictEqual(M.cleanSub('images'), 'images');
  assert.strictEqual(M.cleanSub(' docs\\images/ '), 'docs/images');
  for (const x of ['', '  ', '..', '../x', 'a/../b', '/abs', 'C:\\x', 'a:b', 'con', 'x.']) assert.strictEqual(M.cleanSub(x), null, x);
  const base = path.join(os.tmpdir(), 'r');
  assert.strictEqual(M.relUrl(path.join(base, 'docs', 'a.md'), path.join(base, 'my images'), '図 (1).png'), '../my%20images/図%20%281%29.png');
  assert.strictEqual(M.relUrl(path.join(base, 'a.md'), base, 'x.png'), 'x.png');
  if (process.platform === 'win32') assert.strictEqual(M.relUrl('C:\\a\\b.md', 'D:\\img', 'x.png'), null);
});

test('書き出し: 同じ中身のファイルは使い回し、中身の違うファイルは上書きしない', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdexport-'));
  try {
    const att = (name, data) => {
      const id = crypto.createHash('sha256').update(data).digest('hex').slice(0, 16) + '.txt';
      fs.writeFileSync(path.join(dir, id), data);
      return { id: id, name: name, image: false };
    };
    const a = att('資料.txt', 'A'), b = att('資料.txt', 'B'), md = att('note.txt', 'C');
    const out = path.join(dir, 'out'), img = path.join(out, 'images');
    fs.mkdirSync(img, { recursive: true });
    fs.writeFileSync(path.join(img, '資料.txt'), '前からあるファイル');
    const text = '[x](attach:' + a.id + ') [y](attach:' + b.id + ')\nz';
    const go = () => M.write({ text: text, file: path.join(out, 'n.md'), compat: true, refs: [a, b], dir: img, source: id => path.join(dir, id) });
    assert.strictEqual(go(), 2);
    const na = '資料-' + a.id.slice(0, 8) + '.txt', nb = '資料-' + b.id.slice(0, 8) + '.txt';
    assert.strictEqual(fs.readFileSync(path.join(img, '資料.txt'), 'utf8'), '前からあるファイル');
    assert.strictEqual(fs.readFileSync(path.join(img, na), 'utf8'), 'A');
    assert.strictEqual(fs.readFileSync(path.join(out, 'n.md'), 'utf8'), '[x](images/' + na + ') [y](images/' + nb + ')  \r\nz');
    go();   // もう一度書き出しても、ファイルは増えない
    assert.deepStrictEqual(fs.readdirSync(img).sort(), ['資料.txt', na, nb].sort());
    // 添付と .md が同じフォルダ・同じ名前でも、重ならない
    assert.strictEqual(M.fileNames([md], out, ['NOTE.TXT']).get(md.id), 'note-' + md.id.slice(0, 8) + '.txt');
    // 添付の無いときは、フォルダを作らない
    M.write({ text: 'a', file: path.join(out, 'm.md'), compat: true, refs: [], dir: path.join(out, 'none'), source: () => '' });
    assert.ok(!fs.existsSync(path.join(out, 'none')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('書き方の選び方: mode を優先し、無ければ compat(真なら GitHub 向け)', () => {
  const t = '一\n二';
  assert.deepStrictEqual(M.MODES, ['raw', 'github', 'obsidian']);
  assert.strictEqual(M.convert(t, { mode: 'raw', compat: true }), t);
  assert.strictEqual(M.convert(t, { compat: true }), '一  \n二');
  assert.strictEqual(M.convert(t, {}), t);
  assert.strictEqual(M.convert(t, { mode: 'xyz' }), t);
});

test('つなぎ込み: メニュー・右クリック・窓口・配布物・言葉・README', () => {
  const main = read('main.js'), app = read('renderer/app.js'), pre = read('preload.js');
  assert.ok(JSON.parse(read('package.json')).build.files.includes('mdexport.js'));
  assert.match(main, /label: T\('mExportMd'\), accelerator: A\('markdown'\), click: \(\) => send\('markdown'\)/);
  assert.match(main, /label: T\('mExportMd'\), click: pick\('exportMd'\)/);
  assert.match(app, /name === 'markdown'\) exportMd\(\)/);
  assert.match(app, /action === 'exportMd'\) exportMd\(n\)/);
  assert.ok(require('../keymap').COMMANDS.some(c => c.id === 'markdown' && c.def === ''));
  for (const h of ['open', 'pick', 'view', 'save']) {
    assert.ok(main.includes("ipcMain.handle('mdx:" + h + "'"), h);
    assert.ok(pre.includes("'mdx:" + h + "'"), h);
  }
  assert.match(main, /style: mdExport\.MODES\.includes\(o\.style\) \? o\.style : o\.compat === false \? 'raw' : 'github'/);
  // 書き出す場所は main.js が持ち、画面から受け取らない
  assert.doesNotMatch(main.slice(main.indexOf("ipcMain.handle('mdx:save'"), main.indexOf('// EverPad アーカイブとしてエクスポート')), /o\.(?:file|dir|other|path)\b/);
  const used = new Set([...(main + app).matchAll(/T\([^)]*?'(mdx[A-Za-z_]+)'/g)].map(m => m[1]).concat(['mdxErr_sub', 'mdxErr_other', 'mdxErr_drive', 'mdxLeftRef', 'mdxDone', 'mExportMd'],
    ['Raw', 'Github', 'Obsidian'].flatMap(k => ['mdxStyle' + k, 'mdxStyle' + k + 'Hint']), ['mdxStyle', 'mdxStyleNote']));
  used.delete('mdxErr_');
  for (const l of ['ja', 'en']) for (const k of used) assert.notStrictEqual(I18N.t(l, k), k, l + ' ' + k);
  const readme = read('README.md');
  assert.match(readme, /\*\*Exporting as Markdown\*\*/);
  assert.match(readme, /\*\*Markdown のエクスポート\*\*/);
});
