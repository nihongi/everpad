'use strict';
const { app, BrowserWindow, Menu, ipcMain, dialog, shell, nativeTheme, session, protocol, net, screen, clipboard, ClipboardItem, nativeImage, webFrameMain } = require('electron');
const { pathToFileURL } = require('url');
const path = require('path');
const fs = require('fs');
const { Store, MAX_ATTACH, validId, validFileId } = require('./store');
const { decodeText, MAX_IMPORT } = require('./textcodec');
const { sendToPath, shortcutTarget, filesFromArgv } = require('./sendto');
const { buildArchive, readArchive, looksLikeArchive } = require('./archive');
const { titleOf, pageSizeCss, pushSearch, SEARCH_HIST_MAX } = require('./renderer/core');
const { buildTemplate, buildAttachTemplate, formatItems, inlineItems, tableItems } = require('./contextmenu');
const { restoreBounds, captureBounds } = require('./windowstate');
const I18N = require('./renderer/i18n');
const NoteColor = require('./renderer/notecolor');
const BmTree = require('./renderer/bmtree');
const { portableLayout, dataDirToConfig, dataDirFromConfig, portableDirFromEnv } = require('./portable');
const datalock = require('./datalock');
const { macTemplate } = require('./macmenu');
const keymap = require('./keymap');
const updater = require('./updatecheck');
const updget = require('./updatedownload');
const { spawn } = require('child_process');
const pageexport = require('./pageexport');
const docexport = require('./docexport');
const mdImages = require('./mdimages');
const obsImport = require('./obsimport');
const pdfsave = require('./pdfsave');
const webImport = require('./webimport');
const mdExport = require('./mdexport');
// インポートした Markdown の画像で、メモができたら添付にするもの(合言葉 → [{ path, name, id }])。readTextFile が作り、import:images で使う
const pendingImportImages = new Map();
const pendingWebPages = new Map();
const pptxexport = require('./pptxexport');
const { officeClipPath } = require('./pasteclip');
const isMac = process.platform === 'darwin';

/* 配布版では、外からデバッグ用に接続する起動オプションを受け付けない。
   Node.js 側(--inspect、NODE_OPTIONS、ELECTRON_RUN_AS_NODE)は package.json の electronFuses で実行ファイルごと無効にしてある。
   画面(Chromium)側の --remote-debugging-* は fuses の対象外なので、ここで取り除き、残っていれば起動しない。 */
const DEBUG_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'remote-allow-origins'];
/* Chromium の言語はいつも英語にする。メニューの右端のキーの名前(Ctrl+Comma・Alt+Left Arrow など)は、アプリの言語でなく
   Chromium の言語で作られ、起動したあとは変えられないため(日本語にすると、英語の画面でも「Ctrl+カンマ」になる)。
   メニューや画面の文言は EverPad の言語(lang)で出すので、日本語の画面は日本語のまま。
   Windows の言語が要るところ(用紙の大きさ、初めの言語)は app.getSystemLocale と app.getPreferredSystemLanguages を使う */
app.commandLine.appendSwitch('lang', 'en-US');
if (app.isPackaged) {
  for (const sw of DEBUG_SWITCHES) app.commandLine.removeSwitch(sw);
  if (DEBUG_SWITCHES.some(sw => app.commandLine.hasSwitch(sw))) app.exit(1);
}

const APP_NAME = 'EverPad';
const APP_ID = 'local.everpad.app';

/* ---------- portable 版 ----------
   portable 版は、実行ファイルと同じフォルダの「EverPad Data」に設定とメモを置く(インストール版とは設定を共有しない)。
   設定の場所が別になるので、インストール版と portable 版は同時に起動できる。書き込めない場所なら %APPDATA% の別のフォルダを使う。
   Linux の AppImage も、AppImage ファイルと同じフォルダを使って同じように動く */
const portableDir = portableDirFromEnv(process.env, process.platform, process.execPath);
function canWriteDir(dir) {
  try {
    fs.mkdirSync(path.join(dir, 'settings'), { recursive: true });
    const probe = path.join(dir, 'settings', '.write-test');
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
    return true;
  } catch (e) { return false; }
}
const layout = portableLayout({ portableDir: portableDir, appData: app.getPath('appData'), documents: app.getPath('documents'), canWrite: canWriteDir });
if (layout.userData) app.setPath('userData', layout.userData);
const isPortable = layout.mode !== 'installed';
/* Microsoft Store 版(MSIX)。更新は Store が配るので、アプリの更新確認は使わない。
   アプリのファイルは Windows が管理する場所にあり、そこを指すショートカットは使えないので、「送る」メニューへの登録も出さない。
   設定とメモの場所はインストール版と同じ(%APPDATA% への新しい書き込みは、Windows がアプリ専用の場所に振り分ける) */
const isStore = process.windowsStore === true;
const ICON = path.join(__dirname, 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
let win = null;
let store = null;
let closing = false;
let quitting = false;   // アプリを終えようとしている(Mac で、ウィンドウを閉じただけのときと区別する)
let lang = 'ja';
const T = (key, params) => I18N.t(lang, key, Object.assign({ app: APP_NAME }, params));
/* 保存先などのエラー(store.js が code を付ける)を、いまの言語の文に直す */
const errText = err => (err && err.code ? T('err' + err.code[0].toUpperCase() + err.code.slice(1), { mb: MAX_ATTACH / 1024 / 1024 }) : String((err && err.message) || err));

/* ---------- 保存先 ---------- */
const configPath = () => path.join(app.getPath('userData'), 'config.json');
function readConfig() {
  try { return JSON.parse(fs.readFileSync(configPath(), 'utf8')) || {}; } catch (e) { return {}; }
}
function writeConfig(c) {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(c, null, 2));
}
const defaultDir = () => layout.notes || path.join(app.getPath('documents'), APP_NAME);

/* ---------- ファイルを選ぶ窓で最初に開くフォルダ ----------
   インポートとエクスポートで別々に、前回ファイルを選んだフォルダを config.json に覚える(終了しても引き継ぐ)。
   エクスポートはテキスト・PDF・アーカイブ・添付の保存で共有する。
   前回の情報が無いとき(または、そのフォルダが無くなったとき)は、インポートは保存先フォルダ、エクスポートはドキュメント */
function lastDir(kind) {
  const d = (readConfig().lastDirs || {})[kind];
  try { if (typeof d === 'string' && d && fs.statSync(d).isDirectory()) return d; } catch (e) { /* 無くなった */ }
  return null;
}
function rememberDir(kind, file) {
  try { const c = readConfig(); c.lastDirs = Object.assign({}, c.lastDirs, { [kind]: path.dirname(file) }); writeConfig(c); } catch (e) { /* 覚えられなくても動く */ }
}
const importStartDir = () => lastDir('import') || store.dir;
const exportStartDir = () => lastDir('export') || app.getPath('documents');

/* ---------- 同じ保存先を開いている、ほかの EverPad ----------
   保存先を OneDrive などで共有すると、別の PC の EverPad が同じフォルダを開くことがある(datalock.js)。
   先に開いた EverPad が編集し、あとから開いた EverPad は読み取り専用で開く。読み取り専用の EverPad は「編集を引き継ぐ」で、
   編集中の EverPad に引き継ぎを頼める。頼まれた側は、帯に出して渡すかどうかを選んでもらい、渡すときは書き込み待ちの編集を
   書き出してから読み取り専用になる。断ったときは、頼んだ側にそう出す。
   応答が無いとき(スリープ中・オフラインなど)や、返事が無いとき(席を外しているなど)は、確かめたうえで待たずに引き継げる。
   そのときに食い違ったメモは、書き足す前の確認(store.js)で見つけ、画面側が編集を別のメモに残す。
   dirSt: { mode: 'edit' | 'ro', reason: 'busy'(ほかが編集中)| 'handed'(引き継いだ)| 'taken'(ほかが編集を始めた)| 'syncing'(同期を待っている),
            by: { host, remote, kind, dir }, waiting: 引き継ぎを待っている, since: 待ち始めた時刻, left: 同期を待っているメモの数,
            free: 編集中の EverPad がいなくなった, seen: 頼んだ相手が画面に出した(返事を待っている), denied: 断られた,
            canForce: 待たずに引き継げる,
            ask: 編集中に、ほかの EverPad から引き継ぎを頼まれている({ host, remote, kind, dir, rid }) } */
const crypto = require('crypto');
const me = { sid: crypto.randomBytes(8).toString('hex'), host: require('os').hostname(), pid: process.pid };
const FORCE_AFTER_MS = 20 * 1000;        // 頼んだ相手から何も来ないとき(スリープ中・オフライン・古い EverPad)
const FORCE_SEEN_MS = 2 * 60 * 1000;     // 頼んだ相手が画面に出したのに、返事が無いとき(席を外しているなど)
let dirSt = { mode: 'edit' };
let lockTimer = null, lastBeat = 0, lastSweep = 0, dirBusy = false;
let lockExtra = {};   // 編集中の印に書く、引き継ぎの依頼への返事({ asked: rid } か { denied: rid })
let myReq = null;     // この EverPad が出している引き継ぎの依頼({ rid, wrote })
const startedAt = Date.now();
const lockInfo = () => ({ sid: me.sid, host: me.host, pid: me.pid, kind: isPortable ? 'portable' : 'installed', dir: portableDir, started: startedAt });
const byOf = info => ({ host: (info && info.host) || '', remote: !!(info && info.host && info.host !== me.host), kind: (info && info.kind) || '', dir: (info && info.dir) || '' });
/* この起動で書いたメモの、いまの履歴ファイルの大きさ(同期を待つ側が、これに揃うまで待つ) */
function touchedFiles() {
  const out = {};
  for (const id of store.touched.keys()) { try { out[id] = fs.statSync(path.join(store.dir, id + '.jsonl')).size; } catch (e) { out[id] = null; } }
  return out;
}
function sendDirState() {
  if (win && !win.isDestroyed()) win.webContents.send('dir:state', dirSt);
  if (app.isReady()) buildMenu();   // 新しいメモ・インポート・読み取り専用を、押せる・押せないにする
}
function acquireLock() {
  const now = Date.now();
  try { datalock.writeLock(store.dir, Object.assign(lockInfo(), lockExtra), now); } catch (e) { /* 書けなくても動く */ }
  // 同期の競合でできた印などのコピーを消す(編集中の EverPad だけが保存先に書く)
  if (now - lastSweep >= datalock.BEAT_MS) { lastSweep = now; datalock.removeConflictCopies(store.dir); }
  lastBeat = now;
}
/* 引き継ぎを頼まれたことに気づいてもらう(ウィンドウが手前に無ければ、タスクバーのアイコンを点滅させる) */
function attention() {
  if (!win || win.isDestroyed() || win.isFocused()) return;
  win.flashFrame(true);
  win.once('focus', () => { if (win && !win.isDestroyed()) win.flashFrame(false); });
}
function startLockTimer() {
  if (lockTimer) return;
  lockTimer = setInterval(lockTick, 3000);
  if (lockTimer.unref) lockTimer.unref();
}

/* 保存先を開く(まだ使い始めない)。ほかの EverPad が編集中なら読み取り専用で開く。開けないときは例外 */
function openStoreAt(wanted) {
  const now = Date.now();
  const lock = datalock.readLock(wanted);
  let ro = null;
  // ほかの EverPad が編集中(または、ほかの EverPad に引き継いだばかり)
  if (!datalock.lockFree(lock, now, me)) ro = { mode: 'ro', reason: 'busy', by: byOf(datalock.holderOf(lock)), free: false };
  else if (lock && lock.v.released && datalock.filesPending(wanted, lock.v.files) > 0) {
    // 前に別の PC で書いたメモが、まだ同期で届いていない。届くまで読み取り専用で開き、届いたら編集を始める
    ro = { mode: 'ro', reason: 'syncing', by: byOf(lock.v), waiting: true, free: true, since: now, left: datalock.filesPending(wanted, lock.v.files) };
  }
  const s = new Store(wanted);
  if (ro) s.readOnly = true;
  s.init();
  return { store: s, ro: ro };
}
/* 開いた保存先を使い始める(編集できるなら、目印のファイルを書く) */
function useStore(r) {
  store = r.store;
  dirSt = r.ro || { mode: 'edit' };
  myReq = null;
  lockExtra = {};
  lastBeat = 0;
  lastSweep = 0;
  if (!r.ro) acquireLock();
  startLockTimer();
}
/* 使っている保存先を手放す。編集していたときは、目印のファイルを「手放した」にして、この間に書いたメモの大きさを残す
   (次に開く EverPad が同期を待てるように)。読み取り専用のときは目印のファイルに触らず、自分の引き継ぎの依頼だけを消す */
function releaseStore() {
  if (!store) return;
  try { store.writeIndex(); } catch (e) { /* 索引は控え */ }
  try { if (dirSt.mode === 'edit') datalock.releaseLock(store.dir, me, Date.now(), touchedFiles()); else datalock.clearRequest(store.dir, me.sid); } catch (e) { /* 次に開くときに古い目印として扱われる */ }
}
function openStore() {
  const wanted = dataDirFromConfig(readConfig().dataDir, layout) || defaultDir();
  let r;
  try {
    r = openStoreAt(wanted);
  } catch (e) {
    const fallback = path.join(app.getPath('userData'), 'notes');
    dialog.showErrorBox(APP_NAME, T('dirFallback', { wanted: wanted, fallback: fallback }));
    const s = new Store(fallback);
    s.init();
    r = { store: s, ro: null };
  }
  useStore(r);
  return true;
}

/* 画面に、書き込み待ちの編集を書き出してもらう(プレビューの編集欄も閉じる) */
function prepareRenderer() {
  return new Promise(resolve => {
    if (!win || win.isDestroyed() || !rendererReady) return resolve();
    const done = () => { clearTimeout(t); ipcMain.removeListener('dir:prepared', done); resolve(); };
    const t = setTimeout(done, 8000);
    ipcMain.once('dir:prepared', done);
    win.webContents.send('dir:prepare');
  });
}
/* 編集をやめて読み取り専用になる。handed: 頼まれて引き継ぐ(印を手放す。req は引き継ぐ先の依頼)、taken: ほかの EverPad が印を書いた */
async function demote(reason, by, req) {
  if (dirBusy || dirSt.mode !== 'edit') return;
  dirBusy = true;
  try {
    await prepareRenderer();
    try { store.writeIndex(); } catch (e) { /* 索引は控え */ }
    lockExtra = {};
    if (reason === 'handed') { try { datalock.releaseLock(store.dir, me, Date.now(), touchedFiles(), req); } catch (e) { /* 書けなくても読み取り専用にはなる */ } }
    store.readOnly = true;
    store.touched.clear();
    dirSt = { mode: 'ro', reason: reason, by: by, free: false };
    sendDirState();
  } finally { dirBusy = false; }
}
/* 編集を始める(画面は、保存先から読み直してから編集できるようにする) */
function promote() {
  if (dirSt.mode === 'edit') return;
  datalock.clearRequest(store.dir, me.sid);
  myReq = null;
  lockExtra = {};
  store.readOnly = false;
  store.touched.clear();
  acquireLock();
  dirSt = { mode: 'edit', reload: true };
  sendDirState();
  dirSt = { mode: 'edit' };
}
function setDirSt(next) {
  const same = JSON.stringify(next) === JSON.stringify(dirSt);
  dirSt = next;
  if (!same) sendDirState();
}
function lockTick() {
  if (!store || dirBusy) return;
  const now = Date.now(), dir = store.dir;
  const lock = datalock.readLock(dir);
  if (dirSt.mode === 'edit') {
    // ほかの EverPad が印を書いた(引き継ぎに応答しなかったあとで、待たずに引き継がれたなど)
    if (lock && lock.v.sid !== me.sid && (lock.v.sid || now - lock.mtime < datalock.STALE_MS)) { demote('taken', byOf(lock.v)); return; }
    // 引き継ぎの依頼: 帯に出して、渡すかどうかを選んでもらう(返事を待っていることを印に書く)
    const req = datalock.readRequest(dir, now);
    const ask = req && req.sid !== me.sid ? req : null;
    const rid = ask ? String(ask.rid || ask.sid) : null;
    if (ask && rid !== lockExtra.denied) {
      if (!dirSt.ask || dirSt.ask.rid !== rid) {
        lockExtra = { asked: rid };
        acquireLock();
        setDirSt({ mode: 'edit', ask: Object.assign(byOf(ask), { rid: rid }) });
        attention();
        return;
      }
    } else {
      if (dirSt.ask) setDirSt({ mode: 'edit' });   // 依頼が取り下げられた
      // 依頼が無くなったら(頼んだ側が、断られたのを読んだ・やめた)、印から返事を消す
      if (lockExtra.asked || (lockExtra.denied && !ask)) { lockExtra = {}; acquireLock(); return; }
    }
    if (!lock || now - lastBeat >= datalock.BEAT_MS) acquireLock();
    return;
  }
  const free = datalock.lockFree(lock, now, me);
  const holder = datalock.holderOf(lock);
  if (dirSt.waiting) {
    // 同期を待っている間に、ほかの EverPad が編集を始めた
    if (!free && dirSt.reason === 'syncing') { setDirSt({ mode: 'ro', reason: 'busy', by: byOf(holder), free: false }); return; }
    // 頼んだ相手が断った
    if (!free && myReq && lock && !lock.v.released && lock.v.denied === myReq.rid) {
      datalock.clearRequest(dir, me.sid);
      myReq = null;
      setDirSt({ mode: 'ro', reason: dirSt.reason, by: byOf(holder), free: false, denied: true });
      return;
    }
    const seen = !free && !!myReq && !!lock && lock.v.asked === myReq.rid;
    const next = Object.assign({}, dirSt, { free: free, seen: seen, canForce: now - dirSt.since >= (seen ? FORCE_SEEN_MS : FORCE_AFTER_MS) });
    if (free) {
      const left = lock && lock.v.released ? datalock.filesPending(dir, lock.v.files) : 0;
      if (left === 0) { promote(); return; }
      next.left = left;
    } else {
      next.left = 0;
      // 依頼が古くなって無視されないように、待っている間は新しくする
      if (myReq && now - myReq.wrote >= datalock.BEAT_MS) { try { datalock.writeRequest(dir, lockInfo(), now, myReq.rid); myReq.wrote = now; } catch (e) { /* 次に試す */ } }
    }
    if (!free && holder) next.by = byOf(holder);
    setDirSt(next);
    return;
  }
  // 編集中の EverPad が変わったときは、その EverPad を「編集中」として出す(引き継いだばかりなら、引き継いだ先)
  const by = !free && holder && !(holder === lock.v && lock.v.sid === me.sid) ? byOf(holder) : null;
  const was = dirSt.by || {};
  const moved = by && (by.host !== was.host || (!!was.kind && (by.kind !== was.kind || by.dir !== was.dir)));
  setDirSt(Object.assign({}, dirSt, { free: free }, by ? { by: by } : {}, moved ? { reason: 'busy' } : {}));
}
/* 画面の帯のボタン。編集中: allow(頼まれた引き継ぎに応じて編集を渡す)、deny(断る)。
   読み取り専用: takeover(編集を引き継ぐ・編集する)、cancel(引き継ぎをやめる)、force(待たずに引き継ぐ) */
