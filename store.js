'use strict';
/*
 * ファイル保存層(Electronに依存しないので、Node.jsだけでテストできる)
 *
 * 1つのメモ = 保存先フォルダの中の2つのファイル
 *   <id>.jsonl  編集履歴の本体。1行目がヘッダー、2行目以降は1回の編集 [位置, 消した文字列, 入れた文字列, 時刻(ms)]。
 *               追記だけで更新するので、書き込み中にアプリが落ちても過去の履歴は壊れない。
 *               古い履歴を削除したメモは、ヘッダーに base(削除した版の数)と pruned(削除した日時)を持ち、
 *               最初の編集が「残した最も古い版の本文を位置0に入れる」になる。版の番号は base + 編集の個数で、削除しても変わらない。
 *               古い EverPad は base を知らないので読み飛ばし、版数が少なく見えるだけで、そのまま読み書きできる。
 *               読み取り専用のメモは、ヘッダーに ro: true を持つ(古い EverPad はこの項目を無視するので、普通に編集できる)。
 *   <id>.md     最新の本文。他のアプリから読むための控えで、読み込みには使わない。
 *   <id>.files/ 貼り付けた画像・添付ファイル。<ハッシュ16桁><拡張子> という名前で、同じ内容は1つだけ保存する。
 *               本文から消しても履歴に残っているので、ふだんは削除しない。ごみ箱に入れるのは、メモごと削除するとき、
 *               編集画面で添付を「ごみ箱に入れる」を選んだとき、古い履歴を削除して、残る版のどこにも出てこなくなったときだけ。
 * このほか保存先には、一覧の索引(.everpad-index.json)と、ブックマーク(.everpad-bookmarks.json。形は renderer/bmtree.js)を置く。
 */
const fs = require('fs');
const crypto = require('crypto');
const core = require('./renderer/core');
/* 画面に出すときは code で訳す(main.js)。message は日本語のまま */
function storeError(code, message) { const e = new Error(message); e.code = code; return e; }
const path = require('path');

const INDEX_NAME = '.everpad-index.json';
const BOOKMARKS_NAME = '.everpad-bookmarks.json';   // ブックマーク(renderer/bmtree.js の形)
const MAX_BOOKMARKS_FILE = 8 * 1024 * 1024;
const INDEX_VERSION = 6;   // 2: 題名が無いメモの title を '' にした 3: base(削除した版の数)を加え、n を版数(base + 編集の個数)にした 4: ro(読み取り専用)を加えた 5: tags(フロントマターのタグ)を加え、題名をフロントマターの後ろから取るようにした 6: フロントマターの title を題名にした
const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const MAX_ATTACH = 50 * 1024 * 1024;
const FILEID_RE = /^[0-9a-f]{16}(\.[a-z0-9]{1,8})?$/;
const validFileId = f => typeof f === 'string' && FILEID_RE.test(f);
/* 添付の名前(本文に attach:<名前> と書く): 中身の SHA-256 の先頭16桁と、元の名前の拡張子(小文字)。同じ中身なら同じ名前 */
function attachmentId(name, buf) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(typeof name === 'string' ? name : '');
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16) + (m ? '.' + m[1].toLowerCase() : '');
}
const validId = id => typeof id === 'string' && ID_RE.test(id);
/* 索引にタグ(フロントマターの tags)を持つ。無いメモには項目を作らない(索引を小さく保つ) */
function setTags(e, text) { const t = core.tagsOf(text); if (t.length) e.tags = t; else delete e.tags; }
/* 本文の文字数(改行を含まない。ステータスバーの「全体: N文字」と同じ数え方)。一覧の「文字数」の並べ替えに使う */
// (for…of で1文字ずつ取り出すより速い数え方。サロゲートペアは1文字、対になっていないサロゲートも1文字で、for…of と同じ数になる)
function charLen(text) {
  let c = 0;
  for (let i = 0; i < text.length; i++) {
    const u = text.charCodeAt(i);
    if (u === 10) continue;
    if (u >= 0xDC00 && u <= 0xDFFF && i > 0) { const p = text.charCodeAt(i - 1); if (p >= 0xD800 && p <= 0xDBFF) continue; }
    c++;
  }
  return c;
}
const validOp = o =>
  Array.isArray(o) && o.length === 4 &&
  Number.isInteger(o[0]) && o[0] >= 0 &&
  typeof o[1] === 'string' && typeof o[2] === 'string' &&
  typeof o[3] === 'number' && Number.isFinite(o[3]);

