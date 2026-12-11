'use strict';
/* 表のセルの中の箇条書き(<ul>・<ol>)の書き出し: Word・PowerPoint・AsciiDoc・LaTeX では1項目ずつ改行し、行の頭に印か番号を付ける
   (前は項目が区切られずに「糸おもり」とつながっていた) */
const test = require('node:test');
const assert = require('node:assert');
const C = require('../renderer/core');
const D = require('../docexport');
const { readZip } = require('../ziplite');

const NL = String.fromCharCode(10);
const table = rows => ['| 項目 | 内容 |', '|---|---|'].concat(rows).join(NL);
const cellOf = src => D.bodyTree(C.md(src)).find(b => b.t === 'table');
// 表の最初の本文の行の2列目の、文の中の要素(br は ⏎、文字はそのまま)
function cellText(src, r) {
  const t = cellOf(src);
  const cell = t.rows[r || 1][1];
  return cell.c.map(x => (x.t === 'br' ? '⏎' : x.t === 'text' ? x.v : x.t === 'b' ? x.c.map(y => y.v).join('') : '[' + x.t + ']')).join('');
}

test('セルの中の <ul>: 項目ごとに改行し、行の頭に •。入れ子は ◦、その下は –', () => {
  assert.strictEqual(cellText(table(['| 準備 | <ul><li>糸</li><li>おもり</li></ul> |'])), '• 糸⏎• おもり');
  assert.strictEqual(cellText(table(['| 準備 | <ul><li>糸</li><li>おもり<ul><li>10g<ul><li>真鍮</li></ul></li></ul></li></ul> |'])), '• 糸⏎• おもり⏎◦ 10g⏎– 真鍮');
  // 項目の中の書式は残す
  assert.strictEqual(cellText(table(['| 準備 | <ul><li><b>糸</b></li></ul> |'])), '• 糸');
});

test('セルの中の <ol>: 番号(start と type も)。前後の文とは改行で分ける', () => {
  assert.strictEqual(cellText(table(['| 手順 | <ol><li>測る</li><li>記録する</li></ol> |'])), '1. 測る⏎2. 記録する');
  assert.strictEqual(cellText(table(['| 手順 | 次の順に:<ol start="3"><li>測る</li><li>記録する</li></ol>終わり |'])), '次の順に:⏎3. 測る⏎4. 記録する⏎終わり');
  assert.strictEqual(cellText(table(['| 手順 | <ol type="a"><li>x</li><li>y</li></ol> |'])), 'a. x⏎b. y');
  assert.strictEqual(cellText(table(['| 手順 | <ol type="I" start="4"><li>x</li><li>y</li></ol> |'])), 'IV. x⏎V. y');
  // <br> のあとの箇条書きは、改行を重ねない
  assert.strictEqual(cellText(table(['| 手順 | 前<br><ul><li>x</li></ul> |'])), '前⏎• x');
});

test('セルの中の箇条書き: AsciiDoc・LaTeX・Word で項目ごとに改行する', () => {
  const tree = D.bodyTree(C.md(table(['| 準備 | <ul><li>糸</li><li>おもり</li></ul> |'])));
  assert.match(D.toAsciiDoc(tree, { title: 'T' }), /\|準備 \|• 糸 \+\n• おもり/);
  assert.match(D.toLatex(tree, { title: 'T' }), /準備 & • 糸\\newline\n• おもり/);
  const xml = readZip(D.toDocx(tree, { title: 'T' })).find(x => x.name === 'word/document.xml').data.toString();
  const row = xml.slice(xml.indexOf('準備'), xml.indexOf('</w:tr>', xml.indexOf('準備')));
  assert.strictEqual(row.replace(/<w:br\/>/g, '⏎').replace(/<[^>]+>/g, ''), '準備• 糸⏎• おもり');
});

test('ほかの所の文は変わらない(セルの中の <br> と、段落の文)', () => {
  assert.strictEqual(cellText(table(['| 準備 | 糸<br>おもり |'])), '糸⏎おもり');
  const tree = D.bodyTree(C.md('段落の **太字** と `code`'));
  assert.ok(D.toAsciiDoc(tree, { title: 'T' }).includes('段落の **太字** と ``pass:c[code]``'));
});
