'use strict';
// 「全メモ」の一覧の並べ替え: 索引の文字数(store.js)・メニュー(main.js)・画面(app.js・index.html)・文言
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../store');
const I18N = require('../renderer/i18n');

const root = path.join(__dirname, '..');
// 改行は LF にそろえて読む(Windows の clone では CRLF になる)
const read = f => fs.readFileSync(path.join(root, f), 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
const NL = String.fromCharCode(10);
const A = '20261201-090000-aaaa', B = '20261201-090001-bbbb';

test('並べ替え: 索引に本文の文字数(改行を含まない)を持ち、一覧の情報に渡す', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'everpad-sort-'));
  try {
    const s = new Store(dir); s.init();
    s.create(A, 1000);
    s.saveText(A, '');
    const text = '# 題名' + NL + 'あいう😀' + NL;   // 改行を除いて 8 文字(絵文字は 1 文字)
    s.append(A, [[0, '', text, 2000]]);
    s.saveText(A, text);
    const m = s.listMeta().find(x => x.id === A);
    assert.strictEqual(m.len, 8);
    s.writeIndex();
    // 索引を読み直しても同じ
    const s2 = new Store(dir); s2.init();
    assert.strictEqual(s2.listMeta().find(x => x.id === A).len, 8);
    // 履歴から作り直したときも数える
    fs.unlinkSync(s.indexPath());
    const s3 = new Store(dir); s3.init();
    assert.strictEqual(s3.listMeta().find(x => x.id === A).len, 8);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('並べ替え: 文字数を持たない前の索引は、本文(.md)だけを読んで足す(履歴は読み直さない)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'everpad-sort-'));
  try {
    const s = new Store(dir); s.init();
    for (const [id, text] of [[A, 'abc' + NL + 'de'], [B, '']]) {
      s.create(id, 1000);
      if (text) s.append(id, [[0, '', text, 2000]]);
      s.saveText(id, text);
    }
    s.listMeta();
    s.writeIndex();
    // 0.54 までの索引のように len を消す
    const j = JSON.parse(fs.readFileSync(s.indexPath(), 'utf8'));
    for (const id of Object.keys(j.notes)) delete j.notes[id].len;
    fs.writeFileSync(s.indexPath(), JSON.stringify(j));
    const s2 = new Store(dir); s2.init();
    const list = s2.listMeta();
    assert.strictEqual(s2.scans, 0, '履歴は読み直さない');
    assert.strictEqual(list.find(x => x.id === A).len, 5);
    assert.strictEqual(list.find(x => x.id === B).len, 0);
    s2.writeIndex();
    const j2 = JSON.parse(fs.readFileSync(s.indexPath(), 'utf8'));
    assert.strictEqual(j2.notes[A].len, 5, '足した文字数を索引に書く');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('並べ替え: メニュー(「表示」→「並べ替え」と、一覧の空いた所の右クリック)のつなぎ込み', () => {
  const main = read('main.js'), pre = read('preload.js');
  assert.ok(main.includes("const SORT_KEYS = ['updated', 'created', 'name', 'len', 'versions'];"));
  assert.ok(main.includes("{ label: T('mSort'), submenu: sortItems(k => send(k)) },"));
  assert.ok(main.includes("ipcMain.handle('list:sortMenu', (e, x, y) => {"));
  assert.match(main, /sort: SORT_KEYS\.includes\(st\.sort\) \? st\.sort : 'updated', sortRev: !!st\.sortRev \};/);
  assert.match(main, /type: 'radio', checked: ui\.sort === k, click: \(\) => pick\('sort:' \+ k\)/);
  assert.match(main, /label: T\('srtRev'\), type: 'checkbox', checked: ui\.sortRev, click: \(\) => pick\('sort:rev'\)/);
  assert.ok(pre.includes("listSortMenu: (x, y) => ipcRenderer.invoke('list:sortMenu', x, y),"));
});

test('並べ替え: 画面(並べ替え・作り直さない一覧・今の並びの表示・検索の結果)', () => {
  const app = read('renderer/app.js'), html = read('renderer/index.html'), css = read('renderer/styles.css');
  // 一覧と検索の結果は listSorted()、削除したあと・起動したときに開くメモは sorted()(更新日時)のまま
  assert.ok(app.includes('const notes = tagged ? listSorted().filter(n => tagFilter(n.tags, pq)) : listSorted();'));
  assert.ok(app.includes('const newest = sorted().find(n => n.id !== id) || null;'));
  assert.ok(app.includes('const sorted = () => S.notes.slice().sort((a, b) => b.t - a.t);'));
  // 並べる値が変わらなければ並べ直さない。行は作り直さない
  assert.ok(app.includes('S.notes.every(n => c.vals.has(n) && c.vals.get(n) === sortValue(n, k))) return c.order;'));
  assert.ok(app.includes("if (b._html !== html) { b.innerHTML = html; b._html = html; }"));
  assert.ok(!/b\.addEventListener\('click', \(\) => \{ select\(n\.id\)/.test(app), '行ごとにクリックの処理を付けない');
  assert.ok(app.includes("$('noteList').addEventListener('click', e => { const b = e.target.closest('.note[data-id]');"));
  // 選んだ並べ替えはパソコンごとに覚え、メニューの状態に送る
  assert.ok(app.includes("localStorage.setItem('everpad:listSort', JSON.stringify(listSort));"));
  assert.ok(app.includes("else if (name.startsWith('sort:')) setListSort(name.slice(5));"));
  // 文字数は syncMeta で数え、一覧の情報(len)にも持つ
  assert.ok(app.includes('    n.len = charLen(n.text);'));
  assert.ok(app.includes('len: r.len || 0, tags: r.tags || [], ro: !!r.ro, loaded: false }));'));
  assert.ok(html.includes('<button type="button" class="list-sort" id="listSort" title="並べ替えを変える" data-i18n-title="sortLabelTitle"></button>'));
  // 今の並びはいつも出す(更新日時の新しい順のときも)
  assert.ok(!app.includes('lab.hidden'));
  assert.ok(!css.includes('.list-sort[hidden]'));
  // 今の並びの後ろの三角は、ブックマークの三角と同じ形と大きさ(14px)の SVG
  assert.ok(app.includes('<path d="M2.5 5 8 12l5.5-7z"/>'));
  assert.ok(app.includes("lab.insertAdjacentHTML('beforeend', SORT_TW_SVG);"));
  assert.ok(css.includes('.list-sort svg { width: 14px; height: 14px; flex: none; fill: currentColor; }'));
  assert.ok(css.includes('.bm-tw svg { width: 14px; height: 14px;'));
});

test('検索の範囲の説明は、いつも出さずにツールチップにする', () => {
  const app = read('renderer/app.js'), html = read('renderer/index.html'), css = read('renderer/styles.css');
  assert.ok(!html.includes('id="hint"'), '検索欄の下に説明の行を置かない');
  assert.ok(!/^\.hint \{/m.test(css));
  assert.ok(app.includes("$('q').title = HINTS[S.scope];"));
  assert.ok(app.includes('b.title = HINTS[b.dataset.scope];'));
  assert.ok(app.includes("const HINTS = { latest: T('hintLatest'), history: T('hintHistory') };"));
  // 範囲のボタンと検索欄の文言
  assert.strictEqual(I18N.t('ja', 'scopeLatest'), '今の版から検索');
  assert.strictEqual(I18N.t('ja', 'scopeHistory'), '履歴から検索');
  assert.strictEqual(I18N.t('ja', 'searchAll'), '全メモの検索');
  assert.ok(html.includes('data-i18n="scopeLatest">今の版から検索</button>') && html.includes('data-i18n="scopeHistory">履歴から検索</button>') && html.includes('placeholder="全メモの検索"'));
});

test('並べ替え: 文言(日本語と英語)', () => {
  for (const k of ['mSort', 'srtUpdated', 'srtCreated', 'srtName', 'srtLen', 'srtVersions', 'srtRev', 'srkUpdated', 'srkCreated', 'srkName', 'srkLen', 'srkVersions', 'sortLabelTitle']) {
    for (const l of ['ja', 'en']) assert.ok(typeof I18N.t(l, k) === 'string' && I18N.t(l, k) && I18N.t(l, k) !== k, l + ' ' + k);
  }
  assert.strictEqual(I18N.t('ja', 'sortLabel', { k: '名前', rev: true }), '並べ順: 名前(逆順)');
  assert.strictEqual(I18N.t('ja', 'sortLabel', { k: '文字数', rev: false }), '並べ順: 文字数');
  assert.strictEqual(I18N.t('en', 'sortLabel', { k: 'name', rev: true }), 'Sorted by name (reversed)');
  assert.strictEqual(I18N.t('ja', 'lenChars', { n: 12345 }), '12,345文字');
  assert.strictEqual(I18N.t('en', 'lenChars', { n: 1 }), '1 character');
});

test('長い題名: titleOf は先頭の60文字、titleLong は全体(フロントマターの title も)', () => {
  const core = require('../renderer/core.js');
  const long = 'あ'.repeat(90);
  assert.strictEqual(core.TITLE_MAX, 60);
  for (const text of ['# **' + long + '**' + NL + '本文', ['---', 'title: ' + long, '---', '本文'].join(NL)]) {
    assert.strictEqual(core.titleLong(text), long);
    assert.strictEqual(core.titleOf(text), 'あ'.repeat(60));
  }
  assert.strictEqual(core.titleLong('短い題名'), core.titleOf('短い題名'));
  assert.strictEqual(core.titleLong(''), '');
});

test('長い題名: 一覧・検索の結果・ブックマーク・リンクの一覧・本文の上の題名で、マウスを重ねると全体を出す', () => {
  const app = read('renderer/app.js');
  assert.ok(app.includes("const TIP_SEL = '#noteList .note, #results .hit, .bm-tree .bm-row, .linkpick .link-row, #docTitle';"));
  assert.ok(app.includes("const TIP_LABEL = { note: '.nt', hit: '.ht', 'bm-row': '.bm-nm', 'link-row': '.lt' };"));
  assert.ok(app.includes('if (it.n) row.dataset.id = it.n;'));
  // プロパティの題名も、60文字で切らずに出す(吹き出しと同じ300文字まで)
  assert.ok(app.includes("row(T('propName'), clipTitle(titleLong(n.text)));"));
  assert.ok(app.includes('row.title = clipTitle(full);'));
  assert.ok(app.includes("el('button', 'link-row'); b.type = 'button'; b.dataset.id = n.id;"));
});