async function dirAction(name) {
  if (!store) return dirSt;
  const now = Date.now();
  if (dirSt.mode === 'edit') {
    if (!dirSt.ask || dirBusy) return dirSt;
    if (name === 'allow') {
      const req = datalock.readRequest(store.dir, now);
      if (req && String(req.rid || req.sid) === dirSt.ask.rid) await demote('handed', byOf(req), req);
      else setDirSt({ mode: 'edit' });   // 依頼は取り下げられていた
    } else if (name === 'deny') {
      lockExtra = { denied: dirSt.ask.rid };
      acquireLock();
      setDirSt({ mode: 'edit' });
    }
    return dirSt;
  }
  if (dirSt.mode !== 'ro') return dirSt;
  if (name === 'takeover' && !dirSt.waiting) {
    const lock = datalock.readLock(store.dir);
    if (!datalock.lockFree(lock, now, me)) {
      const rid = crypto.randomBytes(6).toString('hex');
      try { datalock.writeRequest(store.dir, lockInfo(), now, rid); } catch (e) { return dirSt; }
      myReq = { rid: rid, wrote: now };
    }
    setDirSt(Object.assign({}, dirSt, { waiting: true, since: now, canForce: false, seen: false, denied: false, left: 0 }));
    lockTick();
  } else if (name === 'cancel' && dirSt.waiting) {
    datalock.clearRequest(store.dir, me.sid);
    myReq = null;
    const next = Object.assign({}, dirSt, { waiting: false, canForce: false, seen: false, left: 0 });
    if (next.reason === 'syncing') next.reason = 'busy';
    setDirSt(next);
    lockTick();
  } else if (name === 'force' && dirSt.waiting) {
    const r = await dialog.showMessageBox(win, { type: 'warning', title: APP_NAME, noLink: true, defaultId: 1, cancelId: 1,
      buttons: [T('dirForceButton'), T('cancel')], message: T('dirForceQ'), detail: T(dirSt.left ? 'dirForceSyncDetail' : 'dirForceDetail') });
    if (r.response === 0 && dirSt.mode === 'ro') promote();
  }
  return dirSt;
}
ipcMain.handle('dir:state', e => (fromOurWindow(e) ? dirSt : null));
ipcMain.handle('dir:action', (e, name) => (fromOurWindow(e) ? dirAction(String(name)) : null));
/* 画面が持っているメモのうち、ほかから書き換えられたもの({ id: 'changed' | 'gone' }) */
ipcMain.handle('memo:changed', (e, ids) => {
  if (!fromOurWindow(e) || !Array.isArray(ids)) return null;
  const out = {};
  for (const id of ids.slice(0, 200)) { try { const c = store.changedOnDisk(id); if (c) out[id] = c; } catch (err) { /* 飛ばす */ } }
  return out;
});
/* 書き込みの結果を画面に返す: true(書いた)・'changed'(ほかから書き換えられていた)・'gone'(メモのファイルが無い)・
   'readonly'(保存先を読み取り専用で開いている)・false(そのほかの失敗) */
const writeResult = err => (err && err.code === 'changed' ? 'changed' : err && err.code === 'noFile' ? 'gone' : err && err.code === 'dirReadOnly' ? 'readonly' : false);

/* ---------- ごみ箱 ----------
   ごみ箱の無い場所(USB メモリなどのリムーバブルドライブ、ネットワークのフォルダ)では、Windows は「ごみ箱へ」の操作でも
   元に戻せない形で消してしまう。ドライブの最上位に $Recycle.Bin が無ければ、保存先の .trash フォルダに移す。
   Mac と Linux は OS のごみ箱に入れ、入れられなかったときだけ .trash に移す。 */
const hasRecycleBin = p => { try { return fs.existsSync(path.join(path.parse(path.resolve(p)).root, '$Recycle.Bin')); } catch (e) { return false; } };
async function moveToTrash(p) {
  if (process.platform !== 'win32' || hasRecycleBin(p)) { try { await shell.trashItem(p); return 'recycle'; } catch (e) { /* .trash に移す */ } }
  const dir = path.join(store.dir, '.trash');
  fs.mkdirSync(dir, { recursive: true });
  const d = new Date(), pad = n => String(n).padStart(2, '0');
  const stamp = '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  fs.renameSync(p, path.join(dir, stamp + '-' + path.basename(p)));
  return 'folder';
}

/* ---------- 画面との通信 ---------- */
function fromOurWindow(e) { return win && !win.isDestroyed() && e.sender === win.webContents; }

ipcMain.handle('memo:load', async e => {
  if (!fromOurWindow(e)) return null;
  const s = store;
  // 文字数を持たない索引(0.54 まで)なら、先に本文をいくつか同時に読んで足しておく(一覧は、今までどおり索引ができてから返す)
  try { await s.fillLens(); } catch (err) { /* listMeta が1つずつ足す */ }
  return { dir: s.dir, notes: s.listMeta() };   // 一覧用の軽い情報だけ(履歴は開くときに読む)
});
ipcMain.handle('memo:loadNote', (e, id) => {
  if (!fromOurWindow(e)) return null;
  try { return store.loadForEdit(id); } catch (err) { return null; }
});
// 検索用: 最新の本文だけをまとめて返す(履歴は読まない)
ipcMain.handle('memo:readTexts', (e, ids) => {
  if (!fromOurWindow(e) || !Array.isArray(ids)) return null;
  const out = {};
  for (const id of ids.slice(0, 200)) { try { const t = store.readLatest(id); if (t != null) out[id] = t; } catch (err) { /* 読めないものは飛ばす */ } }
  return out;
});
// 履歴検索用: 複数メモの履歴をまとめて返す
ipcMain.handle('memo:loadNotes', (e, ids) => {
  if (!fromOurWindow(e) || !Array.isArray(ids)) return null;
  const out = [];
  for (const id of ids.slice(0, 50)) { try { const n = store.loadOne(id); if (n) out.push(n); } catch (err) { /* 飛ばす */ } }
  return out;
});
ipcMain.handle('memo:create', (e, id, c) => {
  if (!fromOurWindow(e)) return false;
  try { return store.create(id, c); } catch (err) { return false; }
});
ipcMain.handle('memo:append', (e, id, ops) => {
  if (!fromOurWindow(e)) return false;
  try { return store.append(id, ops); } catch (err) { return writeResult(err); }
});
ipcMain.handle('memo:saveText', (e, id, text) => {
  if (!fromOurWindow(e)) return false;
  try { return store.saveText(id, text); } catch (err) { return false; }
});
ipcMain.on('memo:appendSync', (e, id, ops) => {
  try { e.returnValue = fromOurWindow(e) && store.append(id, ops); } catch (err) { e.returnValue = writeResult(err); }
});
ipcMain.on('memo:saveTextSync', (e, id, text) => {
  try { e.returnValue = fromOurWindow(e) && store.saveText(id, text); } catch (err) { e.returnValue = false; }
});
ipcMain.handle('memo:confirmTrash', async (e, message) => {
  if (!fromOurWindow(e)) return false;
  const r = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: [T('trashButton'), T('cancel')],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
    title: APP_NAME,
    message: String(message || T('trashDefault')).slice(0, 300)
  });
  return r.response === 0;
});
ipcMain.handle('memo:remove', async (e, id) => {
  if (!fromOurWindow(e)) return false;
  if (store.readOnly || store.isReadOnly(id)) return false;   // 読み取り専用のメモ・保存先は消さない(画面側でも止める)
  try {
    let where = 'recycle';
    for (const p of store.paths(id)) { if ((await moveToTrash(p)) === 'folder') where = 'folder'; }
    store.forget(id);
    return where;   // 'recycle'(ごみ箱)か 'folder'(保存先の .trash)
  } catch (err) { return false; }
});
/* 読み取り専用の付け外し。書き込み待ちの編集は、画面側が先に書き出しておく */
ipcMain.handle('memo:setReadOnly', (e, id, on) => {
  if (!fromOurWindow(e)) return false;
  try { return store.setReadOnly(id, !!on); } catch (err) { return false; }
});
ipcMain.handle('memo:openFolder', e => {
  if (!fromOurWindow(e)) return false;
  shell.openPath(store.dir);
  return true;
});

/* ---------- 画像・添付ファイル ----------
   画面からは everpad-file://f/<メモID>/<ファイルID> で画像を読む(保存先のフォルダの外は読めない)。 */
