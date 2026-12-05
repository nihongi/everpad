'use strict';
// ブックマーク: ツリーの操作(renderer/bmtree.js)・保存先のファイル(store.js)・画面とメニューへのつなぎ込み
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const B = require('../renderer/bmtree');
const { Store, BOOKMARKS_NAME } = require('../store');
const keymap = require('../keymap');
const I18N = require('../renderer/i18n');

const root = path.join(__dirname, '..');
// 改行は LF にそろえて読む(Windows の clone では CRLF になるので、\n を探す正規表現が合わなくなる)
const read = f => fs.readFileSync(path.join(root, f), 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
const A = '20261201-090000-aaaa', Bn = '20261201-090001-bbbb', C = '20261201-090002-cccc', D = '20261201-090003-dddd';
// 決まった ID を順に出す(テストで ID を知るため)
const ids = (...list) => () => list.shift();
// ツリーの形を短く書く: メモは ID の末尾4文字、フォルダは 名前[中身]
const shape = t => (function walk(list) { return list.map(it => (it.f ? it.name + '[' + walk(it.items) + ']' : it.n.slice(-4))).join(','); })(t.items);

test('ブックマーク: 読んだものを整える(壊れた項目・同じメモの2つめ・おかしな ID・長い名前・深すぎるフォルダ)', () => {
  assert.deepStrictEqual(B.normalize(null), { v: 1, items: [] });
  assert.deepStrictEqual(B.normalize({ items: 'x' }), { v: 1, items: [] });
  const t = B.normalize({ v: 1, items: [
    { n: A }, { n: A }, { n: 'bad id!' }, 3, null, { n: 7 },
    { f: 'abcd1234', name: '  仕事\n\tメモ  ', items: [{ n: Bn }, { n: A }] },
    { f: 'abcd1234', name: '同じ ID', items: [] },
    { f: 'NG', name: 'x'.repeat(300), items: [{ n: C }] }
  ] }, ids('zzzz0001', 'zzzz0002'));
  assert.strictEqual(shape(t), 'aaaa,仕事 メモ[bbbb],同じ ID[],' + 'x'.repeat(100) + '[cccc]');
  assert.strictEqual(t.items[1].f, 'abcd1234');
  assert.strictEqual(t.items[2].f, 'zzzz0001', '同じフォルダ ID の2つめは、新しい ID');
  assert.strictEqual(t.items[3].f, 'zzzz0002', 'おかしなフォルダ ID も新しい ID');
  // 深すぎるフォルダは作らず、中のメモを上の階層に出す
  let deep = { n: D };
  for (let i = 0; i < B.MAX_DEPTH + 3; i++) deep = { f: 'd' + String(i).padStart(3, '0'), name: 'd' + i, items: [deep] };
  const dt = B.normalize({ items: [deep] });
  assert.strictEqual(B.folders(dt).length, B.MAX_DEPTH);
  assert.ok(B.hasNote(dt, D));
  // 制御文字は空白にする
  assert.strictEqual(B.cleanName('a' + String.fromCharCode(0) + 'b' + String.fromCharCode(10) + 'c'), 'a b c');
});

test('ブックマーク: 追加・フォルダ・名前の変更・外す(渡したツリーは変えない)', () => {
  const t0 = B.empty();
  const t1 = B.addNote(t0, A);
  assert.deepStrictEqual(t0, B.empty(), '元のツリーは変わらない');
  assert.strictEqual(B.addNote(t1, A), t1, 'もう入っているメモは、そのまま');
  assert.strictEqual(B.addNote(t1, 'bad id!'), t1);
  const r = B.addFolder(t1, null, '仕事', null, ids('f0000001'));
  assert.strictEqual(r.id, 'f0000001');
  let t = B.addNote(r.tree, Bn, 'f0000001');
  t = B.addNote(t, C, 'f0000001', 0);
  assert.strictEqual(shape(t), 'aaaa,仕事[cccc,bbbb]');
  assert.strictEqual(B.folderOf(t, Bn), 'f0000001');
  assert.strictEqual(B.folderOf(t, A), null);
  assert.strictEqual(B.folderOf(t, D), undefined);
  assert.deepStrictEqual(B.noteIds(t), [A, C, Bn]);
  t = B.rename(t, 'f0000001', '  会社 ');
  assert.strictEqual(shape(t), 'aaaa,会社[cccc,bbbb]');
  assert.deepStrictEqual(B.contents(t, 'f0000001'), { notes: 2, folders: 0 });
  assert.strictEqual(shape(B.remove(t, 'n:' + C)), 'aaaa,会社[bbbb]');
  assert.strictEqual(shape(B.remove(t, 'f:f0000001')), 'aaaa', 'フォルダは中身ごと');
  assert.strictEqual(B.remove(t, 'n:' + D), t, '無いものは、そのまま');
  // 入れ子のフォルダの数え方と一覧
  const sub = B.addFolder(t, 'f0000001', '下', 0, ids('f0000002'));
  const t2 = B.addNote(sub.tree, D, 'f0000002');
  assert.deepStrictEqual(B.contents(t2, 'f0000001'), { notes: 3, folders: 1 });
  assert.deepStrictEqual(B.folders(t2), [{ id: 'f0000001', name: '会社', depth: 0 }, { id: 'f0000002', name: '下', depth: 1 }]);
  assert.strictEqual(B.find(t2, 'n:' + D).path.map(f => f.f).join('/'), 'f0000001/f0000002');
});

test('ブックマーク: 動かす(前・後ろ・フォルダの中、同じフォルダの中で後ろへ、自分の中には入れない)', () => {
  let t = B.empty();
  for (const id of [A, Bn, C]) t = B.addNote(t, id);
  const f = B.addFolder(t, null, 'F', null, ids('f0000001'));
  t = f.tree;                                                  // aaaa,bbbb,cccc,F[]
  assert.strictEqual(shape(B.move(t, 'n:' + A, null, 3)), 'bbbb,cccc,aaaa,F[]', '同じ並びで後ろへ(落とした場所の位置)');
  assert.strictEqual(shape(B.move(t, 'n:' + C, null, 0)), 'cccc,aaaa,bbbb,F[]');
  assert.strictEqual(shape(B.move(t, 'n:' + Bn, 'f0000001', null)), 'aaaa,cccc,F[bbbb]');
  let t2 = B.move(t, 'n:' + Bn, 'f0000001', null);
  assert.strictEqual(shape(B.move(t2, 'n:' + Bn, null, 0)), 'bbbb,aaaa,cccc,F[]', 'フォルダから外へ');
  // フォルダの入れ子
  const g = B.addFolder(t2, 'f0000001', 'G', null, ids('f0000002'));
  t2 = g.tree;                                                 // aaaa,cccc,F[bbbb,G[]]
  assert.strictEqual(B.move(t2, 'f:f0000001', 'f0000001', 0), null, '自分の中には入れない');
  assert.strictEqual(B.move(t2, 'f:f0000001', 'f0000002', 0), null, '自分の下のフォルダにも入れない');
  assert.strictEqual(shape(B.move(t2, 'f:f0000002', null, 0)), 'G[],aaaa,cccc,F[bbbb]');
  assert.strictEqual(B.move(t2, 'n:' + D, null, 0), null, '無い項目');
  assert.strictEqual(B.move(t2, 'n:' + A, 'nofolder', 0), null, '無いフォルダ');
  // 深すぎる
  let deep = B.empty(), parent = null;
  for (let i = 0; i < B.MAX_DEPTH; i++) { const r = B.addFolder(deep, parent, 'd' + i, null, ids('d' + String(i).padStart(7, '0'))); deep = r.tree; parent = r.id; }
  assert.strictEqual(B.addFolder(deep, parent, 'x').id, null, 'これ以上深いフォルダは作らない');
  const top = B.addFolder(deep, null, 'top', null, ids('t0000001')).tree;
  assert.strictEqual(B.move(top, 'f:t0000001', parent, 0), null, '動かすと深すぎる');
});

test('ブックマーク: 保存先のファイル(読む・書く・読めないファイルは残す・読み取り専用では書かない)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'everpad-bm-'));
  try {
    const s = new Store(dir);
    assert.deepStrictEqual(s.readBookmarks(), { data: null, mtime: 0 });
    const t = B.addNote(B.empty(), A);
    const m = s.writeBookmarks(t);
    assert.ok(m > 0);
    assert.deepStrictEqual(s.readBookmarks().data, t);
    assert.ok(fs.existsSync(path.join(dir, BOOKMARKS_NAME)));
    assert.ok(!fs.existsSync(path.join(dir, BOOKMARKS_NAME + '.tmp')));
    // 壊れたファイル: 読めないと知らせ、書くときに .corrupt-日時 の名前で残す
    fs.writeFileSync(path.join(dir, BOOKMARKS_NAME), '{"v":1,"items":[');
    const bad = s.readBookmarks();
    assert.strictEqual(bad.data, null);
    assert.strictEqual(bad.bad, true);
    s.writeBookmarks(t);
    const kept = fs.readdirSync(dir).filter(n => /^\.everpad-bookmarks\.corrupt-\d{8}-\d{6}\.json$/.test(n));
    assert.strictEqual(kept.length, 1);
    assert.strictEqual(fs.readFileSync(path.join(dir, kept[0]), 'utf8'), '{"v":1,"items":[');
    assert.deepStrictEqual(s.readBookmarks().data, t);
    // 読み取り専用で開いているときは書かない
    s.readOnly = true;
    assert.throws(() => s.writeBookmarks(B.empty()), e => e.code === 'dirReadOnly');
    assert.deepStrictEqual(s.readBookmarks().data, t);
    // メモの一覧には出ない(.jsonl ではない)
    s.readOnly = false;
    assert.deepStrictEqual(s.listMeta(), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('ブックマーク: main.js(読む・書く・メニュー)と preload のつなぎ込み', () => {
  const main = read('main.js'), pre = read('preload.js');
  assert.match(main, /const BmTree = require\('\.\/renderer\/bmtree'\);/);
  assert.match(main, /ipcMain\.handle\('bm:load', e => \{[\s\S]*?BmTree\.normalize\(r\.data\)/);
  // 書くときも形を整え、読み取り専用では書かない
  assert.match(main, /ipcMain\.handle\('bm:save', \(e, data\) => \{\n {2}if \(!fromOurWindow\(e\)\) return false;\n {2}if \(store\.readOnly\) return 'readonly';\n {2}try \{ return \{ ok: true, mtime: store\.writeBookmarks\(BmTree\.normalize\(data\)\) \}; \}/);
  for (const ch of ['bm:menu', 'bm:starMenu', 'bm:confirmDelete']) assert.ok(main.includes("ipcMain.handle('" + ch + "'"), ch);
  // フォルダの削除の確かめは、初めは「キャンセル」
  assert.match(main, /ipcMain\.handle\('bm:confirmDelete'[\s\S]*?defaultId: 1, cancelId: 1/);
  // ★ のメニューの字下げは、見えない文字を直接書かない
  assert.match(main, /String\.fromCharCode\(0x3000\)\.repeat\(/);
  // 一覧の右クリックのメニューに「ブックマークに追加/から外す」
  assert.match(main, /ipcMain\.handle\('note:menu', \(e, title, ro, bm\) => \{/);
  assert.match(main, /\{ label: T\(bm \? 'nmBmRemove' : 'nmBmAdd'\), enabled: dirSt\.mode !== 'ro', click: pick\('bookmark'\) \},/);
  // メニューバー: 「ファイル」に追加(入っていれば「…のブックマーク…」)、「表示」に「ブックマークを表示」
  assert.match(main, /\{ id: 'bookmark', label: T\(ui\.bm \? 'mBmEdit' : 'mBmAdd'\), accelerator: A\('bookmark'\), enabled: dirSt\.mode !== 'ro', click: \(\) => send\('bookmark'\) \},/);
  assert.match(main, /\{ label: T\('mBookmarks'\), accelerator: A\('bookmarks'\), click: \(\) => send\('bookmarks'\) \},/);
  assert.match(main, /noteRo: !!st\.noteRo, bm: !!st\.bm, sort: /);
  for (const k of ['bmLoad', 'bmSave', 'bmMenu', 'bmStarMenu', 'bmConfirmDelete']) assert.ok(pre.includes(k + ':'), k);
  assert.match(pre, /noteMenu: \(title, ro, bm\) => ipcRenderer\.invoke\('note:menu', title, ro, bm\),/);
});

test('ブックマーク: キー(Ctrl+D・Ctrl+Shift+O)は既定でほかと重ならない', () => {
  const b = keymap.COMMANDS.find(c => c.id === 'bookmark'), s = keymap.COMMANDS.find(c => c.id === 'bookmarks');
  assert.strictEqual(b.def, 'CmdOrCtrl+D');
  assert.strictEqual(s.def, 'CmdOrCtrl+Shift+O');
  for (const p of ['win32', 'darwin', 'linux']) {
    assert.strictEqual(keymap.conflictOf({}, 'bookmark', 'CmdOrCtrl+D', p), null, p);
    assert.strictEqual(keymap.conflictOf({}, 'bookmarks', 'CmdOrCtrl+Shift+O', p), null, p);
  }
});

test('ブックマーク: 画面(タブ・ツリー・☆)と app.js のつなぎ込み', () => {
  const html = read('renderer/index.html'), app = read('renderer/app.js'), css = read('renderer/styles.css');
  // 左の欄のタブと、2つの中身。ブックマークのツリーは role="tree"
  assert.match(html, /<div class="seg small sidetabs" id="sideTabs" role="tablist"/);
  assert.match(html, /id="tabNotes" data-pane="notes" aria-selected="true" aria-controls="notesPane"/);
  assert.match(html, /id="tabBm" data-pane="bm" aria-selected="false" aria-controls="bmPane"/);
  assert.match(html, /<div class="side-pane" id="notesPane" role="tabpanel" aria-labelledby="tabNotes">[\s\S]*<ul id="noteList"><\/ul>\n {4}<\/div>/);
  assert.match(html, /<div class="side-pane bm-pane" id="bmPane" role="tabpanel" aria-labelledby="tabBm" hidden>/);
  assert.match(html, /<ul id="bmTree" class="bm-tree" role="tree"/);
  assert.match(html, /<h1 id="docTitle"><\/h1>\n {6}<button class="btn ibtn bm-star" id="bmStar" type="button" aria-pressed="false"/);
  // .pane はプレビューの枠の名前なので使わない(余白が付いてしまう)
  assert.match(css, /\.side-pane\[hidden\] \{ display: none; \}/);
  assert.doesNotMatch(html, /class="pane"[^>]*id="(notesPane|bmPane)"/);
  assert.match(css, /\.ibtn\.bm-star\[aria-pressed="true"\] svg \{/);
  // 起動: メモを開く前にブックマークを読む。保存先を読み直したら、ブックマークも(変わっていれば)読み直す
  assert.match(app, /loadPos\(\);\n {4}await bmInit\(\);/);
  assert.match(app, /if \(S\.q\) runSearch\(\{ view: false \}\);\n {4}await bmReload\(\);/);
  // 名前の変更・ドラッグ・書き込みの途中は読み直さない
  assert.match(app, /if \(!force && \(r\.mtime === S\.bmMtime \|\| bmEditing \|\| bmDrag \|\| bmPending\)\) return;/);
  // 変えるときは、読み取り専用なら知らせて変えない
  assert.match(app, /function bmCommit\(next\) \{\n {4}if \(!S\.bmReady \|\| !next \|\| next === S\.bm\) return false;\n {4}if \(S\.dirRO\) \{ toast\(T\('bmRo'\)\); return false; \}/);
  // 一覧を作り直すたびに、★ とツリーを合わせる。メニューのキーが変わったときも
  assert.match(app, /if \(typeof bmSync === 'function'\) bmSync\(\);/);
  assert.match(app, /applyKeyTitles\(\); bmSync\(\); \}/);
  // メニュー: Ctrl+D は ☆ と同じ、Ctrl+Shift+O はブックマークを出す。検索(Ctrl+F)とタグの札は、メモのタブに戻す
  assert.match(app, /else if \(name === 'bookmark'\) bmStar\(\);\n {4}else if \(name === 'bookmarks'\) bmShowPane\(\);/);
  assert.match(app, /else if \(name === 'search'\) \{ showSide\(\); setSideTab\('notes', true\);/);
  assert.match(app, /function searchTag\(name, add\) \{[\s\S]*?showSide\(\);\n {4}setSideTab\('notes', true\);/);
  // 一覧の右クリック
  assert.match(app, /api\.noteMenu\(shownTitle\(n\.loaded \? titleOf\(n\.text\) : n\.title\), isRO\(n\), bmHas\(id\)\)/);
  assert.match(app, /if \(action === 'bookmark'\) \{ bmToggleNote\(id\); return; \}/);
  // ドラッグはブックマークの中だけ(ファイルの添付やリンクのドロップには渡さない)
  assert.match(app, /const BM_DRAG = 'application\/x-everpad-bookmark';/);
  assert.match(app, /bmTree\(\)\.addEventListener\('drop', e => \{\n {4}if \(!bmDrag\) return;\n {4}e\.preventDefault\(\);\n {4}e\.stopPropagation\(\);/);
  // 右クリックのメニューは、ほかの右クリックの処理に渡さない
  assert.match(app, /\$\('bmPane'\)\.addEventListener\('contextmenu', async e => \{\n {4}if \(e\.target\.closest\('input'\)\) return;\n {4}e\.preventDefault\(\);\n {4}e\.stopPropagation\(\);/);
});

test('ブックマーク: 言葉(日本語の数え方と、英語の単数・複数)', () => {
  assert.strictEqual(I18N.t('ja', 'bmDelDetail', { notes: 3, folders: 1 }).split('\n')[0], 'フォルダの中のブックマーク3件とフォルダ1個も、いっしょに削除します。');
  assert.strictEqual(I18N.t('ja', 'bmDelDetail', { notes: 0, folders: 2 }).split('\n')[0], 'フォルダの中のフォルダ2個も、いっしょに削除します。');
  assert.strictEqual(I18N.t('en', 'bmDelDetail', { notes: 1, folders: 2 }).split('\n')[0], 'The 1 bookmark and 2 folders inside it will also be deleted.');
  assert.ok(I18N.t('ja', 'bmEmpty', { k: 'Ctrl+D' }).includes('☆ を押すか(Ctrl+D)、'));
  assert.ok(!I18N.t('ja', 'bmEmpty', { k: '' }).includes('()'), 'キーが無ければ括弧を出さない');
  assert.strictEqual(I18N.t('ja', 'bmAdded', { title: 'メモ', folder: '仕事' }), '「メモ」をブックマークに追加しました(仕事)');
  // タブの名前と、三本線ボタン(Ctrl+B)の名前
  assert.strictEqual(I18N.t('ja', 'sideNotes'), '全メモ');
  assert.strictEqual(I18N.t('en', 'sideNotes'), 'Notes');
  assert.strictEqual(I18N.t('ja', 'mSide'), 'サイドパネルの表示を切り替え');
  assert.ok(read('renderer/index.html').includes('data-i18n="sideNotes">全メモ</button>'));
});

test('ブックマーク: ツリーの三角とアイコンの色', () => {
  const app = read('renderer/app.js'), css = read('renderer/styles.css');
  assert.ok(app.includes('<svg class="bm-ic bm-ic-f"') && app.includes('<svg class="bm-ic bm-ic-n"'));
  assert.ok(app.includes("(it.f ? BM_TW_SVG : '')"));
  assert.ok(css.includes('.bm-tree li[aria-expanded="true"] > .bm-row .bm-tw svg { transform: rotate(90deg); }'));
  assert.ok(css.includes('.bm-ic-f { color: #FFD253; }') && css.includes('.bm-ic-n { color: var(--bm-note); }') && css.includes(':root { --bm-note: #8AA2BC; }') && css.includes(':root[data-theme="dark"] { --bm-note: #AABED2; }'));
});
