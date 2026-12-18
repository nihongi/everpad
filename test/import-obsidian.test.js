'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { importObsidian } = require('../tools/import-obsidian');
const { parseLog } = require('../store');
const C = require('../renderer/core');

const PNG = fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.png'));
const T1 = Date.UTC(2026, 0, 2, 3, 4, 5);

/* 試験用の保管庫と出力フォルダ(一時フォルダの中) */
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'everpad-obsall-'));
  const v = path.join(root, 'vault');
  const files = {
    '.obsidian/app.json': '{}',
    '.trash/old.md': '# 捨てた',
    'Pasted image 1.png': PNG,
    'unused.png': Buffer.concat([PNG, Buffer.from([9])]),
    'board.canvas': '{}',
    'ホーム.md': 'ようこそ。[[仕事/会議メモ|会議]] と [[メモ帳]] と [[無いメモ]]\n\n![[Pasted image 1.png|80]] ![[消えた.png]]',
    '仕事/会議メモ.md': '---\ntags: [会議]\n---\n# 会議メモ\n\n#議事録 [[ホーム]] に戻る\n\n> [!tip] 決定\n> ==金曜==',
    '仕事/資料/report.md': '![[Pasted image 1.png]] [[会議メモ#議題]]',
    'メモ帳.md': '# メモ帳\n\n%%下書き%%本文',
    'Templates/テンプレート.md': '# {{title}}',
    'bad.md': Buffer.from([0x00, 0x00, 0x00, 0x41, 0xff, 0xfe, 0x82])
  };
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(v, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
    if (/\.md$/.test(rel)) fs.utimesSync(p, new Date(T1), new Date(T1));
  }
  return { root: root, v: v, out: path.join(root, 'out') };
}
const notesIn = dir => fs.readdirSync(dir).filter(n => n.endsWith('.md')).map(n => {
  const id = n.slice(0, -3);
  return { id: id, text: fs.readFileSync(path.join(dir, n), 'utf8'), log: parseLog(fs.readFileSync(path.join(dir, id + '.jsonl'), 'utf8')) };
});