protocol.registerSchemesAsPrivileged([{ scheme: 'everpad-file', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

// PDF をその場に表示する枠(renderer/pdfview.js)の中で開いてよい URL。chrome-extension は、Chromium に入っている PDF ビューア
const PDF_FRAME = /^(?:everpad-file:\/\/pdf\/|chrome-extension:\/\/mhjfbmdgcfjbbpaeojofohoefgiehjai\/|about:blank$)/;

const isImage = n => /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(n || '');
// 開いてよい種類(実行ファイルやスクリプトは開かず、保存先のフォルダで場所を示すだけにする)
const SAFE_OPEN = /\.(png|jpe?g|gif|webp|bmp|avif|pdf|txt|md|csv|tsv|docx?|xlsx?|pptx?|odt|ods|odp|mp3|wav|mp4|mov|webm)$/i;

function saveAttachment(noteId, name, bytes) {
  const nm = String(name || T('file')).replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 120);
  const r = store.saveAttachment(noteId, nm, bytes);
  return { fileId: r.fileId, name: nm, image: isImage(nm), size: r.size };
}
ipcMain.handle('attach:save', (e, noteId, name, bytes) => {
  if (!fromOurWindow(e)) return { items: [], errors: [T('unavailable')] };
  if (store.isReadOnly(noteId)) return { items: [], errors: [T('roNote')] };
  try { return { items: [saveAttachment(noteId, name, bytes)], errors: [] }; }
  catch (err) { return { items: [], errors: [errText(err)] }; }
});
/* 貼り付けた Word・Excel の画像(一時フォルダの msohtmlclip… にある一時ファイル)を添付にする。name は拡張子を除いた名前 */
ipcMain.handle('attach:clip', (e, noteId, url, name) => {
  if (!fromOurWindow(e)) return { items: [], errors: [T('unavailable')] };
  if (store.isReadOnly(noteId)) return { items: [], errors: [T('roNote')] };
  const p = officeClipPath(url, app.getPath('temp'));
  if (!p) return { items: [], errors: [T('clipImageGone')] };
  try {
    if (fs.statSync(p).size > MAX_ATTACH) return { items: [], errors: [T('errTooLarge', { mb: MAX_ATTACH / 1024 / 1024 })] };
    return { items: [saveAttachment(noteId, String(name || T('file')) + path.extname(p).toLowerCase(), fs.readFileSync(p))], errors: [] };
  } catch (err) { return { items: [], errors: [errText(err)] }; }
});
/* インポートした Markdown の画像を、できたメモの添付にする(readTextFile が預けた合言葉で。1回だけ使える)。
   本文には、読んだときの中身から決めた添付の名前を書いてあるので、そのあとで中身が変わった画像は入れない */
ipcMain.handle('import:images', (e, token, noteId, only) => {
  const out = { saved: 0, failed: 0 };
  if (!fromOurWindow(e) || typeof token !== 'string' || !pendingImportImages.has(token)) return out;
  let files = pendingImportImages.get(token);
  pendingImportImages.delete(token);
  pendingWebPages.delete(token);
  if (Array.isArray(only)) files = files.filter(f => only.includes(f.id));   // Web ページ: 本文に残った画像だけ
  if (!validId(noteId) || store.readOnly || store.isReadOnly(noteId)) { out.failed = files.length; return out; }
  for (const f of files) {
    try {
      const item = saveAttachment(noteId, f.name, f.buf || fs.readFileSync(f.path));
      if (item.fileId === f.id) out.saved++; else out.failed++;
    } catch (err) { out.failed++; }
  }
  return out;
});
/* 別のメモの添付を貼ったとき、ファイルもこのメモにコピーする(保存先のフォルダの中のメモどうしだけ) */
ipcMain.handle('attach:copy', (e, fromId, toId, fileIds) => {
  const out = { copied: 0, missing: 0 };
  if (!fromOurWindow(e) || !validId(fromId) || !validId(toId) || fromId === toId || !Array.isArray(fileIds) || store.isReadOnly(toId)) return out;
  for (const f of [...new Set(fileIds)].slice(0, 200)) {
    try { const r = store.copyAttachment(fromId, toId, f); if (r === 'copied') out.copied++; else if (r === 'missing') out.missing++; }
    catch (err) { out.missing++; }
  }
  return out;
});
ipcMain.handle('attach:pick', async (e, noteId) => {
  if (!fromOurWindow(e)) return { items: [], errors: [] };
  if (store.isReadOnly(noteId)) return { items: [], errors: [T('roNote')] };
  const r = await dialog.showOpenDialog(win, { title: T('pickTitle'), properties: ['openFile', 'multiSelections'] });
  const out = { items: [], errors: [] };
  if (r.canceled) return out;
  for (const f of r.filePaths) {
    try {
      if (fs.statSync(f).size > MAX_ATTACH) { out.errors.push(path.basename(f) + ': ' + T('errTooLarge', { mb: MAX_ATTACH / 1024 / 1024 })); continue; }
      out.items.push(saveAttachment(noteId, path.basename(f), fs.readFileSync(f)));
    } catch (err) { out.errors.push(path.basename(f) + ': ' + errText(err)); }
  }
  return out;
});
ipcMain.handle('attach:open', (e, noteId, fileId) => {
  if (!fromOurWindow(e)) return 'none';
  const p = store.attachmentPath(noteId, fileId);
  if (!p) return 'missing';
  if (SAFE_OPEN.test(p)) { shell.openPath(p); return 'opened'; }
  shell.showItemInFolder(p);
  return 'shown';
});

/* 添付を右クリックしたときのメニュー(画像: コピー・開く・場所を開く・名前をつけて保存、ファイル: 開く・場所を開く)。
   選んだ操作の結果を返す(画面側で知らせる)。x, y は右クリックした位置(画像をコピーできない形式のときに使う) */
// 左の一覧(と検索結果)でメモを右クリックしたときのメニュー。先頭に対象の題名を出し、選んだ操作の名前を返す(操作は画面側で行う)
// bm: そのメモがブックマークに入っているか(「ブックマークに追加」か「ブックマークから外す」を出す)
ipcMain.handle('note:menu', (e, title, ro, bm) => {
  if (!fromOurWindow(e)) return null;
  return new Promise(resolve => {
    let chosen = false;
    const pick = key => () => { chosen = true; resolve(key); };
    const menu = Menu.buildFromTemplate([
      { label: menuLabel('「' + String(title || '').slice(0, 40) + '」'), enabled: false },
      { type: 'separator' },
      { label: T('nmOpen'), click: pick('open') },
      { label: T('nmCopyLink'), click: pick('copyLink') },
      { label: T(bm ? 'nmBmRemove' : 'nmBmAdd'), enabled: dirSt.mode !== 'ro', click: pick('bookmark') },
      { label: T('mExportMenu'), submenu: [
        { label: T('mExportText'), click: pick('exportText') },
        { label: T('mExportMd'), click: pick('exportMd') },
        { label: T('mExportPdf'), click: pick('exportPdf') },
        { label: T('mExportHtml'), click: pick('exportHtml') },
        { label: T('mExportMhtml'), click: pick('exportMhtml') },
        { label: T('mExportAdoc'), click: pick('exportAdoc') },
        { label: T('mExportDocx'), click: pick('exportDocx') },
        { label: T('mExportTex'), click: pick('exportTex') },
        { label: T('mExportSlides'), click: pick('exportSlides') },
        { label: T('mExportSlidesPdf'), click: pick('exportSlidesPdf') },
        { label: T('mExportPptx'), click: pick('exportPptx') },
        { label: T('mExportArchive'), click: pick('exportArchive') }
      ] },
      { type: 'separator' },
      { label: T('mReadOnly'), type: 'checkbox', checked: !!ro, click: pick('readonly') },
      { label: T('nmProps'), click: pick('props') },
      { label: T('nmDelete'), enabled: !ro, click: pick('delete') }
    ]);
    menu.popup({ window: win, callback: () => setTimeout(() => { if (!chosen) resolve(null); }, 300) });
  });
});

/* ---------- ブックマーク ----------
   ツリーは保存先の .everpad-bookmarks.json(形は renderer/bmtree.js)。画面がツリーを持ち、変えるたびに丸ごと送ってくる。
   読み取り専用で開いているときは書かない。読むときも書くときも、BmTree.normalize で形を整える */
ipcMain.handle('bm:load', e => {
  if (!fromOurWindow(e)) return null;
  const r = store.readBookmarks();
  return { data: BmTree.normalize(r.data), mtime: r.mtime, bad: !!r.bad };
});
ipcMain.handle('bm:save', (e, data) => {
  if (!fromOurWindow(e)) return false;
  if (store.readOnly) return 'readonly';
  try { return { ok: true, mtime: store.writeBookmarks(BmTree.normalize(data)) }; } catch (err) { return writeResult(err); }
});
// メニューを画面の (x, y) に出す(キーで開いたときも、押した場所の近くに出す)。選んだ操作の名前を返す
function popupAt(template, x, y, chosenRef, resolve) {
  const menu = Menu.buildFromTemplate(template);
  const z = win.webContents.getZoomFactor();
  const at = Number.isFinite(x) && Number.isFinite(y) ? { x: Math.round(x * z), y: Math.round(y * z) } : {};
  menu.popup(Object.assign({ window: win, callback: () => setTimeout(() => { if (!chosenRef.chosen) resolve(null); }, 300) }, at));
}
/* ブックマークの欄の右クリックのメニュー。st: { kind: 'note' | 'folder' | 'blank', title, ro(読み取り専用で開いている), gone(削除されたメモ), x, y } */
ipcMain.handle('bm:menu', (e, st) => {
  if (!fromOurWindow(e) || !st) return null;
  return new Promise(resolve => {
    const ref = { chosen: false };
    const pick = key => () => { ref.chosen = true; resolve(key); };
    const ro = !!st.ro, head = t => [{ label: menuLabel('「' + String(t || '').slice(0, 40) + '」'), enabled: false }, { type: 'separator' }];
    let tpl;
    if (st.kind === 'note') {
      tpl = head(st.title).concat([
        { label: T('nmOpen'), enabled: !st.gone, click: pick('open') },
        { type: 'separator' },
        { label: T('bmmNewFolder'), enabled: !ro, click: pick('newFolder') },
        { label: T('bmmRemove'), enabled: !ro, click: pick('remove') }
      ]);
    } else if (st.kind === 'folder') {
      tpl = head(st.title).concat([
        { label: T('bmmRename'), enabled: !ro, click: pick('rename') },
        { label: T('bmmNewFolderIn'), enabled: !ro, click: pick('newFolder') },
        { type: 'separator' },
        { label: T('bmmDeleteFolder'), enabled: !ro, click: pick('deleteFolder') }
      ]);
    } else {
      tpl = [
        { label: T('bmmAddCurrent'), enabled: !ro && !st.added, click: pick('addCurrent') },
        { label: T('bmmNewFolder'), enabled: !ro, click: pick('newFolder') }
      ];
    }
    popupAt(tpl, st.x, st.y, ref, resolve);
  });
});
/* 「全メモ」の一覧の並べ替えの項目(「表示」→「並べ替え」と、一覧の空いた所の右クリックで同じもの)。
   選ぶと pick('sort:<項目>') か pick('sort:rev') を呼ぶ。今の並べ替えは ui.sort / ui.sortRev(画面側が覚えて送ってくる) */
const SORT_LABELS = { updated: 'srtUpdated', created: 'srtCreated', name: 'srtName', len: 'srtLen', versions: 'srtVersions' };
function sortItems(pick) {
  return SORT_KEYS.map(k => ({ label: T(SORT_LABELS[k]), type: 'radio', checked: ui.sort === k, click: () => pick('sort:' + k) }))
    .concat([{ type: 'separator' }, { label: T('srtRev'), type: 'checkbox', checked: ui.sortRev, click: () => pick('sort:rev') }]);
}
ipcMain.handle('list:sortMenu', (e, x, y) => {
  if (!fromOurWindow(e)) return null;
  return new Promise(resolve => {
    const ref = { chosen: false };
    popupAt(sortItems(key => { ref.chosen = true; resolve(key); }), x, y, ref, resolve);
  });
});
/* 題名の横の ★ を押したとき(もうブックマークに入っているメモ): 入れるフォルダを選び直すか、外す。
   st: { folders: [{ id, name, depth }], cur(今のフォルダの ID。いちばん上なら ''), x, y }。'remove' か 'move:<ID>'('move:' はいちばん上)を返す */
ipcMain.handle('bm:starMenu', (e, st) => {
  if (!fromOurWindow(e) || !st) return null;
  return new Promise(resolve => {
    const ref = { chosen: false };
    const pick = key => () => { ref.chosen = true; resolve(key); };
    const cur = String(st.cur || '');
    const list = Array.isArray(st.folders) ? st.folders.slice(0, 300) : [];
    const tpl = [{ label: T('bmsHead'), enabled: false }, { type: 'separator' },
      { label: T('bmsTop'), type: 'radio', checked: cur === '', click: pick('move:') }]
      .concat(list.map(f => ({ label: menuLabel(String.fromCharCode(0x3000).repeat(Math.max(0, Math.min(8, +f.depth || 0))) + (String(f.name || '') || T('bmNoName')).slice(0, 60)),
        type: 'radio', checked: cur === f.id, click: pick('move:' + String(f.id)) })))
      .concat([{ type: 'separator' }, { label: T('bmmRemove'), click: pick('remove') }]);
    popupAt(tpl, st.x, st.y, ref, resolve);
  });
});
/* フォルダを削除する前の確かめ(中にブックマークがあるとき)。初めは「キャンセル」(元に戻せないので) */
ipcMain.handle('bm:confirmDelete', async (e, name, notes, folders) => {
  if (!fromOurWindow(e)) return false;
  const r = await dialog.showMessageBox(win, {
    type: 'warning', title: APP_NAME, noLink: true, defaultId: 1, cancelId: 1,
    buttons: [T('bmDelButton'), T('cancel')],
    message: T('bmDelQ', { name: String(name || T('bmNoName')).slice(0, 60) }),
    detail: T('bmDelDetail', { notes: +notes || 0, folders: +folders || 0 })
  });
  return r.response === 0;
});

// 数式・図を右クリックしたときのメニュー: 元の LaTeX・図の元の文をコピーする(kind: 'math' か 'diagram')。canEdit なら「数式を編集…」「図を編集…」も。
// 編集できない図(読み取り専用のメモ・履歴の表示)は「図を表示…」(見るだけの図エディタ)
ipcMain.handle('math:menu', (e, tex, kind, canEdit) => {
  if (!fromOurWindow(e)) return null;
  return new Promise(resolve => {
    let chosen = false;
    const items = [{ label: T(kind === 'diagram' ? 'mCopyDiagram' : 'mCopyTex'), click: async () => {
      chosen = true;
      try { await clipboard.writeText(String(tex || '').slice(0, 100000)); resolve({ status: 'copied' }); } catch (err) { resolve({ status: 'none' }); }
    } }];
    // プレビューの数式(編集できるメモ)は、数式エディタで編集できる
    if (kind === 'math' && canEdit) items.unshift({ label: T('mEditMath'), click: () => { chosen = true; resolve({ status: 'edit' }); } }, { type: 'separator' });
    if (kind === 'diagram') items.unshift({ label: T(canEdit ? 'mEditDiagram' : 'mViewDiagram'), click: () => { chosen = true; resolve({ status: canEdit ? 'edit' : 'view' }); } }, { type: 'separator' });
    // 編集できるメモでは、数式・図の次に段落を書き足せる(図で終わるメモでも、プレビューのまま続きを書けるように)
    if (canEdit) items.splice(1, 0, { label: T('mInsertPara'), click: () => { chosen = true; resolve({ status: 'para' }); } });
    const menu = Menu.buildFromTemplate(items);
    menu.popup({ window: win, callback: () => setTimeout(() => { if (!chosen) resolve({ status: 'none' }); }, 300) });
  });
});

/* 表の操作のメニュー(プレビューのセルを右クリックしたとき。表の外なら「表を挿入」だけ)。選んだ操作の名前を返す(選ばなければ null) */
const cleanTableState = st => (st && typeof st === 'object' ? { inTable: st.inTable !== false, head: !!st.head, headDel: !!st.headDel, cols: Math.max(1, Math.min(1000, st.cols | 0)), align: ['l', 'c', 'r'].indexOf(st.align) >= 0 ? st.align : '',
  right: !!st.right, down: !!st.down, merged: !!st.merged } : null);
ipcMain.handle('table:menu', (e, st) => {
  if (!fromOurWindow(e)) return null;
  return new Promise(resolve => {
    let chosen = false;
    const state = cleanTableState(st) || { head: false, cols: 2, align: '' };
    const items = tableItems(T, id => { chosen = true; resolve(id); }, state, curKeys());
    // 表の外(何もない所・空のメモも)では、「段落を挿入」「数式を挿入…」「図を挿入…」「フロントマター(タグ)を挿入」も出す
    // (選ぶと 'para'・'math'・'diagram'・'frontmatter'。フロントマターがもうあるメモ(st.fm)では「…を編集」)
    if (state.inTable === false) {
      items.unshift({ label: T('mInsertPara'), click: () => { chosen = true; resolve('para'); } }, { type: 'separator' },
        { label: T('mInsertMath'), accelerator: curKeys().math || undefined, registerAccelerator: false, click: () => { chosen = true; resolve('math'); } },
        { label: T('mInsertDiagram'), accelerator: curKeys().diagram || undefined, registerAccelerator: false, click: () => { chosen = true; resolve('diagram'); } },
        { label: T(st && st.fm ? 'mEditFm' : 'mInsertFm'), accelerator: curKeys().frontmatter || undefined, registerAccelerator: false, click: () => { chosen = true; resolve('frontmatter'); } });
    }
    const menu = Menu.buildFromTemplate(items);
    menu.popup({ window: win, callback: () => setTimeout(() => { if (!chosen) resolve(null); }, 300) });
  });
});
/* 「テキスト」表示の右クリックの直前に、カーソルの場所(表のセル・数式の中か)を知らせてもらう
   (本文の右クリックのメニューに「数式を挿入…」「数式を編集…」と「表」を足す) */
let editCtx = null;
ipcMain.on('edit:ctx', (e, st) => {
  editCtx = fromOurWindow(e) && st && st.editable ? { table: cleanTableState(st.table), math: !!st.math, cell: !!st.cell, diagram: !!st.diagram, fm: !!st.fm, t: Date.now() } : null;
  e.returnValue = true;
});

/* ---------- その場に表示した PDF の保存(pdfsave.js) ---------- */
const pdfFrames = () => (win && !win.isDestroyed() ? win.webContents.mainFrame.framesInSubtree.filter(f => pdfsave.isViewer(f.url)) : []);
// 読み込みの途中などで返事が無いときは、待ち続けない
const askFrame = (f, code) => Promise.race([f.executeJavaScript(code).catch(() => null), new Promise(r => setTimeout(() => r(null), 1500))]);
const safePdfName = name => { const n = String(name || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim().slice(0, 120) || 'PDF'; return /\.pdf$/i.test(n) ? n : n + '.pdf'; };
function onPdfDownload(_e, item) {
  const url = item.getURL();
  if (!win || win.isDestroyed()) return;
  if (!pdfsave.isInkDownload(url)) {
    // 書き込みの無い PDF の保存: ほかの「名前をつけて保存」と同じフォルダから始める
    item.setSaveDialogOptions({ title: T('saveAsTitle'), defaultPath: path.join(exportStartDir(), safePdfName(item.getFilename())) });
    item.once('done', (_d, state) => { if (state === 'completed' && item.getSavePath()) rememberDir('export', item.getSavePath()); });
    return;
  }
  // 書き込みの入った PDF: 一時ファイルに受け取ってから、保存のしかたを尋ねる
  const name = safePdfName(item.getFilename());
  let tmp = null;
  try { tmp = fs.mkdtempSync(path.join(app.getPath('temp'), 'everpad-pdf-')); item.setSavePath(path.join(tmp, 'ink.pdf')); } catch (err) { item.cancel(); }
  item.once('done', async (_d, state) => {
    let ok = false;
    try {
      if (state !== 'completed' || !tmp) throw new Error(state);
      ok = await saveInkPdf(url, name, path.join(tmp, 'ink.pdf'));
    } catch (err) {
      if (win && !win.isDestroyed()) await dialog.showMessageBox(win, { type: 'error', title: APP_NAME, noLink: true, buttons: ['OK'], message: T('attSaveFailed'), detail: errText(err) });
    }
    pdfFrames().forEach(f => f.executeJavaScript(pdfsave.doneScript(url, ok)).catch(() => {}));
    if (tmp) try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (err) { /* 一時フォルダなので、残っても困らない */ }
  });
}
/* 保存できたら true、やめたら false。メモの PDF を置き換えるときは、書き込みの入った PDF を新しい添付にして、本文のリンクを画面側で付け替える。
   添付の名前は中身から決まり、過去の版も同じファイルを使うので、元のファイルは上書きしない(履歴では、前の PDF が見える) */
async function saveInkPdf(url, name, file) {
  let at = null;
  for (const f of pdfFrames()) if (await askFrame(f, pdfsave.askScript(url))) { at = pdfsave.attachOf(f.parent && f.parent.url); break; }
  // 置き換えられないわけ(履歴の表示は過去の版)。尋ねる前に、別のファイルにしか保存できないことを知らせる
  const why = ui.hist ? 'pdfInkWhyHist' : store.readOnly ? 'pdfInkWhyDir' : at && store.isReadOnly(at.note) ? 'pdfInkWhyNote' : '';
  if (why) {
    const r = await dialog.showMessageBox(win, { type: 'info', title: APP_NAME, noLink: true, buttons: [T('pdfInkSaveAs'), T('cancel')], defaultId: 0, cancelId: 1, message: T('pdfInkOtherQ'), detail: T(why) });
    if (r.response !== 0) return false;
  } else if (at && store.attachmentPath(at.note, at.file)) {
    const r = await dialog.showMessageBox(win, { type: 'question', title: APP_NAME, noLink: true, buttons: [T('pdfInkReplace'), T('pdfInkSaveAs'), T('cancel')], defaultId: 0, cancelId: 2, message: T('pdfInkSaveQ'), detail: T('pdfInkSaveDetail') });
    if (r.response === 2) return false;
    if (r.response === 0) {
      const item = saveAttachment(at.note, name, fs.readFileSync(file));
      win.webContents.send('pdf:replaced', { note: at.note, from: at.file, to: item.fileId });
      return true;
    }
  }
  const r = await dialog.showSaveDialog(win, { title: T('saveAsTitle'), defaultPath: path.join(exportStartDir(), name), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (r.canceled || !r.filePath) return false;
  fs.copyFileSync(file, r.filePath);
  rememberDir('export', r.filePath);
  return true;
}
/* 表示中の PDF に保存していない書き込みがあれば、捨ててよいかを確かめる。無いか、捨ててよければ true */
async function pdfLeave() {
  const dirty = await Promise.all(pdfFrames().map(f => askFrame(f, pdfsave.DIRTY_SCRIPT)));
  if (!dirty.includes(true)) return true;
  const r = await dialog.showMessageBox(win, { type: 'warning', title: APP_NAME, noLink: true, buttons: [T('pdfInkDiscard'), T('cancel')], defaultId: 1, cancelId: 1, message: T('pdfInkQ'), detail: T('pdfInkLeaveDetail') });
  return r.response === 0;
}
ipcMain.handle('pdf:leave', e => (fromOurWindow(e) ? pdfLeave() : true));

ipcMain.handle('attach:exists', (e, noteId, fileId) => fromOurWindow(e) && !!store.attachmentPath(noteId, fileId));
// pdf: PDF のリンクを右クリックしたとき、'link'(ファイルへのリンク)か 'embed'(その場に表示している)。本文を書き換えるのは画面側
// sized: 大きさを決めてあるか(「元の大きさに戻す」を出す)
ipcMain.handle('attach:menu', (e, noteId, fileId, name, image, x, y, canTrash, pdf, sized) => {
  if (!fromOurWindow(e)) return null;
  const p = store.attachmentPath(noteId, fileId);
  if (!p) return { status: 'missing' };
  const actions = {
    copy: async () => {
      // PNG にしてクリップボードへ(この Electron のクリップボードは ClipboardItem で書き込む)
      const img = nativeImage.createFromPath(p);
      if (!img.isEmpty()) { await clipboard.write([new ClipboardItem({ 'image/png': new Blob([img.toPNG()], { type: 'image/png' }) })]); return { status: 'copied' }; }
      // nativeImage で読めない形式(GIF・WebP など)は、画面に出ている画像をコピーする
      const z = win.webContents.getZoomFactor();
      win.webContents.copyImageAt(Math.round(x * z), Math.round(y * z));
      return { status: 'copied' };
    },
    open: () => {
      if (SAFE_OPEN.test(p)) { shell.openPath(p); return { status: 'opened' }; }
      shell.showItemInFolder(p);
      return { status: 'shown' };
    },
    show: () => { shell.showItemInFolder(p); return { status: 'none' }; },
    trash: () => ({ status: 'trash' }),
    embed: () => ({ status: 'embed' }),
    unembed: () => ({ status: 'unembed' }),
    unsize: () => ({ status: 'unsize' }),
    save: async () => {
      const ext = path.extname(p);
      let nm = String(name || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim().slice(0, 120) || T('file');
      if (ext && path.extname(nm).toLowerCase() !== ext.toLowerCase()) nm += ext;
      const r = await dialog.showSaveDialog(win, { title: T('saveAsTitle'), defaultPath: path.join(exportStartDir(), nm) });
      if (r.canceled || !r.filePath) return { status: 'none' };
      try { fs.copyFileSync(p, r.filePath); rememberDir('export', r.filePath); return { status: 'saved', path: r.filePath }; }
      catch (err) { return { status: 'saveFailed' }; }
    }
  };
  return new Promise(resolve => {
    let chosen = false;
    const wrap = (key, fail) => async () => {
      chosen = true;
      try { resolve((await actions[key]()) || { status: 'none' }); } catch (err) { resolve({ status: fail }); }
    };
    // 「ごみ箱に入れる…」は、選んだことだけを返す(本文のリンクを消すのは画面側なので、確認と削除は attach:trash で行う)
    const tpl = buildAttachTemplate(!!image, { copy: wrap('copy', 'copyFailed'), open: wrap('open', 'none'), show: wrap('show', 'none'), save: wrap('save', 'saveFailed'), trash: canTrash ? wrap('trash', 'none') : null,
      embed: pdf === 'link' ? wrap('embed', 'none') : null, unembed: pdf === 'embed' ? wrap('unembed', 'none') : null, unsize: sized ? wrap('unsize', 'none') : null }, lang);
    // 何も選ばずに閉じたとき(クリックの処理より後に呼ばれることがあるので少し待つ)
    Menu.buildFromTemplate(tpl).popup({ window: win, callback: () => setTimeout(() => { if (!chosen) resolve({ status: 'none' }); }, 300) });
  });
});

/* 添付をごみ箱に入れる(編集画面で選んだとき)。確認してから、ファイルをごみ箱へ。refs = 本文の中のこの添付へのリンクの数
   (リンクを消すのは画面側で、「元に戻す」で戻せる)。ファイルは中身から名前が決まるので、ごみ箱から戻せばそのまま表示される */
ipcMain.handle('attach:trash', async (e, noteId, fileId, name, refs) => {
  if (!fromOurWindow(e) || store.readOnly || store.isReadOnly(noteId)) return { status: 'failed' };
  const p = store.attachmentPath(noteId, fileId);
  if (!p) return { status: 'missing' };
  const n = Math.max(0, Math.floor(Number(refs) || 0));
  const r = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: [T('attTrashButton'), T('cancel')],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: APP_NAME,
    message: T('attTrashQ', { name: String(name || fileId).slice(0, 120) }),
    detail: T('attTrashDetail', { n: n })
  });
  if (r.response !== 0) return { status: 'cancelled' };
  try { return { status: 'trashed', where: await moveToTrash(p) }; } catch (err) { return { status: 'failed' }; }
});

/* ---------- 古い履歴の削除 ----------
   k = 残す最も古い版(編集の個数で数えた位置)、n = 画面が持っている編集の個数(ファイルと食い違えば中止)。
   確認のダイアログ(初めは「キャンセル」。元に戻せないことを書く)→ 求められればアーカイブに書き出す → 書き換える
   → 残る版で使っていない添付をごみ箱へ。アーカイブを書き出せなかった・やめたときは、何も削除しない */
const fmtBytes = b => (b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(1) + ' KB' : (b / 1048576).toFixed(1) + ' MB');
ipcMain.handle('history:prune', async (e, id, k, n, title) => {
  if (!fromOurWindow(e) || !validId(id) || store.readOnly || store.isReadOnly(id)) return { status: 'failed' };
  let plan;
  try { plan = store.prunePlan(id, k, n); } catch (err) { return { status: 'failed' }; }
  const from = plan.base + 1, to = plan.base + plan.removed;
  const r = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: [T('pruneButton'), T('cancel')],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: APP_NAME,
    message: T('pruneQ', { from: from, to: to, n: plan.removed }),
    detail: T('pruneDetail', { keep: to + 1, total: plan.base + n }) + (plan.orphans.length ? T('pruneFiles', { n: plan.orphans.length, size: fmtBytes(plan.bytes) }) : ''),
    checkboxLabel: T('pruneArchive'),
    checkboxChecked: true
  });
  if (r.response !== 0) return { status: 'cancelled' };
  let archive = null;
  if (r.checkboxChecked) {
    const x = await exportArchiveFile(id, title, T('pruneArcSuffix'));
    if (x.status === 'cancelled') return { status: 'cancelled' };
    if (x.status !== 'saved') return { status: 'archiveFailed' };
    archive = x.path;
  }
  let res;
  try { res = store.prune(id, k, n, Date.now()); } catch (err) { return { status: 'failed', archive: archive }; }
  let trashed = 0, where = 'recycle';
  for (const o of res.orphans) { try { if ((await moveToTrash(o.path)) === 'folder') where = 'folder'; trashed++; } catch (err) { /* 残しておく */ } }
  return { status: 'pruned', from: from, to: to, trashed: trashed, where: where, archive: archive };
});

/* ---------- 画面の状態に合わせて、実行できないメニューを押せなくする ----------
   edit: 「テキスト」表示か(リンクの挿入・添付は「テキスト」表示だけ。「検索と置換…」はどの表示でも使え、
   プレビュー・履歴の表示・読み取り専用のメモでは検索だけのバーになる)、fmt: 行の書式(引用など)を使えるか(「テキスト」表示と、プレビューでかたまりを編集している間)、
   deco: 装飾(太字など)を使えるか(fmt のときと、プレビューで表のセルを編集している間)、lines: 行番号が出る表示か(プレビューでは出ない)、
   back: 「前に見たメモに戻る」で戻れるメモがあるか、hist: 履歴の表示か(古い履歴の削除は履歴の表示だけ)、
   base: いま見ている表示(edit / preview。履歴の表示の中ではその元の表示。「表示」→「編集」「プレビュー」は、いま見ていないほうだけ押せる)、
   ro: 今のメモを変えられないか(メモの読み取り専用か、保存先を読み取り専用で開いている。書式・リンクの挿入・添付・古い履歴の削除を押せなくする)、
   noteRo: 今のメモ自体が読み取り専用か(「読み取り専用」のチェック)。押せない項目はキー操作も効かない。
   bm: 今のメモがブックマークに入っているか、sort / sortRev: 「全メモ」の一覧の並べ替え(SORT_KEYS のどれか)と逆順か */
const SORT_KEYS = ['updated', 'created', 'name', 'len', 'versions'];
let ui = { edit: true, fmt: true, deco: true, lines: true, back: false, hist: false, base: 'edit', ro: false, noteRo: false, bm: false, sort: 'updated', sortRev: false };
ipcMain.on('ui:state', (e, st) => {
  if (!fromOurWindow(e) || !st) return;
  const next = { edit: !!st.edit, fmt: !!st.fmt, deco: !!st.deco, lines: !!st.lines, back: !!st.back, hist: !!st.hist, base: st.base === 'preview' ? 'preview' : 'edit', ro: !!st.ro, noteRo: !!st.noteRo, bm: !!st.bm, sort: SORT_KEYS.includes(st.sort) ? st.sort : 'updated', sortRev: !!st.sortRev };
  if (Object.keys(next).every(k => next[k] === ui[k])) return;
  ui = next;
  buildMenu();
});

/* ---------- 最近見たメモ ----------
   一覧は画面側が持ち(保存先ごと)、メモを開くたびに、今のメモを除いた最大10件を送ってくる。ここではメニューを作り直すだけ */
let recentItems = [];
ipcMain.on('recent:set', (e, items) => {
  if (!fromOurWindow(e) || !Array.isArray(items)) return;
  recentItems = items.slice(0, 10).filter(x => x && typeof x.id === 'string').map(x => ({ id: x.id, title: String(x.title || '').slice(0, 60), deleted: !!x.deleted }));
  buildMenu();
});
// メニューの & はアクセスキーの印になるので、文字として出すときは && にする
const menuLabel = t => String(t).replace(/&/g, '&&');
function recentMenu() {
  const items = recentItems.length
    ? recentItems.map(r => ({ label: menuLabel(r.title + (r.deleted ? ' ' + T('recentDeleted') : '')), click: () => send('open:' + r.id) }))
    : [{ label: T('mRecentNone'), enabled: false }];
  return items.concat([{ type: 'separator' }, { label: T('mRecentClear'), enabled: recentItems.length > 0, click: () => send('recent:clear') }]);
}

/* ---------- プロパティ: メモの実体のファイル ---------- */
ipcMain.handle('note:info', (e, id) => {
  if (!fromOurWindow(e) || !validId(id)) return null;
  const st = p => { try { return { path: p, size: fs.statSync(p).size }; } catch (err) { return { path: p, size: null }; } };
  const dir = store.filesDir(id);
  let count = 0, total = 0;
  try { for (const f of fs.readdirSync(dir)) { const s2 = fs.statSync(path.join(dir, f)); if (s2.isFile() && !f.endsWith('.tmp')) { count++; total += s2.size; } } } catch (err) { /* 添付が無い */ }
  return { jsonl: st(store.file(id, '.jsonl')), md: st(store.file(id, '.md')), files: { path: dir, exists: fs.existsSync(dir), count: count, total: total } };
});
ipcMain.handle('note:reveal', (e, id, kind) => {
  if (!fromOurWindow(e) || !validId(id)) return false;
  const p = kind === 'jsonl' ? store.file(id, '.jsonl') : kind === 'md' ? store.file(id, '.md') : kind === 'files' ? store.filesDir(id) : null;
  if (!p || !fs.existsSync(p)) return false;
  shell.showItemInFolder(p);
  return true;
});
/* 「テキストとして貼り付け」(Chromium の書式なしの貼り付け。Windows の Ctrl+Shift+V と同じ)。
   画面側は、頼む前に「次の貼り付けは文字のまま」と覚えておく(貼り付けで書式を保つ設定でも、Markdown にしない) */
ipcMain.handle('edit:pastePlain', e => { if (fromOurWindow(e)) e.sender.pasteAndMatchStyle(); return null; });
ipcMain.handle('app:copyText', async (e, text) => {
  if (!fromOurWindow(e)) return false;
  await clipboard.writeText(String(text || '').slice(0, 4096));
  return true;
});

/* ---------- テキストの取り込み・書き出し ----------
   取り込み: 「送る」メニュー、起動時の引数、メニューから選んだファイルを読み、文字コードを見分けて画面に渡す(メモを作るのは画面側)。
   取り込んだメモは EverPad のメモで、元のファイルとは関係を持たない(どこから取り込んだかも記録しない)。 */
let rendererReady = false;
const pendingImports = [];
function importMessage(r) {
  if (r.reason === 'binary') return T('impBinary');
  if (r.reason === 'tooLarge') return T('impTooLarge', { mb: MAX_IMPORT / 1024 / 1024 });
  return T('impUndecodable', { enc: r.encoding, line: r.line, col: r.col, context: r.context, bytes: r.bytes.join(' ') });
}
function readTextFile(file, ctx) {
  const name = path.basename(file);
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return { name: name, ok: false, message: T('impNotFile') };
    if (st.size > MAX_IMPORT) return { name: name, ok: false, message: T('impTooLarge', { mb: MAX_IMPORT / 1024 / 1024 }) };
    const r = decodeText(fs.readFileSync(file));
    if (!r.ok) return { name: name, ok: false, message: importMessage(r) };
    // 本文の画像のうち、このファイルと同じフォルダかその下にあるものは、メモができてから添付にする(mdimages.js)。
    // 画面には、取り込むファイルの場所ではなく、合言葉(images)だけを渡す
    // Obsidian の保管庫(上に .obsidian があるフォルダ)の中のファイルは、Obsidian だけの書き方も直す(obsimport.js)
    const vault = obsImport.findVault(file);
    const li = vault
      ? obsImport.convert(r.text, file, vault, { tags: importPrefs().obsTags, cache: ctx && ctx.vaults })
      : mdImages.localImages(r.text, file);
    const item = { name: name, ok: true, text: li.text, encoding: r.encoding };
    if (vault) {
      // メモへのリンクの行き先(保管庫の中の .md)。画面には渡さず、runImport が「一緒に取り込んだファイルの何番目か」に直す
      item.obs = true;
      item.links = li.links.map(l => ({ display: l.display }));
      Object.defineProperty(item, 'linkPaths', { value: li.links.map(l => obsImport.resolveNote(l.target, file, vault, ctx && ctx.vaults)) });
      try { Object.defineProperty(item, 'realPath', { value: fs.realpathSync(file) }); } catch (e) { /* リンクの行き先にならないだけ */ }
    }
    if (li.files.length) {
      const token = crypto.randomBytes(16).toString('hex');
      pendingImportImages.set(token, li.files);
      setTimeout(() => pendingImportImages.delete(token), 10 * 60 * 1000).unref();
      item.images = token;
      item.imageCount = li.files.length;
    }
    return item;
  } catch (err) { return { name: name, ok: false, message: T('impReadFailed') }; }
}
/* ---------- 保存した Web ページ(.mhtml・.html)のインポート ----------
   ファイルを読んで画像を取り出すのは webimport.js、本文の選び出しと Markdown への変換は画面側(renderer/webpage.js)。
   画面には HTML の文字と合言葉(web)だけを渡す。画面は、ページの画像の候補を渡して、添付の名前を受け取る(import:webImages) */
const TEN_MIN = 10 * 60 * 1000;
function readWebFile(file, mode) {
  const name = path.basename(file);
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return { name: name, ok: false, message: T('impNotFile') };
    if (st.size > webImport.MAX_PAGE) return { name: name, ok: false, message: T('impTooLarge', { mb: webImport.MAX_PAGE / 1024 / 1024 }) };
    const page = webImport.readPage(file);
    if (!page) return { name: name, ok: false, message: T('impWebBroken') };
    const token = crypto.randomBytes(16).toString('hex');
    pendingWebPages.set(token, webImport.imagePicker(page));
    setTimeout(() => { pendingWebPages.delete(token); pendingImportImages.delete(token); }, TEN_MIN).unref();
    return { name: name, ok: true, kind: 'web', web: token, mode: mode, html: page.html, url: page.url, date: page.date };
  } catch (err) { return { name: name, ok: false, message: T('impReadFailed') }; }
}
// 画像ごとの候補(参照の並び)→ [{ id: 添付の名前 } | { tiny: true } | null]。取り込む画像は、メモができてから import:images で添付にする
ipcMain.handle('import:webImages', (e, token, lists) => {
  if (!fromOurWindow(e) || typeof token !== 'string' || !pendingWebPages.has(token) || !Array.isArray(lists)) return [];
  const picker = pendingWebPages.get(token);   // 2回呼ばれる(SVG は、画面が PNG にしてからもう一度渡す)
  const out = lists.slice(0, 2000).map(picker.pick);
  if (picker.files.length) pendingImportImages.set(token, picker.files);
  return out;
});
// 取り込み方を選んでもらう(1回のインポートで1度だけ)。HTML は、今までどおりタグの付いた文字のまま取り込むこともできる
async function askWebMode(files) {
  const modes = ['main', 'all'].concat(files.some(webImport.isHtml) ? ['raw'] : []);
  const r = await dialog.showMessageBox(win, {
    type: 'question', title: APP_NAME, noLink: true, defaultId: 0, cancelId: modes.length,
    buttons: modes.map(m => T({ main: 'impWebMain', all: 'impWebAll', raw: 'impWebRaw' }[m])).concat([T('cancel')]),
    message: T('impWebQ', { n: files.length, name: path.basename(files[0]) }), detail: T('impWebDetail') + (modes.length > 2 ? '\n' + T('impWebRawDetail') : '')
  });
  return modes[r.response] || null;
}
/* ---------- アーカイブ(.everpad)のインポート ----------
   同じ ID のメモがあれば「上書き / 新しい ID で取り込む / 中止」を選んでもらう。
   上書きは、いまあるメモのファイルをごみ箱に移してから書く(EverPad からは元に戻せない)。
   インポートしたメモは、取り込んだ時刻を記録して、一覧のいちばん上に出す */
