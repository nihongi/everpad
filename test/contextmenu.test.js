'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { buildTemplate } = require('../contextmenu');

const labels = t => t.filter(x => x.label).map(x => x.label);
test('右クリック: 編集欄では7項目が並び、使える/使えないは editFlags に従う', () => {
  const t = buildTemplate({ isEditable: true, editFlags: { canUndo: true, canCut: false, canCopy: false, canPaste: true, canDelete: false, canSelectAll: true } });
  assert.deepStrictEqual(labels(t), ['元に戻す', 'やり直し', '切り取り', 'コピー', '貼り付け', '削除', 'すべて選択']);
  const en = Object.fromEntries(t.filter(x => x.label).map(x => [x.label, x.enabled]));
  assert.deepStrictEqual(en, { 元に戻す: true, やり直し: false, 切り取り: false, コピー: false, 貼り付け: true, 削除: false, すべて選択: true });
  assert.deepStrictEqual(t.filter(x => x.role).map(x => x.role), ['undo', 'redo', 'cut', 'copy', 'paste', 'delete', 'selectAll']);
});
test('右クリック: 編集できない場所は、文字を選んだときだけコピー', () => {
  assert.deepStrictEqual(buildTemplate({ isEditable: false, selectionText: '', editFlags: {} }), []);
  assert.deepStrictEqual(buildTemplate({ isEditable: false, selectionText: '  ', editFlags: {} }), []);
  assert.deepStrictEqual(labels(buildTemplate({ isEditable: false, selectionText: 'あ', editFlags: { canCopy: true } })), ['コピー', 'すべて選択']);
  assert.deepStrictEqual(buildTemplate({}), []);
});

test('読み取り専用の場所の「すべて選択」は、渡された関数を呼ぶ(メモの範囲だけを選ぶため)', () => {
  let called = 0;
  const t = buildTemplate({ isEditable: false, selectionText: 'あ', editFlags: { canCopy: true } }, { onSelectAll: () => { called++; } });
  const item = t.find(x => x.label === 'すべて選択');
  assert.equal(item.role, undefined);
  item.click();
  assert.equal(called, 1);
});

