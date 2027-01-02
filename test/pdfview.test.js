'use strict';
/* PDF をその場に表示する: 書き方(![名前](attach:….pdf))の読み方・付け外し、書き出しとコピーとインポート、画面と main.js へのつなぎ込み */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const C = require('../renderer/core');
const M = require('../mdexport');
const { buildAttachTemplate } = require('../contextmenu');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const PDF = 'fedcba9876543210.pdf', IMG = '0123456789abcdef.png';
const embed = '![資料](attach:' + PDF + ')', link = '[資料](attach:' + PDF + ')';

test('![名前](attach:….pdf) は、印の付いたファイルのリンクになる(枠は画面だけが足す)', () => {
  assert.strictEqual(C.md(embed), '<p><a class="att-file att-pdf" href="#" data-att="' + PDF + '" title="資料">資料</a></p>');
  assert.match(C.md(link), /<a class="att-file" href="#"/);
  assert.match(C.md('![](attach:' + PDF + ')'), /title="">PDF<\/a>/);
  assert.match(C.md('![図](attach:' + IMG + ')'), /<img class="att-img"/);   // 画像は今までどおり
  assert.match(C.md('`' + embed + '`'), /<code>!\[資料\]/);
  assert.deepStrictEqual(C.attachRefs(embed + ' ![図](attach:' + IMG + ')'), [{ id: PDF, name: '資料', image: false }, { id: IMG, name: '図', image: true }]);
  assert.strictEqual(C.removeAttachRefs('a\n\n' + embed, PDF).count, 1);
});

test('「ここに表示」「リンクに戻す」は、選んだ1つの ! だけを付け外しする', () => {
  const text = ['x ' + link, '', link + ' と ' + link, '', '[別](attach:0000000000000000.pdf)'].join('\n');
  assert.strictEqual(C.setPdfEmbed(text, PDF, true, 2, 3, 1), ['x ' + link, '', link + ' と ' + embed, '', '[別](attach:0000000000000000.pdf)'].join('\n'));
  assert.strictEqual(C.setPdfEmbed(text, PDF, true, 0, 1, 0).split('\n')[0], 'x ' + embed);
  assert.strictEqual(C.setPdfEmbed(embed, PDF, false, 0, null, 0), link);
  // 付いているものには付けない。無いものは null
  assert.strictEqual(C.setPdfEmbed(embed, PDF, true, 0, null, 0), null);
  assert.strictEqual(C.setPdfEmbed('文', PDF, true, 0, null, 0), null);
  // コード表記の中にも同じ書き方があって番号がずれても、変えられるものを変える
  assert.strictEqual(C.setPdfEmbed(link + ' ' + embed, PDF, false, 0, 1, 0), link + ' ' + link);
});

test('Markdown の書き出し: GitHub はリンク、Obsidian と「書いたまま」は ! のまま。ファイルとして書き出す', () => {
  const conv = mode => M.convert(embed, { mode: mode, url: id => (id === PDF ? 'images/a.pdf' : null), name: () => '資料' }).trim();
  assert.strictEqual(conv('github'), '[資料](images/a.pdf)');
  assert.strictEqual(conv('obsidian'), '![資料](images/a.pdf)');
  assert.strictEqual(conv('plain'), '![資料](images/a.pdf)');
  assert.deepStrictEqual(M.attachments(embed), [{ id: PDF, name: '資料', image: false }]);
});

test('プレビューからのコピー: ! の付いた書き方に戻し、枠の中身は入れない', () => {
  const src = read('renderer/htmlmd.js');
  assert.match(src, /if \(hasCls\(n, 'pdf-box'\)\) return;/);
  assert.match(src, /raw: \(hasCls\(n, 'att-pdf'\) \? '!' : ''\) \+ '\['/);
});

test('右クリックのメニュー: PDF だけに、表示とリンクの切り替えが出る', () => {
  const f = () => {}, base = { copy: f, open: f, show: f, save: f, trash: f };
  const labels = (a, lang) => buildAttachTemplate(false, Object.assign({}, base, a), lang).map(x => x.label || '-');
  assert.deepStrictEqual(labels({ embed: f }), ['ファイルを開く', 'ファイルの場所を開く', '-', 'ここに表示', '-', 'ごみ箱に入れる…']);
  assert.ok(labels({ unembed: f }).includes('リンクに戻す'));
  assert.ok(labels({ embed: f }, 'en').includes('Show Here'));
  assert.ok(!labels({}).some(l => /ここに表示|リンクに戻す/.test(l)));
});