const MAX_ARCHIVE = 1024 * 1024 * 1024;   // 1GB
const pad2 = n => String(n).padStart(2, '0');
function newNoteId() {
  for (;;) {
    const d = new Date();
    const id = '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds()) + '-' + Math.random().toString(36).slice(2, 6).padEnd(4, '0');
    if (!fs.existsSync(store.file(id, '.jsonl'))) return id;
  }
}
function archiveMessage(e) {
  if (e.code === 'notArchive') return T('arcNotArchive');
  if (e.code === 'newerFormat') return T('arcNewer');
  if (e.code === 'tooLarge') return T('arcTooLarge', { mb: MAX_ARCHIVE / 1024 / 1024 });
  return T('arcBroken');
}
function startsWithZip(file) {
  try { const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(4); fs.readSync(fd, b, 0, 4, 0); fs.closeSync(fd); return b.readUInt32LE(0) === 0x04034b50; } catch (e) { return false; }
}
async function importArchive(file, flushOnce) {
  const name = path.basename(file);
  let arc;
  try {
    if (fs.statSync(file).size > MAX_ARCHIVE) return { name: name, ok: false, message: T('arcTooLarge', { mb: MAX_ARCHIVE / 1024 / 1024 }) };
    const buf = fs.readFileSync(file);
    if (!looksLikeArchive(buf)) return { name: name, ok: false, message: T('arcNotArchive') };
    arc = readArchive(buf);
  } catch (e) { return { name: name, ok: false, message: e.code ? archiveMessage(e) : T('impReadFailed') }; }
  let id = arc.manifest.id, replaced = false;
  if (fs.existsSync(store.file(id, '.jsonl'))) {
    await flushOnce();   // 開いているメモの書き込み待ちの編集を、先に書き出しておく
    const title = titleOf(store.readLatest(id) || '') || T('untitled');
    const r = await dialog.showMessageBox(win, {
      type: 'warning', title: APP_NAME, noLink: true, defaultId: 1, cancelId: 2,
      buttons: [T('arcOverwrite'), T('arcNewId'), T('arcCancel')],
      message: T('arcExistsQ', { title: title }),
      detail: (store.isReadOnly(id) ? T('arcExistsRo') + '\n\n' : '') + T('arcExistsDetail')
    });
    if (r.response === 2) return null;   // 中止(知らせない)
    if (r.response === 0) {
      for (const p of store.paths(id)) {
        try { await moveToTrash(p); } catch (err) { return { name: name, ok: false, message: T('arcWriteFailed') }; }
      }
      store.forget(id);
      replaced = true;
    } else id = newNoteId();
  }
  try { store.importNote(id, arc, Date.now()); } catch (e) { return { name: name, ok: false, message: T('arcWriteFailed') }; }
  return { name: name, ok: true, kind: 'archive', id: id, replaced: replaced };
}
// インポートは順番に1つずつ行う(確認の窓が重ならないように)
let importChain = Promise.resolve();
function importFiles(files) {
  if (!files.length) return;
  if (!rendererReady || !win || win.isDestroyed()) { pendingImports.push(...files); ensureWindow(); return; }
  importChain = importChain.then(() => runImport(files.slice(0, 200))).catch(() => {});
}
async function runImport(files) {
  let flushed = null;
  const flushOnce = () => flushed || (flushed = flushRenderer());
  const items = [];
  const webs = store.readOnly ? [] : files.filter(webImport.isWebPage);
  const webMode = webs.length ? await askWebMode(webs) : null;
  const ctx = { vaults: new Map() };   // 同じ保管庫から何件も取り込むときに、保管庫の一覧を使い回す
  for (const file of files) {
    // 保存先を読み取り専用で開いているときは、取り込まない(読めなかったファイルと同じ一覧で知らせる)
    if (store.readOnly) { items.push({ name: path.basename(file), ok: false, message: T('dirRoBlocked') }); continue; }
    if (startsWithZip(file)) { const r = await importArchive(file, flushOnce); if (r) items.push(r); }
    else if (webImport.isWebPage(file) && !webMode) continue;   // キャンセル
    else if (webImport.isMhtml(file) || (webImport.isHtml(file) && webMode !== 'raw')) items.push(readWebFile(file, webMode === 'raw' ? 'main' : webMode));
    else items.push(readTextFile(file, ctx));
  }
  // Obsidian のメモへのリンク: 行き先が一緒に取り込んだファイルなら、その番号(key)。画面がメモを作ってから note: のリンクにする
  const keyOf = new Map();
  items.forEach((it, k) => { it.key = k; if (it.realPath) keyOf.set(it.realPath, k); });
  for (const it of items) if (it.links) it.links.forEach((l, i) => { const p = it.linkPaths[i]; l.to = p && keyOf.has(p) ? keyOf.get(p) : -1; });
  if (!items.length || !win || win.isDestroyed()) return;
  win.webContents.send('import:texts', items);
  if (win.isMinimized()) win.restore();
  win.focus();
}
ipcMain.on('app:ready', e => {
  if (!fromOurWindow(e)) return;
  rendererReady = true;
  if (!isStore) scheduleStartupCheck();
  for (const name of pendingSends.splice(0)) win.webContents.send('menu', name);
  if (pendingImports.length) importFiles(pendingImports.splice(0));
});
const WEB_EXTS = ['mhtml', 'mht', 'html', 'htm'];
const TEXT_EXTS = ['txt', 'md', 'markdown', 'csv', 'tsv', 'log', 'ini', 'json', 'xml', 'html', 'htm'];
async function pickImport() {
  const r = await dialog.showOpenDialog(win, {
    title: T('impPickTitle'),
    defaultPath: importStartDir(),
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: T('impFilterSupported'), extensions: ['everpad', 'mhtml', 'mht'].concat(TEXT_EXTS) },
      { name: T('arcFilter'), extensions: ['everpad'] },
      { name: T('impFilterWeb'), extensions: WEB_EXTS },
      { name: T('impFilterText'), extensions: TEXT_EXTS },
      { name: T('impFilterAll'), extensions: ['*'] }
    ]
  });
  if (r.canceled || !r.filePaths.length) return;
  rememberDir('import', r.filePaths[0]);
  importFiles(r.filePaths);
}
// 書き出し: UTF-8(BOM なし)、改行は CRLF
ipcMain.handle('export:text', async (e, title, text) => {
  if (!fromOurWindow(e)) return { status: 'failed' };
  const name = (String(title || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim().slice(0, 80) || APP_NAME) + '.txt';
  const r = await dialog.showSaveDialog(win, {
    title: T('expTitle'),
    defaultPath: path.join(exportStartDir(), name),
    filters: [{ name: T('expFilterText'), extensions: ['txt'] }, { name: 'Markdown', extensions: ['md'] }]
  });
  if (r.canceled || !r.filePath) return { status: 'cancelled' };
  try {
    fs.writeFileSync(r.filePath, String(text).replace(/\n/g, '\r\n'), 'utf8');
    rememberDir('export', r.filePath);
    return { status: 'saved', path: r.filePath };
  } catch (err) { return { status: 'failed' }; }
});

/* ---------- Markdown のエクスポート ----------
   本文を GitHub などで見やすい Markdown にし、添付もファイルとして出す(変換と書き込みは mdexport.js)。
   画面の窓(app.js の exportMd)で、書き出す添付・添付を入れる場所・書き方を変えるかを選ぶ。書き出すファイルとフォルダは、
   ここ(mdx)だけが持ち、画面からは「参照…」で出す窓を通してだけ変えられる。
   mdx: { id: メモ, text: 本文, refs: 本文の添付, file: .md のパス, asked: 上書きを確かめたパス, other: 別のフォルダ } */
let mdx = null;
const isDir = d => { try { return typeof d === 'string' && !!d && fs.statSync(d).isDirectory(); } catch (e) { return false; } };
ipcMain.handle('mdx:open', (e, id, title, text) => {
  if (!fromOurWindow(e) || !validId(id) || typeof text !== 'string' || text.length > 50 * 1024 * 1024) return null;
  const o = readConfig().mdExport || {};
  const name = (String(title || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim().slice(0, 80) || APP_NAME) + '.md';
  const refs = mdExport.attachments(text);
  mdx = { id: id, text: text, refs: refs, file: path.join(exportStartDir(), name), asked: '', other: isDir(o.other) ? o.other : '' };
  const size = fid => { try { return fs.statSync(store.attachmentPath(id, fid)).size; } catch (err) { return null; } };   // 無ければ null
  return {
    place: o.place === 'other' && mdx.other ? 'other' : 'sub', sub: mdExport.cleanSub(o.sub) || 'images',
    // 書き方。0.56.0 はオン・オフ(compat)だけを覚えていた
    style: mdExport.MODES.includes(o.style) ? o.style : o.compat === false ? 'raw' : 'github',
    files: refs.map(r => ({ id: r.id, name: r.name || mdExport.fileName(r), image: r.image, size: size(r.id) }))
  };
});
ipcMain.handle('mdx:pick', async (e, what) => {
  if (!fromOurWindow(e) || !mdx) return false;
  const st = mdx;
  if (what === 'dir') {
    const r = await dialog.showOpenDialog(win, { title: T('mdxPickDir'), defaultPath: st.other || path.dirname(st.file), properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths.length) return false;
    st.other = r.filePaths[0];
    return true;
  }
  const r = await dialog.showSaveDialog(win, { title: T('mdxTitle'), defaultPath: st.file, filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }] });
  if (r.canceled || !r.filePath) return false;
  st.file = path.extname(r.filePath) ? r.filePath : r.filePath + '.md';
  st.asked = r.filePath;   // 上書きしてよいかは、いまの窓が確かめている
  return true;
});
/* 添付を入れるフォルダ。{ dir, error }。error: 'sub'(名前が使えない)・'other'(選んでいない)・'drive'(相対パスが作れない) */
function mdxDir(place, sub) {
  if (place === 'other') {
    if (!isDir(mdx.other)) return { dir: '', error: 'other' };
    return { dir: mdx.other, error: mdExport.relUrl(mdx.file, mdx.other, 'x') == null ? 'drive' : '' };
  }
  const s = mdExport.cleanSub(sub);
  return s ? { dir: path.join(path.dirname(mdx.file), ...s.split('/')), error: '' } : { dir: '', error: 'sub' };
}
// 窓に出すもの: 書き出すファイル、別のフォルダ、誤り、本文での書き方の例(fileId の添付)
ipcMain.handle('mdx:view', (e, place, sub, fileId) => {
  if (!fromOurWindow(e) || !mdx) return null;
  const d = mdxDir(place, sub), ref = mdx.refs.find(r => r.id === fileId);
  let example = '';
  if (!d.error && ref) example = mdExport.relUrl(mdx.file, d.dir, mdExport.fileNames([ref], d.dir).get(ref.id));
  return { file: mdx.file, other: mdx.other, error: d.error, example: example };
});
ipcMain.handle('mdx:save', async (e, o) => {
  if (!fromOurWindow(e) || !mdx || !o || !Array.isArray(o.ids)) return { status: 'failed' };
  const st = mdx, d = mdxDir(o.place, o.sub), style = mdExport.MODES.includes(o.style) ? o.style : 'raw';
  const refs = st.refs.filter(r => o.ids.includes(r.id) && store.attachmentPath(st.id, r.id));
  if (refs.length && d.error) return { status: 'failed' };
  if (st.file !== st.asked && fs.existsSync(st.file)) {
    const r = await dialog.showMessageBox(win, { type: 'warning', title: APP_NAME, noLink: true, buttons: [T('mdxReplace'), T('cancel')], defaultId: 1, cancelId: 1,
      message: T('mdxExists', { name: path.basename(st.file) }), detail: st.file });
    if (r.response !== 0) return { status: 'cancelled' };
  }
  try {
    const n = mdExport.write({ text: st.text, file: st.file, mode: style, refs: refs, all: st.refs, dir: d.dir, source: fid => store.attachmentPath(st.id, fid) });
    rememberDir('export', st.file);
    try {
      const c = readConfig();
      c.mdExport = { place: o.place === 'other' ? 'other' : 'sub', sub: mdExport.cleanSub(o.sub) || 'images', other: st.other, style: style };
      writeConfig(c);
    } catch (err) { /* 覚えられなくても動く */ }
    return { status: 'saved', path: st.file, count: n };
  } catch (err) { return { status: 'failed' }; }
});

// EverPad アーカイブとしてエクスポート(本文・全履歴・添付を1つのファイルに)
ipcMain.handle('export:archive', (e, id, title) => {
  if (!fromOurWindow(e) || !validId(id)) return { status: 'failed' };
  return exportArchiveFile(id, title);
});
/* 保存先を尋ねて、アーカイブを書く。{ status: 'saved' | 'cancelled' | 'failed', path } (古い履歴を削除する前にも使う) */
async function exportArchiveFile(id, title, suffix) {
  let data;
  try {
    const jsonl = fs.readFileSync(store.file(id, '.jsonl'));
    const head = JSON.parse(jsonl.toString('utf8').split('\n')[0]);
    const dir = store.filesDir(id), files = [];
    if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) { if (validFileId(f)) files.push({ fileId: f, data: fs.readFileSync(path.join(dir, f)) }); }
    data = buildArchive({ id: id, title: String(title || ''), created: head.c, jsonl: jsonl, md: store.readLatest(id) || '', files: files }, app.getVersion());
  } catch (err) { return { status: 'failed' }; }
  const name = (String(title || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim().slice(0, 80) || APP_NAME) + (suffix || '') + '.everpad';
  const r = await dialog.showSaveDialog(win, {
    title: T('arcExportTitle'),
    defaultPath: path.join(exportStartDir(), name),
    filters: [{ name: T('arcFilter'), extensions: ['everpad'] }]
  });
  if (r.canceled || !r.filePath) return { status: 'cancelled' };
  try { fs.writeFileSync(r.filePath, data); rememberDir('export', r.filePath); return { status: 'saved', path: r.filePath }; }
  catch (err) { return { status: 'failed' }; }
}

/* ---------- 「送る」メニュー ---------- */
const sendToLink = () => sendToPath(app.getPath('appData'), isPortable ? APP_NAME + ' (Portable)' : APP_NAME);
function setSendTo(on) {
  const link = sendToLink();
  try {
    if (on) {
      const t = shortcutTarget({ isPackaged: app.isPackaged, execPath: process.execPath, portableExe: process.env.PORTABLE_EXECUTABLE_FILE, appPath: app.getAppPath() });
      fs.mkdirSync(path.dirname(link), { recursive: true });
      if (!shell.writeShortcutLink(link, 'create', { target: t.target, args: t.args, description: APP_NAME, icon: t.target, iconIndex: 0 })) throw new Error('shortcut');
    } else if (fs.existsSync(link)) fs.unlinkSync(link);
  } catch (err) { dialog.showErrorBox(APP_NAME, T('sendToFailed')); }
}
// 「送る」メニューへの登録(設定の窓の「その他」)。Windows のインストール版と portable 版だけ(Store 版には無い)
const canSendTo = () => process.platform === 'win32' && !isStore;

/* ---------- 印刷・PDF ----------
   紙面は画面側が用意する(印刷するときだけ本文を出すスタイル)。ここでは印刷ダイアログと PDF の書き出しをする。 */
/* 画面から来る、メモごとの表示・印刷の設定(フロントマターの toc・toc-depth・lang・papersize・orientation と、目次の見出しの言葉)を、
   決まった形にそろえる。知らない値は既定に戻す */
const PAPER_NAMES = ['A4', 'A5', 'B5', 'Letter', 'Legal'];
function cleanOpts(o) {
  o = o && typeof o === 'object' ? o : {};
  const depth = Number.isInteger(o.tocDepth) && o.tocDepth >= 1 && o.tocDepth <= 6 ? o.tocDepth : 3;
  const lang = typeof o.lang === 'string' && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8}){0,4}$/.test(o.lang) ? o.lang : '';
  const tocTitle = typeof o.tocTitle === 'string' ? o.tocTitle.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 100) : '';
  return { toc: o.toc === true, tocDepth: depth, tocTitle: tocTitle, lang: lang, paper: PAPER_NAMES.includes(o.paper) ? o.paper : '', landscape: o.landscape === true };
}
/* 印刷の用紙: フロントマターで決めたときだけ渡す(決めていなければ、今までどおりプリンターの設定)。B5 は JIS の大きさ(μm) */
function printPage(page) {
  const p = cleanOpts(page), o = {};
  if (p.paper) o.pageSize = p.paper === 'B5' ? { width: 182000, height: 257000 } : p.paper;
  if (p.landscape) o.landscape = true;
  return o;
}
ipcMain.handle('print:print', (e, page) => {
  if (!fromOurWindow(e)) return 'failed';
  return new Promise(resolve => {
    win.webContents.print(Object.assign({ printBackground: true }, printPage(page)), (ok, reason) => resolve(ok ? 'ok' : /cancel/i.test(String(reason)) ? 'cancelled' : 'failed'));
  });
});
// 用紙: 米国・カナダは Letter、それ以外は A4
const paperSize = () => (/[-_](US|CA)\b/i.test(app.getSystemLocale() + ' ' + (app.getPreferredSystemLanguages()[0] || '')) ? 'Letter' : 'A4');
ipcMain.handle('print:pdf', async (e, title, page) => {
  if (!fromOurWindow(e)) return { status: 'failed' };
  const name = (String(title || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim().slice(0, 80) || APP_NAME) + '.pdf';
  const r = await dialog.showSaveDialog(win, {
    title: T('pdfSaveTitle'),
    defaultPath: path.join(exportStartDir(), name),
    filters: [{ name: 'PDF', extensions: ['pdf'] }]
  });
  if (r.canceled || !r.filePath) return { status: 'cancelled' };
  try {
    // 用紙の大きさと向きは、紙面の @page の size で決める(フロントマターで決めたとき。B5 は JIS の大きさ)。決めていなければ地域の用紙
    const data = await win.webContents.printToPDF(Object.assign({ printBackground: true, preferCSSPageSize: true, pageSize: paperSize() }, cleanOpts(page).landscape ? { landscape: true } : {}));
    fs.writeFileSync(r.filePath, data);
    rememberDir('export', r.filePath);
    return { status: 'saved', path: r.filePath };
  } catch (err) { return { status: 'failed' }; }
});

/* スライドショー(画面側の「表示」→「スライドショー」)の間だけ、窓を全画面にする。もとから全画面なら、そのままにする */
let showWasFull = null;
ipcMain.handle('win:show', (e, on) => {
  if (!fromOurWindow(e) || !win || win.isDestroyed()) return;
  if (on) {
    if (showWasFull == null) showWasFull = win.isFullScreen();
    if (!showWasFull) win.setFullScreen(true);
  } else {
    if (showWasFull === false) win.setFullScreen(false);
    showWasFull = null;
  }
});

/* Web ページ(HTML か MHTML)として書き出す。本文は画面側で整形した HTML(画像は cid:<ファイルID>@everpad で参照)。
   画像はこのメモの添付から読み、数式があれば KaTeX の CSS とフォントも入れる。
   HTML は画像とフォントを data: で埋め込んだ1つのファイル、MHTML は別の部分として入れた1つのファイル */
const PAGE_KINDS = {
  html: { ext: 'html', title: 'htmlSaveTitle', filter: { name: 'HTML', extensions: ['html', 'htm'] } },
  mhtml: { ext: 'mhtml', title: 'mhtmlSaveTitle', filter: { name: 'MHTML', extensions: ['mhtml', 'mht'] } },
  adoc: { ext: 'adoc', title: 'adocSaveTitle', filter: { name: 'AsciiDoc', extensions: ['adoc', 'asciidoc'] } },
  docx: { ext: 'docx', title: 'docxSaveTitle', filter: { name: 'Word', extensions: ['docx'] } },
  tex: { ext: 'tex', title: 'texSaveTitle', filter: { name: 'LaTeX', extensions: ['tex'] } },
  slides: { ext: 'html', title: 'slidesSaveTitle', filter: { name: 'HTML', extensions: ['html', 'htm'] } },
  pptx: { ext: 'pptx', title: 'pptxSaveTitle', filter: { name: 'PowerPoint', extensions: ['pptx'] } }
};
/* 画面から来る文書の情報(フロントマターの題名・著者・日付・タグ)を、決まった形と長さにそろえる */
function cleanMeta(m) {
  m = m && typeof m === 'object' ? m : {};
  const str = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n) : '');
  const list = (v, max, n) => (Array.isArray(v) ? v.map(x => str(x, n)).filter(x => x).slice(0, max) : []);
  return { title: str(m.title, 500), author: list(m.author, 20, 200), date: str(m.date, 100), keywords: list(m.keywords, 50, 100) };
}
ipcMain.handle('export:page', async (e, id, p, kind) => {
  const k = Object.prototype.hasOwnProperty.call(PAGE_KINDS, kind) ? PAGE_KINDS[kind] : null;
  if (!fromOurWindow(e) || !k || !validId(id) || !p || typeof p.bodyHtml !== 'string' || p.bodyHtml.length > 50 * 1024 * 1024) return { status: 'failed' };
  const title = String(p.title || '');
  const meta = cleanMeta(p.meta), opts = cleanOpts(p.opts);
  const name = (title.replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim().slice(0, 80) || APP_NAME) + '.' + k.ext;
  const r = await dialog.showSaveDialog(win, {
    title: T(k.title),
    defaultPath: path.join(exportStartDir(), name),
    filters: [k.filter]
  });
  if (r.canceled || !r.filePath) return { status: 'cancelled' };
  if (kind === 'pptx') {
    try {
      await writePptxFile(id, title, p.bodyHtml, r.filePath, meta, typeof p.font === 'string' ? p.font : '');
      rememberDir('export', r.filePath);
      return { status: 'saved', path: r.filePath };
    } catch (err) { return { status: 'failed' }; }
  }
  if (kind === 'adoc' || kind === 'docx' || kind === 'tex') {
    try {
      await writeDocFile(id, title, p.bodyHtml, kind, r.filePath, meta, opts);
      rememberDir('export', r.filePath);
      return { status: 'saved', path: r.filePath };
    } catch (err) { return { status: 'failed' }; }
  }
  try {
    const parts = [];
    for (const f of pageexport.referencedImages(p.bodyHtml)) {
      const fp = store.attachmentPath(id, f);
      if (fp) parts.push({ cid: pageexport.cidOf(f), type: pageexport.imageType(f), data: fs.readFileSync(fp) });
    }
    let kx = null;
    if (/class="katex/.test(p.bodyHtml)) {
      const dir = path.join(__dirname, 'renderer', 'vendor', 'katex');
      kx = pageexport.katexCss(fs.readFileSync(path.join(dir, 'katex.min.css'), 'utf8'));
      for (const f of kx.fonts) parts.push({ cid: pageexport.cidOf(f), type: 'font/woff2', data: fs.readFileSync(path.join(dir, 'fonts', f)) });
    }
    const page = {
      lang: opts.lang || lang, title: meta.title || title, author: meta.author, keywords: meta.keywords, pageSize: pageSizeCss(opts), head: String(p.head || ''), foot: String(p.foot || ''), bodyHtml: p.bodyHtml,
      generator: APP_NAME + ' ' + app.getVersion(),
      css: pageexport.exportCss(fs.readFileSync(path.join(__dirname, 'renderer', 'styles.css'), 'utf8')),
      katexCss: kx && kx.css
    };
    // スライド: 1枚ずつ見せるスクリプトと、ボタンの言葉を入れる
    const html = kind === 'slides' ? pageexport.slidesHtml(Object.assign(page, { play: T('slidesPlay'), playTitle: T('slidesPlayTitle') })) : pageexport.pageHtml(page);
    const data = kind === 'mhtml' ? pageexport.buildMhtml({ title: title, html: html, parts: parts }) : pageexport.buildHtml({ html: html, parts: parts });
    fs.writeFileSync(r.filePath, data);
    rememberDir('export', r.filePath);
    return { status: 'saved', path: r.filePath };
  } catch (err) { return { status: 'failed' }; }
});