test('右クリック: 本文では、装飾と行の書式がサブメニューにならずに並び、選ぶと種類が渡される', () => {
  const got = [];
  const onFormat = k => got.push(k);
  // ショートカットは Windows のもの(Mac の分は macos.test.js で確かめる)
  const sel = buildTemplate({ isEditable: true, formControlType: 'text-area', selectionText: 'あ', editFlags: {} }, { onFormat, platform: 'win32' });
  assert.deepStrictEqual(labels(sel), ['元に戻す', 'やり直し', '切り取り', 'コピー', '貼り付け', '削除', 'すべて選択',
    '太字', '斜体', '取り消し線', 'コード', '引用', '箇条書き', '番号付きの箇条書き', 'コードブロック', '字下げ', '字下げを戻す']);
  assert.ok(!sel.some(x => x.submenu), 'サブメニューがある');
  const items = sel.slice(sel.findIndex(x => x.label === '太字')).filter(x => x.label);
  assert.deepStrictEqual(items.map(x => x.accelerator), ['CmdOrCtrl+Shift+B', 'CmdOrCtrl+I', 'CmdOrCtrl+Shift+X', 'CmdOrCtrl+E',
    'CmdOrCtrl+Shift+Q', 'CmdOrCtrl+Shift+8', 'CmdOrCtrl+Shift+7', 'CmdOrCtrl+Shift+K', 'Tab', 'Shift+Tab']);
  // Tab / Shift+Tab は表示だけ(ほかの入力欄の Tab を奪わない)
  assert.deepStrictEqual(items.slice(8).map(x => x.registerAccelerator), [false, false]);
  assert.ok(items.slice(0, 4).every(x => x.enabled));
  items.forEach(x => x.click());
  assert.deepStrictEqual(got, ['bold', 'italic', 'strike', 'icode', 'quote', 'bullet', 'numbered', 'code', 'indent', 'outdent']);
  // 区切り線: 装飾・行の書式・字下げのまとまりの間にあり、続かない。最後は区切り線ではない
  sel.forEach((x, i) => assert.ok(!(x.type === 'separator' && sel[i + 1] && sel[i + 1].type === 'separator')));
  assert.notStrictEqual(sel[sel.length - 1].type, 'separator');
  assert.deepStrictEqual(['太字', '引用', '字下げ'].map(l => sel[sel.findIndex(x => x.label === l) - 1].type), ['separator', 'separator', 'separator']);
  // 文字を選んでいないとき: 同じ並びで、装飾だけグレー
  const none = buildTemplate({ isEditable: true, formControlType: 'text-area', selectionText: '', editFlags: {} }, { onFormat, platform: 'win32' });
  assert.deepStrictEqual(labels(none), labels(sel));
  assert.deepStrictEqual(none.filter(x => x.label && x.click).map(x => x.enabled !== false), [false, false, false, false, true, true, true, true, true, true]);
  // 検索欄などの1行の入力欄には出さない
  const input = buildTemplate({ isEditable: true, formControlType: 'input-text', selectionText: 'あ', editFlags: {} }, { onFormat });
  assert.deepStrictEqual(labels(input), ['元に戻す', 'やり直し', '切り取り', 'コピー', '貼り付け', '削除', 'すべて選択']);
  // 英語
  const en = buildTemplate({ isEditable: true, formControlType: 'text-area', selectionText: 'a', editFlags: {} }, { onFormat, lang: 'en' });
  assert.deepStrictEqual(labels(en).slice(7), ['Bold', 'Italic', 'Strikethrough', 'Code', 'Quote', 'Bulleted List', 'Numbered List', 'Code Block', 'Indent', 'Outdent']);
});
test('右クリック: プレビューで編集している表のセルにも「数式を挿入…」と「表」を出す(検索欄などには出さない)', () => {
  const onFormat = () => {}, onMath = () => {}, onTable = () => {};
  const st = { inTable: true, head: false, cols: 3, align: '' };
  const p = { isEditable: true, formControlType: 'input-text', selectionText: '', editFlags: {} };
  const cell = buildTemplate(p, { onFormat, onMath, onTable, table: st, cell: true, platform: 'win32' });
  assert.deepStrictEqual(labels(cell), ['元に戻す', 'やり直し', '切り取り', 'コピー', '貼り付け', '削除', 'すべて選択', '数式を挿入…', '表']);
  assert.ok(cell.find(x => x.label === '表').submenu.some(x => x.label && /行/.test(x.label)));
  // カーソルが数式の中なら「数式を編集…」
  assert.ok(labels(buildTemplate(p, { onFormat, onMath, onTable, table: st, cell: true, inMath: true })).includes('数式を編集…'));
  // セルの編集欄はテキストエリア(セルの中で改行できる)。貼り付けなどに「テキストとして貼り付け」装飾・「数式を挿入…」・「表」を足し、行の書式・図・フロントマターは出さない
  const ta = Object.assign({}, p, { formControlType: 'text-area' });
  const cellTa = buildTemplate(ta, { onFormat, onMath, onTable, onDiagram: () => {}, onFrontMatter: () => {}, onPastePlain: () => {}, table: st, cell: true, platform: 'win32' });
  assert.deepStrictEqual(labels(cellTa), ['元に戻す', 'やり直し', '切り取り', 'コピー', '貼り付け', 'テキストとして貼り付け', '削除', 'すべて選択', '太字', '斜体', '取り消し線', 'コード', '数式を挿入…', '表']);
  assert.strictEqual(cellTa.find(x => x.label === '貼り付け').role, 'paste');
  // 装飾は、文字を選んでいるときだけ押せる
  const deco = t => t.filter(x => ['太字', '斜体', '取り消し線', 'コード'].includes(x.label));
  assert.ok(deco(cellTa).every(x => x.enabled === false));
  const got = [];
  const cellSel = buildTemplate(Object.assign({}, ta, { selectionText: 'あ' }), { onFormat: k => got.push(k), onMath, onTable, table: st, cell: true, platform: 'win32' });
  assert.ok(deco(cellSel).every(x => x.enabled === true));
  deco(cellSel).forEach(x => x.click());
  assert.deepStrictEqual(got, ['bold', 'italic', 'strike', 'icode']);
  // セルでない1行の入力欄(検索欄など)には出さない
  assert.deepStrictEqual(labels(buildTemplate(p, { onFormat, onMath, onTable, table: st })), ['元に戻す', 'やり直し', '切り取り', 'コピー', '貼り付け', '削除', 'すべて選択']);
  // プレビューで編集しているかたまり(テキストエリア)は、本文と同じ並びに「数式を挿入…」と「表」
  const blk = buildTemplate(Object.assign({}, p, { formControlType: 'text-area' }), { onFormat, onMath, onTable, table: { inTable: false, head: false, cols: 2, align: '' } });
  assert.deepStrictEqual(labels(blk).slice(-2), ['数式を挿入…', '表']);
});
test('表のセルの装飾: 改行のあるセルは行ごとに付き、もう一度で外れる。セルの編集中は装飾だけを使える', () => {
  const L = require('../renderer/core.js');
  const note = '| 品目 | 数 |\n|---|---|\n| りんご<br>みかん | 12 |';
  const v = L.cellLines(L.tableCell(note, 2, 0));
  const put = (s, r) => s.slice(0, r.from) + r.insert + s.slice(r.to);
  for (const [kind, m] of [['bold', '**'], ['italic', '*'], ['strike', '~~'], ['icode', '`']]) {
    const r = L.inlineFormat(v, 0, v.length, kind), nv = put(v, r);
    assert.strictEqual(L.tableEdit(note, 2, 0, 'cell', nv).text.split('\n')[2], '| ' + m + 'りんご' + m + '<br>' + m + 'みかん' + m + ' | 12 |');
    assert.strictEqual(put(nv, L.inlineFormat(nv, r.selStart, r.selEnd, kind)), v);
  }
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'renderer', 'app.js'), 'utf8');
  assert.match(src, /const blk = S\.mode === 'preview' && \(pe\.kind === 'block' \|\| \(pe\.kind === 'cell' && deco\)\);/);
});
test('右クリック: 編集しているセル(テキストエリア)では、表の操作のメニューを出さず、貼り付けなどのメニューにする', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'renderer', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
  const i = src.indexOf("e.target.closest('#preview td, #preview th')");
  assert.ok(i > 0);
  const head = src.slice(i, src.indexOf('e.preventDefault()', i));
  assert.match(head, /closest\('input, textarea'\)\) return;/);
  // 編集欄を開いたまま別の所を右クリック: 閉じるだけで、そこを編集にしない(左クリックだけ移る)。押したセルは閉じる前に覚える
  assert.match(src, /if \(e\.button !== 0\) \{ if \(e\.button === 2 && d && d\.row != null\) peRight = \{ d: d, at: Date\.now\(\) \}; return; \}\n\s*peNext = d;/);
  assert.match(head, /peRightCell\(\)/);
  // セルの編集欄はテキストエリア
  assert.match(src, /const inp = document\.createElement\('textarea'\);\n\s*inp\.rows = 1;\n\s*inp\.className = 'pe-cell';/);
});