function applyWire(text, o) { return text.slice(0, o[0]) + o[2] + text.slice(o[0] + o[1].length); }
/* 最初の k 個(省略ならすべて)の編集を当てた本文。かたまりで持つ本文(core.ChunkText)で当て直すので、長い履歴でも速い */
function wireText(ops, k) {
  const b = new core.ChunkText('');
  const n = k == null ? ops.length : k;
  for (let i = 0; i < n; i++) { const o = ops[i]; b.apply(o[0], o[1].length, o[2]); }
  return b.toString();
}
const validBase = b => Number.isInteger(b) && b >= 0;
const baseOf = head => (head && validBase(head.base) ? head.base : 0);

/* 古い履歴を削除した後の編集の並び。k = 残す最も古い版(編集の個数で数えた位置)。
   最初の k 個の編集を「版 k の本文を位置0に入れる」1つにまとめる(時刻は版 k のまま) */
function pruneOps(ops, k) {
  return [[0, '', wireText(ops, k), ops[k - 1][3]]].concat(ops.slice(k));
}

/* どれかの版の本文に出てくる添付(attach: の後のハッシュ16桁)の集まり。
   新しく現れる参照は必ず編集した位置にかかるので、編集の前後 23文字(attach: とハッシュの長さ)だけを調べる */
const ATT_RE = /attach:([0-9a-f]{16})/g;
function attachHashes(ops) {
  const set = new Set();
  const text = new core.ChunkText('');
  for (const o of ops) {
    text.apply(o[0], o[1].length, o[2]);
    const lo = Math.max(0, o[0] - 23), hi = Math.min(text.length, o[0] + o[2].length + 23);
    const seg = text.slice(lo, hi);
    ATT_RE.lastIndex = 0;
    let m;
    while ((m = ATT_RE.exec(seg))) set.add(m[1]);
  }
  return set;
}

/* ログ全文を読み、先頭から有効な行だけを取り出す */
function parseLog(raw) {
  const lines = raw.split('\n');
  let head = null;
  const ops = [];
  let bad = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === '') continue;
    let v;
    try { v = JSON.parse(line); } catch (e) { bad = true; break; }
    if (!head) {
      if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.id === 'string' && Number.isFinite(v.c)) head = v;
      else { bad = true; break; }
    } else if (validOp(v)) ops.push(v);
    else { bad = true; break; }
  }
  return { head, ops, bad, endsWithNewline: raw === '' || raw.endsWith('\n') };
}

/* ---- ほかの EverPad との食い違いを防ぐ ----
   保存先を OneDrive などで共有すると、別の PC の EverPad が同じメモを書き換え、それが同期で届くことがある。
   画面が持っている本文は読み込んだときのままなので、そこに編集を書き足すと、編集の位置がずれた履歴になる。
   そこで、画面に渡した(読み込んだ)ときと、自分が書いたあとの履歴ファイルの大きさと更新時刻を覚えておき、
   書き足す前に今のファイルと比べる。違っていれば書き足さず、changed のエラーにする(画面側が、編集を別のメモに残す)。
   readOnly(保存先を読み取り専用で開いている)のときは、保存先に何も書かない(壊れた行の修復と索引も書かない)。
   touched は、この起動で書いたメモの履歴ファイルの大きさ(削除したメモは null)。編集を手放すときに印に書く(datalock.js) */
class Store {
  constructor(dir) { this.dir = dir; this.readOnly = false; this._known = new Map(); this.touched = new Map(); }

  init() {
    fs.mkdirSync(this.dir, { recursive: true });
    if (!this.readOnly) fs.accessSync(this.dir, fs.constants.W_OK);
  }