/* AsciiDoc・Word・LaTeX として書き出す(本文の HTML の決まりは docexport.js を参照)。
   AsciiDoc: 画像は「(ファイル名)_images」フォルダーに写して、.adoc から参照する。
   Word: 画像はファイルの中に入れる。Word が読めない WebP・AVIF は PNG にして入れる。
   LaTeX: 画像と図の PNG は「(ファイル名)_images」フォルダーに置く(LaTeX で困る文字は _ にする)。LuaLaTeX が読めない形式の画像は PNG にする。
   PNG にできなかった画像は、.tex では [画像の説明] の文字になる */
async function writeDocFile(id, title, bodyHtml, kind, filePath, meta, opts) {
  meta = meta || cleanMeta(null);
  opts = opts || cleanOpts(null);
  const tree = docexport.bodyTree(bodyHtml);
  const files = docexport.treeImages(tree).filter(f => store.attachmentPath(id, f));
  if (kind === 'adoc') {
    const dirName = path.basename(filePath, path.extname(filePath)).replace(/[{}[\]]/g, '_') + '_images';
    const text = docexport.toAsciiDoc(tree, { title: title, meta: meta, opts: opts, imagesDir: files.length ? dirName : '' });
    if (files.length) {
      const dir = path.join(path.dirname(filePath), dirName);
      fs.mkdirSync(dir, { recursive: true });
      for (const f of files) fs.copyFileSync(store.attachmentPath(id, f), path.join(dir, f));
    }
    fs.writeFileSync(filePath, text);
    return;
  }
  if (kind === 'tex') {
    const dirName = docexport.texImagesDir(path.basename(filePath, path.extname(filePath)));
    const out = [], names = {}, convert = [];
    for (const f of files) {
      if (docexport.texImageOk(f)) { names[f] = f; out.push({ name: f, from: store.attachmentPath(id, f) }); }
      else convert.push({ f: f, data: fs.readFileSync(store.attachmentPath(id, f)), type: pageexport.imageType(f) });
    }
    if (convert.length) {
      const pngs = await imagesToPng(convert);
      convert.forEach((c, k) => { if (pngs[k]) { const name = c.f.replace('.', '-') + '.png'; names[c.f] = name; out.push({ name: name, data: pngs[k] }); } });
    }
    for (const d of docexport.texDiagrams(tree)) out.push({ name: d.file, data: Buffer.from(d.png, 'base64') });
    const text = docexport.toLatex(tree, { title: title, meta: meta, opts: opts, imagesDir: out.length ? dirName : '', images: names, paper: opts.paper || paperSize(), lang: lang, generator: APP_NAME + ' ' + app.getVersion() });
    if (out.length) {
      const dir = path.join(path.dirname(filePath), dirName);
      fs.mkdirSync(dir, { recursive: true });
      for (const o of out) { if (o.from) fs.copyFileSync(o.from, path.join(dir, o.name)); else fs.writeFileSync(path.join(dir, o.name), o.data); }
    }
    fs.writeFileSync(filePath, text);
    return;
  }
  const images = {}, convert = [];
  for (const f of files) {
    const ext = docexport.docxImageExt(f);
    const data = fs.readFileSync(store.attachmentPath(id, f));
    if (ext) images[f] = { data: data, ext: ext };
    else convert.push({ f: f, data: data, type: pageexport.imageType(f) });
  }
  if (convert.length) {
    const pngs = await imagesToPng(convert);
    convert.forEach((c, k) => { if (pngs[k]) images[c.f] = { data: pngs[k], ext: 'png' }; });
  }
  fs.writeFileSync(filePath, docexport.toDocx(tree, { title: title, meta: meta, opts: opts, lang: lang, paper: opts.paper || paperSize(), generator: APP_NAME + ' ' + app.getVersion(), images: images }));
}
/* PowerPoint として書き出す(本文の HTML の決まりは pptxexport.js を参照)。画像はファイルの中に入れ、PowerPoint が読めない WebP・AVIF は PNG にする */
async function writePptxFile(id, title, bodyHtml, filePath, meta, font) {
  const images = {}, convert = [];
  for (const f of pptxexport.pptxImages(bodyHtml)) {
    const fp = store.attachmentPath(id, f);
    if (!fp) continue;
    const ext = docexport.docxImageExt(f), data = fs.readFileSync(fp);
    if (ext) images[f] = { data: data, ext: ext };
    else convert.push({ f: f, data: data, type: pageexport.imageType(f) });
  }
  if (convert.length) {
    const pngs = await imagesToPng(convert);
    convert.forEach((c, k) => { if (pngs[k]) images[c.f] = { data: pngs[k], ext: 'png' }; });
  }
  fs.writeFileSync(filePath, pptxexport.toPptx(bodyHtml, { title: title, meta: meta, lang: lang, font: font.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 64), generator: APP_NAME + ' ' + app.getVersion(), images: images }));
}
/* 画像(WebP・AVIF など)を PNG にする。表示しない窓で、data: の画像を canvas に描いて PNG にする。
   読めなかったものは null */
