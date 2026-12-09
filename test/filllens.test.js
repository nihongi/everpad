'use strict';
/* 文字数を持たない索引(0.54 まで)の保存先を開くとき: 本文(.md)をいくつか同時に読んで、文字数を先に足しておく(Store.fillLens)。
   一覧(listMeta)は今までどおり索引ができてから返し、足せなかったメモは listMeta が1つずつ足す */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../store');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const NL = String.fromCharCode(10);

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'everpad-filllens-')); }
// 履歴が1つのメモを書く(.jsonl を書いてから .md。.md のほうが新しい)
function writeNote(dir, id, text, t) {
  fs.writeFileSync(path.join(dir, id + '.jsonl'), JSON.stringify({ v: 1, id: id, c: t }) + NL + JSON.stringify([0, '', text, t]) + NL);
  fs.writeFileSync(path.join(dir, id + '.md'), text);
}
// 索引から len を除いて、0.54 までの索引にする
function dropLens(dir) {
  const f = path.join(dir, '.everpad-index.json'), j = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const e of Object.values(j.notes)) delete e.len;
  fs.writeFileSync(f, JSON.stringify(j));
}

test('文字数の数え方: 改行を除く。サロゲートペアは1文字、対になっていないサロゲートも1文字(for…of と同じ)', () => {
  const dir = tmpDir();
  try {
    const s = new Store(dir);
    const forOf = t => { let c = 0; for (const ch of t) if (ch.charCodeAt(0) !== 10) c++; return c; };
    const hi = String.fromCharCode(0xD83D), lo = String.fromCharCode(0xDE00);
    const texts = ['', 'abc', 'a' + NL + 'b', 'あいう' + NL + NL, hi + lo + 'x', hi + 'x', 'x' + lo, lo + hi, hi + hi + lo, hi + lo + lo];
    texts.forEach((t, k) => {
      const id = '20261210-10000' + k + '-c' + k;
      writeNote(dir, id, '# t' + NL + t, Date.UTC(2026, 0, 1) + k * 1000);
    });
    const m = s.listMeta();
    texts.forEach((t, k) => assert.strictEqual(m[k].len, forOf('# t' + NL + t), 'text ' + k));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('fillLens: 文字数の無い索引のメモに、本文から文字数を足す。そのあとの listMeta は読み直さない(scans 0)', async () => {
  const dir = tmpDir();
  try {
    for (let k = 0; k < 40; k++) writeNote(dir, '20261210-1100' + String(k).padStart(2, '0') + '-f' + (k % 10), '# Note ' + k + NL + 'x'.repeat(k * 7), Date.UTC(2026, 0, 1) + k * 1000);
    let s = new Store(dir);
    const want = s.listMeta().map(x => x.len);
    s.writeIndex();
    dropLens(dir);
    s = new Store(dir);
    assert.strictEqual(await s.fillLens(4), 40);
    const m = s.listMeta();
    assert.deepStrictEqual(m.map(x => x.len), want);
    assert.strictEqual(s.scans, 0);
    s.writeIndex();
    // 書いた索引には文字数があり、次はもう足さない
    const j = JSON.parse(fs.readFileSync(path.join(dir, '.everpad-index.json'), 'utf8'));
    assert.ok(Object.values(j.notes).every(e => typeof e.len === 'number'));
    assert.strictEqual(await new Store(dir).fillLens(), 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('fillLens: 本文が履歴より古いメモと、索引が合わないメモは足さない(listMeta が今までどおり足すか読み直す)', async () => {
  const dir = tmpDir();
  try {
    const a = '20261210-120000-a1', b = '20261210-120001-b2', c = '20261210-120002-c3';
    writeNote(dir, a, '# A' + NL + 'aaaa', Date.UTC(2026, 0, 1));
    writeNote(dir, b, '# B' + NL + 'bbbbbb', Date.UTC(2026, 0, 2));
    writeNote(dir, c, '# C' + NL + 'cc', Date.UTC(2026, 0, 3));
    let s = new Store(dir);
    s.listMeta();
    s.writeIndex();
    dropLens(dir);
    // b: 本文(.md)を履歴より古くする(本文は信用せず、履歴から組み立てる)
    const old = new Date(Date.now() - 3600000);
    fs.writeFileSync(path.join(dir, b + '.md'), 'stale');
    fs.utimesSync(path.join(dir, b + '.md'), old, old);
    // c: 履歴を書き換えて、索引と合わなくする(listMeta が読み直す)
    fs.appendFileSync(path.join(dir, c + '.jsonl'), JSON.stringify([4, '', 'ccc', Date.UTC(2026, 0, 4)]) + NL);
    s = new Store(dir);
    assert.strictEqual(await s.fillLens(), 1);
    const m = s.listMeta();
    const len = id => m.find(x => x.id === id).len;
    assert.strictEqual(len(a), 7);
    assert.strictEqual(len(b), 9);    // 'stale' ではなく、履歴の本文の文字数
    assert.strictEqual(len(c), 8);    // 読み直した本文の文字数
    assert.strictEqual(s.scans, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('一覧を返す前に fillLens を待つ(一覧は今までどおり索引ができてから)', () => {
  const main = read('main.js');
  assert.ok(main.includes("ipcMain.handle('memo:load', async e => {"));
  assert.ok(main.includes('  try { await s.fillLens(); } catch (err) { /* listMeta が1つずつ足す */ }\n  return { dir: s.dir, notes: s.listMeta() };'));
});