  _writable() { if (this.readOnly) throw storeError('dirReadOnly', '保存先を読み取り専用で開いています'); }
  /* 書いたあと(または画面に渡したとき)のファイルの状態を覚える */
  _track(id, wrote) {
    const st = this._stat(id);
    if (st) this._known.set(id, st); else this._known.delete(id);
    if (wrote) this.touched.set(id, st ? st.size : null);
  }
  /* 画面が持っている内容のあとに、ほかから書き換えられたか。'changed'・'gone'(無くなった)・null(変わっていない、または覚えていない) */
  changedOnDisk(id) {
    const k = this._known.get(id);
    if (!k) return null;
    const st = this._stat(id);
    if (!st) return 'gone';
    return st.size !== k.size || st.mtime !== k.mtime ? 'changed' : null;
  }
  /* 画面に渡すために読む(読んだ内容のファイルの状態を覚える)。読んでいる間に変わったときは読み直す */
  loadForEdit(id) {
    for (let i = 0; i < 3; i++) {
      const before = this._stat(id);
      const n = this.loadOne(id);
      const after = this._stat(id);
      if (!n || !after) { this._known.delete(id); return n; }
      if (before && before.size === after.size && before.mtime === after.mtime) { this._known.set(id, after); return n; }
      if (n.repaired) { this._known.set(id, after); return n; }   // 壊れた行を直して書き直した
    }
    this._known.delete(id);
    return this.loadOne(id);
  }

  file(id, ext) {
    if (!validId(id)) throw storeError('badId', 'メモIDが正しくありません');
    return path.join(this.dir, id + ext);
  }

  create(id, c) {
    this._writable();
    const f = this.file(id, '.jsonl');
    if (fs.existsSync(f)) return false;
    fs.writeFileSync(f, JSON.stringify({ v: 1, id: id, c: c }) + '\n', { flag: 'wx' });
    this._track(id, true);
    if (this._idx) { const st = this._stat(id); if (st) { this._idx[id] = { c: c, t: c, n: 0, title: core.titleOf(''), len: 0, size: st.size, mtime: st.mtime }; this._dirty(); } }
    return true;
  }

  append(id, ops) {
    this._writable();
    const f = this.file(id, '.jsonl');
    if (!Array.isArray(ops) || !ops.every(validOp)) throw storeError('badOps', '編集データが正しくありません');
    if (!ops.length) return true;
    if (!fs.existsSync(f)) throw storeError('noFile', 'メモのファイルが見つかりません');
    if (this.changedOnDisk(id)) throw storeError('changed', 'ほかの EverPad がメモを書き換えています');
    fs.appendFileSync(f, ops.map(o => JSON.stringify(o)).join('\n') + '\n');
    this._track(id, true);
    const e = this._entry(id), st = e && this._stat(id);
    if (e && st) { e.n += ops.length; e.t = ops[ops.length - 1][3]; e.size = st.size; e.mtime = st.mtime; this._dirty(); }
    return true;
  }