async function imagesToPng(list) {
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  try {
    await w.loadURL('about:blank');
    const out = [];
    for (const it of list) {
      const src = 'data:' + (it.type || 'image/png') + ';base64,' + it.data.toString('base64');
      const url = await w.webContents.executeJavaScript('new Promise(r => { const i = new Image(); i.onload = () => { try { const c = document.createElement("canvas"); c.width = i.naturalWidth; c.height = i.naturalHeight; c.getContext("2d").drawImage(i, 0, 0); r(c.toDataURL("image/png")); } catch (e) { r(""); } }; i.onerror = () => r(""); i.src = ' + JSON.stringify(src) + '; })');
      out.push(/^data:image\/png;base64,/.test(url) ? Buffer.from(url.slice(url.indexOf(',') + 1), 'base64') : null);
    }
    return out;
  } catch (err) {
    return list.map(() => null);
  } finally { w.destroy(); }
}

/* 画面にまだ書き出していない編集を書き出させて、終わりを待つ(最長2秒) */
function flushRenderer() {
  return new Promise(resolve => {
    if (!win || win.isDestroyed()) return resolve();
    const done = () => { clearTimeout(t); ipcMain.removeListener('app:flushed', done); resolve(); };
    const t = setTimeout(done, 2000);
    ipcMain.once('app:flushed', done);
    win.webContents.send('app:flush');
  });
}

/* ---------- メニュー ---------- */
/* Mac ではウィンドウを閉じてもアプリが残るので、ウィンドウが無いときにメニューやファイルが来たら、ウィンドウを開いてから渡す */
let pendingSends = [];
function ensureWindow() {
  if (!isMac || quitting || !store || !app.isReady() || (win && !win.isDestroyed())) return;
  createWindow();
}
const send = name => {
  if (win && !win.isDestroyed()) win.webContents.send('menu', name);
  else if (isMac && !quitting) { pendingSends.push(name); ensureWindow(); }
};

/* ---------- 保存先フォルダの一覧と切り替え ----------
   使う保存先フォルダを一覧に覚えておき(config.json の dataDirs。portable 版は「EverPad Data」の中なら相対)、
   メニューの「保存先フォルダ」で切り替える(仕事・個人など、テーマごとにフォルダを分けられる)。使うのはいつも1つだけで、
   検索・タグ・メモへのリンクは、使っている保存先の中だけ。切り替えは再起動せず、書き込み待ちの編集を書き出し、
   元の保存先の目印のファイルを手放してから、新しい保存先を開いて画面を読み込み直す */
const samePath = (a, b) => {
  if (!a || !b) return false;
  const x = path.resolve(a), y = path.resolve(b);
  return process.platform === 'linux' ? x === y : x.toLowerCase() === y.toLowerCase();
};
function dirList() {
  const c = readConfig();
  const out = [];
  for (const v of Array.isArray(c.dataDirs) ? c.dataDirs : []) {
    const d = dataDirFromConfig(v, layout);
    if (d && !out.some(x => samePath(x, d))) out.push(d);
  }
  if (store && !out.some(x => samePath(x, store.dir))) out.unshift(store.dir);
  return out;
}
function saveDirs(list, cur) {
  const c = readConfig();
  c.dataDirs = list.map(d => dataDirToConfig(d, layout));
  if (cur) c.dataDir = dataDirToConfig(cur, layout);
  writeConfig(c);
}
/* メニューに出す名前: フォルダの名前(同じ名前が2つ以上あるときは、場所ごと) */
function dirLabel(d, list) {
  const base = path.basename(d) || d;
  return list.filter(x => (path.basename(x) || x).toLowerCase() === base.toLowerCase()).length > 1 ? d : base;
}
function dirMenu() {
  const list = dirList();
  const cur = store ? store.dir : '';
  const others = list.filter(d => !samePath(d, cur));
  return list.map(d => ({ label: menuLabel(dirLabel(d, list)), type: 'radio', checked: samePath(d, cur), click: () => switchFolder(d) }))
    .concat([
      { type: 'separator' },
      { label: T('mDirAdd'), click: addFolder },
      others.length
        ? { label: T('mDirRemove'), submenu: others.map(d => ({ label: menuLabel(dirLabel(d, list)), click: () => removeFolder(d) })) }
        : { label: T('mDirRemove'), enabled: false }
    ]);
}
async function addFolder() {
  const r = await dialog.showOpenDialog(win, {
    title: T('dirPickTitle'),
    defaultPath: store ? path.dirname(store.dir) : undefined,
    properties: ['openDirectory', 'createDirectory']
  });
  if (r.canceled || !r.filePaths[0]) return;
  await switchFolder(r.filePaths[0], true);
}
async function removeFolder(d) {
  if (store && samePath(d, store.dir)) return;   // 使っている保存先は外せない
  const list = dirList();
  const choice = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: [T('dirRemoveButton'), T('cancel')],
    defaultId: 0,
    cancelId: 1,
    title: APP_NAME,
    icon: ICON,
    message: T('dirRemoveQ', { name: dirLabel(d, list) }),
    detail: T('dirRemoveDetail', { dir: d })
  });
  if (choice.response !== 0) return;
  try { saveDirs(dirList().filter(x => !samePath(x, d))); } catch (e) { /* 覚えられなくても動く */ }
  buildMenu();
}
/* 保存先を切り替える。add: 一覧に無ければ足す(開けたときだけ) */
async function switchFolder(dir, add) {
  if (!store || dirBusy || !dir) { buildMenu(); return; }
  if (samePath(dir, store.dir)) { buildMenu(); return; }
  // 一覧の保存先が無くなっていたら(移した・名前を変えた・USB メモリーを外したなど)、作り直さずに知らせる
  let ok = false;
  try { ok = fs.statSync(dir).isDirectory(); } catch (e) { ok = false; }
  if (!ok && !add) { dialog.showErrorBox(APP_NAME, T('dirMissing', { dir: dir })); buildMenu(); return; }
  dirBusy = true;
  try {
    if (!(await pdfLeave())) return;
    let r;
    try { r = openStoreAt(dir); } catch (e) { dialog.showErrorBox(APP_NAME, T('dirOpenFailed', { dir: dir })); return; }
    await prepareRenderer();   // 書き込み待ちの編集と本文を書き出す(画面は読み直すまで読み取り専用になる)
    const list = dirList();    // 元の保存先も入れた一覧(足すフォルダは最後に)
    if (add && !list.some(x => samePath(x, dir))) list.push(dir);
    releaseStore();
    useStore(r);
    try { saveDirs(list, dir); } catch (e) { /* 覚えられなくても、今回は使う */ }
    if (win && !win.isDestroyed()) loadPage({ sw: path.basename(dir) || dir });
  } finally {
    dirBusy = false;
    buildMenu();
  }
}
ipcMain.handle('dir:menu', (e, pos) => {
  if (!fromOurWindow(e)) return;
  const z = win.webContents.getZoomFactor() || 1;   // 画面の位置(CSS の px)を、拡大・縮小に合わせてウィンドウの位置にする
  const p = pos && Number.isFinite(pos.x) && Number.isFinite(pos.y) ? { x: Math.round(pos.x * z), y: Math.round(pos.y * z) } : {};
  Menu.buildFromTemplate(dirMenu()).popup(Object.assign({ window: win }, p));
});

/* ---------- 編集の設定(「設定」の窓) ----------
   自動インデント・箇条書きを自動で続ける(どちらも既定はオン)、Tab での字下げの幅(2 か 4、既定は 4)、
   カーソル行の強調・最後の行より下までのスクロール(どちらも既定はオン)、メモの色(renderer/notecolor.js。既定は標準)、
   貼り付けで書式を保つ(整形された文書を Markdown にして貼る。既定はオン)。config.json に覚える */
function editPrefs() {
  const c = readConfig().editor || {};
  return { autoIndent: c.autoIndent !== false, autoList: c.autoList !== false, indentWidth: c.indentWidth === 2 ? 2 : 4,
    lineHl: c.lineHl !== false, scrollPast: c.scrollPast !== false, noteColor: NoteColor.sanitize(c.noteColor), pasteRich: c.pasteRich !== false };
}
function setEditPref(key, value) {
  const p = Object.assign(editPrefs(), { [key]: value });
  try { writeConfig(Object.assign(readConfig(), { editor: p })); } catch (e) { /* 覚えられなくても、今回は使う */ }
  if (win && !win.isDestroyed()) win.webContents.send('menu', 'prefs:' + JSON.stringify(p));
}

/* ---------- 検索した言葉の履歴(「設定」の「検索した言葉を覚えて、候補に出す」。既定はオン) ----------
   「全メモから検索」(q)と「検索と置換」の検索欄(fr)の、それぞれ新しい順に20件まで。検索した言葉からメモの内容が分かることがあるので、
   この PC の config.json にだけ置く(メモのフォルダには入れない)。オフにしたときは、覚えた言葉も消す */
const SEARCH_KINDS = ['q', 'fr'];
function searchHist() {
  const c = readConfig().searchHistory || {};
  const h = { on: c.on !== false };
  for (const k of SEARCH_KINDS) h[k] = h.on ? pushSearch(c[k], null, SEARCH_HIST_MAX) : [];
  return h;
}
function setSearchHist(h) {
  try { writeConfig(Object.assign(readConfig(), { searchHistory: h })); } catch (e) { /* 覚えられなくても、今回は使う */ }
  return h;
}
const emptySearchHist = on => ({ on: on, q: [], fr: [] });
ipcMain.handle('shist:get', e => (fromOurWindow(e) ? searchHist() : null));
ipcMain.handle('shist:add', (e, kind, text) => {
  if (!fromOurWindow(e) || !SEARCH_KINDS.includes(kind)) return null;
  const h = searchHist();
  if (!h.on || typeof text !== 'string') return h;
  h[kind] = pushSearch(h[kind], kind === 'q' ? text.trim() : text, SEARCH_HIST_MAX);
  return setSearchHist(h);
});
ipcMain.handle('shist:del', (e, kind, text) => {
  if (!fromOurWindow(e) || !SEARCH_KINDS.includes(kind)) return null;
  const h = searchHist();
  h[kind] = h[kind].filter(x => x !== text);
  return setSearchHist(h);
});

/* ---------- 設定(「ファイル」→「設定…」。Mac ではアプリ名のメニュー) ----------
   画面の「設定」の窓が読み書きする。編集の設定(上)・言語・起動時の更新の確認・「送る」メニューへの登録(どちらも Store 版には無い)。
   行番号の表示は、画面の側で覚えている(localStorage) */
function prefsAll() {
  return {
    editor: editPrefs(),
    lang: lang,
    langs: [{ id: 'ja', label: '日本語' }, { id: 'en', label: 'English' }],
    update: isStore ? null : { checkOnStart: updater.updatePrefs(readConfig()).checkOnStart },
    searchHist: (h => ({ on: h.on, n: h.q.length + h.fr.length }))(searchHist()),
    sendTo: canSendTo() ? fs.existsSync(sendToLink()) : null,
    import: importPrefs()
  };
}
/* インポートの設定: obsTags は、Obsidian の保管庫から取り込むとき、本文の #タグ をフロントマターの tags にも足すか(既定はオフ) */
function importPrefs() {
  const c = readConfig().import || {};
  return { obsTags: c.obsTags === true };
}
const EDIT_BOOL = ['autoIndent', 'autoList', 'lineHl', 'scrollPast', 'pasteRich'];
ipcMain.handle('prefs:get', e => (fromOurWindow(e) ? prefsAll() : null));
ipcMain.handle('prefs:set', async (e, key, value) => {
  if (!fromOurWindow(e)) return null;
  if (EDIT_BOOL.includes(key) && typeof value === 'boolean') setEditPref(key, value);
  else if (key === 'indentWidth' && (value === 2 || value === 4)) setEditPref(key, value);
  else if (key === 'noteColor' && value && typeof value === 'object') setEditPref(key, NoteColor.sanitize(value));
  else if (key === 'checkOnStart' && typeof value === 'boolean' && !isStore) setUpdatePref({ checkOnStart: value });
  else if (key === 'sendTo' && typeof value === 'boolean' && canSendTo()) setSendTo(value);
  else if (key === 'obsTags' && typeof value === 'boolean') { try { writeConfig(Object.assign(readConfig(), { import: Object.assign(importPrefs(), { obsTags: value }) })); } catch (e) { /* 覚えられなかった */ } }
  else if (key === 'searchHist' && typeof value === 'boolean') setSearchHist(emptySearchHist(value));   // オフにすると覚えた言葉も消す
  else if (key === 'searchHistClear' && value === true) setSearchHist(emptySearchHist(searchHist().on));
  else if (key === 'lang' && I18N.LANGS.includes(value)) { setLang(value); return null; }   // 画面を読み直す
  return prefsAll();
});

/* ---------- キーボードショートカット(「ファイル」→「キーボードショートカット…」) ----------
   キーの一覧と判定は keymap.js。変えたキーは config.json の keys に覚える(パソコンごと。メモのフォルダには入れない)。
   キーを割り当てている間は、押したキーをメニューにも画面にも渡さずに main.js が読み(before-input-event)、画面に知らせる */