test('Obsidian の保管庫の取り込み: すべてのメモを変換し、メモどうしのリンクを ID にする。添付・フォルダのタグ・一覧', () => {
  const { root, v, out } = setup();
  try {
    const r = importObsidian(v, out, { exclude: ['Templates'] });
    assert.strictEqual(r.notes, 4);
    const ns = notesIn(out);
    const by = t => ns.find(n => C.titleOf(n.text) === t);
    const home = by('ホーム'), mtg = by('会議メモ'), rep = by('report'), pad = by('メモ帳');
    assert.ok(home && mtg && rep && pad, ns.map(n => C.titleOf(n.text)).join(','));
    // リンク: 保管庫の全部のメモを変換したので、あるメモへのリンクはすべてつながる。無いメモは文字
    assert.match(home.text, new RegExp('\\[会議\\]\\(note:' + mtg.id + '\\) と \\[メモ帳\\]\\(note:' + pad.id + '\\) と 無いメモ'));
    assert.match(mtg.text, new RegExp('\\[ホーム\\]\\(note:' + home.id + '\\) に戻る'));
    assert.match(rep.text, new RegExp('\\[会議メモ > 議題\\]\\(note:' + mtg.id + '\\)'));
    // 添付: 本文が参照している画像だけを、メモの .files に置く(ID は中身と名前から)
    const img = /<img src="attach:([0-9a-f]{16}\.png)" alt="Pasted image 1\.png" width="80">/.exec(home.text);
    assert.ok(img, home.text);
    assert.deepStrictEqual(fs.readFileSync(path.join(out, home.id + '.files', img[1])), PNG);
    assert.ok(fs.existsSync(path.join(out, rep.id + '.files', img[1])));
    // フォルダの道筋をタグに(もとの tags に足す)
    assert.deepStrictEqual(C.frontMatter(mtg.text).tags.map(t => t.name), ['会議', '仕事']);
    assert.deepStrictEqual(C.frontMatter(rep.text).tags.map(t => t.name), ['仕事/資料']);
    assert.strictEqual(C.frontMatter(home.text), null);
    // 書き方の直し(本体のインポートと同じ): コールアウト・強調・コメント・タイトル。本文の #タグ は既定では足さない
    assert.match(mtg.text, /> \[!TIP\]\n> \*\*決定\*\*\n> <mark>金曜<\/mark>/);
    assert.match(pad.text, /<!--下書き-->本文/);
    assert.match(home.text, /^# ホーム\n\nようこそ。/);
    assert.ok(!C.frontMatter(mtg.text).tags.some(t => t.name === '議事録'));
    // 履歴は1版。日時はファイルの更新日時
    assert.strictEqual(home.log.ops.length, 1);
    assert.strictEqual(home.log.ops[0][3], T1);
    assert.strictEqual(home.log.head.id, home.id);
    assert.ok(!home.log.head.ro);
    // . で始まるフォルダと --exclude のフォルダは変換しない。読めないファイルは一覧に
    assert.ok(!ns.some(n => /捨てた|title/.test(n.text)));
    const csv = fs.readFileSync(path.join(out, 'obsidian-import-map.csv'), 'utf8');
    assert.ok(csv.startsWith(String.fromCharCode(0xfeff) + 'ID,元のファイル,題名,作成日時,更新日時,添付,注意\n'), csv);
    assert.match(csv, /,"bad\.md","",.*文字として読めないため変換しませんでした/);
    assert.match(csv, /"ホーム\.md","ホーム",.*,1,"見つからないメモへのリンク\(文字にしました\): 1 \/ 見つからない・取り込めないファイル: 消えた\.png"/);
    assert.match(csv, /,"unused\.png","",,,0,"どのメモからも参照されていないため、取り込んでいません"/);
    assert.match(csv, /,"board\.canvas","",,,0,"メモではないため変換していません\(canvas\)"/);
    assert.ok(!csv.includes('Pasted image 1.png"'), csv);
    assert.deepStrictEqual(r.unused, ['board.canvas', 'unused.png']);
    assert.strictEqual(r.linksFound, 4);
    assert.strictEqual(r.linksMissing, 1);
    // 保管庫は変えない
    assert.strictEqual(fs.readFileSync(path.join(v, 'メモ帳.md'), 'utf8'), '# メモ帳\n\n%%下書き%%本文');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Obsidian の保管庫の取り込み: --folders=folder・none、--body-tags、--read-only', () => {
  const { root, v, out } = setup();
  try {
    importObsidian(v, out, { folders: 'folder', bodyTags: true, readOnly: true });
    assert.deepStrictEqual(fs.readdirSync(out).filter(n => fs.statSync(path.join(out, n)).isDirectory() && !n.endsWith('.files')).sort(), ['Templates', '仕事']);
    const work = notesIn(path.join(out, '仕事'));
    assert.strictEqual(work.length, 2);
    const mtg = work.find(n => C.titleOf(n.text) === '会議メモ');
    assert.deepStrictEqual(C.frontMatter(mtg.text).tags.map(t => t.name), ['会議', '議事録']);   // フォルダはタグにしない。本文の #タグ は足す
    assert.strictEqual(mtg.log.head.ro, true);
    // 別のフォルダのメモへのリンクも、ID にはする(別の保存先にすると開けない)
    const home = notesIn(out).find(n => C.titleOf(n.text) === 'ホーム');
    assert.match(home.text, new RegExp('\\[会議\\]\\(note:' + mtg.id + '\\)'));
    assert.match(fs.readFileSync(path.join(out, 'obsidian-import-map.csv'), 'utf8'), /^.ID,元のファイル,題名,フォルダ,/);
    const out2 = path.join(root, 'out2');
    importObsidian(v, out2, { folders: 'none' });
    assert.ok(notesIn(out2).every(n => !C.frontMatter(n.text) || !C.frontMatter(n.text).tags.some(t => /仕事/.test(t.name))));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Obsidian の保管庫の取り込み: 出力フォルダは空か無いフォルダで、保管庫の外。フォルダの名前のタグは必要なら引用符で囲む', () => {
  const { root, v, out } = setup();
  try {
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, 'x.md'), 'x');
    assert.throws(() => importObsidian(v, out), /出力フォルダが空ではありません/);
    assert.throws(() => importObsidian(v, path.join(v, 'out')), /保管庫の外/);
    // リンク(Windows はジャンクション)を通った、まだ無い出力フォルダも保管庫の中と分かる
    // (macOS の一時フォルダ /var → /private/var で見逃していた)
    const link = path.join(root, 'link');
    fs.symlinkSync(root, link, 'junction');
    assert.throws(() => importObsidian(v, path.join(link, 'vault', 'out', 'deep')), /保管庫の外/);
    assert.throws(() => importObsidian(path.join(link, 'vault'), path.join(v, 'out')), /保管庫の外/);
    fs.unlinkSync(link);
    assert.throws(() => importObsidian(path.join(root, 'nothing'), path.join(root, 'o')), /保管庫のフォルダが見つかりません/);
    assert.throws(() => importObsidian(v, path.join(root, 'o'), { folders: 'x' }), /tag・folder・none/);
    fs.mkdirSync(path.join(v, 'A, B #1'));
    fs.writeFileSync(path.join(v, 'A, B #1', 'n.md'), '# n');
    const o3 = path.join(root, 'o3');
    importObsidian(v, o3, {});
    const n = notesIn(o3).find(x => C.titleOf(x.text) === 'n');
    assert.match(n.text, /^---\ntags:\n {2}- "A, B #1"\n---\n/);
    assert.deepStrictEqual(C.frontMatter(n.text).tags.map(t => t.name), ['A, B #1']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