  saveText(id, text) {
    this._writable();
    if (typeof text !== 'string') throw storeError('badText', '本文が正しくありません');
    // 履歴がほかから書き換えられていたら、こちらの本文で控えを上書きしない
    if (this.changedOnDisk(id)) throw storeError('changed', 'ほかの EverPad がメモを書き換えています');
    const f = this.file(id, '.md');
    const tmp = f + '.tmp';
    try {
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, f);
    } catch (e) {
      // 他のアプリがファイルを開いていて置き換えられない場合は、直接書く
      try { fs.unlinkSync(tmp); } catch (e2) { /* 無視 */ }
      fs.writeFileSync(f, text);
    }
    const e = this._entry(id);
    if (e) { e.title = core.titleOf(text); e.len = charLen(text); setTags(e, text); this._dirty(); }
    return true;
  }

  /* ---- 添付ファイル ---- */
  filesDir(id) { return this.file(id, '.files'); }

  /* 添付を保存して、本文に書くための fileId を返す。同じ内容なら既にあるものを使う */
  saveAttachment(id, name, bytes) {
    this._writable();
    if (!fs.existsSync(this.file(id, '.jsonl'))) throw storeError('noFile', 'メモのファイルが見つかりません');
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    if (buf.length > MAX_ATTACH) throw storeError('tooLarge', 'ファイルが大きすぎます(上限 ' + (MAX_ATTACH / 1024 / 1024) + 'MB)');
    const fileId = attachmentId(name, buf);
    const dir = this.filesDir(id);
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, fileId);
    if (!fs.existsSync(f) || fs.statSync(f).size !== buf.length) {
      const tmp = f + '.tmp';
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, f);
    }
    return { fileId: fileId, size: buf.length };
  }

  /* 別のメモの添付を、このメモにも置く(fileId は中身のハッシュなので、本文の書き方はそのまま使える)。
     'copied'(コピーした)・'exists'(もうある)・'missing'(元が無い)を返す */
  copyAttachment(from, to, fileId) {
    if (!validId(from) || !validId(to) || !validFileId(fileId)) return 'missing';
    this._writable();
    if (!fs.existsSync(this.file(to, '.jsonl'))) throw storeError('noFile', 'メモのファイルが見つかりません');
    const src = this.attachmentPath(from, fileId);
    const dir = this.filesDir(to), dest = path.join(dir, fileId);
    if (fs.existsSync(dest) && (!src || fs.statSync(dest).size === fs.statSync(src).size)) return 'exists';
    if (!src) return 'missing';
    fs.mkdirSync(dir, { recursive: true });
    const tmp = dest + '.tmp';
    fs.copyFileSync(src, tmp);
    fs.renameSync(tmp, dest);
    return 'copied';
  }

  /* 添付ファイルの場所。IDが正しくない・無いときは null(フォルダの外は決して返さない) */
  attachmentPath(id, fileId) {
    if (!validId(id) || !validFileId(fileId)) return null;
    const f = path.join(this.filesDir(id), fileId);
    return fs.existsSync(f) ? f : null;
  }

  /* ゴミ箱へ送る対象のパス(存在するものだけ。添付ファイルのフォルダも含む) */
  paths(id) {
    return ['.jsonl', '.md', '.files'].map(e => this.file(id, e)).filter(p => fs.existsSync(p));
  }

  /* 1つのメモの全編集を読む(途中で壊れた行があれば取り除いて書き直す)。読めなければ null */
  loadOne(id) {
    if (!validId(id)) return null;
    const f = path.join(this.dir, id + '.jsonl');
    let raw;
    try { raw = fs.readFileSync(f, 'utf8'); } catch (e) { return null; }
    const r = parseLog(raw);
    if (!r.head) return null;
    let repaired = false;
    if ((r.bad || !r.endsWithNewline) && !this.readOnly) {
      // 途中で切れた行などを取り除いて書き直す。壊れていた場合は元のファイルを残しておく
      try {
        if (r.bad) fs.copyFileSync(f, f + '.corrupt-' + Date.now());
        const fixed = JSON.stringify(r.head) + '\n' + r.ops.map(o => JSON.stringify(o)).join('\n') + (r.ops.length ? '\n' : '');
        const tmp = f + '.tmp';
        fs.writeFileSync(tmp, fixed);
        fs.renameSync(tmp, f);
        repaired = true;
        if (this._known.has(id)) this._track(id);   // 書き込み中に落ちた行を取り除いただけなので、書き足してよい
      } catch (e) { /* 読み込みは続ける */ }
    }
    const out = { id: id, c: r.head.c, imported: Number.isFinite(r.head.imported) ? r.head.imported : 0, base: baseOf(r.head), pruned: Number.isFinite(r.head.pruned) ? r.head.pruned : 0, ro: r.head.ro === true, ops: r.ops };
    if (repaired) Object.defineProperty(out, 'repaired', { value: true });   // 画面には渡さない
    return out;
  }

  /* ---- 読み取り専用 ----
     ヘッダーの ro を付け外しする。履歴はそのままで、一時ファイルに書いてから置き換える(途中で失敗しても元のファイルは壊れない)。
     書き込み待ちの編集は、呼ぶ側が先に書き出しておく(このあとに追記しても、追記はそのまま残る) */
  isReadOnly(id) {
    if (!validId(id)) return false;
    let fd;
    try {
      fd = fs.openSync(this.file(id, '.jsonl'), 'r');
      const buf = Buffer.alloc(4096);
      const len = fs.readSync(fd, buf, 0, buf.length, 0);
      const line = buf.toString('utf8', 0, len).split('\n')[0];
      const head = JSON.parse(line);
      return !!head && head.ro === true;
    } catch (e) { return false; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch (e) { /* 無視 */ } }
  }
  setReadOnly(id, on) {
    if (!validId(id)) throw storeError('badId', 'メモの ID が正しくありません');
    this._writable();
    const f = this.file(id, '.jsonl');
    if (this.changedOnDisk(id)) throw storeError('changed', 'ほかの EverPad がメモを書き換えています');
    let raw;
    try { raw = fs.readFileSync(f, 'utf8'); } catch (e) { throw storeError('noFile', 'メモのファイルが見つかりません'); }
    const r = parseLog(raw);
    if (!r.head || r.bad) throw storeError('badOps', '履歴が正しくありません');
    if ((r.head.ro === true) === !!on) return true;
    const head = Object.assign({}, r.head);
    if (on) head.ro = true; else delete head.ro;
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(head) + '\n' + r.ops.map(o => JSON.stringify(o)).join('\n') + (r.ops.length ? '\n' : ''));
    fs.renameSync(tmp, f);
    this._track(id, true);
    const e = this._entry(id), st = e && this._stat(id);
    if (e && st) { e.ro = !!on; e.size = st.size; e.mtime = st.mtime; this._dirty(); }
    return true;
  }

  /* ---- 古い履歴の削除 ----
     k = 残す最も古い版(編集の個数で数えた位置、2 以上)、expectN = 画面が持っている編集の個数(食い違えば中止)。
     prunePlan は書き換えずに、削除する版の数と、ごみ箱に入れる添付を返す。prune は書き換えて、同じものを返す
     (添付をごみ箱に入れるのは呼ぶ側)。一時ファイルに書いてから置き換えるので、途中で失敗しても元のファイルは壊れない */
  _prunable(id, k, expectN) {
    const f = this.file(id, '.jsonl');
    if (this.changedOnDisk(id)) throw storeError('changed', 'ほかの EverPad がメモを書き換えています');
    let raw;
    try { raw = fs.readFileSync(f, 'utf8'); } catch (e) { throw storeError('noFile', 'メモのファイルが見つかりません'); }
    const r = parseLog(raw);
    if (!r.head || r.bad) throw storeError('badOps', '履歴が正しくありません');
    if (r.ops.length !== expectN) throw storeError('changed', '履歴が変わっています');
    if (!Number.isInteger(k) || k < 2 || k > r.ops.length) throw storeError('badRev', '版の指定が正しくありません');
    const ops = pruneOps(r.ops, k);
    return { f: f, head: r.head, ops: ops, base: baseOf(r.head), removed: k - 1 };
  }
  _orphans(id, ops) {
    const used = attachHashes(ops), out = [];
    const dir = this.filesDir(id);
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { return out; }
    for (const name of names) {
      if (!validFileId(name) || used.has(name.slice(0, 16))) continue;
      const p = path.join(dir, name);
      try { const st = fs.statSync(p); if (st.isFile()) out.push({ fileId: name, path: p, size: st.size }); } catch (e) { /* 飛ばす */ }
    }
    return out;
  }
  prunePlan(id, k, expectN) {
    const x = this._prunable(id, k, expectN);
    const orphans = this._orphans(id, x.ops);
    return { base: x.base, removed: x.removed, orphans: orphans, bytes: orphans.reduce((a, o) => a + o.size, 0) };
  }
  prune(id, k, expectN, prunedAt) {
    this._writable();
    const x = this._prunable(id, k, expectN);
    const base = x.base + x.removed;
    const head = Object.assign({}, x.head, { base: base, pruned: prunedAt });
    const tmp = x.f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(head) + '\n' + x.ops.map(o => JSON.stringify(o)).join('\n') + '\n');
    fs.renameSync(tmp, x.f);
    this._track(id, true);
    const e = this._entry(id), st = e && this._stat(id);
    if (e && st) { e.base = base; e.size = st.size; e.mtime = st.mtime; this._dirty(); }
    return { base: base, removed: x.removed, ops: x.ops, orphans: this._orphans(id, x.ops) };
  }

  /* アーカイブから取り込んだメモを書く(同じ ID のメモがあれば、呼ぶ側が先にごみ箱へ移しておく)。
     見出し行の id を差し替え、取り込んだ日時(imported)を記録する。本文(.md)は履歴から作り直す。
     添付と本文を先に書き、履歴(.jsonl)を最後に書く(途中で失敗しても、中途半端なメモが一覧に出ないように) */
  importNote(id, arc, importedAt) {
    this._writable();
    const f = this.file(id, '.jsonl');
    if (fs.existsSync(f)) throw storeError('exists', 'メモが既にあります');
    if (arc.files.length) {
      const dir = this.filesDir(id);
      fs.mkdirSync(dir, { recursive: true });
      for (const x of arc.files) { if (!validFileId(x.fileId)) throw storeError('badId', '添付のファイル名が正しくありません'); fs.writeFileSync(path.join(dir, x.fileId), x.data); }
    }
    const text = wireText(arc.ops);
    fs.writeFileSync(this.file(id, '.md'), text);
    const head = Object.assign({}, arc.head, { id: id, imported: importedAt });
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(head) + '\n' + arc.ops.map(o => JSON.stringify(o)).join('\n') + (arc.ops.length ? '\n' : ''));
    fs.renameSync(tmp, f);
    this._unindex(id);
    this._track(id, true);
    return true;
  }

  loadAll() {
    const notes = [];
    let names = [];
    try { names = fs.readdirSync(this.dir); } catch (e) { return notes; }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const n = this.loadOne(name.slice(0, -'.jsonl'.length));
      if (n) notes.push(n);
    }
    notes.sort((a, b) => a.c - b.c);
    return notes;
  }

  /* ---- メモの一覧用の情報(題名・最終更新・版数) ----
     起動のたびに全メモの履歴を読み直さないよう、保存先に索引(.everpad-index.json)を置く。
     索引は「控え」で、ファイルの大きさと更新時刻が合うメモだけに使い、合わないものはそのメモだけ読み直す。
     索引が無くなっても壊れても、読み直すだけで元に戻る。 */
  indexPath() { return path.join(this.dir, INDEX_NAME); }
  _index() {
    if (!this._idx) {
      this._idx = {};
      try {
        const j = JSON.parse(fs.readFileSync(this.indexPath(), 'utf8'));
        if (j && j.v === INDEX_VERSION && j.notes && typeof j.notes === 'object') this._idx = j.notes;
      } catch (e) { /* 無い・壊れているときは作り直す */ }
    }
    return this._idx;
  }
  writeIndex() {
    clearTimeout(this._idxTimer); this._idxTimer = null;
    if (!this._idx || !this._idxDirty || this.readOnly) return;   // 読み取り専用のときは、編集できるようになってから書く
    this._idxDirty = false;
    try {
      const tmp = this.indexPath() + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ v: INDEX_VERSION, notes: this._idx }));
      fs.renameSync(tmp, this.indexPath());
    } catch (e) { /* 索引は控えなので、書けなくても動く */ }
  }
  _dirty() {
    this._idxDirty = true;
    if (!this._idxTimer) { this._idxTimer = setTimeout(() => this.writeIndex(), 2000); if (this._idxTimer.unref) this._idxTimer.unref(); }
  }
  _entry(id) { const idx = this._idx; return idx && idx[id] ? idx[id] : null; }
  _stat(id) { try { const st = fs.statSync(path.join(this.dir, id + '.jsonl')); return { size: st.size, mtime: st.mtimeMs }; } catch (e) { return null; } }

  /* 文字数を持たない索引(0.54 まで)のメモの本文(.md)を、いくつか同時に読んで、文字数を先に足しておく(listMeta の前に呼ぶ)。
     listMeta は1つずつ読むので、メモが数千あると数秒かかる(Windows ではファイルを開くたびに待ち時間があり、それが大半)。
     索引と履歴(.jsonl)の大きさ・更新時刻が合い、本文が履歴より新しいメモだけを足す。そのほか(読めないものも)は、
     今までどおり listMeta が足すか読み直す。足した数を返す */
  async fillLens(parallel) {
    const idx = this._index();
    const todo = Object.keys(idx).filter(id => idx[id] && typeof idx[id].len !== 'number' && validId(id));
    if (!todo.length) return 0;
    let next = 0, filled = 0;
    const one = async id => {
      const e = idx[id];
      const j = await fs.promises.stat(path.join(this.dir, id + '.jsonl'));
      if (!e || e.size !== j.size || e.mtime !== j.mtimeMs) return;
      const m = await fs.promises.stat(path.join(this.dir, id + '.md'));
      if (m.mtimeMs < j.mtimeMs) return;
      const text = await fs.promises.readFile(path.join(this.dir, id + '.md'), 'utf8');
      if (typeof e.len === 'number') return;   // 読んでいる間に保存して、足してあった
      e.len = charLen(text);
      filled++;
    };
    const worker = async () => {
      while (next < todo.length) { const id = todo[next++]; try { await one(id); } catch (err) { /* listMeta に任せる */ } }
    };
    await Promise.all(Array.from({ length: Math.min(parallel || 16, todo.length) }, worker));
    if (filled) this._dirty();
    return filled;
  }

  listMeta() {
    const idx = this._index();
    this.scans = 0;
    let names = [];
    try { names = fs.readdirSync(this.dir); } catch (e) { return []; }
    const out = [], seen = new Set();
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const id = name.slice(0, -'.jsonl'.length);
      if (!validId(id)) continue;
      let st = this._stat(id);
      if (!st) continue;
      let e = idx[id];
      if (!e || e.size !== st.size || e.mtime !== st.mtime) {
        const note = this.loadOne(id);          // この1つだけ読み直す
        if (!note) continue;
        this.scans++;
        const text = wireText(note.ops);
        st = this._stat(id) || st;               // 壊れた行を直した場合は、直した後のファイルで記録する
        // 並びの時刻は、最後に編集した時刻と取り込んだ時刻の新しいほう(取り込んだメモを一覧の上に出す)
        e = idx[id] = { c: note.c, t: Math.max(note.ops.length ? note.ops[note.ops.length - 1][3] : note.c, note.imported || 0), imported: note.imported || 0, base: note.base, n: note.base + note.ops.length, title: core.titleOf(text), len: charLen(text), ro: note.ro, size: st.size, mtime: st.mtime };
        setTags(e, text);
        this._dirty();
      } else if (typeof e.len !== 'number') {
        // 文字数を持たない索引(0.54 まで)は、そのメモの本文(.md)だけを読んで足す(履歴は読み直さない)
        e.len = charLen(this.readLatest(id) || '');
        this._dirty();
      }
      seen.add(id);
      out.push({ id: id, c: e.c, t: e.t, imported: e.imported || 0, base: e.base || 0, n: e.n, title: e.title, len: e.len || 0, tags: e.tags || [], ro: !!e.ro });
    }
    for (const id of Object.keys(idx)) if (!seen.has(id)) { delete idx[id]; this._dirty(); }
    out.sort((a, b) => a.c - b.c);
    return out;
  }

  /* 最新の本文。.md が履歴(.jsonl)より新しければそれを使い、そうでなければ履歴から組み立てる */
  readLatest(id) {
    if (!validId(id)) return null;
    try {
      const j = fs.statSync(path.join(this.dir, id + '.jsonl')).mtimeMs;
      const m = fs.statSync(path.join(this.dir, id + '.md')).mtimeMs;
      if (m >= j) return fs.readFileSync(path.join(this.dir, id + '.md'), 'utf8');
    } catch (e) { /* 履歴から組み立てる */ }
    const n = this.loadOne(id);
    if (!n) return null;
    return wireText(n.ops);
  }

  /* ---- ブックマーク(.everpad-bookmarks.json) ----
     保存先ごとに1つ。書くのは編集している EverPad だけ(読み取り専用で開いているときは書かない)。
     { data, mtime } を返す。data は読んだ JSON(無ければ null、読めなければ null で bad: true)、mtime は読み直しの目安 */
  bookmarksPath() { return path.join(this.dir, BOOKMARKS_NAME); }
  readBookmarks() {
    const f = this.bookmarksPath();
    let st;
    try { st = fs.statSync(f); } catch (e) { return { data: null, mtime: 0 }; }
    try {
      if (!st.isFile() || st.size > MAX_BOOKMARKS_FILE) throw new Error('bad');
      return { data: JSON.parse(fs.readFileSync(f, 'utf8')), mtime: st.mtimeMs };
    } catch (e) { return { data: null, mtime: st.mtimeMs, bad: true }; }
  }
  /* 書き直す(一時ファイルに書いてから置き換える)。今のファイルが読めないときは、消さずに .corrupt-日時 の名前で残してから書く。
     書いたあとの mtime を返す */
  writeBookmarks(data) {
    this._writable();
    const f = this.bookmarksPath();
    if (this.readBookmarks().bad) {
      const d = new Date(), pad = n => String(n).padStart(2, '0');
      const stamp = '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
      try { fs.renameSync(f, path.join(this.dir, '.everpad-bookmarks.corrupt-' + stamp + '.json')); } catch (e) { /* 残せなくても書く */ }
    }
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
    fs.renameSync(tmp, f);
    return fs.statSync(f).mtimeMs;
  }

  /* ファイルを消した後に呼ぶ */
  forget(id) { this._unindex(id); this._known.delete(id); if (validId(id)) this.touched.set(id, null); }
  _unindex(id) { const idx = this._index(); if (idx[id]) { delete idx[id]; this._dirty(); } }
}

module.exports = { Store, BOOKMARKS_NAME, validId, validFileId, attachmentId, MAX_ATTACH, validOp, parseLog, applyWire, wireText, pruneOps, attachHashes };
