'use strict';
/* ブラウザで保存した Web ページ(MHTML・HTML)のインポート: webimport.js、renderer/webpage.js の文字だけの処理と、つなぎ込み。
   本文の選び出し(Readability)と DOM の処理は画面が要るので、ここでは確かめない */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const W = require('../webimport.js');
const P = require('../renderer/webpage.js');
const I18N = require('../renderer/i18n.js');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const CR = String.fromCharCode(13, 10);

const png = (w, h, extra) => { const b = Buffer.alloc(40 + (extra || 0), 7); Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]).copy(b); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
const mhtml = (parts, head) => Buffer.from([
  'From: <Saved by Blink>', 'Snapshot-Content-Location: https://example.com/a/page.html', 'Date: Sun, 27 Dec 2026 01:02:03 +0900', 'MIME-Version: 1.0',
  ...(head || ['Content-Type: multipart/related;', '\ttype="text/html";', '\tboundary="----Bnd--x"']), '',
  ...parts.flatMap(p => ['------Bnd--x', ...p.head, '', p.body]), '------Bnd--x--', ''].join(CR), 'latin1');
const qp = s => [...Buffer.from(s, 'utf8')].map(b => (b === 61 || b > 126 ? '=' + b.toString(16).toUpperCase().padStart(2, '0') : String.fromCharCode(b))).join('');
const tmp = fn => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'everpad-web-')); try { return fn(d); } finally { fs.rmSync(d, { recursive: true, force: true }); } };

test('MHTML: 本文・元の URL・保存した日時・画像(URL と cid)を読む', () => {
  const pic = png(30, 20), pic2 = png(40, 20);
  const r = W.parseMhtml(mhtml([
    { head: ['Content-Type: text/html', 'Content-Transfer-Encoding: quoted-printable', 'Content-Location: https://example.com/a/page.html'], body: qp('<html><body><p>日本語 a=b') + '=' + CR + qp('つづき</p></body></html>') },
    { head: ['Content-Type: image/png', 'Content-Transfer-Encoding: base64', 'Content-Location: https://example.com/i/a.png?x=1'], body: pic.toString('base64').replace(/.{20}/g, '$&' + CR) },
    { head: ['Content-Type: image/png', 'Content-Transfer-Encoding: base64', 'Content-ID: <p1@x>'], body: pic2.toString('base64') }]));
  assert.strictEqual(r.html, '<html><body><p>日本語 a=bつづき</p></body></html>');
  assert.strictEqual(r.url, 'https://example.com/a/page.html');
  assert.strictEqual(r.date, Date.parse('2026-12-26T16:02:03Z'));
  assert.ok(r.find('https://example.com/i/a.png?x=1').buf.equals(pic));
  assert.ok(r.find('cid:p1@x').buf.equals(pic2));
  assert.strictEqual(r.find('https://example.com/other.png'), null);
});

test('MHTML: Content-Type の文字コード(Shift_JIS)、入れ子の multipart、改行が LF だけのファイル。MHTML でないものは null', () => {
  const sj = Buffer.from([0x93, 0xfa, 0x96, 0x7b]);   // 日本
  const src = mhtml([{ head: ['Content-Type: multipart/alternative; boundary="in"'], body: ['--in', 'Content-Type: text/html; charset=shift_jis', '', '<p>' + sj.toString('latin1') + '</p>', '--in--'].join(CR) }]);
  assert.strictEqual(W.parseMhtml(src).html, '<p>日本</p>');
  const lf = Buffer.from(src.toString('latin1').split(CR).join('\n'), 'latin1');
  assert.strictEqual(W.parseMhtml(lf).html, '<p>日本</p>');
  for (const bad of ['', 'ただの文字', 'Content-Type: text/plain\n\nabc', 'Content-Type: multipart/related\n\nabc']) assert.strictEqual(W.parseMhtml(Buffer.from(bad)), null, bad);
});

