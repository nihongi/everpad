'use strict';
/*
 * ブラウザで保存した Web ページのファイルを読む(「ファイル」→「インポート…」)。
 *
 *   MHTML(.mhtml・.mht): Chrome・Edge の「ウェブページ、1 つのファイル」。HTML と画像が1つのファイルに入っている
 *   HTML(.html・.htm)  : 「ウェブページ、完全」(画像は隣の「〜_files」フォルダ)や、画像を data: で埋め込んだ1つのファイル
 *
 * ここでするのは、ファイルから HTML の文字・元の URL・保存した日時と、画像を取り出すことだけ。
 * 本文の選び出しと Markdown への変換は画面側(renderer/webpage.js)で行う。スクリプトは実行しない。
 *
 * 画像は、ファイルの中か、.html と同じフォルダかその下にあるものだけを読む(../ や絶対パスの、手元のほかのファイルは読まない)。
 * インターネットには接続しない。種類は名前でなく中身で見分ける(png・jpg・gif・webp・bmp・avif だけ)。
 */
const fs = require('fs');
const path = require('path');
const { attachmentId, MAX_ATTACH } = require('./store');
const { decodeText } = require('./textcodec');

const MAX_PAGE = 200 * 1024 * 1024;    // ページのファイルの大きさ
const MAX_FILES = 200;                 // 取り込む画像の数と、合わせた大きさ(mdimages.js と同じ)
const MAX_TOTAL = 500 * 1024 * 1024;
const MAX_PARTS = 5000, MAX_DEPTH = 5;

const isMhtml = file => /\.(mhtml|mht)$/i.test(file);
const isHtml = file => /\.(html|htm)$/i.test(file);
const isWebPage = file => isMhtml(file) || isHtml(file);

