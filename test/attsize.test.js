'use strict';
/* 画像と PDF の枠の大きさ: 本文の書き換え(core.js の setAttachSize)・表示・コピー・書き出し・つまみ(attsize.js)へのつなぎ込み */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const C = require('../renderer/core');
const H = require('../renderer/htmlmd');
const M = require('../mdexport');
const D = require('../docexport');
const { readZip } = require('../ziplite');
const docxParts = buf => Object.fromEntries(readZip(buf).map(e => [e.name, e.data]));
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const IMG = '0123456789abcdef.png', PDF = 'fedcba9876543210.pdf';
const set = (t, id, size, nth, total) => C.setAttachSize(t, id, size, 0, null, nth || 0, total || 1);

test('大きさを決めると <img width>、元に戻すと ![名前](…) に戻る', () => {
  const t = '前 ![図 "1" & <a>](attach:' + IMG + ') 後', s = set(t, IMG, { w: 300.4 });
  assert.strictEqual(s, '前 <img src="attach:' + IMG + '" alt="図 &quot;1&quot; &amp; &lt;a&gt;" width="300"> 後');
  assert.strictEqual(set(s, IMG, { w: 120 }), s.replace('"300"', '"120"'));
  assert.strictEqual(set(s, IMG, null), t);
  assert.strictEqual(set(t, IMG, null), null);   // もともと自動
  // ほかの属性は残す。高さは画像では使わないので外す
  const o = '<img width="50%" height="10" align="right" src="attach:' + IMG + '" alt="x" />';
  assert.strictEqual(set(o, IMG, { w: 80 }), '<img align="right" src="attach:' + IMG + '" alt="x" width="80">');
  assert.strictEqual(set(o, IMG, null), '<img align="right" src="attach:' + IMG + '" alt="x" />');
  // PDF は幅と高さ。リンクのままの [名前](…) は数えない
  const p = '[資料](attach:' + PDF + ') ![資料](attach:' + PDF + ')', q = set(p, PDF, { w: 600, h: 800 });
  assert.strictEqual(q, '[資料](attach:' + PDF + ') <img src="attach:' + PDF + '" alt="資料" width="600" height="800">');
  assert.strictEqual(set(q, PDF, null), p);
});

test('同じ画像がいくつあっても、選んだものだけを変える。コードの中の例は数えない。数が合わなければ何もしない', () => {
  const g = '![a](attach:' + IMG + ')', w = '<img src="attach:' + IMG + '" alt="a" width="50">';
  const t = ['`' + g + '` ' + g, '', '```', g, '```', '<!-- ' + g + ' -->', '| ' + g + ' | ' + g + ' |'].join('\n');
  assert.strictEqual(set(t, IMG, { w: 50 }, 0, 3), t.replace('` ' + g, '` ' + w));
  assert.strictEqual(set(t, IMG, { w: 50 }, 2, 3), t.slice(0, t.lastIndexOf(g)) + w + ' |');
  assert.strictEqual(set(t, IMG, { w: 50 }, 0, 4), null);
  assert.strictEqual(C.setAttachSize(t, IMG, { w: 50 }, 6, 7, 1, 2), t.slice(0, t.lastIndexOf(g)) + w + ' |');
  assert.strictEqual(C.setAttachSize(t, IMG, { w: 50 }, 2, 5, 0, 1), null);
});

test('表示: PDF の <img> は、大きさ付きの PDF の枠の印。画像だけの行のすぐ下は、大きさを決めても Markdown のまま', () => {
  const t = set('![資料 "A"](attach:' + PDF + ')', PDF, { w: 600, h: 800 });
  assert.strictEqual(C.md(t), '<p><a class="att-file att-pdf" href="#" data-att="' + PDF + '" title="資料 &quot;A&quot;" data-w="600" data-h="800">資料 &quot;A&quot;</a></p>');
  assert.ok(!/data-[wh]=/.test(C.md('<img src="attach:' + PDF + '" alt="x" width="1;x" height="0">')));
  const a = '![図](attach:' + IMG + ')\n**太字**';
  assert.match(C.md(set(a, IMG, { w: 50 })), /^<p><img class="att-img"[^>]* width="50"[^>]*><br><strong>太字<\/strong><\/p>$/);
});

test('大きさを決めた PDF: リンクに戻す・書き込みで置き換える・添付の一覧・ごみ箱', () => {
  const q = set('![資料](attach:' + PDF + ')', PDF, { w: 600, h: 800 }), to = '0000000000000000.pdf';
  assert.strictEqual(C.setPdfEmbed(q, PDF, false, 0, 1, 0), '[資料](attach:' + PDF + ')');
  assert.strictEqual(C.replaceAttachId(q, PDF, to), q.replace(PDF, to));
  assert.deepStrictEqual(C.attachRefs(q), [{ id: PDF, name: '資料', image: false }]);
  assert.deepStrictEqual(C.removeAttachRefs(q, PDF), { text: '', count: 1 });
});