test('画面: 作り直す前に枠をよけて、作り直したあとで戻す。スライドには出さない', () => {
  const app = read('renderer/app.js'), v = read('renderer/pdfview.js');
  assert.match(app, /PdfView\.park\(pv\);\n\s+pv\.innerHTML = md\(/);
  assert.match(app, /lastHydrate = hydrate\(pv, cur\(\)\.id\);\n\s+PdfView\.place\(pv, cur\(\)\.id\);/);
  assert.match(app, /PdfView\.park\(body\);\n\s+body\.innerHTML = '<div class="md">' \+ hvHtml/);
  // append や before で動かすと、iframe は読み直しになる
  assert.match(v, /p\.moveBefore\(b, null\)/);
  assert.match(v, /a\.parentNode\.moveBefore\(box, a\.nextSibling\)/);
  assert.match(v, /if \(a\.closest\('\.slide'\)\) return;/);
  assert.match(read('renderer/styles.css'), /#pdfPark \{[^}]*visibility: hidden; \}/);
});

test('安全: 枠の中は添付の PDF とビューアだけ。画面からはインターネットに接続させない', () => {
  const main = read('main.js'), html = read('renderer/index.html');
  assert.match(html, /connect-src 'none'; frame-src everpad-file:\/\/pdf; base-uri 'none'/);
  const re = new RegExp(/const PDF_FRAME = \/(.+)\/;/.exec(main)[1]);
  assert.ok(re.test('everpad-file://pdf/a/b.pdf/c.pdf'));
  assert.ok(re.test('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html'));
  for (const u of ['https://example.com/', 'file:///C:/a.html', 'everpad-file://f/a/b.png', 'chrome-extension://aaaa/', 'about:blankx', 'data:text/html,x']) assert.ok(!re.test(u), u);
  assert.match(main, /if \(!e\.isMainFrame && !PDF_FRAME\.test\(e\.url\)\) e\.preventDefault\(\);/);
  assert.match(main, /if \(!p \|\| \(pdf && !\/\\\.pdf\$\/i\.test\(p\)\)\) return new Response\('not found', \{ status: 404 \}\);/);
  assert.match(main, /onBeforeRequest\(\{ urls: \['http:\/\/\*\/\*', 'https:\/\/\*\/\*', 'ws:\/\/\*\/\*', 'wss:\/\/\*\/\*'\] \}, \(d, cb\) => cb\(\{ cancel: d\.webContentsId != null \|\| !!d\.frame \}\)\);/);
  // PDF の中のリンクは、枠を操作しているときだけ既定のブラウザで開く
  assert.match(main, /if \(\/\^https\?:\\\/\\\/\/i\.test\(e\.url\) && f && PDF_FRAME\.test\(f\.url\)\) shell\.openExternal\(e\.url\);/);
});

/* ビューアの窓口の代わり。ダウンロードした URL と中身を覚える */
function fakeViewer() {
  const w = { got: [], revoked: [], Blob: class { constructor(p, o) { this.parts = p; this.type = o.type; } }, DOMException: class extends Error { constructor(m, n) { super(m); this.name = n; } } };
  w.URL = { createObjectURL: b => { w.blob = b; return 'blob:' + 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/' + (w.got.length + 1); }, revokeObjectURL: u => w.revoked.push(u) };
  w.document = { createElement: () => ({ click() { w.got.push([this.href, this.download]); } }) };
  return w;
}
const tick = () => new Promise(r => setImmediate(r));

test('ペンの書き込みの保存: 中身を全部ためてからダウンロードし、保存できたときだけ成功にする', async () => {
  const P = require('../pdfsave'), w = fakeViewer();
  P.hook(w);
  const out = await (await w.showSaveFilePicker({ suggestedName: '資料.pdf' })).createWritable();
  await out.write('a');
  await out.write('b');   // 大きい PDF は、分けて書かれる
  assert.deepStrictEqual(w.got, []);
  let end = null;
  out.close().then(() => { end = 'ok'; }, e => { end = e.name; });
  await tick();
  assert.deepStrictEqual([w.got[0][1], w.blob.parts, w.blob.type, end], ['資料.pdf', ['a', 'b'], 'application/pdf', null]);   // 結果が来るまで待つ
  w.everpadSaved('blob:ほかの保存', true);
  await tick();
  assert.strictEqual(end, null);
  w.everpadSaved(w.got[0][0], true);
  await tick();
  assert.deepStrictEqual([end, w.revoked], ['ok', [w.got[0][0]]]);
  // やめたとき・失敗したとき: ビューアが「やめた」として扱う AbortError(書き込みは未保存のまま残る)
  const no = (await (await w.showSaveFilePicker({})).createWritable()).close().catch(e => e.name);
  await tick();
  w.everpadSaved(w.got[1][0], false);
  assert.strictEqual(await no, 'AbortError');
});

test('ペンの書き込みの保存: 受け取るのは、PDF ビューアのダウンロードだけ', () => {
  const P = require('../pdfsave'), main = read('main.js');
  assert.ok(P.isInkDownload('blob:chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/1'));
  for (const u of ['', null, 'blob:chrome-extension://aaaa/1', 'everpad-file://pdf/a/b.pdf/c.pdf', 'blob:file:///1']) assert.ok(!P.isInkDownload(u), String(u));
  // 置き換えは、ビューアの中だけで動く1つの式。結果の知らせは、文字を式に混ぜない
  const w = fakeViewer();
  new Function('window', P.HOOK_SCRIPT)(w);
  assert.strictEqual(typeof w.everpadSaved, 'function');
  let got = null; w.everpadSaved = (...a) => { got = a; };
  new Function('window', P.doneScript('a"); x("', 1))(w);
  assert.deepStrictEqual(got, ['a"); x("', true]);
  assert.match(main, /setPermissionRequestHandler\(\(_wc, _perm, cb\) => cb\(false\)\)/);
  assert.match(main, /if \(f && pdfsave\.isViewer\(f\.url\)\) f\.executeJavaScript\(pdfsave\.HOOK_SCRIPT\)/);
  // どの PDF の書き込みか・保存していない書き込みがあるか
  w.everpadSaving = u => u === 'a"b';
  assert.strictEqual(new Function('window', 'return ' + P.askScript('a"b'))(w), true);
  assert.strictEqual(new Function('window', 'return ' + P.askScript('c'))({}), false);
  assert.deepStrictEqual(P.attachOf('everpad-file://pdf/20270102-100000-a1/' + PDF + '/%E8%B3%87%E6%96%99.pdf#view=FitH'), { note: '20270102-100000-a1', file: PDF });
  for (const u of ['', null, 'everpad-file://f/a/b/c', 'https://pdf/a/b/c', 'everpad-file://pdf/%E0%A4%A/b/c']) assert.strictEqual(P.attachOf(u), null, String(u));
  assert.ok(JSON.parse(read('package.json')).build.files.includes('pdfsave.js'));
});

test('書き込みを保存しないまま閉じるときは、確かめる(黙って閉じないままにしない)', () => {
  const main = read('main.js'), i18n = read('renderer/i18n.js');
  assert.match(main, /on\('will-prevent-unload', e => \{\n\s+if \(!closing\) \{ e\.preventDefault\(\); return; \}/);
  assert.match(main, /if \(r === 0\) e\.preventDefault\(\); else \{ closing = false; quitting = false; \}/);
  for (const k of ['pdfInkQ', 'pdfInkDetail', 'pdfInkClose']) assert.strictEqual(i18n.split('    ' + k + ': ').length, 3, k);
});

test('メモの PDF を置き換える: 新しい添付にして、本文のリンクだけを付け替える(元のファイルは上書きしない)', () => {
  const to = '00112233aabbccdd.pdf', main = read('main.js'), app = read('renderer/app.js');
  assert.strictEqual(C.replaceAttachId(embed + '\n' + link + ' [別](attach:0000000000000000.pdf)', PDF, to), '![資料](attach:' + to + ')\n[資料](attach:' + to + ') [別](attach:0000000000000000.pdf)');
  const f = main.slice(main.indexOf('async function saveInkPdf'), main.indexOf('async function pdfLeave'));
  assert.match(f, /const item = saveAttachment\(at\.note, name, fs\.readFileSync\(file\)\);/);
  // 履歴の表示と読み取り専用では、書き込みをメモに保存できないわけを知らせて、別のファイルにだけ保存できる
  assert.match(f, /const why = ui\.hist \? 'pdfInkWhyHist' : store\.readOnly \? 'pdfInkWhyDir' : at && store\.isReadOnly\(at\.note\) \? 'pdfInkWhyNote' : '';\n\s+if \(why\) \{/);
  assert.match(f, /if \(r\.response !== 0\) return false;\n\s+\} else if \(at && /);
  assert.ok(!/attachmentPath\([^)]*\), /.test(f));
  // 続けて書き込んでも、いまの本文の添付を置き換える
  assert.match(app, /const from = PdfView\.current\(n\.id, r\.from\), before = n\.text, text = replaceAttachId\(before, from, r\.to\);/);
});

test('別のメモに移る前に、PDF の書き込みを確かめる', () => {
  const app = read('renderer/app.js'), main = read('main.js'), i18n = read('renderer/i18n.js');
  assert.strictEqual(app.split("if (id !== S.active && (!(await pdfLeave()) || tok !== selTok)) return").length, 3);   // 一覧・検索結果
  assert.match(app, /async function createNote\(\) \{\n.*\n\s+if \(!\(await pdfLeave\(\)\)\) return;/);
  assert.match(app, /if \(id === S\.active \|\| !\(await pdfLeave\(\)\)\) return;/);
  assert.match(main, /if \(!\(await pdfLeave\(\)\)\) return;\n\s+let r;\n\s+try \{ r = openStoreAt\(dir\); \}/);   // 保存先の切り替え
  for (const k of ['pdfInkLeaveDetail', 'pdfInkDiscard', 'pdfInkSaveQ', 'pdfInkSaveDetail', 'pdfInkReplace', 'pdfInkSaveAs', 'pdfInkReplaced', 'pdfInkSame', 'pdfInkOtherQ', 'pdfInkWhyNote', 'pdfInkWhyDir', 'pdfInkWhyHist']) assert.strictEqual(i18n.split('    ' + k + ': ').length, 3, k);
});

test('大きさ: A4 縦が 100% で収まる幅までで、1ページ全体が入る高さ', () => {
  const css = /\.md \.pdf-box \{([^}]*)\}/.exec(read('renderer/styles.css'))[1];
  assert.match(css, /box-sizing: content-box; max-width: 794px;/);
  assert.match(css, /aspect-ratio: 210 \/ 297; padding: 66px 25px var\(--pdf-foot, 0px\) 0;/);
});