let keyMap = null;
const curKeys = () => keyMap || (keyMap = keymap.resolve(readConfig().keys, process.platform));
const keyDefaults = keymap.defaults(process.platform);
const keyShown = () => { const KM = curKeys(), o = {}; for (const c of keymap.COMMANDS) o[c.id] = keymap.display(KM[c.id], process.platform); return o; };
/* 拡大・縮小・全画面: キーが既定のままなら Electron の役割に任せ、変えたら自分で動かす(役割の既定のキーを使わないため) */
const ROLE_RUN = {
  zoomIn: wc => wc.setZoomLevel(wc.getZoomLevel() + 0.5),
  zoomOut: wc => wc.setZoomLevel(wc.getZoomLevel() - 0.5),
  resetZoom: wc => wc.setZoomLevel(0)
};
function roleItem(KM, id, label) {
  const c = keymap.COMMANDS.find(x => x.id === id);
  if (KM[id] === keyDefaults[id]) return { role: c.role, label: label };
  return {
    label: label,
    accelerator: KM[id] || undefined,
    click: () => {
      const w = BrowserWindow.getFocusedWindow() || win;
      if (!w || w.isDestroyed()) return;
      if (id === 'fullscreen') w.setFullScreen(!w.isFullScreen());
      else ROLE_RUN[id](w.webContents);
    }
  };
}
const keyGroup = c => c.group.split('>').map(g => T(g)).join(' › ');
function keysList() {
  const KM = curKeys(), P = process.platform;
  return {
    items: keymap.COMMANDS.map(c => ({
      id: c.id, group: keyGroup(c), label: T(c.label),
      shown: keymap.display(KM[c.id], P), def: keymap.display(keyDefaults[c.id], P), changed: KM[c.id] !== keyDefaults[c.id], has: !!KM[c.id]
    })),
    fixed: keymap.fixedKeys(P).map(f => ({ label: T(f.label), shown: f.keys.map(k => keymap.display(k, P)).join(' / ') }))
  };
}
function saveKeys(next) {
  try { writeConfig(Object.assign(readConfig(), { keys: next })); } catch (e) { /* 覚えられなくても、今回は使う */ }
  keyMap = keymap.resolve(next, process.platform);
  buildMenu();
  if (win && !win.isDestroyed()) win.webContents.send('menu', 'keys:' + JSON.stringify(keyShown()));
  if (helpWin && !helpWin.isDestroyed()) loadHelp();
}
let keyCapture = null;   // キーを割り当て中の操作の id
ipcMain.on('keys:capture', (e, id) => {
  if (!fromOurWindow(e)) return;
  keyCapture = typeof id === 'string' && keymap.COMMANDS.some(c => c.id === id) ? id : null;
});
ipcMain.handle('keys:list', e => (fromOurWindow(e) ? keysList() : null));
// accel: 新しいキー('' はキーなし、null は既定に戻す)。重なる操作はキーなしにする
ipcMain.handle('keys:set', (e, id, accel) => {
  if (!fromOurWindow(e) || typeof id !== 'string' || !(accel === null || typeof accel === 'string')) return null;
  if (accel && keymap.check(accel, process.platform)) return keysList();
  saveKeys(keymap.assign(readConfig().keys, id, accel, process.platform));
  return keysList();
});
ipcMain.handle('keys:resetAll', async e => {
  if (!fromOurWindow(e)) return null;
  const r = await dialog.showMessageBox(win, {
    type: 'question', buttons: [T('keysResetAllButton'), T('cancel')], defaultId: 0, cancelId: 1,
    title: APP_NAME, icon: ICON, message: T('keysResetAllQ')
  });
  if (r.response !== 0) return null;
  saveKeys({});
  return keysList();
});
/* 割り当て中に押したキーを読んで、画面に知らせる。Esc はやめる、Enter は決める(どちらも修飾キーなし) */
function onCaptureInput(e, input) {
  if (!keyCapture || (input.type !== 'keyDown' && input.type !== 'keyUp')) return;
  e.preventDefault();
  if (input.type !== 'keyDown') return;
  const P = process.platform;
  const plain = !input.control && !input.alt && !input.meta && !input.shift;
  let r;
  if (plain && input.code === 'Escape') r = { cancel: true };
  else if (plain && (input.code === 'Enter' || input.code === 'NumpadEnter')) r = { enter: true };
  else {
    const f = keymap.fromInput(input, P);
    const pre = f.prefix ? keymap.display(f.prefix + '+…', P) : '';
    if (f.mods) r = { partial: pre };
    else if (f.bad) r = { shown: pre, error: f.win ? 'winKey' : 'badKey' };
    else {
      const err = keymap.check(f.accel, P);
      const other = err ? null : keymap.conflictOf(readConfig().keys, keyCapture, f.accel, P);
      const oc = other && keymap.COMMANDS.find(c => c.id === other);
      r = { accel: f.accel, shown: keymap.display(f.accel, P), error: err, conflict: oc ? T(oc.label) : null };
    }
  }
  if (win && !win.isDestroyed()) win.webContents.send('keys:captured', r);
}

function buildMenu() {
  const KM = curKeys();
  const A = id => KM[id] || undefined;   // メニューのキー(キーなしは undefined)
  const template = [
    {
      label: T('mFile'),
      submenu: [
        { label: T('mNewNote'), accelerator: A('new'), enabled: dirSt.mode !== 'ro', click: () => send('new') },
        { label: T('mSearchAll'), accelerator: A('search'), click: () => send('search') },
        { type: 'separator' },
        { label: T('mRecent'), submenu: recentMenu() },
        { id: 'back', label: T('mBack'), accelerator: A('back'), enabled: ui.back, click: () => send('back') },
        { id: 'bookmark', label: T(ui.bm ? 'mBmEdit' : 'mBmAdd'), accelerator: A('bookmark'), enabled: dirSt.mode !== 'ro', click: () => send('bookmark') },
        { type: 'separator' },
        { label: T('mImport'), accelerator: A('import'), enabled: dirSt.mode !== 'ro', click: pickImport },
        { label: T('mExportMenu'), submenu: [
          { label: T('mExportText'), accelerator: A('export'), click: () => send('export') },
          { label: T('mExportMd'), accelerator: A('markdown'), click: () => send('markdown') },
          { label: T('mExportPdf'), accelerator: A('pdf'), click: () => send('pdf') },
          { label: T('mExportHtml'), accelerator: A('html'), click: () => send('html') },
          { label: T('mExportMhtml'), accelerator: A('mhtml'), click: () => send('mhtml') },
          { label: T('mExportAdoc'), accelerator: A('adoc'), click: () => send('adoc') },
          { label: T('mExportDocx'), accelerator: A('docx'), click: () => send('docx') },
          { label: T('mExportTex'), accelerator: A('tex'), click: () => send('tex') },
          { label: T('mExportSlides'), accelerator: A('slides'), click: () => send('slides') },
          { label: T('mExportSlidesPdf'), accelerator: A('slidespdf'), click: () => send('slidespdf') },
          { label: T('mExportPptx'), accelerator: A('pptx'), click: () => send('pptx') },
          { label: T('mExportArchive'), accelerator: A('archive'), click: () => send('archive') }
        ] },
        { label: T('mPrint'), accelerator: A('print'), click: () => send('print') },
        { type: 'separator' },
        { id: 'readonly', label: T('mReadOnly'), type: 'checkbox', checked: ui.noteRo, enabled: dirSt.mode !== 'ro', accelerator: A('readonly'), click: () => send('readonly') },
        { id: 'props', label: T('mProps'), accelerator: A('props'), click: () => send('props') },
        { type: 'separator' },
        { label: T('mOpenDir'), accelerator: A('openDir'), click: () => shell.openPath(store.dir) },
        { label: T('mDirs'), submenu: dirMenu() },
        { type: 'separator' },
        { id: 'settings', label: T('mSettings'), accelerator: A('settings'), click: () => send('settings') },
        { id: 'keys', label: T('mKeys'), click: () => send('keys') },
        { type: 'separator' },
        { id: 'quit', role: 'quit', label: T('mQuit') }
      ]
    },
    {
      label: T('mEdit'),
      submenu: [
        { role: 'undo', label: T('mUndo') },
        { role: 'redo', label: T('mRedo') },
        { type: 'separator' },
        { label: T('mAttach'), accelerator: A('attach'), enabled: !ui.hist && !ui.ro, click: () => send('attach') },
        { id: 'replace', label: T('mReplace'), accelerator: A('replace'), click: () => send('replace') },
        { label: T('mFormat'), enabled: ui.deco && !ui.ro, submenu: inlineItems(T, kind => send('fmt:' + kind), process.platform, KM).map(x => Object.assign(x, { enabled: ui.deco && !ui.ro }))
          .concat([{ type: 'separator' }], formatItems(T, kind => send('fmt:' + kind), process.platform, KM).map(x => Object.assign(x, { enabled: ui.fmt && !ui.ro }))) },
        { label: T('mInsertLink'), accelerator: A('link'), enabled: ui.edit && !ui.ro, click: () => send('link') },
        { label: T('mInsertMath'), accelerator: A('math'), enabled: !ui.hist && !ui.ro, click: () => send('math') },
        { label: T('mInsertDiagram'), accelerator: A('diagram'), enabled: !ui.hist && !ui.ro, click: () => send('diagram') },
        { label: T('mInsertFm'), accelerator: A('frontmatter'), enabled: !ui.hist && !ui.ro, click: () => send('frontmatter') },   // メモの先頭に入れる
        { label: T('mTable'), enabled: !ui.hist && !ui.ro, submenu: tableItems(T, id => send('tbl:' + id), null, KM).map(x => (x.type === 'separator' || x.submenu ? x : Object.assign(x, { enabled: !ui.hist && !ui.ro }))) },
        { type: 'separator' },
        { role: 'cut', label: T('mCut') },
        { role: 'copy', label: T('mCopy') },
        { role: 'paste', label: T('mPaste') },
        // Windows・Linux は Chromium が Ctrl+Shift+V で書式なしで貼るので、キーは表示だけ(登録すると2回貼る)。Mac はメニューのキーにする
        { label: T('mPastePlain'), accelerator: 'CmdOrCtrl+Shift+V', registerAccelerator: process.platform === 'darwin', click: () => send('pastePlain') },
        { label: T('mSelectAll'), accelerator: 'CmdOrCtrl+A', click: () => send('selectall') }   // 画面側で、メモの範囲だけを選ぶ
      ]
    },
    {
      label: T('mView'),
      submenu: [
        { label: T('mModeEdit'), accelerator: A('mode:edit'), enabled: ui.base !== 'edit', click: () => send('mode:edit') },
        { label: T('mModePreview'), accelerator: A('mode:preview'), enabled: ui.base !== 'preview', click: () => send('mode:preview') },
        { label: T('mModeHistory'), accelerator: A('mode:history'), click: () => send('mode:history') },
        { label: T('mPrune'), accelerator: A('prune'), enabled: ui.hist && !ui.ro, click: () => send('prune') },
        { label: T('mShow'), accelerator: A('show'), click: () => send('show') },
        { label: T('mSide'), accelerator: A('side'), click: () => send('side') },
        { label: T('mBookmarks'), accelerator: A('bookmarks'), click: () => send('bookmarks') },
        { label: T('mSort'), submenu: sortItems(k => send(k)) },
        { label: T('mLines'), accelerator: A('lines'), enabled: ui.lines, click: () => send('lines') },
        { type: 'separator' },
        roleItem(KM, 'zoomIn', T('mZoomIn')),
        roleItem(KM, 'zoomOut', T('mZoomOut')),
        roleItem(KM, 'resetZoom', T('mZoomReset')),
        { type: 'separator' },
        { id: 'onTop', label: T('mOnTop'), type: 'checkbox', checked: onTop, accelerator: A('onTop'), click: () => setOnTop(!onTop) },
        roleItem(KM, 'fullscreen', T('mFullscreen')),
        ...(app.isPackaged ? [] : [{ type: 'separator' }, { role: 'toggleDevTools', label: T('mDevTools') }])
      ]
    },
    {
      id: 'help',
      label: T('mHelp'),
      submenu: [
        { label: T('mMdHelp'), accelerator: A('mdHelp'), click: showMdHelp },
        { type: 'separator' },
        ...(isStore ? [] : [
          { label: T('mCheckUpdate'), click: () => checkForUpdates(true) },
          { type: 'separator' }
        ]),
        { id: 'about', label: T('mAbout'), click: showAbout }
      ]
    }
  ];
  // Mac は、アプリ名のメニューとウインドウのメニューを足した Mac の形にする(macmenu.js)
  Menu.setApplicationMenu(Menu.buildFromTemplate(isMac ? macTemplate(template, { T: T, appName: APP_NAME }) : template));
}

/* ---------- 言語 ---------- */
function initLang() {
  const saved = readConfig().lang;
  lang = I18N.LANGS.includes(saved) ? saved : I18N.pick(app.getPreferredSystemLanguages()[0] || app.getSystemLocale());
}
async function setLang(l) {
  if (l === lang) return;
  if (!(await pdfLeave())) { buildMenu(); return; }   // 画面を読み直すので、PDF の書き込みが消える
  lang = l;
  writeConfig(Object.assign(readConfig(), { lang: l }));
  buildMenu();
  if (helpWin && !helpWin.isDestroyed()) { helpWin.setTitle(T('mdHelpTitle')); loadHelp(); }
  if (win && !win.isDestroyed()) { await flushRenderer(); loadPage(); }
}
// os: 画面で、ショートカットキーの書き方(Mac は ⌘)と、リンクを開く Ctrl/⌘+クリックを切り替える
// extra: { sw: 切り替えた保存先の名前 }(保存先を切り替えたときは、前の画面の状態を引き継がず、切り替えたことを知らせる)
const loadPage = extra => { rendererReady = false; return win.loadFile(path.join(__dirname, 'renderer', 'index.html'), { query: Object.assign({ lang: lang, os: process.platform, kd: JSON.stringify(keyShown()) }, editQuery(), extra || {}) }); };
// 画面に渡す編集の設定(ai: 自動インデント、al: 箇条書きを続ける、iw: 字下げの幅、hl: カーソル行の強調、sp: 最後の行より下までスクロール、nc: メモの色)
const editQuery = () => { const p = editPrefs(); return { ai: p.autoIndent ? '1' : '0', al: p.autoList ? '1' : '0', iw: String(p.indentWidth), hl: p.lineHl ? '1' : '0', sp: p.scrollPast ? '1' : '0', nc: JSON.stringify(p.noteColor), pr: p.pasteRich ? '1' : '0' }; };

/* ---------- Markdown の書き方(別ウィンドウ) ---------- */
let helpWin = null;
/* 「表示」→「常に手前に表示」。次の起動でも使う(config.json の onTop)。
   オンの間は「Markdown の書き方」の窓も手前に出す(そうしないと EverPad の後ろに隠れる)。
   確認やファイルを選ぶ窓は EverPad の窓に付いているので、そのままで前に出る */
let onTop = false;
// Windows は level を 'normal' にする(Electron 45 では、既定の 'floating' や new BrowserWindow の alwaysOnTop では手前にならない)
function applyOnTop(w) {
  if (!w || w.isDestroyed()) return;
  if (onTop && process.platform === 'win32') w.setAlwaysOnTop(true, 'normal');
  else w.setAlwaysOnTop(onTop);
}
function setOnTop(on) {
  onTop = !!on;
  for (const w of [win, helpWin]) applyOnTop(w);
  try { writeConfig(Object.assign(readConfig(), { onTop: onTop })); } catch (e) { /* 覚えられなくても、今回は使う */ }
  buildMenu();
}
// kl: 「メモへのリンクを挿入…」のキー(説明文の Ctrl+K を、いまのキーにする)
const loadHelp = () => helpWin.loadFile(path.join(__dirname, 'renderer', 'help.html'), { query: { lang: lang, os: process.platform, kl: keyShown().link } });
function showMdHelp() {
  if (helpWin && !helpWin.isDestroyed()) { if (helpWin.isMinimized()) helpWin.restore(); helpWin.focus(); return; }
  helpWin = new BrowserWindow({
    width: 1000, height: 780, minWidth: 480, minHeight: 360,
    title: T('mdHelpTitle'),
    icon: ICON,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0D1224' : '#EEF2FA',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false }
  });
  helpWin.removeMenu();
  applyOnTop(helpWin);
  loadHelp();
  helpWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  helpWin.webContents.on('will-navigate', e => e.preventDefault());
  helpWin.webContents.on('context-menu', (_e, params) => {
    const tpl = buildTemplate(params, { lang: lang });
    if (tpl.length) Menu.buildFromTemplate(tpl).popup({ window: helpWin });
  });
  helpWin.on('closed', () => { helpWin = null; });
}

/* ---------- バージョン情報 ---------- */
const HOMEPAGE = 'https://github.com/nihongi/everpad/';   // 公開場所
/* 「ライセンス」ボタンで開く場所: この版のタグの LICENSES.md(日本語の画面なら LICENSES.ja.md)。使っている版に入っているものの一覧。
   アプリにライセンス文は入れず、決まった URL をブラウザで開くだけ。README の途中(#見出し)ではなく別のファイルにするのは、
   GitHub が見出しまで送る位置が、サインインの有無などで変わるため(ファイルなら、いつもページの先頭から見える) */
const licensesUrl = (version, l) => HOMEPAGE + 'blob/v' + version + '/' + (l === 'ja' ? 'LICENSES.ja.md' : 'LICENSES.md');
async function showAbout() {
  const r = await dialog.showMessageBox(win, {
    type: 'info',
    title: T('aboutTitle'),
    message: T('aboutVersion', { v: app.getVersion() }),
    detail: 'Electron ' + process.versions.electron + ' / Chromium ' + process.versions.chrome + ' / Node.js ' + process.versions.node + '\n'
      + T('aboutDataDir', { dir: store.dir }) + '\n\n'
      + HOMEPAGE + '\n\n'
      + 'Copyright (c) 2026 Nobuyoshi NIHONGI\nMIT License',
    buttons: [T('aboutOpenSite'), T('aboutLicenses'), 'OK'],
    defaultId: 2,
    cancelId: 2,
    noLink: true
  });
  if (r.response === 0) shell.openExternal(HOMEPAGE);
  else if (r.response === 1) shell.openExternal(licensesUrl(app.getVersion(), lang));
}

/* ---------- 更新の確認(updatecheck.js) ----------
   起動時(「設定」の「起動時に更新を確認する」がオンのとき)と、「ヘルプ」→「更新を確認…」で、GitHub の最新の release を調べる。
   net.fetch は Chromium の通信を使うので、Windows のシステムのプロキシ設定(PAC や自動検出を含む)がそのまま使われる。
   起動時は、新しい版があるときだけ知らせる(つながらないときは何も出さない)。手動のときは、結果をいつも出す */
let startupCheckScheduled = false;
let updateChecking = false;
// 開発中(npm start)だけ、確かめるための別の URL を使える。配布版では使わない
const updateUrl = () => (!app.isPackaged && process.env.EVERPAD_UPDATE_URL) || updater.LATEST_API;
const updateDownloadBase = () => (!app.isPackaged && process.env.EVERPAD_UPDATE_DL) || undefined;
function setUpdatePref(change) {
  try { const c = readConfig(); c.update = Object.assign(updater.updatePrefs(c), change); writeConfig(c); } catch (e) { /* 覚えられなくても動く */ }
  buildMenu();
}
function scheduleStartupCheck() {
  if (startupCheckScheduled) return;
  startupCheckScheduled = true;
  setTimeout(cleanupUpdateTemp, 60000);   // 前の更新のインストーラーが終わったころに片づける
  if (!updater.updatePrefs(readConfig()).checkOnStart) return;
  setTimeout(() => checkForUpdates(false), 5000);   // 起動の邪魔をしないよう、少し待つ
}
async function checkForUpdates(manual) {
  if (updateChecking) return;
  updateChecking = true;
  let r;
  try {
    r = await updater.checkLatest({ fetch: (url, init) => net.fetch(url, init), current: app.getVersion(), url: updateUrl(), downloadBase: updateDownloadBase(), userAgent: APP_NAME + '/' + app.getVersion() });
  } catch (e) {
    r = { status: 'error', code: 'bad', message: String((e && e.message) || e) };
  } finally {
    updateChecking = false;
  }
  const parent = win && !win.isDestroyed() ? win : null;
  const box = opts => (parent ? dialog.showMessageBox(parent, opts) : dialog.showMessageBox(opts));
  const base = { title: T('updTitle'), icon: ICON, noLink: true };
  if (r.status === 'newer') {
    const prefs = updater.updatePrefs(readConfig());
    if (!manual && !updater.shouldNotifyAtStart(r, prefs)) return;
    if (updateJob) return;   // ダウンロードしている途中(画面の下に進み具合が出ている)
    const isWin = process.platform === 'win32';
    // アプリの中から更新できるとき(インストール版・portable 版で、GitHub に SHA-256 の記録があるファイル)
    const kind = updateKind();
    const file = kind && r.files && r.files[kind];
    const buttons = file ? [T(kind === 'installer' ? 'updInstall' : 'updDownload'), T('updOpen'), T('updLater')]
      : [T(isWin ? 'updOpen' : 'aboutOpenSite'), T('updLater')];
    const res = await box(Object.assign({}, base, {
      type: 'info',
      message: T('updNewer', { latest: r.latest }),
      detail: T('updCurrent', { current: r.current }) + '\n' + T(file ? (kind === 'installer' ? 'updDetailInstall' : 'updDetailPortable') : isWin ? 'updDetailWin' : 'updDetailOther'),
      buttons: buttons,
      defaultId: 0,
      cancelId: buttons.length - 1,
      // 起動時だけ「この版は今後知らせない」を出す(手動で確かめたときは、いつも結果を出す)
      ...(manual ? {} : { checkboxLabel: T('updSkip', { latest: r.latest }), checkboxChecked: false })
    }));
    if (!manual && res.checkboxChecked) setUpdatePref({ skip: r.latest });
    if (file && res.response === 0) startUpdate(kind, r.latest, file);
    else if (res.response === (file ? 1 : 0)) shell.openExternal(updater.downloadUrl(process.platform));
    return;
  }
  if (!manual) return;
  if (r.status === 'latest') {
    await box(Object.assign({}, base, { type: 'info', message: T('updLatest'), detail: T('updLatestDetail', { current: r.current }), buttons: ['OK'] }));
    return;
  }
  const why = T(updater.errorKey(r), { status: r.httpStatus });
  const res = await box(Object.assign({}, base, {
    type: 'warning',
    message: T('updError'),
    // 接続できなかったときだけ、Chromium のエラー名(net::ERR_PROXY_CONNECTION_FAILED など)を添える
    detail: why + (r.code === 'net' && r.message ? '\n\n' + r.message : ''),
    buttons: [T('aboutOpenSite'), 'OK'],
    defaultId: 1,
    cancelId: 1
  }));
  if (res.response === 0) shell.openExternal(updater.downloadUrl(process.platform));
}