test('EverPad が書き出した MHTML も読める', () => {
  const X = require('../pageexport.js');
  const pic = png(30, 20);
  const r = W.parseMhtml(X.buildMhtml({ title: 'メモ', html: '<p>日本語</p><img src="cid:a@everpad">', parts: [{ cid: 'a@everpad', type: 'image/png', data: pic }], date: new Date(1700000000000) }));
  assert.strictEqual(r.html, '<p>日本語</p><img src="cid:a@everpad">');
  assert.strictEqual(r.date, 1700000000000);
  assert.ok(r.find('cid:a@everpad').buf.equals(pic));
});

test('HTML: 文字コード(BOM・meta・中身)と、ブラウザが書いた元の URL', () => {
  assert.strictEqual(W.decodeHtml(Buffer.concat([Buffer.from('<meta charset="Shift_JIS"><p>'), Buffer.from([0x93, 0xfa, 0x96, 0x7b])])), '<meta charset="Shift_JIS"><p>日本');
  assert.strictEqual(W.decodeHtml(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('<p>日本')])), '<p>日本');
  // UTF-8 と宣言していても、中身が Shift_JIS なら中身に合わせる
  assert.match(W.decodeHtml(Buffer.concat([Buffer.from('<meta charset=utf-8><p>'), Buffer.from([0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea])])), /日本語$/);
  assert.strictEqual(W.savedFrom('<!DOCTYPE html>\n<!-- saved from url=(0026)https://example.com/a?b=1 -->\n<html>').url, 'https://example.com/a?b=1');
  const s = W.savedFrom('<!DOCTYPE html> <html><!--\n Page saved with SingleFile \n url: https://example.com/x \n saved date: Sun Dec 27 2026 10:00:00 GMT+0900 (Japan Standard Time)\n-->');
  assert.deepStrictEqual(s, { url: 'https://example.com/x', date: Date.parse('2026-12-27T01:00:00Z') });
  assert.deepStrictEqual(W.savedFrom('<html>'), { url: '', date: 0 });
});

test('HTML「完全」: 隣のフォルダの画像だけを読む(../・絶対パス・file: は読まない)。種類は中身で見分ける', () => tmp(d => {
  const page = path.join(d, 'in', 'ページ.html'), dir = path.join(d, 'in', 'ページ_files');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(page, '<meta charset="utf-8"><p>本文</p>');
  fs.writeFileSync(path.join(d, 'secret.png'), png(50, 50, 9));
  fs.writeFileSync(path.join(dir, 'a b.png'), png(60, 50));
  fs.writeFileSync(path.join(dir, 'photo'), Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]));   // 拡張子の無い画像
  fs.writeFileSync(path.join(dir, 'dot.gif'), Buffer.concat([Buffer.from('GIF89a'), Buffer.from([1, 0, 1, 0]), Buffer.alloc(20)]));
  fs.writeFileSync(path.join(dir, 'x.png'), 'これは画像でない、ただの文字のファイルです');
  fs.writeFileSync(path.join(dir, 'z.svg'), '<?xml version="1.0"?>\n<!-- c -->\n<svg xmlns="http://www.w3.org/2000/svg"/>');
  const p = W.readPage(page), k = W.imagePicker(p);
  assert.ok(p.date > 0);
  assert.match(k.pick(['./' + encodeURIComponent('ページ_files') + '/a%20b.png']).id, /^[0-9a-f]{16}\.png$/);
  assert.match(k.pick(['ページ_files/photo']).id, /\.jpg$/);
  assert.deepStrictEqual(k.pick(['ページ_files/dot.gif']), { tiny: true });
  assert.ok(k.pick(['ページ_files/z.svg']).svg);
  for (const bad of ['../secret.png', path.join(d, 'secret.png'), 'file:///' + path.join(d, 'secret.png').split(path.sep).join('/'), '/secret.png', 'ページ_files/x.png', 'ページ_files/none.png', 'https://example.com/a.png', '', null]) assert.strictEqual(k.pick([bad]), null, String(bad));
  // 初めの候補が無ければ次の候補。同じ画像は1つだけ入れる
  assert.strictEqual(k.pick(['https://example.com/a.png', 'ページ_files/a b.png']).id, k.files[0].id);
  assert.strictEqual(k.files.length, 2);
  // 埋め込みの画像(data:)
  assert.match(k.pick(['data:image/png;base64,' + png(9, 9).toString('base64')]).id, /\.png$/);
}));