test('プレビューからコピーして貼ると、決めた大きさも残る(自動の大きさの画像には付けない)', () => {
  const n = (tag, attrs, children) => ({ tag: tag, attrs: attrs, children: children || [] });
  const go = x => H.toMarkdown(n('div', {}, [n('p', {}, [x])]), {}).md;
  assert.strictEqual(go(n('img', { class: 'att-img sized', 'data-att': IMG, alt: '図', width: '300' })), '<img src="attach:' + IMG + '" alt="図" width="300">');
  assert.strictEqual(go(n('img', { class: 'att-img', 'data-att': IMG, alt: '図', width: '300' })), '![図](attach:' + IMG + ')');
  assert.strictEqual(go(n('a', { class: 'att-file att-pdf', 'data-att': PDF, title: '資料', 'data-w': '600', 'data-h': '800' }, [{ text: '資料' }])), '<img src="attach:' + PDF + '" alt="資料" width="600" height="800">');
});

test('Markdown の書き出し: 大きさを決めた PDF は、GitHub ではリンク、Obsidian ではその場に表示。画像だけの行の下は段落のまま', () => {
  const q = '<img src="attach:' + PDF + '" alt="資料" width="600" height="800">', i = '<img src="attach:' + IMG + '" alt="図" width="50">';
  const go = (t, mode) => M.convert(t, { mode: mode, url: id => 'f/' + id, name: id => id });
  assert.strictEqual(go(q, 'github'), '[資料](f/' + PDF + ')');
  assert.strictEqual(go(q, 'obsidian'), '![資料](f/' + PDF + ')');
  assert.strictEqual(go(q, 'raw'), q.replace('attach:', 'f/'));
  assert.strictEqual(go('<div>\n' + q + '\n</div>', 'github'), '<div>\n<a href="f/' + PDF + '">資料</a>\n</div>');
  assert.strictEqual(go(i + '\n**太字**', 'github'), i.replace('attach:', 'f/') + '<br>\n**太字**');
  assert.strictEqual(go(i, 'github'), i.replace('attach:', 'f/'));
  assert.deepStrictEqual(M.attachments(q), [{ id: PDF, name: '資料', image: false }]);
});

test('AsciiDoc・Word・LaTeX: メモで決めた幅で入れる(px と %)', () => {
  const tree = w => D.bodyTree('<p>x <img data-att="' + IMG + '" alt="図"' + w + ' data-w="800" data-h="400"></p>');
  assert.match(D.toAsciiDoc(tree(' width="300"'), { title: 't' }), /image:0123456789abcdef\.png\["図",width=300\]|image:0123456789abcdef\.png\[図,width=300\]/);
  assert.ok(!/width=/.test(D.toAsciiDoc(tree(''), { title: 't' })));
  const tex = w => /\\EPimage\{([^}]*)\}\{/.exec(D.toLatex(tree(w), { title: 't', imagesDir: 'i', images: { [IMG]: 'a.png' } }).split('\\begin{document}')[1])[1];
  assert.deepStrictEqual([tex(' width="300"'), tex(' width="50%"'), tex('')], ['225bp', '0.5\\linewidth', '600bp']);
  const cx = w => {
    const xml = docxParts(D.toDocx(tree(w), { paper: 'A4', images: { [IMG]: { data: Buffer.from('x'), ext: 'png' } } }))['word/document.xml'].toString('utf8');
    return /<wp:extent cx="(\d+)" cy="(\d+)"\/>/.exec(xml).slice(1).map(Number);
  };
  assert.deepStrictEqual(cx(' width="300"'), [300 * 9525, 150 * 9525]);
  const full = cx(' width="100%"'), half = cx(' width="50%"');
  assert.ok(Math.abs(full[0] - 2 * half[0]) <= 2 && Math.abs(half[0] - 2 * half[1]) <= 2, [full, half]);
});

test('つまみ: 編集できるプレビューだけ。離したときに1回だけ本文を書き換える', () => {
  const app = read('renderer/app.js'), a = read('renderer/attsize.js'), css = read('renderer/styles.css'), i18n = read('renderer/i18n.js'), main = read('main.js');
  assert.match(app, /AttSize\.init\(\{ T: T, view: \$\('preview'\), allowed: \(\) => peAllowed\(\) && !pe\.box, commit: attResize \}\);/);
  assert.match(app, /if \(!peSetText\(text\)\) return false;\n\s+peRecord\(before, cur\(\)\.text\);/);
  assert.match(a, /if \(!commit\(d\.el, d\.pdf \? d\.now : \{ w: d\.now\.w \}\)\) restore\(d\);/);
  assert.match(css, /\n#preview\.pe-on \.pdf-box:not\(\.pdf-missing\) > \.pdf-grip \{ display: block;/);
  assert.match(css, /\n\.md img\.att-img\.sized \{ max-height: none; max-width: 100%; \}\n\.md td img\.att-img\.sized, \.md th img\.att-img\.sized \{ max-height: 40vh;/);
  assert.match(main, /unsize: sized \? wrap\('unsize', 'none'\) : null/);
  for (const k of ['mAttUnsize', 'attGrip', 'attGripPdf', 'attSizeFailed']) assert.strictEqual(i18n.split('    ' + k + ': ').length, 3, k);
});