/* ---------- 文字コード ---------- */
function tryDecode(label, buf, fatal) {
  try { return new TextDecoder(label, { fatal: !!fatal }).decode(buf); } catch (e) { return null; }
}
// HTML の文字: BOM、指定(MHTML の Content-Type)、<meta charset>、の順に決め、無ければ中身から見分ける
function decodeHtml(buf, charset) {
  const bom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? 'utf-8' : buf[0] === 0xff && buf[1] === 0xfe ? 'utf-16le' : buf[0] === 0xfe && buf[1] === 0xff ? 'utf-16be' : '';
  if (bom) return tryDecode(bom, buf);
  const meta = /<meta\b[^>]*?charset\s*=\s*["']?\s*([\w-]+)/i.exec(buf.subarray(0, 8192).toString('latin1'));
  for (const label of [charset, meta && meta[1]]) {
    if (!label) continue;
    // 宣言が UTF-8 なのに中身が違うページもあるので、UTF-8 だけは読めることを確かめる
    const s = tryDecode(label, buf, /^utf-?8$/i.test(label));
    if (s != null) return s;
  }
  const r = decodeText(buf);
  return r.ok ? r.text : tryDecode('utf-8', buf);
}

/* ---------- MHTML ---------- */
function parseHeaders(s) {
  const h = {};
  for (const line of s.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const m = /^([!-9;-~]+)\s*:\s*(.*)$/.exec(line);
    if (m && h[m[1].toLowerCase()] == null) h[m[1].toLowerCase()] = m[2].trim();
  }
  return h;
}
const param = (v, name) => { const m = new RegExp(';\\s*' + name + '\\s*=\\s*(?:"([^"]*)"|([^\\s;]+))', 'i').exec(v || ''); return m ? (m[1] != null ? m[1] : m[2]) : ''; };
// 見出しと中身の境(空行)で分ける
function splitHead(buf) {
  const a = buf.indexOf('\r\n\r\n'), b = buf.indexOf('\n\n');
  if (a < 0 && b < 0) return null;
  const crlf = a >= 0 && (b < 0 || a < b), at = crlf ? a : b;
  return { head: parseHeaders(buf.subarray(0, at).toString('latin1')), body: buf.subarray(at + (crlf ? 4 : 2)) };
}
function splitParts(buf, boundary) {
  const mark = Buffer.from('--' + boundary, 'latin1'), out = [];
  let from = -1, at = 0;
  for (;;) {
    const i = buf.indexOf(mark, at);
    if (i < 0) { if (from >= 0) out.push(buf.subarray(from)); break; }
    at = i + mark.length;
    if (i > 0 && buf[i - 1] !== 0x0a) continue;   // 行の初めにあるものだけが区切り
    if (from >= 0) out.push(buf.subarray(from, Math.max(from, i - (buf[i - 2] === 0x0d ? 2 : 1))));
    if (buf[at] === 0x2d && buf[at + 1] === 0x2d) break;   // --区切り-- で終わり
    const nl = buf.indexOf(0x0a, at);
    if (nl < 0 || out.length >= MAX_PARTS) break;
    from = nl + 1;
  }
  return out;
}
function decodeBody(body, enc) {
  enc = (enc || '').toLowerCase();
  if (enc === 'base64') return Buffer.from(body.toString('latin1'), 'base64');
  if (enc === 'quoted-printable') {
    const s = body.toString('latin1').replace(/[ \t]*=\r?\n/g, m => m.replace(/=\r?\n$/, '')).replace(/=([0-9A-Fa-f]{2})/g, (m, x) => String.fromCharCode(parseInt(x, 16)));
    return Buffer.from(s, 'latin1');
  }
  return body;
}
/* MHTML → { html, url, date, find(参照) → 画像の Buffer か null }。MHTML でなければ null */
function parseMhtml(buf) {
  const top = splitHead(buf);
  if (!top) return null;
  const leaves = [];
  const walk = (head, body, depth) => {
    const type = head['content-type'] || '';
    if (/^multipart\//i.test(type)) {
      const b = param(type, 'boundary');
      if (!b || depth > MAX_DEPTH) return;
      for (const p of splitParts(body, b)) { const x = splitHead(p); if (x && leaves.length < MAX_PARTS) walk(x.head, x.body, depth + 1); }
      return;
    }
    leaves.push({ type: type.split(';')[0].trim().toLowerCase(), charset: param(type, 'charset'), enc: head['content-transfer-encoding'], loc: head['content-location'] || '', cid: (head['content-id'] || '').replace(/^<|>$/g, ''), body: body });
  };
  walk(top.head, top.body, 0);
  const start = param(top.head['content-type'], 'start').replace(/^<|>$/g, '');
  const htmls = leaves.filter(p => p.type === 'text/html' || p.type === 'application/xhtml+xml');
  const root = (start && htmls.find(p => p.cid === start)) || htmls[0];
  if (!root) return null;
  const by = new Map();
  for (const p of leaves) {
    if (p === root) continue;
    if (p.loc) for (const k of [p.loc, p.loc.split('#')[0]]) if (!by.has(k)) by.set(k, p);
    if (p.cid && !by.has('cid:' + p.cid)) by.set('cid:' + p.cid, p);
  }
  const find = ref => {
    const p = by.get(ref) || by.get(String(ref).split('#')[0]);
    if (!p) return null;
    if (!p.data) p.data = decodeBody(p.body, p.enc);
    return { key: p, buf: p.data };
  };
  const url = [top.head['snapshot-content-location'], root.loc].find(u => /^https?:\/\//i.test(u || '')) || '';
  return { html: decodeHtml(decodeBody(root.body, root.enc), root.charset), url: url, date: Date.parse(top.head.date || '') || 0, find: find };
}

/* ---------- HTML ---------- */
// ブラウザや拡張機能が書いておく、元の URL と日時の注釈
function savedFrom(html) {
  const head = html.slice(0, 20000);
  const chrome = /<!--\s*saved from url=\(\d+\)(https?:\/\/\S+?)\s*-->/i.exec(head);
  if (chrome) return { url: chrome[1], date: 0 };
  const single = /<!--[^>]*?SingleFile[\s\S]{0,40}?\burl:\s*(https?:\/\/\S+)\s+saved date:\s*([^\n]+?)\s*(?:\n|-->)/i.exec(head);
  if (single) return { url: single[1], date: Date.parse(single[2]) || 0 };
  return { url: '', date: 0 };
}
function inside(child, parent) {
  const rel = path.relative(parent, child);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}
// 参照(相対パス)→ 同じフォルダかその下のファイル。だめなら null
function localFile(base, ref) {
  const r = String(ref || '').trim();
  if (!r || /^[a-z][a-z0-9+.-]*:/i.test(r) || /^[\\/]/.test(r) || path.isAbsolute(r)) return null;
  const cut = r.split(/[?#]/)[0], names = [cut, r];
  for (const x of [cut, r]) { try { names.unshift(decodeURIComponent(x)); } catch (e) { /* そのまま */ } }
  for (const n of names) {
    try {
      const p = fs.realpathSync(path.resolve(base, n));
      if (inside(p, base) && fs.statSync(p).isFile()) return p;
    } catch (e) { /* 次 */ }
  }
  return null;
}

/* ---------- 画像 ---------- */
// 中身から種類(拡張子)と、分かれば大きさ
function sniffImage(b) {
  const at = (i, s) => b.length >= i + s.length && b.toString('latin1', i, i + s.length) === s;
  if (b.length < 12) return null;
  if (b[0] === 0x89 && at(1, 'PNG')) return { ext: 'png', w: b.length >= 24 ? b.readUInt32BE(16) : 0, h: b.length >= 24 ? b.readUInt32BE(20) : 0 };
  if (at(0, 'GIF8')) return { ext: 'gif', w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: 'jpg', w: 0, h: 0 };
  if (at(0, 'RIFF') && at(8, 'WEBP')) return { ext: 'webp', w: 0, h: 0 };
  if (at(0, 'BM') && b.length > 26) return { ext: 'bmp', w: 0, h: 0 };
  if (at(4, 'ftyp') && /avi[fs]/.test(b.toString('latin1', 8, 32))) return { ext: 'avif', w: 0, h: 0 };
  return null;
}
// SVG か(画面側で PNG にする)。先頭の宣言・注釈は飛ばす
const isSvg = b => /^\s*(?:<\?xml[^>]*>|<!DOCTYPE[^>]*>|<!--[\s\S]*?-->|\s)*<svg[\s>]/i.test(b.toString('latin1', b[0] === 0xef ? 3 : 0, 4096));
const MAX_SVG = 5 * 1024 * 1024;
/* 画像の取り出し口。page は readPage の結果。pick(候補の並び)は、最初に見つかった画像の { id } を返す
   (目に見えない 1〜2 ピクセルの画像なら { tiny: true }、SVG なら { svg: base64 }、無ければ null)。取り込む画像は files に入る */
function imagePicker(page) {
  const files = [], seen = new Map();
  let total = 0;
  const load = ref => {
    const s = String(ref || '');
    const m = /^data:image\/[a-z0-9.+-]+;base64,/i.exec(s);
    if (m) return { key: s, buf: Buffer.from(s.slice(m[0].length), 'base64') };
    if (page.find) { const r = page.find(s); if (r) return r; }
    if (page.dir) {
      const p = localFile(page.dir, s);
      if (p && fs.statSync(p).size <= MAX_ATTACH) return { key: p, buf: fs.readFileSync(p) };
    }
    return null;
  };
  const one = ref => {
    let r = null;
    try { r = load(ref); } catch (e) { r = null; }
    if (!r) return null;
    if (seen.has(r.key)) return seen.get(r.key);
    let out = null;
    const t = sniffImage(r.buf);
    if (t && t.w && t.w <= 2 && t.h <= 2) out = { tiny: true };
    else if (t && r.buf.length <= MAX_ATTACH && files.length < MAX_FILES && total + r.buf.length <= MAX_TOTAL) {
      const name = 'image.' + t.ext, id = attachmentId(name, r.buf);
      if (!files.some(f => f.id === id)) { files.push({ name: name, id: id, buf: r.buf }); total += r.buf.length; }
      out = { id: id };
    }
    else if (!t && r.buf.length <= MAX_SVG && isSvg(r.buf)) out = { svg: r.buf.toString('base64') };
    seen.set(r.key, out);
    return out;
  };
  return {
    files: files,
    pick: refs => {
      let tiny = null;
      for (const ref of Array.isArray(refs) ? refs.slice(0, 20) : []) { const r = one(ref); if (r && !r.tiny) return r; if (r) tiny = r; }
      return tiny;
    }
  };
}

/* ファイル → { html, url, date, find | dir }。Web ページとして読めなければ null(大きさは呼び出し側が確かめる) */
function readPage(file) {
  const buf = fs.readFileSync(file);
  let page;
  if (isMhtml(file)) page = parseMhtml(buf);
  else {
    const html = decodeHtml(buf, '');
    page = html == null || !/<[a-z!]/i.test(html) ? null : Object.assign({ html: html, dir: fs.realpathSync(path.dirname(file)) }, savedFrom(html));
  }
  if (!page || !page.html) return null;
  if (!page.date) page.date = Math.round(fs.statSync(file).mtimeMs);
  return page;
}

module.exports = { MAX_PAGE, isWebPage, isHtml, isMhtml, readPage, parseMhtml, decodeHtml, savedFrom, sniffImage, imagePicker };