/* ---------- アプリの中からの更新(updatedownload.js) ----------
   新しい版があるときの「ダウンロードして更新」(インストール版)と「ダウンロード」(portable 版)。
   - ファイルは GitHub の release から、版の番号で決まる名前のものだけをダウンロードし、
     大きさと SHA-256 が GitHub の記録と同じときだけ使う(違えば消して、何も動かさない)
   - インストール版: 一時フォルダにダウンロードし、確かめたら、EverPad をいつもどおり閉じて(メモを書き出して)から、
     インストーラーを画面なしの更新として動かす。入れる場所と、自分だけか全ユーザーかは前のインストールのもの
     (全ユーザーなら Windows の確認が出る)。終わったら新しい EverPad が起動する
   - portable 版: いまの exe と同じフォルダに「EverPad x.y.z.exe」として保存する(「EverPad Data」はそのまま使える)。
     動いている exe は置き換えられないので、起動し直すのは自分で
   - Store 版は Store が更新するので、ここは使わない(更新の確認そのものをしない)
   開発中(npm start)だけ、EVERPAD_UPDATE_KIND(installer / portable)、EVERPAD_UPDATE_DL(ダウンロードする先)、
   EVERPAD_UPDATE_DIR(portable 版の保存先と、インストーラーを動かす代わりに書き残す先)で試せる。開発中はインストーラーを動かさない */
let updateJob = null;          // ダウンロードしている途中: { ctrl, dir?, part }
let pendingInstaller = null;   // 終わるときに動かすインストーラー
function updateKind() {
  if (isStore || process.platform !== 'win32') return null;
  if (!app.isPackaged) { const k = process.env.EVERPAD_UPDATE_KIND; return k === 'installer' || k === 'portable' ? k : null; }
  // portable 版: exe の隣に書けるときだけ(書けない場所なら、ダウンロードのページを案内する)
  if (isPortable) return layout.mode === 'portable' && process.env.PORTABLE_EXECUTABLE_FILE ? 'portable' : null;
  // インストール版: インストーラーが入れたもの(隣にアンインストーラーがある)だけ
  return fs.existsSync(path.join(path.dirname(process.execPath), 'Uninstall ' + APP_NAME + '.exe')) ? 'installer' : null;
}
function portableUpdateDir() {
  return app.isPackaged ? path.dirname(process.env.PORTABLE_EXECUTABLE_FILE) : process.env.EVERPAD_UPDATE_DIR;
}
// 画面の下の進み具合(p が null なら消す)と、タスクバーのボタンの進み具合
function showUpdateProgress(p) {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('update:progress', p);
  win.setProgressBar(p ? p.frac : -1);
}
const mb = n => (n / 1048576).toFixed(1) + ' MB';
async function startUpdate(kind, latest, f) {
  if (updateJob || isStore) return;
  const ctrl = new AbortController();
  updateJob = { ctrl: ctrl, dir: null, part: null };
  const parent = () => (win && !win.isDestroyed() ? win : null);
  const box = opts => (parent() ? dialog.showMessageBox(parent(), opts) : dialog.showMessageBox(opts));
  const base = { title: T('updTitle'), icon: ICON, noLink: true };
  let target = null, ready = false;
  try {
    if (kind === 'installer') {
      updateJob.dir = fs.mkdtempSync(path.join(app.getPath('temp'), updget.TEMP_PREFIX));
      target = path.join(updateJob.dir, APP_NAME + ' Setup ' + latest + '.exe');
    } else {
      target = path.join(portableUpdateDir(), APP_NAME + ' ' + latest + '.exe');
      // 前にダウンロードしてあれば、それを使う(中身が違えば上書きしない)
      if (fs.existsSync(target)) {
        if ((await updget.sha256File(target).catch(() => '')) !== f.sha256) throw new updget.DownloadError('exists');
        ready = true;
      }
    }
    if (!ready) {
      updateJob.part = target + '.part';
      let last = 0;
      const progress = (got, size) => {
        const now = Date.now();
        if (got < size && now - last < 200) return;
        last = now;
        showUpdateProgress({ text: T('updDownloading', { latest: latest, done: mb(got), total: mb(size) }), frac: size ? got / size : 0 });
      };
      progress(0, f.size);
      // 通信は更新の確認と同じ net.fetch(Windows のプロキシ設定を使う)。会社などのプロキシには、exe を検査し終わるまで
      // 何も渡さないものがあるので、何も届かなくても2分は待つ(待っている間も「やめる」で止められる)
      await updget.download({ fetch: (url, init) => net.fetch(url, init), url: f.url, file: target, size: f.size, sha256: f.sha256, signal: ctrl.signal, onProgress: progress, idleMs: 120000, userAgent: APP_NAME + '/' + app.getVersion() });
    }
  } catch (e) {
    showUpdateProgress(null);
    if (updateJob.dir) { try { fs.rmSync(updateJob.dir, { recursive: true, force: true }); } catch (x) { /* 次の起動で片づける */ } }
    updateJob = null;
    if (e && e.code === 'abort') { if (parent()) parent().webContents.send('menu', 'updCanceled'); return; }
    const err = e instanceof updget.DownloadError ? e : { code: 'net', message: String((e && e.message) || e) };
    const why = T(updater.errorKey(err), { status: err.httpStatus, file: target, msg: err.message || '' }) + (err.code === 'net' && err.message ? '\n\n' + err.message : '');
    const res = await box(Object.assign({}, base, { type: 'warning', message: T('updDlError'), detail: why, buttons: [T('updOpen'), 'OK'], defaultId: 1, cancelId: 1 }));
    if (res.response === 0) shell.openExternal(updater.downloadUrl(process.platform));
    return;
  }
  showUpdateProgress(null);
  const dir = updateJob.dir;
  updateJob = null;
  if (kind === 'installer') {
    const res = await box(Object.assign({}, base, { type: 'info', message: T('updReady', { latest: latest }), detail: T('updReadyDetail'), buttons: [T('updRestart'), T('updLater')], defaultId: 0, cancelId: 1 }));
    if (res.response !== 0) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (x) { /* 次の起動で片づける */ } return; }
    pendingInstaller = target;
    await flushRenderer();
    app.quit();   // ウィンドウはいつもどおり閉じる(位置を覚え、メモを書き出す)。終わったところで、インストーラーを動かす
  } else {
    const res = await box(Object.assign({}, base, { type: 'info', message: T('updSaved', { latest: latest }), detail: T('updSavedDetail', { file: target }), buttons: [T('updShowFile'), 'OK'], defaultId: 0, cancelId: 1 }));
    if (res.response === 0) shell.showItemInFolder(target);
  }
}
ipcMain.on('update:cancel', () => { if (updateJob) updateJob.ctrl.abort(); });
// アプリが終わったところで、インストーラーを動かす(EverPad が残っていると、インストーラーが少し待ってから閉じる)
function launchInstaller(file) {
  if (isStore) return;
  if (!app.isPackaged) {   // 開発中: 動かさずに、動かすはずだったものを書き残す
    const out = process.env.EVERPAD_UPDATE_DIR;
    if (out) { try { fs.writeFileSync(path.join(out, 'installer-launch.json'), JSON.stringify({ file: file, args: updget.INSTALLER_ARGS })); } catch (e) { /* 試験のときだけ */ } }
    return;
  }
  try {
    const child = spawn(file, updget.INSTALLER_ARGS, { detached: true, stdio: 'ignore' });
    child.on('error', () => { /* 動かせなかった(次の確認で、もう一度案内する) */ });
    child.unref();
  } catch (e) { /* 同上 */ }
}
// 前の更新で一時フォルダに残ったもの(インストーラーは動いている間は消せないので、次の起動で消す)
function cleanupUpdateTemp() {
  if (isStore || process.platform !== 'win32') return;
  let names = [];
  try { names = fs.readdirSync(app.getPath('temp')); } catch (e) { return; }
  for (const n of names) {
    if (!n.startsWith(updget.TEMP_PREFIX)) continue;
    const p = path.join(app.getPath('temp'), n);
    if (updateJob && updateJob.dir === p) continue;
    if (pendingInstaller && path.dirname(pendingInstaller) === p) continue;
    try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) { /* 使われていれば、次の起動で */ }
  }
}

/* ---------- ウィンドウ ---------- */
function createWindow() {
  closing = false;   // Mac で、閉じたあとに開き直したとき
  // 前回閉じたときの位置と大きさに戻す(画面の外になる位置は使わない)
  const bounds = restoreBounds(readConfig().window, screen.getAllDisplays().map(d => d.workArea), { width: 1120, height: 780, minWidth: 560, minHeight: 420 });
  win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: 560,
    minHeight: 420,
    show: false,
    title: APP_NAME,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0D1224' : '#EEF2FA',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      plugins: true,   // 添付の PDF をその場に表示する、Chromium の PDF ビューア(renderer/pdfview.js)
      spellcheck: false
    }
  });
  win.once('ready-to-show', () => { if (bounds.maximized) win.maximize(); win.show(); applyOnTop(win); });
  loadPage();

  // 外部リンクは既定のブラウザで開き、アプリ内では他のページに移動させない
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', e => {
    e.preventDefault();
    // その場に表示した PDF の中のリンクを押すと、ビューアはウィンドウのページを移そうとする。ほかのリンクと同じく、既定のブラウザで開く。
    // PDF の枠を操作しているとき(フォーカスが枠の中にあるとき)だけにして、PDF が勝手に開けないようにする
    const f = win.webContents.focusedFrame;
    if (/^https?:\/\//i.test(e.url) && f && PDF_FRAME.test(f.url)) shell.openExternal(e.url);
  });
  // 枠(iframe)の中で開いてよいのは、添付の PDF と、Chromium の PDF ビューアだけ
  win.webContents.on('will-frame-navigate', e => { if (!e.isMainFrame && !PDF_FRAME.test(e.url)) e.preventDefault(); });
  // ビューアのペンの書き込みを保存できるようにする(pdfsave.js)
  win.webContents.on('did-frame-finish-load', (_e, isMain, processId, routingId) => {
    const f = isMain ? null : webFrameMain.fromId(processId, routingId);
    if (f && pdfsave.isViewer(f.url)) f.executeJavaScript(pdfsave.HOOK_SCRIPT).catch(() => {});
  });
  // キーボードショートカットの割り当て中は、押したキーを main.js が読む(画面を読み込み直したらやめる)
  win.webContents.on('before-input-event', onCaptureInput);
  win.webContents.on('did-start-loading', () => { keyCapture = null; });

  // 右クリック: Electronには標準のメニューが無いので、切り取り・コピー・貼り付けなどを自前で出す
  win.webContents.on('context-menu', (_e, params) => {
    const ctx = editCtx && Date.now() - editCtx.t < 3000 ? editCtx : null;
    editCtx = null;
    const tpl = buildTemplate(params, { onSelectAll: params.mediaType === 'plugin' ? null : () => send('selectall'), onFormat: kind => send('fmt:' + kind), onTable: id => send('tbl:' + id), table: ctx && ctx.table, onMath: ctx ? () => send('math') : null, inMath: !!(ctx && ctx.math), onDiagram: ctx ? () => send('diagram') : null, inDiagram: !!(ctx && ctx.diagram), onFrontMatter: ctx ? () => send('frontmatter') : null, onPastePlain: ctx ? () => send('pastePlain') : null, hasFm: !!(ctx && ctx.fm), cell: !!(ctx && ctx.cell), lang: lang, keys: curKeys() });
    if (tpl.length) Menu.buildFromTemplate(tpl).popup({ window: win });
  });

  // その場に表示した PDF に、ペンで書き込んで保存していないと、ビューアがウィンドウを閉じるのを止める。Electron は何も出さずに閉じるのを
  // やめるので、ここで確かめる。閉じるとき以外(保存先を切り替えて画面を読み込み直すときなど)は、止めずに進める
  win.webContents.on('will-prevent-unload', e => {
    if (!closing) { e.preventDefault(); return; }
    const r = dialog.showMessageBoxSync(win, { type: 'warning', title: APP_NAME, noLink: true, buttons: [T('pdfInkClose'), T('cancel')], defaultId: 1, cancelId: 1, message: T('pdfInkQ'), detail: T('pdfInkDetail') });
    if (r === 0) e.preventDefault(); else { closing = false; quitting = false; }
  });
  // 閉じる前に、画面側の未保存の編集を書き出す
  win.on('close', e => {
    if (closing) return;
    e.preventDefault();
    closing = true;
    // 次の起動のために、ウィンドウの位置と大きさを覚えておく
    try { writeConfig(Object.assign(readConfig(), { window: captureBounds(win.getNormalBounds(), win.isMaximized()) })); } catch (err) { /* 覚えられなくても閉じる */ }
    flushRenderer().then(() => { if (win && !win.isDestroyed()) win.close(); });
  });
  win.on('closed', () => { win = null; if (helpWin && !helpWin.isDestroyed()) helpWin.close(); });
}

/* ---------- 起動 ---------- */
// 同じ保存先を2つのウィンドウで同時に書かないよう、起動は1つだけにする
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv, cwd) => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
    importFiles(filesFromArgv(argv, { isPackaged: app.isPackaged, appPath: app.getAppPath(), cwd: cwd }).map(f => path.resolve(cwd || '.', f)));
  });
  // Mac: Finder でダブルクリック、「このアプリケーションで開く」、Dock のアイコンへのドラッグで来たファイル。
  // 起動の途中でも来るので、ここで登録する(画面の準備ができてから取り込む)
  app.on('open-file', (e, file) => { e.preventDefault(); importFiles([path.resolve(file)]); });
  // タスクバーでアイコンと名前が正しく出るように。Store 版は Windows がパッケージの ID を付けるので変えない(変えると、ピン留めやアイコンがパッケージと結び付かない)
  if (process.platform === 'win32' && !isStore) app.setAppUserModelId(isPortable ? APP_ID + '.portable' : APP_ID);
  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    session.defaultSession.on('will-download', onPdfDownload);
    // 画面(その場に表示する PDF も)からは、インターネットに接続させない。更新の確認は main.js の net.fetch が行うので、ここでは止めない
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (d, cb) => cb({ cancel: d.webContentsId != null || !!d.frame }));
    protocol.handle('everpad-file', req => {
      try {
        // everpad-file://f/… は画像、everpad-file://pdf/… は、その場に表示する PDF(PDF だけを、PDF として返す)
        const u = new URL(req.url), pdf = u.host === 'pdf';
        const [, noteId, fileId] = u.pathname.split('/');
        const p = store.attachmentPath(decodeURIComponent(noteId || ''), fileId);
        if (!p || (pdf && !/\.pdf$/i.test(p))) return new Response('not found', { status: 404 });
        const file = net.fetch(pathToFileURL(p).toString());
        return pdf ? file.then(r => new Response(r.body, { headers: { 'Content-Type': 'application/pdf', 'X-Content-Type-Options': 'nosniff' } })) : file;
      } catch (err) { return new Response('bad request', { status: 400 }); }
    });
    initLang();
    onTop = readConfig().onTop === true;
    if (!openStore()) { app.exit(0); return; }
    // portable 版を書き込めない場所に置いたときは、設定とメモの場所を一度だけ知らせる
    if (layout.mode === 'portableFallback' && !readConfig().portableFallbackNotified) {
      dialog.showMessageBoxSync({ type: 'info', title: APP_NAME, noLink: true, buttons: ['OK'], message: T('portableFallback'), detail: T('portableFallbackDetail', { dir: portableDir, settings: app.getPath('userData'), notes: store.dir }) });
      writeConfig(Object.assign(readConfig(), { portableFallbackNotified: true }));
    }
    buildMenu();
    createWindow();
    // 「送る」やアイコンへのドラッグ&ドロップで起動されたときのファイル(画面の準備ができてから取り込む)
    importFiles(filesFromArgv(process.argv, { isPackaged: app.isPackaged, appPath: app.getAppPath(), cwd: process.cwd() }).map(f => path.resolve(f)));
  });
  // Windows と Linux は、ウィンドウを閉じたら終わる。Mac はアプリを残し(Dock とメニューバー)、⌘Q で終わる
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => { if (!isMac || quitting) app.quit(); });
  // Mac: Dock のアイコンを押したとき、ウィンドウが無ければ開く
  app.on('activate', () => ensureWindow());
  app.on('will-quit', () => {
    clearInterval(lockTimer);
    releaseStore();
    // ダウンロードの途中で終わるときは、書きかけを消す
    if (updateJob) {
      updateJob.ctrl.abort();
      try { if (updateJob.dir) fs.rmSync(updateJob.dir, { recursive: true, force: true }); else if (updateJob.part) fs.rmSync(updateJob.part, { force: true }); } catch (e) { /* 次の起動で片づける */ }
    }
  });
  // 終わったところで、ダウンロードして確かめたインストーラーを動かす(メモの書き出しとロックの解除が済んでから)
  app.on('quit', () => { if (pendingInstaller) launchInstaller(pendingInstaller); });
}