test('画像の候補: srcset の大きいものから、遅れて読み込む画像の URL、元のページから決めた URL', () => {
  assert.deepStrictEqual(P.srcsetUrls('a.jpg 480w, b.jpg 1200w,c,d.jpg 800w'), ['b.jpg', 'c,d.jpg', 'a.jpg']);
  assert.deepStrictEqual(P.srcsetUrls('x.png, y.png 2x'), ['y.png', 'x.png']);
  assert.deepStrictEqual(P.srcsetUrls(''), []);
  assert.deepStrictEqual(P.imageRefs({ src: 's.png', srcset: '/l.png 2x', lazy: ['', 'https://cdn.example.com/z.png'] }, 'https://example.com/a/b'),
    ['/l.png', 'https://example.com/l.png', 'https://cdn.example.com/z.png', 's.png', 'https://example.com/a/s.png']);
  assert.strictEqual(P.absUrl('x.png', ''), '');
  assert.strictEqual(P.absUrl('//cdn.example.com/x.png', 'https://example.com/'), 'https://cdn.example.com/x.png');
});

test('題名: サイト名を外すのは、前の部分が大見出しと同じときだけ', () => {
  assert.strictEqual(P.shortTitle('台風とは | 気象庁', ['台風とは']), '台風とは');
  assert.strictEqual(P.shortTitle('Mount Fuji - Wikipedia', ['Mount Fuji']), 'Mount Fuji');
  assert.strictEqual(P.shortTitle('Mount Fuji climbing - Wikipedia', ['Mount Fuji']), 'Mount Fuji climbing - Wikipedia');
  assert.strictEqual(P.shortTitle('GitHub - a/b: c', ['b']), 'GitHub - a/b: c');
});

test('つなぎ込み: 取り込み方を尋ね、画面には合言葉だけを渡す。インターネットに接続しない', () => {
  const main = read('main.js'), pre = read('preload.js'), app = read('renderer/app.js'), web = read('renderer/webpage.js'), pkg = JSON.parse(read('package.json'));
  assert.match(main, /else if \(webImport\.isWebPage\(file\) && !webMode\) continue;/);
  assert.match(main, /ipcMain\.handle\('import:webImages', \(e, token, lists\) => \{\n  if \(!fromOurWindow\(e\)/);
  assert.match(pre, /webImages: \(token, lists\) => ipcRenderer\.invoke\('import:webImages', token, lists\)/);
  assert.match(app, /if \(it\.kind === 'web' && !\(await webText\(it\)\)\)/);
  assert.match(web, /unwrapLayoutTables\(doc\); for \(const t of doc\.querySelectorAll\('table'\)\) markHeadRow\(t\);/);   // 配置用の表を外してから、本物の表を読む
  assert.ok(pkg.build.files.includes('webimport.js'));
  for (const s of ['prestart', 'predist', 'predist:store']) assert.match(pkg.scripts[s], /node tools\/vendor-readability\.js/, s);
  assert.ok(pkg.devDependencies['@mozilla/readability']);
  assert.match(web, /s\.src = 'vendor\/readability\/Readability\.js'/);
  assert.ok(!/vendor\/readability/.test(read('renderer/index.html')), 'Web ページを取り込むときだけ読み込む');
  assert.match(read('renderer/index.html'), /img-src 'self' data: everpad-file:; font-src 'self'; connect-src 'none'/);
  for (const f of ['webimport.js', 'renderer/webpage.js']) assert.ok(!/\bfetch\(|https?\.get|XMLHttpRequest/.test(read(f)), f);
  for (const k of ['impWebQ', 'impWebDetail', 'impWebRawDetail', 'impWebMain', 'impWebAll', 'impWebRaw', 'impWebBroken', 'impWebFrom', 'impWebSaved', 'impWebDone', 'impWebRemote', 'impWebWhole', 'impFilterWeb']) {
    for (const l of ['ja', 'en']) assert.ok(I18N.t(l, k, { n: 2, name: 'a', url: 'u', when: 'w' }) !== k, l + ' ' + k);
  }
});
