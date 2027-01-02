(function () {
  'use strict';
  const api = window.memoApi;
  const $ = id => document.getElementById(id);
  const pad = n => String(n).padStart(2, '0');

  /* ---------- 言語 ----------
     main.js が index.html?lang=ja|en で渡す。固定の文言は、data-i18n* の付いた要素を置き換える */
  const query = new URLSearchParams(location.search);
  const qLang = query.get('lang');
  const LANG = I18N.LANGS.includes(qLang) ? qLang : 'ja';
  // Mac では、文中のショートカットキーを Mac の書き方(⌘)にする
  const IS_MAC = query.get('os') === 'darwin';
  // 設定の窓の設定(main.js が config.json から渡す): 自動インデント・箇条書きを続ける・字下げの幅・カーソル行の強調・最後の行より下までのスクロール・貼り付けで書式を保つ・メモの色
  const EDIT = { autoIndent: query.get('ai') !== '0', autoList: query.get('al') !== '0', indentWidth: query.get('iw') === '2' ? 2 : 4,
    lineHl: query.get('hl') !== '0', scrollPast: query.get('sp') !== '0', pasteRich: query.get('pr') !== '0', noteColor: (() => { try { return NoteColor.sanitize(JSON.parse(query.get('nc') || 'null')); } catch (e) { return NoteColor.DEFAULTS(); } })() };
  const T = (key, params) => (IS_MAC ? macKeys(I18N.t(LANG, key, params)) : I18N.t(LANG, key, params));
  document.documentElement.lang = LANG;
  setMdLang(LANG);   // アラートの見出しなど、Markdown の表示に出す言葉
  document.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = T(el.dataset.i18n); });
  document.querySelectorAll('[data-i18n-title]').forEach(el => { el.title = T(el.dataset.i18nTitle); });
  document.querySelectorAll('[data-i18n-aria]').forEach(el => { el.setAttribute('aria-label', T(el.dataset.i18nAria)); });
  document.querySelectorAll('[data-i18n-ph]').forEach(el => { el.placeholder = T(el.dataset.i18nPh); });
  /* ボタンの説明に出すキー。main.js が index.html?kd= で { 操作の id: 表示するキー } を渡し、キーを変えたら送り直す。
     data-key の付いた要素の説明の {k} を「 (Ctrl+B)」にする(キーなしなら何も出さない) */
  const KEYD = (() => { try { return JSON.parse(query.get('kd') || '{}') || {}; } catch (e) { return {}; } })();
  function applyKeyTitles() {
    document.querySelectorAll('[data-key]').forEach(el => {
      const p = { k: KEYD[el.dataset.key] ? ' (' + KEYD[el.dataset.key] + ')' : '' };
      if (el.dataset.i18nTitle) el.title = T(el.dataset.i18nTitle, p);
      if (el.dataset.i18nAria) el.setAttribute('aria-label', T(el.dataset.i18nAria, p));
    });
  }
  applyKeyTitles();
  const shownTitle = title => title || T('untitled');   // 題名が無い(空の)メモの表示
  // 例: 20261006-175012-k3x9(日時順に並び、そのままファイル名になる)
  const uid = () => { const d = new Date(); return '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '-' + Math.random().toString(36).slice(2, 6).padEnd(4, '0'); };
  const count = s => { let c = 0; for (const _ of s) c++; return c; };
  // 日付: 日本語は 2026年10月6日 / 2026/10/6、英語は Oct 6, 2026
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fmtDate = d => (LANG === 'en' ? MON[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear() : d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate());
  const fmtFull = t => {
    const d = new Date(t), hms = pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    return LANG === 'en' ? fmtDate(d) + ' ' + hms : d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hms;
  };
  const fmtShort = t => {
    const d = new Date(t), n = new Date();
    if (d.toDateString() === n.toDateString()) return pad(d.getHours()) + ':' + pad(d.getMinutes());
    return fmtDate(d);
  };

  const fmtMin = t => { const d = new Date(t); return fmtDate(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };

  // q は検索欄の文字(前後の空白を除く)、qRaw はそのままの文字(最後の空白で、打っている途中のタグかが変わる)、
  // qText はそのうちタグ(tag:名前)を除いた検索語(色付けと、検索のバーに使う)
  const S = { notes: [], active: null, mode: 'edit', hbase: 'edit', rev: 0, playing: false, speed: 1, q: '', qRaw: '', qText: '', scope: 'latest', lines: false, frOpen: false, bm: BmTree.empty(), bmMtime: 0, bmReady: false };
  // プレビューでの編集の状態(「プレビューでの編集」を参照。表示の切り替えやメモの移動で閉じるので、ここで用意する)
  const pe = { box: null, holder: null, el: null, kind: '', s: 0, e: 0, n: 0, pre: '', post: '', hasPost: false, start: '', row: 0, col: 0, html: '', init: '' };
  let peComposing = false, peNext = null, peLastCell = null, peCaret = null;
  // 編集欄を開いたまま別のセルを右クリックしたとき、閉じる前に調べたセル({ d: { row, col }, at })。その右クリックのメニューで使う
  let peRight = null;
  const peRightCell = () => peRight && Date.now() - peRight.at < 2000 ? peRight.d : null;
  const peUndo = [], peRedo = [];
  const cur = () => S.notes.find(n => n.id === S.active);
  const sorted = () => S.notes.slice().sort((a, b) => b.t - a.t);

  /* ---------- メモの読み込み ----------
     一覧に出すのは題名・更新時刻・版数だけ(起動時に保存先から受け取る)。
     履歴を含む中身は、開いたメモだけを読み込む。読み込んだメモは最近使った数件だけ覚え、古いものは手放す。 */
  const MAX_LOADED = 6;
  let useSeq = 0;
  /* 古い履歴を削除したメモは base(削除した版の数)を持つ。版の番号 = base + 編集の個数(削除しても版数は変わらない)。
     n.n は版数、nOps は手元にある編集の個数 */
  const nOps = n => (n.loaded ? n.ops.length : n.n - (n.base || 0));
  const baseOf = n => (n && n.base) || 0;
  // 履歴の表示で戻れる最も古い位置(古い履歴を削除したメモでは、最初の編集 = 残した最も古い版。空の版0には戻れない)
  const histLo = n => (baseOf(n) > 0 ? 1 : 0);
  function syncMeta(n) {
    n.n = baseOf(n) + n.ops.length;
    n.t = Math.max(n.ops.length ? n.ops[n.ops.length - 1].t : n.c, n.imported || 0);   // インポートしたメモは一覧の上に出す
    n.title = titleOf(n.text);
    n.len = charLen(n.text);
    n.tags = tagsOf(n.text);
  }
  // 本文の文字数(改行を含まない。ステータスバーの「全体: N文字」・store.js の索引と同じ数え方)
  function charLen(text) { let c = 0; for (const ch of text) if (ch.charCodeAt(0) !== 10) c++; return c; }
  function unload(n) { delete n.ops; delete n.text; delete n._cp; n.loaded = false; }
  function evictOld() {
    // 書き込み待ちのメモや、書き込みに失敗しているときは手放さない(手元にしかない編集を失わないため)
    if (isPending() || saveError) return;
    const loaded = S.notes.filter(x => x.loaded);
    let over = loaded.length - MAX_LOADED;
    if (over <= 0) return;
    loaded.filter(x => x.id !== S.active).sort((a, b) => a.used - b.used).forEach(x => { if (over > 0) { unload(x); over--; } });
  }
  function ensureLoaded(id) {
    const n = S.notes.find(x => x.id === id);
    if (!n) return Promise.resolve(null);
    if (n.loaded) { n.used = ++useSeq; return Promise.resolve(n); }
    if (!n.loading) {
      n.loading = api.loadNote(id).then(r => {
        n.loading = null;
        if (!r) return null;
        n.ops = r.ops.map(o => ({ p: o[0], d: o[1], i: o[2], t: o[3] }));
        n.imported = r.imported || 0;
        n.base = r.base || 0; n.pruned = r.pruned || 0;
        n.ro = !!r.ro;
        n._cp = null;
        n.text = textAt(n, n.ops.length);
        n.loaded = true; n.used = ++useSeq;
        syncMeta(n);
        evictOld();
        return n;
      }).catch(() => { n.loading = null; return null; });
    }
    return n.loading;
  }

  /* ---------- ファイルへの保存 ----------
     編集は1回ごとに「まだ書いていない編集」へ積み、0.3秒ごとにまとめてファイルへ追記する。
     最新の本文(.md)は1.5秒ごとに書き直す。閉じる直前は同期で書き切る。 */
  const pendingOps = new Map(); // メモID -> まだ書いていない編集 [位置, 消した文字列, 入れた文字列, 時刻]
  const textDirty = new Set();  // 最新の本文(.md)をまだ書いていないメモ
  let saveError = false, writing = false, flushTimer = null, textTimer = null, chain = Promise.resolve();
  const isPending = () => pendingOps.size > 0 || textDirty.size > 0 || writing;

  function queueOp(n, op) {
    if (!pendingOps.has(n.id)) pendingOps.set(n.id, []);
    pendingOps.get(n.id).push([op.p, op.d, op.i, op.t]);
    textDirty.add(n.id);
    clearTimeout(flushTimer); flushTimer = setTimeout(flush, 300);
    clearTimeout(textTimer); textTimer = setTimeout(flushText, 1500);
    updateStatus();
  }

  function flush() {
    clearTimeout(flushTimer);
    chain = chain.then(async () => {
      writing = true;
      for (const [id, ops] of Array.from(pendingOps)) {
        pendingOps.delete(id);
        if (!S.notes.some(x => x.id === id)) continue; // 削除されたメモ
        let ok = false;
        try { ok = await api.append(id, ops); } catch (e) { ok = false; }
        // ほかの EverPad がこのメモを書き換えた・削除した: こちらの編集を別のメモに残し、元のメモは保存先から読み直す
        if (ok === 'changed' || ok === 'gone') { await keepConflict(id, ok); continue; }
        if (ok !== true) {
          // 失敗した分は順番を保ったまま戻し、少し待って再試行する
          pendingOps.set(id, ops.concat(pendingOps.get(id) || []));
          saveError = true;
          // 保存先が読み取り専用になったときは、編集できるようになってから書く(dir:state)
          if (ok !== 'readonly') { clearTimeout(flushTimer); flushTimer = setTimeout(flush, 3000); }
          break;
        }
        saveError = false;
      }
      writing = false;
      updateStatus();
    });
    return chain;
  }

  function flushText() {
    clearTimeout(textTimer);
    for (const id of Array.from(textDirty)) {
      textDirty.delete(id);
      const n = S.notes.find(x => x.id === id);
      if (!n) continue;
      // .mdは他のアプリで読むための控えなので、失敗しても履歴(.jsonl)の保存には影響しない
      api.saveText(id, n.text).catch(() => {});
    }
    updateStatus();
  }

  function flushSync() {
    clearTimeout(flushTimer); clearTimeout(textTimer);
    for (const [id, ops] of Array.from(pendingOps)) {
      let ok = false;
      try { ok = api.appendSync(id, ops); } catch (e) { ok = false; }
      if (ok === true) pendingOps.delete(id); else saveError = true;
    }
    for (const id of Array.from(textDirty)) {
      textDirty.delete(id);
      const n = S.notes.find(x => x.id === id);
      if (n) { try { api.saveTextSync(id, n.text); } catch (e) { /* 控えなので無視 */ } }
    }
  }

  // 開いていたメモは保存先ごとに覚える(保存先を切り替えて戻ったときも、そのメモを開く)
  function rememberActive() { try { localStorage.setItem('everpad:active:' + S.dir, S.active); localStorage.setItem('everpad:active', S.active); } catch (e) { /* 無くても動く */ } }

  function newNote() {
    const n = { id: uid(), c: Date.now(), ops: [], text: '', loaded: true, used: ++useSeq };
    syncMeta(n);
    return n;
  }

  /* ---------- 描画 ---------- */
  const LOCK_ICON = '<svg class="ro" viewBox="0 0 24 24" role="img" aria-label="' + esc(T('roListTitle')) + '"><title>' + esc(T('roListTitle')) + '</title><path d="M12 2a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-1V7a5 5 0 0 0-5-5zm-3 8V7a3 3 0 0 1 6 0v3z"/></svg>';
  let listTimer = null;
  function renderListSoon() {   // 入力のたびに一覧全体を作り直さない
    if (listTimer) return;
    listTimer = setTimeout(() => { listTimer = null; renderList(); }, 250);
  }
  /* ---------- 「全メモ」の一覧の並べ替え ----------
     項目は更新日時・作成日時・名前・文字数・版数。項目ごとによく使う向きがあり(日時は新しい順、名前はあいうえお順、
     文字数と版数は多い順)、「逆順」で逆にする。選んだ並べ替えはパソコンごとに覚える(localStorage)。
     並べ替えに合わせるのは一覧と検索の結果だけ。削除したあとや起動したときに開くメモは、今までどおり更新日時で決める(sorted())。
     一覧は打つたびに描き直すので、並べ直すのは並べる値が変わったときだけにし、行は作り直さずに中身と順番だけを直す */
  const SORT_KEYS = ['updated', 'created', 'name', 'len', 'versions'];
  const SORT_SHORT = { updated: 'srkUpdated', created: 'srkCreated', name: 'srkName', len: 'srkLen', versions: 'srkVersions' };
  // 今の並びの表示の後ろの下向きの三角(ブックマークのフォルダを開いたときの三角と同じ形・大きさ)
  const SORT_TW_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 5 8 12l5.5-7z"/></svg>';
  let listSort = { key: 'updated', rev: false };
  try { const v = JSON.parse(localStorage.getItem('everpad:listSort') || 'null'); if (v && SORT_KEYS.includes(v.key)) listSort = { key: v.key, rev: !!v.rev }; } catch (e) { /* 無くても動く */ }
  const nameCollator = new Intl.Collator(LANG === 'en' ? 'en' : 'ja', { numeric: true, sensitivity: 'base' });
  // 並べる値。題名の無いメモは、名前の順ではいつも最後にする
  const sortValue = (n, k) => (k === 'updated' ? n.t : k === 'created' ? n.c : k === 'len' ? (n.len || 0) : k === 'versions' ? (n.n || 0) : (n.title || ''));
  let listCache = null;   // { key, rev, vals: Map(メモ → 並べたときの値), order }
  function listSorted() {
    const k = listSort.key, rev = listSort.rev, c = listCache;
    if (c && c.key === k && c.rev === rev && c.order.length === S.notes.length && S.notes.every(n => c.vals.has(n) && c.vals.get(n) === sortValue(n, k))) return c.order;
    const vals = new Map(S.notes.map(n => [n, sortValue(n, k)]));
    const dir = rev ? -1 : 1;
    let cmp;
    if (k === 'name') cmp = (a, b) => { const x = vals.get(a), y = vals.get(b); if (!x !== !y) return x ? -1 : 1; return dir * nameCollator.compare(x, y); };
    else cmp = (a, b) => dir * (vals.get(b) - vals.get(a));
    // 同じ値のときは、更新日時の新しい順
    const order = S.notes.slice().sort((a, b) => cmp(a, b) || b.t - a.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    listCache = { key: k, rev: rev, vals: vals, order: order };
    return order;
  }
  function setListSort(what) {
    if (what === 'rev') listSort = { key: listSort.key, rev: !listSort.rev };
    else if (SORT_KEYS.includes(what)) listSort = { key: what, rev: listSort.rev && what === listSort.key };
    else return;
    try { localStorage.setItem('everpad:listSort', JSON.stringify(listSort)); } catch (e) { /* 覚えられなくても動く */ }
    renderList();
    sendUiState();
    if (S.q) runSearch({ view: false });   // 検索の結果も並べ直す
  }
  // 一覧の1行の中身。日時は、作成日時で並べているときは作成日時、ほかは更新日時。文字数で並べているときは版数の代わりに文字数
  function rowHtml(n) {
    const k = listSort.key;
    return '<span class="nt">' + (n.ro ? LOCK_ICON : '') + esc(shownTitle(n.title)) + '</span><span class="nm">' + fmtShort(k === 'created' ? n.c : n.t) + T('sep') +
      (k === 'len' ? T('lenChars', { n: n.len || 0 }) : T('versions', { n: n.n })) + '</span>';
  }
  const rowEls = new Map();   // メモの ID → 一覧の行(li)
  let rowOrder = [];
  function renderList() {
    clearTimeout(listTimer); listTimer = null;
    const ul = $('noteList');
    const order = listSorted();
    let same = order.length === rowOrder.length && ul.childElementCount === order.length;
    const seen = new Set();
    order.forEach((n, i) => {
      let li = rowEls.get(n.id);
      if (!li) {
        li = document.createElement('li');
        const nb = document.createElement('button');
        nb.type = 'button';
        nb.className = 'note';
        nb.dataset.id = n.id;
        li.appendChild(nb);
        rowEls.set(n.id, li);
      }
      const b = li.firstChild, html = rowHtml(n);
      if (b._html !== html) { b.innerHTML = html; b._html = html; }
      if (n.id === S.active) { if (b.getAttribute('aria-current') !== 'true') b.setAttribute('aria-current', 'true'); }
      else if (b.hasAttribute('aria-current')) b.removeAttribute('aria-current');
      if (same && rowOrder[i] !== n.id) same = false;
      seen.add(n.id);
    });
    for (const [id, li] of rowEls) if (!seen.has(id)) { li.remove(); rowEls.delete(id); }
    if (!same) { const frag = document.createDocumentFragment(); for (const n of order) frag.appendChild(rowEls.get(n.id)); ul.appendChild(frag); }
    rowOrder = order.map(n => n.id);
    // 一覧の上に今の並びを出す(押すと並べ替えのメニュー)
    const lab = $('listSort');
    lab.textContent = T('sortLabel', { k: T(SORT_SHORT[listSort.key]), rev: listSort.rev });
    lab.insertAdjacentHTML('beforeend', SORT_TW_SVG);
    if (typeof bmSync === 'function') bmSync();   // ブックマークの題名・開いているメモ・★ も合わせる
  }
  function updateTitle() { retitleRecent(cur()); const t = shownTitle(titleOf(cur().text)), h = $('docTitle'); if (h.textContent !== t) { h.textContent = t; h.removeAttribute('title'); } document.title = t + ' - EverPad'; }
  function updateStatus() {
    const n = cur();
    if (!n) return;
    // 履歴の表示中は、いま表示している版の本文で数える(タイムスライダーに合わせて変わる)
    const hist = S.mode === 'history' && S.histText != null;
    const text = hist ? S.histText : n.text;
    const st = textStats(text);   // 文字数は改行を含まない。行数は空のメモでも1行
    const caret = caretParts();
    // 単語数は、選んでいるときは選択の欄だけに出す(両方に出すと、既定の幅でも全体の欄が切れるため)
    const words = caret.some(p => p.cls === 'st-sel') ? null : st.words;
    const total = hist
      ? { cls: 'st-total', text: T('statusAt', { k: baseOf(n) + S.rev, chars: st.chars, words: words, lines: st.lines }), title: T('statusAtTitle') }
      : { cls: 'st-total', text: T('status', { chars: st.chars, words: words, lines: st.lines, versions: baseOf(n) + n.ops.length }), title: T('statusTitle') };
    // カーソル・選択・全体を、見出し付きの別々のまとまりにして区切り線で分ける
    const parts = caret.concat(total);
    const box = $('stLeft');
    box.textContent = '';
    for (const p of parts) { const sp = document.createElement('span'); sp.className = p.cls; sp.textContent = p.text; sp.title = p.title; box.appendChild(sp); }
    $('stRight').textContent = S.dirRO && !isPending() ? T('dirRoStatus') : saveError ? T('saveError') : isPending() ? T('saving') : T('saved');
  }
  /* ステータスバーの左側に出す、カーソル位置(編集画面だけ)と選択の文字数。{ cls, text, title } の配列 */
  function caretParts() {
    const parts = [], ed = $('editor');
    let sel = '';
    if (S.mode === 'edit') sel = ed.value.slice(ed.selectionStart, ed.selectionEnd);
    else {
      const ws = window.getSelection(), host = S.mode === 'preview' ? $('preview') : $('hvBody');
      if (ws && ws.rangeCount && !ws.isCollapsed && host.contains(ws.anchorNode) && host.contains(ws.focusNode)) sel = ws.toString();
    }
    if (S.mode === 'edit') parts.push({ cls: 'st-pos', text: T('cursorPos', cursorInfo(ed.value, ed.selectionDirection === 'backward' ? ed.selectionStart : ed.selectionEnd)), title: T('cursorTitle') });
    // 履歴の表示中は、その版の編集で変更した位置(編集画面のカーソル位置と同じ数え方)
    if (S.mode === 'history' && S.histPos != null && S.histText != null) parts.push({ cls: 'st-pos', text: T('changePos', cursorInfo(S.histText, S.histPos)), title: T('changePosTitle') });
    if (sel) { const si = selectionInfo(sel); parts.push({ cls: 'st-sel', text: T(si.lines > 1 ? 'selCharsLines' : 'selChars', si), title: T('selTitle') }); }
    return parts;
  }
  let caretTimer = 0;
  function queueStatus() { if (!caretTimer) caretTimer = setTimeout(() => { caretTimer = 0; updateStatus(); }, 30); }
  let toastTimer = null;
  function toast(m, ms) { const t = $('toast'); t.textContent = m; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms || 3200); }

  /* ---------- 行番号 ----------
     折り返した行には番号を付けず、次の番号を実際の表示位置に合わせる。
     見えない複製に、本文と同じ幅・同じ書式で全行を並べて1行ずつの高さを測り、番号の高さにする。 */
  const mirror = document.createElement('div');
  mirror.setAttribute('aria-hidden', 'true');
  mirror.style.cssText = 'position:absolute;visibility:hidden;left:-99999px;top:0;margin:0;padding:0;border:0;box-sizing:content-box;white-space:pre-wrap;';
  document.body.appendChild(mirror);
  let gutterRaf = 0;
  function queueGutter() { if (!S.lines || gutterRaf) return; gutterRaf = requestAnimationFrame(updateGutter); }
  function syncGutterScroll() { $('gin').style.transform = 'translateY(' + (-$('editor').scrollTop) + 'px)'; }
  // 見えない複製を、本文(textarea)と同じ幅・同じ書式にする
  function fitMirror(ta, cs) {
    mirror.style.font = cs.font;
    mirror.style.lineHeight = cs.lineHeight;
    mirror.style.letterSpacing = cs.letterSpacing;
    mirror.style.tabSize = cs.tabSize;
    mirror.style.overflowWrap = cs.overflowWrap;
    mirror.style.wordBreak = cs.wordBreak;
    mirror.style.width = (ta.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) + 'px';
  }
  function updateGutter() {
    gutterRaf = 0;
    const ta = $('editor');
    if (!S.lines || $('edwrap').hidden) return;
    const lines = ta.value.split('\n');
    // 桁数に合わせて番号欄の幅を決める(本文の幅が変わるので、幅を測るのはそのあと)
    $('edwrap').style.setProperty('--ln-w', 'calc(' + Math.max(2, String(lines.length).length) + 'ch + 22px)');
    if (!ta.clientWidth) return;
    const cs = getComputedStyle(ta);
    const lh = parseFloat(cs.lineHeight);
    fitMirror(ta, cs);
    let out = '';
    if (lines.length > 20000 || !(lh > 0)) {
      for (let i = 1; i <= lines.length; i++) out += '<div>' + i + '</div>'; // 行が多すぎるときは折り返しを無視する
    } else {
      mirror.innerHTML = lines.map(l => '<div>' + (l ? esc(l) : '&#8203;') + '</div>').join('');
      const kids = mirror.children;
      for (let i = 0; i < lines.length; i++) {
        const h = kids[i].getBoundingClientRect().height;
        out += h > lh * 1.5 ? '<div style="height:' + h + 'px">' + (i + 1) + '</div>' : '<div>' + (i + 1) + '</div>';
      }
      mirror.innerHTML = '';
    }
    $('gin').innerHTML = out;
    syncGutterScroll();
    queueLineHl();   // 番号を作り直したので、カーソル行の番号の印も付け直す
  }
  function setLines(on, persist) {
    S.lines = !!on;
    $('edwrap').dataset.ln = S.lines ? '1' : '0';
    $('gutter').hidden = !S.lines;
    $('lnBtn').setAttribute('aria-pressed', String(S.lines));
    if (persist) { try { localStorage.setItem('everpad:lines', S.lines ? '1' : '0'); } catch (e) { /* 無くても動く */ } }
    if (S.lines) queueGutter();
    if (S.mode === 'history') renderHist();
  }
  $('lnBtn').addEventListener('click', () => setLines(!S.lines, true));
  $('editor').addEventListener('scroll', syncGutterScroll);
  $('editor').addEventListener('input', queueGutter);
  if (window.ResizeObserver) new ResizeObserver(queueGutter).observe($('editor'));
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(queueGutter);

  /* ---------- カーソル行の強調(「設定」→「カーソル行を強調」) ----------
     本文の欄とプレビューの編集欄で、カーソルがある行(折り返した部分も含めた1行)の背景に薄い帯を描く(Notepad++ と同じ)。
     帯は欄の背景(background-attachment: local)なので、スクロールしても中身と一緒に動き、ずれない。
     位置は、行番号と同じ見えない複製で測る。帯は、その欄にフォーカスがあるときだけ出す。行番号を出しているときは、その番号も濃くする */
  let hlRaf = 0, hlTa = null;
  function queueLineHl() { if (!hlRaf) hlRaf = requestAnimationFrame(paintLineHl); }
  // 欄 ta の、カーソルがある行の縦の位置(欄の中身の上からの位置)と、何行目か
  function lineHlBox(ta) {
    const v = ta.value, p = ta.selectionDirection === 'backward' ? ta.selectionStart : ta.selectionEnd;
    const s = v.lastIndexOf('\n', p - 1) + 1;
    let e = v.indexOf('\n', p);
    if (e < 0) e = v.length;
    let idx = 0;
    for (let q = v.indexOf('\n'); q >= 0 && q < s; q = v.indexOf('\n', q + 1)) idx++;
    const cs = getComputedStyle(ta), pt = parseFloat(cs.paddingTop) || 0, lh = parseFloat(cs.lineHeight) || 21;
    let total = idx;
    for (let q = v.indexOf('\n', s); q >= 0; q = v.indexOf('\n', q + 1)) total++;
    if (total >= 20000) return { top: pt + idx * lh, h: lh, idx: idx };   // 行が多すぎるときは折り返しを無視する(行番号と同じ)
    fitMirror(ta, cs);
    mirror.textContent = '';
    if (s > 0) {
      // 前の行まで(最後の改行は除く。空の行で終わるときは、その行の高さが出るように幅のない文字を足す)
      let before = v.slice(0, s - 1);
      if (!before || before.endsWith('\n')) before += '\u200B';
      mirror.appendChild(document.createTextNode(before));
    }
    const d = document.createElement('div');
    d.textContent = v.slice(s, e) || '\u200B';
    mirror.appendChild(d);
    const m0 = mirror.getBoundingClientRect().top, r = d.getBoundingClientRect();
    mirror.textContent = '';
    return { top: pt + r.top - m0, h: r.height || lh, idx: idx };
  }
  function paintLineHl() {
    hlRaf = 0;
    const a = document.activeElement;
    const ta = EDIT.lineHl && a && a.tagName === 'TEXTAREA' && (a.id === 'editor' || a.classList.contains('pe-edit')) && a.clientWidth ? a : null;
    if (hlTa && hlTa !== ta) hlTa.classList.remove('hl-on');
    hlTa = ta;
    let idx = -1;
    if (ta) {
      const b = lineHlBox(ta);
      ta.style.setProperty('--hl-top', b.top + 'px');
      ta.style.setProperty('--hl-h', b.h + 'px');
      ta.classList.add('hl-on');
      if (ta.id === 'editor') idx = b.idx;
    }
    const gin = $('gin'), old = gin.querySelector('.cur'), now = S.lines && idx >= 0 ? gin.children[idx] : null;
    if (old && old !== now) old.classList.remove('cur');
    if (now) now.classList.add('cur');
  }
  document.addEventListener('selectionchange', queueLineHl);
  document.addEventListener('focusin', queueLineHl);
  document.addEventListener('focusout', queueLineHl);
  $('editor').addEventListener('input', queueLineHl);
  window.addEventListener('resize', queueLineHl);
  if (window.ResizeObserver) new ResizeObserver(queueLineHl).observe($('editor'));

  /* ---------- 最後の行より下までのスクロール(「設定」→「最後の行より下までスクロール」) ----------
     本文の欄の下の余白と、プレビューの最後の空き(最後のかたまりの下を押すと段落を書き足す所)と、履歴の表示の最後の空きを、
     「欄の高さ − 上下の余白 − 1行分」にして、最後の行が画面の一番上に来るところまでスクロールできるようにする(VS Code と同じ)。
     高さはウィンドウの大きさで変わるので、変わるたびに測り直す(CSS の % の余白は、高さでなく幅が基準なので使えない) */
  function fitTail() {
    document.body.classList.toggle('sp-on', !!EDIT.scrollPast);
    if (!EDIT.scrollPast) return;
    const ta = $('editor'), pv = $('preview'), wrap = $('edwrap');
    /* 本文の欄は、下の余白(padding)より低くなれない。欄自身の高さから測ると、添付の帯が出て入れ物が低くなっても、
       前の大きな余白のせいで欄が縮まず、帯の上にはみ出したまま(余白も測り直しても変わらない)になる。入れ物の高さから測る */
    if (wrap.clientHeight) {
      const cs = getComputedStyle(ta);
      const v = Math.max(22, Math.round(wrap.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.lineHeight) || 21)));
      if (ta.style.getPropertyValue('--ed-tail') !== v + 'px') ta.style.setProperty('--ed-tail', v + 'px');
    }
    if (pv.clientHeight) {
      // 最後のかたまりの1行(約1.5em)と、その下の余白(16px)を残す
      const cs = getComputedStyle(pv), fs = parseFloat(cs.fontSize) || 16;
      const v = Math.max(0, Math.round(pv.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0) - fs * 1.5 - 16));
      if (pv.style.getPropertyValue('--pv-tail') !== v + 'px') pv.style.setProperty('--pv-tail', v + 'px');
    }
    const hv = $('hvBody');
    if (hv.clientHeight) {
      // 履歴の表示: 文字の表示(.diff)は1行分、プレビューの表示(.md)はプレビューと同じだけ残す
      const cs = getComputedStyle(hv), inner = hv.firstElementChild;
      let last = 21;
      if (inner && inner.classList.contains('md')) last = (parseFloat(getComputedStyle(inner).fontSize) || 16) * 1.5 + 16;
      else if (inner) last = parseFloat(getComputedStyle(inner).lineHeight) || 21;
      const v = Math.max(0, Math.round(hv.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0) - last));
      if (hv.style.getPropertyValue('--hv-tail') !== v + 'px') hv.style.setProperty('--hv-tail', v + 'px');
    }
  }
  fitTail();
  if (window.ResizeObserver) { const ro = new ResizeObserver(fitTail); ro.observe($('edwrap')); ro.observe($('editor')); ro.observe($('preview')); ro.observe($('hvBody')); }

  /* ---------- メモの色(設定の「メモの色」。renderer/notecolor.js) ----------
     メモの欄(本文・プレビュー・履歴)に、いまの画面(明るい・ダーク)の設定の色を付ける。標準なら何も付けない。
     選んだ背景の明るさが画面と違うときは、欄の配色(リンク・差分・検索の色など)と図の配色も、背景に合うほうにする */
  const darkMq = window.matchMedia('(prefers-color-scheme: dark)');
  let noteTone = null;   // null(標準) / 'light' / 'dark'
  const noteDiag = () => (noteTone ? { dark: noteTone === 'dark' } : undefined);
  function applyNoteColors(noDiagrams) {
    const r = NoteColor.resolve(EDIT.noteColor, darkMq.matches ? 'dark' : 'light');
    const vars = r ? NoteColor.cssVars(r) : null;
    for (const id of ['edwrap', 'preview', 'hvBody']) {
      const e = $(id);
      e.classList.toggle('nc', !!r);
      e.classList.toggle('nc-light', !!r && !r.dark);
      e.classList.toggle('nc-dark', !!r && r.dark);
      for (const k of ['--surface', '--fg', '--fg-2', '--surface-2', '--line']) {
        if (vars) e.style.setProperty(k, vars[k]); else e.style.removeProperty(k);
      }
    }
    const t = r ? (r.dark ? 'dark' : 'light') : null;
    if (t === noteTone) return;
    noteTone = t;
    if (!noDiagrams) { Diagrams.render($('preview'), noteDiag()).catch(() => {}); Diagrams.render($('hvBody'), noteDiag()).catch(() => {}); }
  }
  applyNoteColors(true);
  // 設定を変えたとき(main.js から prefs: で届く)に、見た目に関わるものを今の画面に当てる
  function applyViewPrefs() { fitTail(); queueLineHl(); applyNoteColors(); }

  /* ---------- 編集 ---------- */
  let composing = false;
  function commit() {
    const n = cur(), v = $('editor').value;
    if (!n || v === n.text) return;
    // 読み取り専用のメモは変えない(入力は止めているが、万一変わったら元に戻す)
    if (isRO(n)) { $('editor').value = n.text; roBlocked(); return; }
    n.ops.push(makeOp(n.text, v, Date.now()));
    n.text = v;
    syncMeta(n);
    queueOp(n, n.ops[n.ops.length - 1]);
    renderListSoon();
    updateTitle();
    if (S.q) scheduleSearch(2000);
  }
  $('editor').addEventListener('input', () => { if (!composing) commit(); });
  $('editor').addEventListener('compositionstart', () => { composing = true; });
  $('editor').addEventListener('compositionend', () => { composing = false; commit(); });

  /* ---------- 読み取り専用 ----------
     メモの履歴ファイルの1行目に ro: true を持つ(store.js)。読み取り専用のメモは、編集・添付・置換・過去の版への復元・
     古い履歴の削除・メモの削除をしない。見る・検索する・コピーする・印刷とエクスポートは今までどおり。
     編集欄は readOnly にし、文字を変えるキーや貼り付けを押したときは、読み取り専用であることを知らせる */
  const isRO = n => !!(n && (n.ro || S.dirRO));   // S.dirRO: 保存先を読み取り専用で開いている(ほかの EverPad が編集中)
  let roToastAt = 0;
  function roBlocked() {
    const now = Date.now();
    if (now - roToastAt > 1500) { roToastAt = now; toast(T(S.dirRO ? 'dirRoBlocked' : 'roBlocked')); }
  }
  /* 今のメモに合わせて、編集欄・ボタン・ステータスバーの「読み取り専用」を切り替える */
  function applyRO() {
    const ro = isRO(cur());
    $('editor').readOnly = ro;
    // 右下の「読み取り専用」は、メモ自体の設定だけを出す(保存先を読み取り専用で開いている間は、切り替えられない)
    $('roBtn').setAttribute('aria-pressed', String(!!(cur() && cur().ro)));
    $('roBtn').disabled = !!S.dirRO;
    $('attBtn').disabled = ro;
    $('delBtn').disabled = ro;
    for (const id of ['frRepl', 'frOne', 'frAll']) $(id).disabled = ro;
    if (ro) emoClose();
    if (S.frOpen) frShow();   // 読み取り専用にしたら置換の行を隠す(戻したら出す)
    // プレビュー: 読み取り専用にしたら開いている編集欄を閉じ、書き足す所・チェックボックスを今の状態に合わせる
    if (S.mode === 'preview' && cur()) {
      if (ro && pe.box) peClose();
      peApplyRO();
    }
  }
  // 文字を変えるキー(文字・Enter・Tab・Backspace・Delete、Ctrl+V・X・Z・Y)は、ほかの処理より先に止める
  $('editor').addEventListener('keydown', e => {
    if (!isRO(cur()) || e.isComposing) return;
    const mod = e.ctrlKey || e.metaKey, k = e.key;
    const edits = !e.altKey && (mod ? /^[vxzy]$/i.test(k) : (k.length === 1 || /^(Enter|Tab|Backspace|Delete)$/.test(k)));
    if (!edits) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    roBlocked();
  }, true);
  for (const type of ['paste', 'cut', 'drop']) {
    $('editor').addEventListener(type, e => { if (isRO(cur())) { e.preventDefault(); e.stopImmediatePropagation(); roBlocked(); } }, true);
  }
  $('roBtn').addEventListener('click', () => { if (S.active) toggleReadOnly(S.active); });
  /* 右下の「読み取り専用」「行番号」は、マウスで押してもフォーカスを移さない(本文のカーソルとカーソル行の強調をそのままにし、
     続けてキーで操作できるように)。Tab で移って Space・Enter で押すときは、今までどおり */
  for (const id of ['roBtn', 'lnBtn']) $(id).addEventListener('mousedown', e => { if (e.button === 0) e.preventDefault(); });
  /* 読み取り専用を付け外しする。付けるときは先に入力を止め、書き込み待ちの編集を書き出してから、ファイルの1行目を書き換える */
  let roBusy = false;
  async function toggleReadOnly(id) {
    const n = S.notes.find(x => x.id === id);
    if (!n || roBusy) return;
    if (S.dirRO) { roBlocked(); return; }
    const on = !n.ro;
    roBusy = true;
    let ok = false;
    try {
      // プレビューで編集中なら、先に閉じて中身を元の文に入れる(読み取り専用にしたあとでは書き込めない)
      if (on && n.id === S.active && pe.box) peClose();
      if (on) { n.ro = true; if (n.id === S.active) applyRO(); }
      await flush();
      try { ok = await api.setReadOnly(id, on); } catch (e) { ok = false; }
      n.ro = ok ? on : !on;
    } finally {
      roBusy = false;
      if (n.id === S.active) {
        applyRO();
        sendUiState();
        if (S.mode === 'history') renderHist();   // 「この版に戻す」「これより前を削除…」を押せる・押せないにする
      }
      renderList();
    }
    toast(ok ? T(on ? 'roOn' : 'roOff', { title: shownTitle(n.loaded ? titleOf(n.text) : n.title) }) : T('roFailed'));
  }

  /* ---------- 絵文字の入力候補 ----------
     編集画面で : と名前の文字を2つ以上打つと(:sm など)、カーソルの下に候補を出す(core.js の emojiQueryAt・emojiSuggest)。
     ↑↓ で選び、Enter か Tab で :名前: を入れる(1回の編集。Ctrl+Z で戻せる)。Esc で閉じる。クリックでも入る。
     日本語入力の変換中・文字を選んでいるとき・コードブロックの中では出さない */
  const emo = { box: null, items: [], at: 0, from: -1, q: '' };
  function emoClose() {
    if (emo.box) { emo.box.remove(); emo.box = null; }
    emo.items = []; emo.from = -1; emo.q = '';
    $('editor').removeAttribute('aria-activedescendant');
  }
  function emoUpdate() {
    const ed = $('editor');
    if (S.mode !== 'edit' || composing || ed.readOnly || ed.selectionStart !== ed.selectionEnd || document.activeElement !== ed || !$('modal').hidden) { emoClose(); return; }
    const hit = emojiQueryAt(ed.value, ed.selectionStart);
    const items = hit ? emojiSuggest(hit.q, 8) : [];
    if (!items.length) { emoClose(); return; }
    if (!(emo.box && emo.from === hit.from && emo.q === hit.q)) emo.at = 0;
    emo.items = items; emo.from = hit.from; emo.q = hit.q;
    emoPaint();
    emoPlace();
  }
  function emoPaint() {
    if (!emo.box) {
      emo.box = document.createElement('ul');
      emo.box.className = 'emopick';
      emo.box.setAttribute('role', 'listbox');
      emo.box.setAttribute('aria-label', T('emojiPick'));
      // 押してもエディタからフォーカスを外さない
      emo.box.addEventListener('mousedown', e => { e.preventDefault(); const li = e.target.closest('li'); if (li) emoChoose(+li.dataset.i); });
      document.body.appendChild(emo.box);
    }
    emo.box.textContent = '';
    emo.items.forEach((it, i) => {
      const li = document.createElement('li');
      li.id = 'emopick-' + i; li.dataset.i = i;
      li.setAttribute('role', 'option'); li.setAttribute('aria-selected', String(i === emo.at));
      const c = document.createElement('span'); c.className = 'ec'; c.textContent = it.ch;
      const n = document.createElement('span'); n.className = 'en'; n.textContent = ':' + it.name + ':';
      li.append(c, n);
      emo.box.appendChild(li);
    });
    $('editor').setAttribute('aria-activedescendant', 'emopick-' + emo.at);
  }
  /* 文字位置 pos の、画面上の位置(折り返しも、行番号と同じ見えない複製で測る) */
  function caretRect(pos) {
    const ta = $('editor'), cs = getComputedStyle(ta);
    const padL = parseFloat(cs.paddingLeft) || 0, padR = parseFloat(cs.paddingRight) || 0, padT = parseFloat(cs.paddingTop) || 0;
    mirror.style.font = cs.font; mirror.style.lineHeight = cs.lineHeight; mirror.style.letterSpacing = cs.letterSpacing;
    mirror.style.tabSize = cs.tabSize; mirror.style.overflowWrap = cs.overflowWrap; mirror.style.wordBreak = cs.wordBreak;
    mirror.style.width = (ta.clientWidth - padL - padR) + 'px';
    mirror.textContent = ta.value.slice(0, pos);
    const mk = document.createElement('span');
    mk.textContent = '\u200B';
    mirror.appendChild(mk);
    const x = mk.offsetLeft + padL, y = mk.offsetTop + padT, h = mk.offsetHeight || parseFloat(cs.lineHeight) || 20;
    mirror.innerHTML = '';
    const r = ta.getBoundingClientRect();
    return { left: r.left + ta.clientLeft + x - ta.scrollLeft, top: r.top + ta.clientTop + y - ta.scrollTop, height: h };
  }
  function emoPlace() {
    if (!emo.box) return;
    const c = caretRect(emo.from), r = $('editor').getBoundingClientRect();
    if (c.top + c.height < r.top || c.top > r.bottom) { emoClose(); return; }   // スクロールして見えなくなった
    const bw = emo.box.offsetWidth, bh = emo.box.offsetHeight;
    const left = Math.max(8, Math.min(c.left, window.innerWidth - bw - 8));
    let top = c.top + c.height + 2;
    if (top + bh > window.innerHeight - 8) top = Math.max(8, c.top - bh - 2);   // 下に入らなければ上に出す
    emo.box.style.left = left + 'px';
    emo.box.style.top = top + 'px';
  }
  function emoChoose(i) {
    const it = emo.items[i];
    if (!it) return;
    const ed = $('editor'), from = emo.from, to = ed.selectionStart, text = ':' + it.name + ':';
    emoClose();
    frInsert(from, to, text);
    ed.focus();
    ed.setSelectionRange(from + text.length, from + text.length);
    queueStatus();
  }
  $('editor').addEventListener('input', () => { if (!composing) emoUpdate(); });
  $('editor').addEventListener('compositionend', () => setTimeout(emoUpdate, 0));
  // 候補が出ている間の ↑↓・Enter・Tab・Esc は候補の操作にする(自動インデントなど、ほかの処理より先に受け取る)
  $('editor').addEventListener('keydown', e => {
    if (!emo.box || e.isComposing || e.keyCode === 229) return;
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && plain) {
      const n = emo.items.length;
      emo.at = (emo.at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
      emoPaint();
    } else if ((e.key === 'Enter' || e.key === 'Tab') && plain) emoChoose(emo.at);
    else if (e.key === 'Escape') emoClose();
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  $('editor').addEventListener('keyup', e => { if (/^(ArrowLeft|ArrowRight|Home|End|PageUp|PageDown)$/.test(e.key)) emoUpdate(); });
  $('editor').addEventListener('mouseup', () => setTimeout(emoUpdate, 0));
  $('editor').addEventListener('blur', emoClose);
  $('editor').addEventListener('scroll', emoPlace);
  window.addEventListener('resize', emoClose);

  /* ---------- 表示の切り替え ---------- */
  /* 表示は「編集」「プレビュー」の2つ。それぞれに、通常表示と履歴表示がある。
     S.mode は実際の画面(edit / preview / history)、S.hbase は履歴表示のときの元の画面(edit=変更箇所を示す文字、preview=整形した表示)。 */
  function setMode(m, focusEditor) {
    if (pe.box) peClose(true);
    stop();
    emoClose();
    const enteringHistory = m === 'history' && S.mode !== 'history';
    if (m !== 'history') {
      S.hbase = m;
      // 最後に使った表示(テキストかプレビューか)を覚えて、次に起動したときもその表示で始める(履歴の表示は覚えない)。
      // 起動の途中(最初のメモを、まずテキストで開く)では覚えない(前回の表示を読む前に、上書きしてしまう)
      if (S.booted) { try { localStorage.setItem('everpad:mode', m); } catch (e) { /* 覚えられなくても動く */ } }
    }
    S.mode = m;
    PdfView.keep(S.active);
    document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.mode === S.hbase)));
    $('histBtn').setAttribute('aria-pressed', String(m === 'history'));
    const pvShown = !$('preview').hidden;   // プレビューのまま作り直すのか(それなら今の高さを保つ)
    $('edwrap').hidden = m !== 'edit';
    $('preview').hidden = m !== 'preview';
    $('histView').hidden = m !== 'history';
    $('tl').hidden = m !== 'history';
    if (typeof frShow === 'function') frShow();
    if (typeof updateStrip === 'function') updateStrip();
    $('attBtn').hidden = m === 'history';
    if (m === 'preview') renderPreview(pvShown);
    if (m === 'history') { if (enteringHistory) S.rev = cur().ops.length; buildTimeline(); renderHist(); }
    if (m === 'edit') queueGutter();
    if (m === 'edit' && focusEditor) $('editor').focus({ preventScroll: true });
    if (S.frOpen) frRefresh();   // 表示を作り直したので、一致した箇所も探し直す
    queueStatus();
    sendUiState();
  }
  /* メニューの押せる・押せないのための画面の状態を main.js に送る */
  function sendUiState() {
    const back = typeof recent !== 'undefined' && recent.some(r => r.id !== S.active && S.notes.some(n => n.id === r.id));
    // 行番号が出るのは、編集画面と、編集から入った履歴の表示(変更箇所の表示)だけ
    const lines = S.mode === 'edit' || (S.mode === 'history' && S.hbase === 'edit');
    $('lnBtn').disabled = !lines;   // 右下の「行番号」ボタンも、メニューと同じく行番号が出る表示でだけ押せる
    api.setUiState({ edit: S.mode === 'edit', fmt: S.mode === 'edit' || pe.kind === 'block', deco: S.mode === 'edit' || pe.kind === 'block' || pe.kind === 'cell', lines: lines, back: back, hist: S.mode === 'history', base: S.hbase, ro: isRO(cur()), noteRo: !!(cur() && cur().ro), bm: !!(S.bmReady && S.active && BmTree.hasNote(S.bm, S.active)), sort: listSort.key, sortRev: listSort.rev });
  }
  /* ---------- 「編集」と「プレビュー」を切り替えたときの位置合わせ ----------
     切り替える前の表示で基準の場所(元の文の行と、画面の上からの高さ)を決め、切り替えたあとの表示で、その行を同じ高さに出して一瞬光らせる。
     基準の場所: 編集では、カーソルが見えていればカーソルの行、見えていなければ上端の行。
     プレビュー(と履歴の表示)では、クリックした場所が見えていればそこ、なければ上端の行。プレビューから編集に戻るときは、クリックした行にカーソルを移す。
     基準が上端の行で、いちばん上・いちばん下にいるときは、切り替えたあともその端にする。
     プレビューの行は、md(…, { lines: true }) が付けた data-line・data-end で知る。編集の行は、行番号と同じ見えない複製で測る。 */
  let lastHydrate = null;   // いちばん新しいプレビューの図を描き終わるまでの Promise
  let lastClick = null;     // プレビュー・履歴の表示でクリックした場所: { el, frac }(el は行の範囲を持つかたまり、frac はその中の高さの割合)
  function noteClick(e) {
    const el = e.target.closest && e.target.closest('[data-line]');
    if (!el || !e.currentTarget.contains(el)) { lastClick = null; return; }
    const r = el.getBoundingClientRect();
    lastClick = { el, frac: r.height > 0 ? Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) : 0 };
  }
  $('preview').addEventListener('mousedown', noteClick);
  $('hvBody').addEventListener('mousedown', noteClick);
  const viewKey = () => (S.mode === 'history' ? 'history:' + S.hbase : S.mode);
  const viewEl = () => (S.mode === 'edit' ? $('editor') : S.mode === 'preview' ? $('preview') : $('hvBody'));
  // 編集の行ごとの縦の位置(textarea の中の位置。折り返した行は高さが増える)
  function editorAnchors() {
    const ta = $('editor'), cs = getComputedStyle(ta);
    const lines = ta.value.split('\n');
    const pt = parseFloat(cs.paddingTop) || 0, lh = parseFloat(cs.lineHeight) || 21;
    const out = [];
    if (lines.length > 20000 || !ta.clientWidth) {   // 行が多すぎるときは折り返しを無視する(行番号と同じ)
      for (let i = 0; i < lines.length; i++) out.push({ s: i, e: i + 1, top: pt + i * lh, bottom: pt + (i + 1) * lh });
      return out;
    }
    fitMirror(ta, cs);
    mirror.innerHTML = lines.map(l => '<div>' + (l ? esc(l) : '&#8203;') + '</div>').join('');
    const m0 = mirror.getBoundingClientRect().top, kids = mirror.children;
    for (let i = 0; i < lines.length; i++) { const r = kids[i].getBoundingClientRect(); out.push({ s: i, e: i + 1, top: pt + r.top - m0, bottom: pt + r.bottom - m0 }); }
    mirror.innerHTML = '';
    return out;
  }
  // カーソル(位置 pos)の行の縦の位置
  function caretBox(ta, pos) {
    const cs = getComputedStyle(ta), pt = parseFloat(cs.paddingTop) || 0;
    fitMirror(ta, cs);
    mirror.textContent = ta.value.slice(0, pos);
    const mk = document.createElement('span');
    mk.textContent = '\u200B';
    mirror.appendChild(mk);
    const m0 = mirror.getBoundingClientRect().top, r = mk.getBoundingClientRect();
    mirror.textContent = '';
    return { top: pt + r.top - m0, bottom: pt + r.bottom - m0 };
  }
  // プレビュー・履歴の表示の、行の範囲を持つかたまりの縦の位置(スクロールする中身の上からの位置)
  function domAnchors(root) {
    const rr = root.getBoundingClientRect(), base = root.scrollTop - rr.top;
    const out = [...root.querySelectorAll('[data-line]')].map(el => {
      const r = el.getBoundingClientRect(), s = +el.dataset.line;
      return { s, e: Math.max(s + 1, +el.dataset.end || 0), top: r.top + base, bottom: r.bottom + base, el };
    });
    // 入れ子のリストの項目は、中の項目の上までを自分の場所にする(縦の位置が重ならないように)
    for (let k = 0; k + 1 < out.length; k++) if (out[k].el.contains(out[k + 1].el)) out[k].bottom = Math.min(out[k].bottom, out[k + 1].top);
    return out;
  }
  function syncCapture() {
    const sc = viewEl(), top = sc.scrollTop, h = sc.clientHeight;
    const a = { line: 0, offset: 0, edge: null, caretLine: -1, target: false };
    if (S.mode === 'edit') {
      const ta = sc, anchors = editorAnchors();
      const pos = ta.selectionDirection === 'backward' ? ta.selectionStart : ta.selectionEnd;
      const c = caretBox(ta, pos);
      if (c.bottom > top && c.top < top + h) { a.line = yToLine(anchors, c.top + 0.5); a.offset = c.top - top; a.target = true; }
      else a.line = yToLine(anchors, top);
    } else {
      const anchors = domAnchors(sc);
      const el = lastClick && lastClick.el;
      if (el && el.isConnected && sc.contains(el)) {
        const r = el.getBoundingClientRect(), an = anchors.find(x => x.el === el);
        let y = r.top - sc.getBoundingClientRect().top + top + r.height * lastClick.frac;
        if (an && an.bottom > an.top) y = Math.min(Math.max(y, an.top), an.bottom - 0.5);   // 入れ子の項目を持つ項目は、自分の行の場所の中にする
        if (y >= top && y <= top + h) {
          a.line = yToLine(anchors, y);
          a.offset = y - top;
          a.target = true;
          a.caretLine = an ? Math.min(an.e - 1, Math.max(an.s, Math.floor(a.line))) : Math.floor(a.line);
        }
      }
      if (!a.target) a.line = yToLine(anchors, top);
    }
    lastClick = null;
    if (!a.target) {
      if (sc.scrollHeight <= h + 2 || top <= 1) a.edge = 'top';
      else if (top + h >= sc.scrollHeight - 2) a.edge = 'bottom';
    }
    return a;
  }
  // 編集で、行 line の文字の始まり(行頭のリストの記号・見出しの # ・引用の > のあと)
  function lineTextStart(text, line) {
    let p = 0;
    for (let k = 0; k < line; k++) { const q = text.indexOf('\n', p); if (q < 0) return text.length; p = q + 1; }
    const end = text.indexOf('\n', p), ln = text.slice(p, end < 0 ? text.length : end);
    const m = ln.match(/^\s*(?:(?:>\s?)+\s*)?(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?|#{1,6}\s+)?/);
    return p + (m ? m[0].length : 0);
  }
  function syncApply(a, quiet) {
    fitTail();
    hvTok++;     // 位置合わせを優先する(プレビューの履歴の、変更箇所を見せ続けるのをやめる)   // 切り替えたばかりで、下の空きをまだ測っていないことがある(いちばん下に合わせるときに要る)
    const sc = viewEl();
    if (S.mode === 'edit') {
      const ta = sc;
      if (a.caretLine >= 0) { const p = lineTextStart(ta.value, a.caretLine); ta.setSelectionRange(p, p); queueStatus(); }
      const anchors = editorAnchors();
      if (a.edge === 'top') ta.scrollTop = 0;
      else if (a.edge === 'bottom') ta.scrollTop = ta.scrollHeight;
      else ta.scrollTop = Math.max(0, lineToY(anchors, a.line) - a.offset);
      if (!a.edge && !quiet) flashEditorLine(anchorAt(anchors, a.line));
      return;
    }
    const anchors = domAnchors(sc);
    if (a.edge === 'top') sc.scrollTop = 0;
    else if (a.edge === 'bottom') sc.scrollTop = sc.scrollHeight;
    else sc.scrollTop = Math.max(0, lineToY(anchors, a.line) - a.offset);
    const an = a.edge || quiet ? null : anchorAt(anchors, a.line);
    if (an) {
      an.el.classList.remove('sync-flash');
      void an.el.offsetWidth;   // 続けて切り替えたときも、初めから光らせる
      an.el.classList.add('sync-flash');
      an.el.addEventListener('animationend', function off(e) { if (e.target === an.el) { an.el.classList.remove('sync-flash'); an.el.removeEventListener('animationend', off); } });
    }
    if (a.edge !== 'top') keepAnchor(a, sc, anchors);
  }
  /* 図(Mermaid)や画像は、あとから描かれて高さが変わる。描き終わるまで(最大で数秒)、同じ場所を見せ続ける。
     ホイール・クリック・キーを使ったら、そこでやめる */
  let keepTok = 0;
  function keepAnchor(a, sc, anchors) {
    const tok = ++keepTok, key = viewKey();
    let ref = null;
    if (!a.edge) {
      const an = anchorAt(anchors, a.line);
      if (an) {
        const y = lineToY(anchors, a.line), r = an.el.getBoundingClientRect(), elTop = r.top - sc.getBoundingClientRect().top + sc.scrollTop;
        ref = y >= elTop && r.height > 0 ? { el: an.el, frac: (y - elTop) / r.height } : { el: an.el, dy: y - elTop };
      }
      if (!ref) return;
    }
    let settled = false;
    Promise.resolve(lastHydrate).catch(() => {}).then(() => { settled = performance.now(); });
    const t0 = performance.now();
    const quit = () => { keepTok++; };
    const evs = ['wheel', 'mousedown', 'keydown', 'touchstart'];
    evs.forEach(t => window.addEventListener(t, quit, { capture: true, passive: true, once: true }));
    const step = () => {
      const now = performance.now();
      const live = tok === keepTok && viewKey() === key && (!ref || ref.el.isConnected) && now - t0 < 15000 && (now - t0 < 3000 || !settled || now - settled < 500);
      if (!live) { evs.forEach(t => window.removeEventListener(t, quit, { capture: true })); return; }
      let want;
      if (!ref) want = sc.scrollHeight - sc.clientHeight;
      else {
        const r = ref.el.getBoundingClientRect(), elTop = r.top - sc.getBoundingClientRect().top + sc.scrollTop;
        want = elTop + (ref.frac != null ? ref.frac * r.height : ref.dy) - a.offset;
      }
      want = Math.max(0, Math.min(want, sc.scrollHeight - sc.clientHeight));
      if (Math.abs(sc.scrollTop - want) > 1) sc.scrollTop = want;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  // 編集の行を一瞬光らせる(textarea の中の行には色を付けられないので、後ろに重ねた帯を光らせる)
  function flashEditorLine(an) {
    if (!an) return;
    const ta = $('editor');
    let fl = $('syncFlash');
    if (!fl) {
      fl = document.createElement('div');
      fl.id = 'syncFlash';
      fl.setAttribute('aria-hidden', 'true');
      fl.addEventListener('animationend', () => { fl.hidden = true; });
      // スクロールしたら消す(位置を合わせたときのスクロールは、あとから届くので除く)
      ta.addEventListener('scroll', () => { if (Math.abs(ta.scrollTop - (+fl.dataset.st || 0)) > 1) fl.hidden = true; });
      $('edwrap').appendChild(fl);
    }
    const top = Math.max(0, an.top - ta.scrollTop), bottom = Math.min(ta.clientHeight, an.bottom - ta.scrollTop);
    if (bottom <= top) return;
    fl.style.cssText = 'top:' + (ta.offsetTop + top) + 'px;height:' + (bottom - top) + 'px;left:' + ta.offsetLeft + 'px;width:' + ta.clientWidth + 'px';
    fl.className = '';
    void fl.offsetWidth;
    fl.className = 'sync-flash-line';
    fl.dataset.st = String(ta.scrollTop);
    fl.hidden = false;
  }
  /* 「編集」「プレビュー」に切り替える。履歴表示の最中なら、履歴のまま(同じ版で)表示を切り替える。
     どちらも、見ていた場所を切り替えたあとの表示に合わせる */
  function switchBase(m) {
    if (S.mode === 'history') stop();
    const same = S.mode === 'history' ? S.hbase === m : S.mode === m;
    let a = null;
    if (!same && cur()) { try { a = syncCapture(); } catch (e) { a = null; } }
    if (S.mode === 'history') { S.hbase = m; setMode('history'); }
    else setMode(m, true);
    if (a) { try { syncApply(a); } catch (e) { /* 合わせられなくても切り替えは済んでいる */ } }
  }
  document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => switchBase(b.dataset.mode)));
  /* 履歴の表示を出す・閉じる。見ていた場所(カーソルの行か上端の行と、その高さ)を、切り替えたあとも同じ高さに出す。
     中身はほぼ同じなので、「編集」「プレビュー」の切り替えと違って光らせず、カーソルも動かさない */
  function toggleHistory() {
    let a = null;
    if (cur()) { try { a = syncCapture(); } catch (e) { a = null; } }
    if (S.mode === 'history') setMode(S.hbase, true);
    else setMode('history');
    if (a) { a.caretLine = -1; try { syncApply(a, true); } catch (e) { /* 合わせられなくても切り替えは済んでいる */ } }
  }
  $('histBtn').addEventListener('click', toggleHistory);

  let selTok = 0;
  /* 別のメモに移る前に、表示中の PDF に保存していない書き込みがあれば確かめる。移ってよければ true */
  async function pdfLeave() {
    if (!PdfView.loaded()) return true;
    try { return await api.pdfLeave(); } catch (e) { return true; }
  }
  async function select(id) {
    const tok = ++selTok;
    const n = await ensureLoaded(id);
    if (tok !== selTok) return false;          // 読み込み中に別のメモが選ばれた
    if (!n) { toast(T('loadFailed')); return false; }
    if (id !== S.active && (!(await pdfLeave()) || tok !== selTok)) return false;
    show(id);
    return true;
  }
  /* メモを表示する。前のメモの見ていた場所とカーソルを覚え、新しいメモは前に見ていた場所に戻す(初めてなら先頭)。
     opt.pos が false なら戻さない(読み直したときなど、呼ぶ側が戻す) */
  function show(id, opt) {
    if (pe.box) peClose(true);
    if (cur() && cur().id !== id) rememberPos();
    peUndo.length = 0;
    peRedo.length = 0;
    peLastCell = null;
    stop();
    emoClose();
    S.active = id;
    $('editor').value = cur().text;
    applyRO();
    // 履歴の表示のまま別のメモに移ったときは、そのメモの最新の版から見せる(版の番号はメモごとに意味が違う)
    if (S.mode === 'history') S.rev = cur().ops.length;
    renderList();
    updateTitle();
    updateStatus();
    setMode(S.mode);
    if (!opt || opt.pos !== false) restorePos();
    rememberActive();
    touchRecent(cur());
    if (S.frOpen) frRefresh();
    evictOld();
  }

  /* ---------- 履歴ビュー ---------- */
  function buildTimeline() {
    const n = cur(), N = n.ops.length, lo = histLo(n), span = Math.max(1, N - lo);
    const r = $('range');
    r.min = lo;
    r.max = N;
    const g = $('gaps');
    g.innerHTML = '';
    for (let k = Math.max(1, lo); k < N; k++) {
      if (n.ops[k].t - n.ops[k - 1].t > 30 * 60e3) {
        const i = document.createElement('i');
        i.style.left = 'calc(10px + (100% - 20px) * ' + ((k - lo) / span) + ')';
        g.appendChild(i);
      }
    }
    // 古い履歴を削除したメモは、左端に「第1〜b版は削除済み」と出す
    $('tStart').textContent = N ? (baseOf(n) ? T('tlPruned', { b: baseOf(n) }) + T('sep') : '') + fmtFull(n.ops[0].t) : '';
    $('tEnd').textContent = N ? fmtFull(n.ops[N - 1].t) : '';
  }

  /* ---------- プレビューの履歴の変更箇所 ----------
     その版で変えた行を含むかたまり(段落・見出し・リストの項目・表の行など、いちばん内側)に印(.hv-chg)を付ける。
     さらに、追加した文字には色(.hv-ins)を、削除だけの編集では消した位置に細い線(.hv-del)を付ける。
     元の文の追加した文字の前後(削除なら消した位置)に見えない印の文字を入れて整形し、印を除くと印なしの整形と同じになるときだけ使う
     (印のせいで書式やかたまりが変わらないことを確かめる)。属性の中の印は取り除き、数式・図・複数の文字のかたまりにまたがるときは使わない */
  const HV_A = '\uE000', HV_B = '\uE001', HV_D = '\uE002', HV_RE = /[\uE000-\uE002]/g;
  function hvHtml(text, op, slides) {
    const opts = { lines: true, fm: true, slides: slides };
    const html = md(text, opts);
    if (!op || (!op.i && !op.d)) return html;
    const p = op.p, il = op.i.length;
    if (p > text.length || (il && text.slice(p, p + il) !== op.i) || /[\uE000-\uE002]/.test(text)) return html;
    const marked = il ? text.slice(0, p) + HV_A + op.i + HV_B + text.slice(p + il) : text.slice(0, p) + HV_D + text.slice(p);
    let m;
    try { m = md(marked, opts); } catch (e) { return html; }
    if (m.replace(HV_RE, '') !== html) return html;
    return m.replace(/<[^>]*>/g, t => t.replace(HV_RE, ''));
  }
  // hvHtml が入れた印の文字を、追加した文字の色・削除した位置の線にする。作った要素(無ければ null)を返す
  function hvMarks(root, op) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), hits = [];
    for (let t = w.nextNode(); t; t = w.nextNode()) if (/[\uE000-\uE002]/.test(t.data)) hits.push(t);
    if (!hits.length) return null;
    const strip = () => { hits.forEach(t => { t.data = t.data.replace(HV_RE, ''); }); return null; };
    const t = hits[0], s = t.data;
    if (hits.length > 1 || t.parentElement.closest('.math, .diagram')) return strip();
    const d = s.indexOf(HV_D), a = s.indexOf(HV_A), b = s.indexOf(HV_B);
    let el;
    if (d >= 0) {
      el = document.createElement('span');
      el.className = 'hv-del';
      const gone = op.d.replace(/\s+/g, ' ');
      el.title = T('hvDeleted', { text: gone.length > 80 ? gone.slice(0, 80) + '…' : gone });
      t.data = s.slice(0, d);
      t.after(el, document.createTextNode(s.slice(d + 1)));
    } else {
      if (a < 0 || b < a) return strip();
      el = document.createElement('ins');
      el.className = 'hv-ins';
      el.textContent = s.slice(a + 1, b);
      t.data = s.slice(0, a);
      t.after(el, document.createTextNode(s.slice(b + 1)));
    }
    return el;
  }
  /* 変更箇所を見える所に出し、出し続ける。
     プレビューのかたまりは、画面の外では描くのを省いていて(content-visibility: auto)、高さは見積もり(1.6em か、前に描いたときの高さ)。
     そのまま動かすと、見積もりの位置に動いたあとで本当の高さで描かれ、変更箇所がずれて画面の外に出ることがある
     (長いリストは全体で1つのかたまりなので、ずれが大きい)。そこで、変更箇所を含むいちばん外側のかたまりは省かずに描き(.hv-open)、
     さらに、図・数式・画像を描き終えるまで(最大で数秒)、毎回の描画のたびに見えているかを確かめ、外にあれば動かし直す。
     この表示の中でホイール・クリック(スクロールバーも)・キー・タッチを使ったら、そこでやめる。
     次の版を表示したときと、履歴を出したときの位置合わせ(syncApply)のときもやめる(hvTok を進める) */
  let hvTok = 0;
  function hvKeep(body, target) {
    const tok = ++hvTok, t0 = performance.now();
    let settled = false;
    Promise.resolve(lastHydrate).catch(() => {}).then(() => { settled = performance.now(); });
    const quit = () => { if (tok === hvTok) hvTok++; };
    const evs = ['wheel', 'mousedown', 'keydown', 'touchstart'];
    evs.forEach(t => body.addEventListener(t, quit, { capture: true, passive: true }));
    const shown = () => {
      const r = target.getBoundingClientRect(), b = body.getBoundingClientRect();
      return r.height > b.height ? r.top >= b.top && r.top < b.bottom : r.top >= b.top && r.bottom <= b.bottom;
    };
    const step = () => {
      const now = performance.now();
      const live = tok === hvTok && target.isConnected && S.mode === 'history' && now - t0 < 10000 && (now - t0 < 1500 || !settled || now - settled < 500);
      if (!live) { evs.forEach(t => body.removeEventListener(t, quit, { capture: true })); return; }
      if (!shown()) target.scrollIntoView({ block: 'nearest' });
      requestAnimationFrame(step);
    };
    target.scrollIntoView({ block: 'nearest' });
    requestAnimationFrame(step);
  }
  /* 作り直したプレビューの履歴の、画面の外のかたまりの仮の高さを、作り直す前の高さにする。
     画面の外のかたまりは描くのを省き(content-visibility: auto)、高さは前に描いたときの高さか、描いたことが無ければ 1.6em になる。
     作り直したかたまりは描いたことが無いので、描くより先に省くと決まった描画では 1.6em になり、本文が一瞬ずっと短くなって
     スクロールの位置とスクロールバーが跳ねる(再生中に、ときどきちらつく)。
     ある版と次の版の違いは変えた所だけなので、変えたかたまり(changed。いちばん外側)より前は前から、後ろは後ろから数えて同じ順番の、
     前の版のかたまりの高さを仮の高さにする(contain-intrinsic-size: auto <高さ>。一度描けば、本当の高さを覚えて使う)。
     変えたかたまりが分からないときは、かたまりの数が同じときだけ同じ順番で合わせる */
  // かたまりの中身の高さ(枠の高さから、上下の余白と線を引く。contain-intrinsic-size は中身の大きさなので、
  // 枠の高さのまま付けると、作り直すたびに余白と線の分ずつ高くなっていく)
  function hvInner(x) {
    const cs = getComputedStyle(x), px = v => parseFloat(v) || 0;
    return x.getBoundingClientRect().height - px(cs.paddingTop) - px(cs.paddingBottom) - px(cs.borderTopWidth) - px(cs.borderBottomWidth);
  }
  /* 画面の外のかたまりの高さを、本当の高さにしておく。
     画面の外のかたまりは描くのを省き(content-visibility: auto)、高さは見積もり(1行分)なので、そのままだと初めてスクロールしたときに
     かたまりを描くたびに全体の高さが変わり、スクロールバーのつまみをドラッグしているとマウスの位置からずれていく
     (作り直すたびに見積もりに戻るので、検索などで作り直したあとにも起きる)。
     作り直したあと、手の空いた時間に少しずつ、かたまりを一時的に描いて中身の高さを測り、仮の高さ(contain-intrinsic-size)にする。
     測ったあとはまた省くので、画面の外を描き続けることはない。作り直したとき・幅が変わったときは測り直す(前の測り方はやめる) */
  const cvTok = new WeakMap(), cvSel = new WeakMap();
  const CV_SKIP = '.slide, .pe-tail, .pe-edit, .hv-open';
  // 測っている途中なら、やめる(再生中に版ごとに作り直すときなど)
  function cvStop(root) { const t = (cvTok.get(root) || 0) + 1; cvTok.set(root, t); return t; }
  // 図と数式を描き終えてから(drawn。高さが変わるので)測る
  const cvWatched = new WeakSet(), cvTimers = new WeakMap();
  function cvAfter(root, sel, drawn) {
    const tok = cvStop(root);
    cvSel.set(root, sel);
    // 画像を読み込むと、そのかたまりの高さが変わるので、少し待って測り直す(load は泡立たないので、捕まえる側で受ける)
    if (!cvWatched.has(root)) {
      cvWatched.add(root);
      root.addEventListener('load', e => {
        if (e.target.tagName !== 'IMG' || !cvSel.has(root)) return;
        clearTimeout(cvTimers.get(root));
        cvTimers.set(root, setTimeout(() => cvAfter(root, cvSel.get(root), null), 300));
      }, true);
    }
    Promise.resolve(drawn).catch(() => {}).then(() => { if (cvTok.get(root) === tok) cvSettle(root, sel); });
  }
  function cvSettle(root, sel) {
    const tok = cvStop(root);
    const list = [...root.querySelectorAll(sel)].filter(x => !x.matches(CV_SKIP));
    let i = 0;
    const idle = window.requestIdleCallback ? f => requestIdleCallback(f, { timeout: 300 }) : f => setTimeout(f, 30);
    const step = () => {
      if (cvTok.get(root) !== tok) return;
      const end = performance.now() + 8;
      while (i < list.length && performance.now() < end) {
        const batch = list.slice(i, i + 40).filter(x => x.isConnected);
        i += 40;
        batch.forEach(x => x.classList.add('cv-measure'));
        const hs = batch.map(hvInner);   // ここで、この分だけ配置を計算する
        // auto は付けない(auto だと、ブラウザが前に描いたときの高さを覚えていればそちらを使い、幅が変わったあとも古い高さのままになる)。
        // あとで高さが変わるとき(画像の読み込み・幅の変更・作り直し)は、測り直す
        batch.forEach((x, k) => {
          x.classList.remove('cv-measure');
          if (hs[k] > 0) x.style.containIntrinsicSize = Math.round(hs[k] * 100) / 100 + 'px';
        });
      }
      if (i < list.length) idle(step);
    };
    idle(step);
  }
  function hvSizes(md, oldH, changed) {
    const kids = [...md.children], N = kids.length, M = oldH.length;
    const idx = changed.map(x => kids.indexOf(x)).filter(i => i >= 0);
    let lo, hi;
    if (idx.length) { lo = Math.min(...idx); hi = Math.max(...idx); } else if (N === M) { lo = N; hi = N; } else return;
    kids.forEach((x, i) => {
      if (i >= lo && i <= hi) return;
      const h = i < lo ? oldH[i] : oldH[M - (N - i)];
      if (h > 0) x.style.containIntrinsicSize = 'auto ' + Math.round(h * 100) / 100 + 'px';
    });
  }
  // 変えた行を含むかたまり(いちばん内側)に印を付けて、元の文の順に返す
  function hvBlocks(root, text, op) {
    const lineOf = pos => { let n = 0; for (let i = text.indexOf('\n'); i >= 0 && i < pos; i = text.indexOf('\n', i + 1)) n++; return n; };
    const p = Math.min(op.p, text.length), a = lineOf(p), b = op.i ? lineOf(p + op.i.length - 1) : a;
    const all = [...root.querySelectorAll('[data-line]')].filter(x => {
      const s = +x.dataset.line, e = x.dataset.end != null ? +x.dataset.end : s + 1;
      return s <= b && e > a;
    });
    const inner = all.filter(x => !all.some(y => y !== x && x.contains(y)));
    inner.forEach(x => x.classList.add('hv-chg'));
    return inner;
  }
  function renderHist() {
    const n = cur(), N = n.ops.length, lo = histLo(n), k = Math.max(lo, Math.min(N, S.rev)), base = baseOf(n);
    S.rev = k;
    const past = k !== N;
    const text = textAt(n, k);
    // 古い履歴を削除したメモの最初の編集は、残した版の本文を入れただけなので、変更箇所としては示さない
    const baseOp = base > 0 && k === 1;
    const op = k > 0 && !baseOp ? n.ops[k - 1] : null;
    const opT = k > 0 ? n.ops[k - 1].t : null;
    S.histText = text;   // ステータスバーの「全体」に使う
    S.histPos = op ? changeEnd(op) : null;   // ステータスバーの「変更位置」に使う
    updateStatus();
    $('histView').dataset.past = past ? '1' : '0';
    $('tl').dataset.past = past ? '1' : '0';
    $('chip').textContent = past ? T('pastVersion') : T('latestVersion');
    $('revNo').textContent = T('revNo', { k: base + k, n: base + N });
    $('when').textContent = opT != null ? fmtFull(opT) : (N ? T('initialEmpty') : '');
    $('delta').textContent = op ? [op.i ? T('charsAdded', { n: count(op.i) }) : '', op.d ? T('charsRemoved', { n: count(op.d) }) : ''].filter(Boolean).join(T('sep')) : (baseOp ? T('prunedBefore') : '');
    $('delta').disabled = !op;

    const body = $('hvBody');
    if (!text && !(op && op.d)) {
      body.innerHTML = '<p class="empty">' + esc(T('emptyVersion')) + '</p>';
    } else if (S.hbase === 'preview') {
      const slides = slidesOn(text);
      // 作り直す前の、いちばん外側のかたまりの高さ(同じメモのプレビューの履歴を作り直すとき = 版を移す・再生)
      const oldMd = body.dataset.hvNote === n.id ? body.querySelector(':scope > .md') : null;
      const oldH = oldMd ? [...oldMd.children].map(hvInner) : null;
      PdfView.park(body);
      body.innerHTML = '<div class="md">' + hvHtml(text, op, slides) + '</div>';
      body.dataset.hvNote = n.id;
      applyDocOpts(body.firstChild, docOpts(text), 'hv-h-');
      // 変更箇所: 追加した文字・削除した位置の印(数式や図を描く前に、印の文字を取り除く)と、変えたかたまりの印。見えていなければ見える所まで動かす
      const mark = op ? hvMarks(body, op) : null;
      const chg = op ? hvBlocks(body, text, op) : [];
      const target = mark || chg[0];
      const topOf = el => { let t = el; while (t.parentElement && t.parentElement !== body.firstChild) t = t.parentElement; return t.parentElement === body.firstChild ? t : null; };
      // 変更箇所を含むいちばん外側のかたまりは、描くのを省かない(位置が見積もりにならないように)
      if (target && topOf(target)) topOf(target).classList.add('hv-open');
      if (oldH) hvSizes(body.firstChild, oldH, chg.map(topOf).filter(Boolean));
      codeBlocks(body);
      lastHydrate = hydrate(body, cur().id);
      PdfView.place(body, cur().id);
      if (target) hvKeep(body, target);
      else hvTok++;
      if (slides) {
        markSlides(body, lastHydrate);
        // この版で変えたスライドに枠を付ける(区切り線そのものを変えたときは、その次のスライド)。再生中は、そのスライドが見えるようにする
        if (op) {
          const line = text.slice(0, Math.min(op.p, text.length)).split('\n').length - 1;
          const s = [...body.querySelectorAll('.slide[data-from]')].find(x => line >= +x.dataset.from - 1 && line < +x.dataset.to);
          if (s) { s.classList.add('slide-chg'); if (S.playing) s.scrollIntoView({ block: 'nearest' }); }
        }
      }
      highlight(body, S.qText);
      if (S.playing) cvStop(body); else cvAfter(body, ':scope > .md > *', lastHydrate);
    } else {
      const ranges = S.qText ? searchRanges(text, S.qText) : [];
      const lines = diffLines(text, op, ranges);
      // 50行ほどのかたまり(.hck)に分け、画面の外のかたまりは描画を省く(core.js の chunkLines)
      const chunks = render => chunkLines(lines, 50).map(([a, b]) => '<div class="hck" style="--n:' + (b - a) + '">' + render(a, b) + '</div>').join('');
      if (S.lines) {
        const digits = Math.max(2, String(lines.length).length);
        body.innerHTML = '<div class="diff lined" style="--ln-w: calc(' + digits + 'ch + 36px)">' + chunks((a, b) =>
          lines.slice(a, b).map((h, k) => { const i = a + k; return '<div class="dl' + (/<(ins|del)\b/.test(h) ? ' chg' : '') + '"' + lineAttr(0, i, i + 1) + '><span class="n">' + (i + 1) + '</span><span class="t">' + (h || '&#8203;') + '</span></div>'; }).join('')) + '</div>';
      } else {
        // 行ごとに span で囲んで行の範囲を付ける(編集とプレビューを切り替えたときの位置合わせに使う)。
        // かたまりの中は改行でつなぎ、かたまりの境目は、かたまり(ブロック)の切れ目が改行になる
        body.innerHTML = '<div class="diff">' + chunks((a, b) => lines.slice(a, b).map((h, k) => '<span' + lineAttr(0, a + k, a + k + 1) + '>' + h + '</span>').join('\n')) + '</div>';
      }
      if (S.playing) cvStop(body); else cvAfter(body, '.hck', null);
      const target = body.querySelector('ins, del') || body.querySelector('mark');
      if (target) target.scrollIntoView({ block: 'nearest' });
    }
    const r = $('range');
    r.value = k;
    r.style.setProperty('--p', (N > lo ? ((k - lo) / (N - lo)) * 100 : 0) + '%');
    $('restore').disabled = !past || isRO(n);
    $('pruneBtn').disabled = k < 2 || S.playing || isRO(n);
    $('bFirst').disabled = $('bPrev').disabled = k <= lo;
    $('bLast').disabled = $('bNext').disabled = k === N;
    $('playIcon').innerHTML = S.playing ? '<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/>' : '<path d="M7 4.5v15l12-7.5z"/>';
    $('bPlay').title = S.playing ? T('pause') : T('play');
    $('bPlay').setAttribute('aria-label', S.playing ? T('pause') : T('play'));
    $('bPlay').disabled = N === 0;
    // 検索のバーを開いていれば、この版の中の一致に色を付け直し、「前の変化」「次の変化」を押せるかを合わせる
    if (S.frOpen && S.mode === 'history') { pvRefresh(frRegex()); hbButtons(); }
    fitTail();   // 文字の表示とプレビューの表示で、残す1行の高さが違う
  }

  let timer = null;
  function stop() { if (timer) { clearInterval(timer); timer = null; } if (S.playing) { S.playing = false; if (S.mode === 'history') renderHist(); } }
  function play() {
    const N = cur().ops.length;
    if (!N) return;
    if (S.rev >= N) S.rev = histLo(cur());
    S.playing = true;
    let pos = S.rev;   // ゆっくりの再生では1コマ未満ずつ進むので、小数で数えておく
    timer = setInterval(() => {
      pos = Math.min(N, pos + S.speed);
      const k = Math.floor(pos);
      if (k >= N) { clearInterval(timer); timer = null; S.playing = false; }
      else if (k === S.rev) return;
      S.rev = k;
      renderHist();
    }, 70);
    renderHist();
  }
  const go = k => { stop(); S.rev = k; renderHist(); };
  /* 「追加 1文字」などを押したとき: 変更箇所へ表示を動かし、一瞬強調する。
     プレビューの履歴では、追加した文字・削除した位置の印か、変えたかたまりの印を示す。
     印が無いとき(空の行だけを変えたなど)は、「テキスト」の履歴に切り替えて示す */
  $('delta').addEventListener('click', () => {
    if (S.mode !== 'history' || !(S.rev > 0)) return;
    stop();
    if (S.hbase === 'preview') {
      const marks = [...$('hvBody').querySelectorAll('.hv-ins, .hv-del')];
      const shown = marks.length ? marks : [...$('hvBody').querySelectorAll('.hv-chg')];
      if (shown.length) {
        shown[0].scrollIntoView({ block: 'center' });
        for (const el of shown) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
        return;
      }
    }
    if (S.hbase !== 'edit') { S.hbase = 'edit'; setMode('history'); }
    const els = [...$('hvBody').querySelectorAll('ins, del')];
    if (!els.length) return;
    els[0].scrollIntoView({ block: 'center' });
    for (const el of els) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
  });
  $('bFirst').addEventListener('click', () => go(histLo(cur())));
  $('bPrev').addEventListener('click', () => go(S.rev - 1));
  $('bNext').addEventListener('click', () => go(S.rev + 1));
  $('bLast').addEventListener('click', () => go(cur().ops.length));
  $('bPlay').addEventListener('click', () => (S.playing ? stop() : play()));
  /* 古い履歴の削除: 見ている版より古い版を、ファイルから消す(確認・アーカイブへの書き出し・添付の整理は main.js)。
     版の番号と版数は変わらない。書き込み待ちの編集を先に書き出し、ファイルと手元の履歴が同じ長さのときだけ行う */
  async function pruneHistory() {
    const n = cur();
    if (!n) return;
    if (isRO(n)) { roBlocked(); return; }
    if (S.mode !== 'history') { toast(T('pruneHowTo')); return; }
    stop();
    const k = S.rev;
    if (k < 2) { toast(T('pruneNothing')); return; }
    await flush();
    if (pendingOps.has(n.id) || saveError) { toast(T('pruneFailed')); return; }
    if (textDirty.has(n.id)) { textDirty.delete(n.id); try { await api.saveText(n.id, n.text); } catch (e) { /* .md は控え */ } }
    let r = null;
    try { r = await api.pruneHistory(n.id, k, n.ops.length, shownTitle(titleOf(n.text))); } catch (e) { r = { status: 'failed' }; }
    const st = r && r.status;
    if (st === 'cancelled') return;
    if (st === 'archiveFailed') { toast(T('pruneArcFailed')); return; }
    if (st !== 'pruned') { toast(T('pruneFailed')); return; }
    await adoptNote(n.id);
    if (cur() === n) { S.rev = 1; if (S.mode === 'history') { buildTimeline(); renderHist(); } }
    renderList();
    if (S.q && S.scope === 'history') runSearch();
    let msg = T('pruneDone', { from: r.from, to: r.to });
    if (r.trashed) msg += T('sep') + T(r.where === 'folder' ? 'pruneTrashedFolder' : 'pruneTrashed', { n: r.trashed });
    if (r.archive) msg += T('sep') + T('pruneArchived', { path: r.archive });
    toast(msg);
  }
  $('pruneBtn').addEventListener('click', pruneHistory);
  $('range').addEventListener('input', e => go(+e.target.value));
  $('speed').addEventListener('change', e => { S.speed = +e.target.value; });
  $('restore').addEventListener('click', () => {
    const n = cur(), k = S.rev;
    if (isRO(n)) { roBlocked(); return; }
    const text = textAt(n, k);
    if (text !== n.text) { n.ops.push(makeOp(n.text, text, Date.now())); n.text = text; syncMeta(n); queueOp(n, n.ops[n.ops.length - 1]); }
    $('editor').value = n.text;
    renderList();
    updateTitle();
    setMode('edit', true);
    toast(T('restored', { k: baseOf(n) + k }));
  });
  document.addEventListener('keydown', e => {
    if (S.mode !== 'history' || !$('modal').hidden) return;
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON') return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(S.rev - 1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); go(S.rev + 1); }
    else if (e.key === ' ') { e.preventDefault(); S.playing ? stop() : play(); }
  });

  /* ---------- 検索 ---------- */
  function highlight(root, q) {
    if (!q) return;
    const re = new RegExp(escRe(q), 'gi');
    // 数式・図と、フロントマターのキーの名前(検索では当てない。core.js の searchRanges)には色を付けない
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.parentElement && n.parentElement.closest('.math, .diagram, .fm-k') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    const nodes = [];
    while (w.nextNode()) nodes.push(w.currentNode);
    for (const nd of nodes) {
      const t = nd.nodeValue;
      const rs = matchRanges(t, q);
      if (!rs.length) continue;
      const frag = document.createDocumentFragment();
      let last = 0;
      for (const r of rs) {
        if (r.s > last) frag.append(t.slice(last, r.s));
        const mk = document.createElement('mark');
        mk.textContent = t.slice(r.s, r.e);
        frag.append(mk);
        last = r.e;
      }
      if (last < t.length) frag.append(t.slice(last));
      nd.replaceWith(frag);
    }
  }

  /* textareaの指定位置が見えるようにスクロールする(折り返しを含めた高さを別要素で測る) */
  function scrollTextareaTo(ta, idx) {
    const cs = getComputedStyle(ta);
    const m = document.createElement('div');
    m.style.cssText = 'position:absolute;visibility:hidden;left:-9999px;top:0;white-space:pre-wrap;overflow-wrap:break-word;box-sizing:border-box;';
    ['fontFamily', 'fontSize', 'lineHeight', 'letterSpacing', 'paddingLeft', 'paddingRight'].forEach(p => { m.style[p] = cs[p]; });
    m.style.width = ta.clientWidth + 'px';
    m.textContent = ta.value.slice(0, idx);
    const mk = document.createElement('span');
    mk.textContent = '\u200B';
    m.appendChild(mk);
    document.body.appendChild(m);
    const y = mk.offsetTop;
    document.body.removeChild(m);
    ta.scrollTop = Math.max(0, y - ta.clientHeight / 3);
  }

  /* 見えているプレビューを、同じメモのまま作り直す前に、上端の行を覚える(作り直したあと pvTopApply で同じ高さに戻す)。
     スクロールの位置の数字だけを戻すと、作り直した直後は見えていないかたまりが仮の高さ(content-visibility)で上が縮むので、
     ずっと先の文が出てしまう(タグ検索のままほかのアプリから戻ると、大きく飛んでいた) */
  function pvTopCapture() {
    const pv = $('preview');
    if (pv.hidden || !pv.clientHeight || !cur() || pvShownId !== cur().id) return null;
    const top = pv.scrollTop, h = pv.clientHeight;
    const a = { line: yToLine(domAnchors(pv), top), offset: 0, edge: null, caretLine: -1, target: false };
    if (pv.scrollHeight <= h + 2 || top <= 1) a.edge = 'top';
    else if (top + h >= pv.scrollHeight - 2) a.edge = 'bottom';
    return a;
  }
  function pvTopApply(a) {
    if (!a || S.mode !== 'preview' || pe.box) return;
    // いちばん下に合わせるときは、作り直しで足した高さ(pvHold)を外す(足したままだと、下に空きが出る)
    if (a.edge === 'bottom') $('preview').querySelectorAll(':scope > .pv-hold').forEach(x => x.remove());
    syncApply(a, true);
  }
  function refreshViewNow() {
    if (S.mode === 'preview') { const a = pvTopCapture(); setMode('preview'); pvTopApply(a); }
    else if (S.mode === 'history') renderHist();
  }

  async function openAt(id, opt) {
    const tok = ++selTok;
    const loaded = await ensureLoaded(id);
    if (tok !== selTok) return;
    if (!loaded) { toast(T('loadFailed')); return; }
    if (id !== S.active && (!(await pdfLeave()) || tok !== selTok)) return;
    // プレビュー(と、プレビューから入った履歴の表示)で開いたときは、プレビューのまま見せる(一覧から開いたときと同じ)
    const inPv = S.mode === 'preview' || (S.mode === 'history' && S.hbase === 'preview');
    if (pe.box) peClose(true);
    if (cur() && cur().id !== id) rememberPos();
    peUndo.length = 0;
    peRedo.length = 0;
    peLastCell = null;
    stop();
    emoClose();
    S.active = id;
    $('editor').value = loaded.text;
    applyRO();
    renderList();
    updateTitle();
    updateStatus();
    rememberActive();
    touchRecent(cur());   // 検索結果から開いたメモも「最近見たメモ」に入れる(setMode が送る「戻る」の可否より先に)
    if (S.frOpen) frRefresh();
    evictOld();
    if (opt.rev != null) {
      S.hbase = 'edit';   // 検索で見つかった箇所は、変更箇所を示す文字の表示で見せる
      setMode('history');
      S.rev = opt.rev;
      renderHist();
      // 同じ検索語で検索のバーを開き、タイムスライダーに、その語がある版の範囲を示す
      if (S.qText) { $('frFind').value = S.qText; S.frOpen = true; frShow(); frRefresh(); }
    } else if (opt.tag) {
      // タグで見つけたメモは、一覧から開いたときと同じく、今の表示のまま前に見ていた場所とカーソルから(初めてなら先頭)。
      // タグはメモの先頭にあるので、選んで見せない
      setMode(inPv ? 'preview' : 'edit');
      restorePos();
    } else if (inPv) {
      setMode('preview');
      // 見つかった箇所: 「テキスト」表示に切り替えたときのためにカーソルを置き、プレビューではその箇所へスクロールする
      $('editor').setSelectionRange(opt.s, opt.e);
      pvShowFound(opt.s, opt.find);
    } else {
      setMode('edit');
      const ed = $('editor');
      ed.focus({ preventScroll: true });
      ed.setSelectionRange(opt.s, opt.e);
      scrollTextareaTo(ed, opt.s);
      // 「最新の版」の検索結果は1つのメモに1件なので、同じ検索語で検索のバーを開き、Enter / F3 で次の箇所へ移れるようにする
      if (opt.find && S.qText) { $('frFind').value = S.qText; S.frOpen = true; frShow(); frRefresh(); }
    }
  }

  const HINTS = { latest: T('hintLatest'), history: T('hintHistory') };
  /* 検索の範囲の説明は、いつも出しておかずにツールチップにする(検索欄は今の範囲の説明、範囲のボタンはそれぞれの説明) */
  function updateHint() {
    $('q').title = HINTS[S.scope];
    document.querySelectorAll('#scopeSeg button').forEach(b => { b.title = HINTS[b.dataset.scope]; b.setAttribute('aria-pressed', String(b.dataset.scope === S.scope)); });
  }

  /* 検索は100件(履歴まで探すときは20件)ずつに分けて進め、途中で検索語が変わったら打ち切る。
     開いていないメモは、必要な分だけ保存先から読み、覚えずに捨てる。 */
  let sTok = 0;
  const yieldUi = () => new Promise(r => setTimeout(r, 0));
  async function chunkLatest(part) {
    const need = part.filter(n => !n.loaded).map(n => n.id);
    const m = need.length ? ((await api.readTexts(need)) || {}) : {};
    return part.map(n => ({ id: n.id, text: n.loaded ? n.text : (m[n.id] || '') }));
  }
  async function chunkHistory(part) {
    const need = part.filter(n => !n.loaded).map(n => n.id);
    const got = need.length ? ((await api.loadNotes(need)) || []) : [];
    const byId = new Map(got.map(r => [r.id, { id: r.id, ops: r.ops.map(o => ({ p: o[0], d: o[1], i: o[2], t: o[3] })) }]));
    return part.map(n => (n.loaded ? n : (byId.get(n.id) || { id: n.id, ops: [] })));
  }
  function paintResults(q, hist, res, total, progress, byNote) {
    const shown = res.slice(0, 60);
    // 最新の版は1つのメモに1件なので、メモの数と箇所の数を出す
    const matches = byNote ? T('tagMatches', { n: total }) : hist ? T('matches', { n: total, hist: true }) : T('noteMatches', { notes: res.length, n: total });
    $('rhead').textContent = progress ? T('searching', { q: q, progress: progress }) + (total ? T('sep') + matches : '')
      : total === 0 ? T('notFound', { q: q })
      : T('found', { q: q, matches: matches }) + ((hist ? total : res.length) > shown.length ? T('sep') + T('showingFirst', { n: shown.length }) : '');
    const ul = $('resList');
    ul.innerHTML = '';
    for (const r of shown) {
      const n = S.notes.find(x => x.id === r.id);
      if (!n) continue;
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'hit';
      b.dataset.id = r.id;
      let meta = '';
      if (hist) {
        const range = r.a === r.b ? T('rangeOne', { a: baseOf(n) + r.a }) : T('rangeMany', { a: baseOf(n) + r.a, b: baseOf(n) + r.b });
        const when = fmtMin(r.addedAt) + (LANG === 'en' ? ' – ' : ' 〜 ') + (r.removedAt ? fmtMin(r.removedAt) : T('now'));
        const bd = r.b === nOps(n) ? '<span class="bd">' + esc(T('inLatest')) + '</span>' : '<span class="bd gone">' + esc(T('gone')) + '</span>';
        meta = '<span class="hm"><span>' + range + '</span><span>' + when + '</span>' + bd + '</span>';
      } else if (r.n) {
        meta = '<span class="hm"><span>' + esc(T('hitCount', { n: r.n })) + '</span></span>';
      }
      b.innerHTML = '<span class="ht">' + esc(shownTitle(n.title)) + '</span><span class="hs">' + r.snippet + '</span>' + meta;
      b.addEventListener('click', () => { shAdd('q', S.q); openAt(r.id, hist ? { rev: r.a } : r.tag ? { tag: r.tag } : { s: r.s, e: r.e, find: true }); closeSide(); });
      li.appendChild(b);
      ul.appendChild(li);
    }
  }

  /* プレビューと履歴の「Markdown表示」で、フロントマターのタグの札を押したとき: 検索欄を tag:名前 にして探す。
     Ctrl+クリック(Mac は ⌘+クリック)では、今の検索語に足す(同じタグがもうあれば、そのまま)。
     札はボタンなので、プレビューで押しても編集欄は開かない(PE_SKIP) */
  function searchTag(name, add) {
    // 後ろに空白を付ける: 打っている途中の名前(先頭の一致で探す)ではなく、名前が同じタグで探す(core.js の parseQuery)
    const tok = tagToken(name);
    const q = $('q').value.trim();
    $('q').value = (!add || !q ? tok : parseQuery(q).tags.includes(tagKey(name)) ? q : q + ' ' + tok) + ' ';
    showSide();
    setSideTab('notes', true);
    clearTimeout(qTimer);
    runSearch();
  }
  function onTagClick(e) {
    const b = e.target.closest && e.target.closest('.fm .tag-link');
    if (!b) return;
    e.preventDefault();
    e.stopPropagation();
    searchTag(b.dataset.tag, IS_MAC ? e.metaKey : e.ctrlKey);
  }
  $('preview').addEventListener('click', onTagClick, true);
  $('hvBody').addEventListener('click', onTagClick, true);

  /* タグだけの検索(tag:名前): 一覧の索引のタグから探す(メモのファイルは読まない)。1つのメモに1件。
     当たったタグ(打っている途中の名前なら、その文字で始まるタグ)に色を付ける */
  function paintTagResults(q, pq, notes) {
    const hit = t => pq.tags.some(w => tagHit(t, w)) || (!!pq.pre && tagKey(t).startsWith(pq.pre));
    const res = notes.map(n => ({
      id: n.id, tag: true,
      snippet: (n.tags || []).map(t => '<span class="tag">' + (hit(t) ? '<mark>' + esc(t) + '</mark>' : esc(t)) + '</span>').join(' ')
    }));
    paintResults(q, false, res, res.length, '', true);
  }
  /* opts.view === false: 検索結果の一覧だけを新しくして、開いているメモの表示は作り直さない(保存先を読み直したとき。
     書き換えられた開いているメモは、読み直すときに表示し直していて、検索語は変わっていない) */
  async function runSearch(opts) {
    // 欄の文字をそのまま parseQuery に渡す: 最後の tag:名前 の後ろに空白が無ければ、打っている途中として先頭の一致で探す
    const raw = $('q').value, q = raw.trim();
    const had = S.q, hadRaw = S.qRaw;
    const pq = parseQuery(raw, true);
    S.q = q;
    S.qRaw = raw;
    S.qText = pq.text;
    const tok = ++sTok;
    $('qClear').hidden = !$('q').value;
    $('results').hidden = !q;
    $('noteList').hidden = !!q;
    tagPickUpdate();
    /* 検索中にメモを書き換えると、2秒後に同じ検索語で検索し直す(commit)。そのときプレビューの編集欄が開いていれば、
       表示を作り直さない(作り直すと編集欄が閉じる)。強調は、編集欄を閉じて作り直すときに付く */
    const keepPe = raw === hadRaw && !!pe.box && S.mode === 'preview';
    const keepView = !!opts && opts.view === false && raw === hadRaw;
    const refreshView = () => { if (!keepPe && !keepView) refreshViewNow(); };
    if (!q) { if (had) refreshView(); return; }

    // tag:名前 があれば、そのタグをすべて持つメモだけを探す(tag: だけならタグを持つメモ、打っている途中ならその文字で始まるタグ)
    const tagged = hasTagQuery(pq);
    const notes = tagged ? listSorted().filter(n => tagFilter(n.tags, pq)) : listSorted();
    if (tagged && !pq.text) { paintTagResults(q, pq, notes); refreshView(); return; }
    const hist = S.scope === 'history';
    const CH = hist ? 20 : 100;
    const res = [];
    let total = 0;
    for (let i = 0; i < notes.length; i += CH) {
      const part = notes.slice(i, i + CH);
      let objs;
      try { objs = hist ? await chunkHistory(part) : await chunkLatest(part); } catch (e) { objs = []; }
      if (tok !== sTok) return;                 // 検索語などが変わった
      const r = hist ? searchHistory(objs, pq.text, 10) : searchLatest(objs, pq.text);
      res.push(...r.res); total += r.total;
      if (i + CH < notes.length) {
        paintResults(q, hist, res, total, T('searchProgress', { i: Math.min(i + CH, notes.length), n: notes.length }));
        await yieldUi();
        if (tok !== sTok) return;
      }
    }
    paintResults(q, hist, res, total, '');
    refreshView();
  }

  let qTimer = null;
  function scheduleSearch(ms) { clearTimeout(qTimer); qTimer = setTimeout(runSearch, ms); }
  let qComposing = false;
  $('q').addEventListener('input', () => { if (!qComposing) { tagPickUpdate(); scheduleSearch(150); } });
  $('q').addEventListener('compositionstart', () => { qComposing = true; });
  $('q').addEventListener('compositionend', () => { qComposing = false; tagPickUpdate(); scheduleSearch(0); });
  $('q').addEventListener('keydown', e => { if (e.key === 'Escape' && $('q').value) { $('q').value = ''; runSearch(); } });

  /* タグの候補: 検索欄の最後で tag: を打っている間、その文字で始まるタグを、欄の下に出す(core.js の tagTypingAt・tagSuggest)。
     タグは一覧の索引にあるので、メモのファイルは読まない。↑↓ で選び、Enter か Tab で tag:名前 と空白を入れて
     (名前が同じタグで)探す。Esc で閉じる。クリックでも入る。もう絞っているタグは出さない */
  const tp = { box: null, items: [], at: 0, key: '' };
  function tagPickClose() {
    if (tp.box) { tp.box.remove(); tp.box = null; }
    tp.items = []; tp.key = '';
    $('q').removeAttribute('aria-activedescendant');
  }
  function tagPickUpdate() {
    const q = $('q'), v = q.value;
    const at = document.activeElement === q && !qComposing && q.selectionStart === v.length && q.selectionEnd === v.length ? tagTypingAt(v) : null;
    const items = at ? tagSuggest(S.notes, at.pre, parseQuery(v.slice(0, at.from)).tags, 10) : [];
    if (!items.length) { tagPickClose(); return; }
    const key = at.from + '\n' + at.pre;
    if (!(tp.box && tp.key === key) || tp.at >= items.length) tp.at = 0;
    tp.items = items; tp.key = key;
    tagPickPaint();
  }
  function tagPickPaint() {
    if (!tp.box) {
      tp.box = document.createElement('ul');
      tp.box.className = 'emopick tagpick';
      tp.box.setAttribute('role', 'listbox');
      tp.box.setAttribute('aria-label', T('tagPick'));
      // 押しても検索欄からフォーカスを外さない
      tp.box.addEventListener('mousedown', e => { e.preventDefault(); const li = e.target.closest('li'); if (li) tagPickChoose(+li.dataset.i); });
      document.body.appendChild(tp.box);
    }
    tp.box.textContent = '';
    tp.items.forEach((it, i) => {
      const li = document.createElement('li');
      li.id = 'tagpick-' + i; li.dataset.i = i;
      li.setAttribute('role', 'option'); li.setAttribute('aria-selected', String(i === tp.at));
      const n = document.createElement('span'); n.className = 'tn'; n.textContent = it.name;
      const c = document.createElement('span'); c.className = 'tc'; c.textContent = T('tagCount', { n: it.n });
      li.append(n, c);
      tp.box.appendChild(li);
    });
    $('q').setAttribute('aria-activedescendant', 'tagpick-' + tp.at);
    const r = $('q').getBoundingClientRect();
    tp.box.style.minWidth = Math.round(r.width) + 'px';
    tp.box.style.left = Math.max(8, Math.min(r.left, window.innerWidth - tp.box.offsetWidth - 8)) + 'px';
    tp.box.style.top = (r.bottom + 2) + 'px';
  }
  function tagPickChoose(i) {
    const it = tp.items[i], at = tagTypingAt($('q').value);
    if (!it || !at) return;
    const q = $('q');
    q.value = q.value.slice(0, at.from) + tagToken(it.name) + ' ';
    q.setSelectionRange(q.value.length, q.value.length);
    tagPickClose();
    clearTimeout(qTimer);
    runSearch();
  }
  // 候補が出ている間の ↑↓・Enter・Tab・Esc は候補の操作にする(Esc で検索欄を空にする処理より先に受け取る)
  $('q').addEventListener('keydown', e => {
    if (!tp.box || e.isComposing || e.keyCode === 229) return;
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && plain) {
      const n = tp.items.length;
      tp.at = (tp.at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
      tagPickPaint();
    } else if ((e.key === 'Enter' || e.key === 'Tab') && plain) tagPickChoose(tp.at);
    else if (e.key === 'Escape') tagPickClose();
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  $('q').addEventListener('keyup', e => { if (/^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key)) tagPickUpdate(); });
  $('q').addEventListener('focus', () => setTimeout(tagPickUpdate, 0));
  $('q').addEventListener('mouseup', () => setTimeout(tagPickUpdate, 0));
  $('q').addEventListener('blur', tagPickClose);
  window.addEventListener('resize', tagPickClose);
  $('qClear').addEventListener('click', () => { $('q').value = ''; runSearch(); $('q').focus(); });
  document.querySelectorAll('#scopeSeg button').forEach(b => b.addEventListener('click', () => { S.scope = b.dataset.scope; updateHint(); runSearch(); }));
  updateHint();
  // Enter を押したら、その言葉を検索の候補に覚える(打つたびに検索するので、打ちかけの言葉は覚えない)
  $('q').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) shAdd('q', $('q').value); });

  /* ---------- 検索した言葉の候補(「設定」の「検索した言葉を覚えて、候補に出す」。既定はオン) ----------
     「全メモから検索」(q)と「検索と置換」の検索欄(fr)の下に、前に検索した言葉を出す(core.js の pushSearch・searchSuggest)。
     覚えるのは、q では Enter を押したときと検索結果のメモを開いたとき、fr では「次へ」「前へ」(Enter・F3)と置換で探したとき。
     言葉は main.js が config.json に置く(メモのフォルダには入れない)。
     打っている間はその文字を含む言葉を出す(まだ選ばないので、Enter はいつもどおり)。欄が空のときはクリックで、↓ ではいつでも、最近の言葉を出す。
     ↑↓ で選び、Enter か Tab で欄に入れる(q はそのまま探す)。Esc で閉じる。選んだ候補は Shift+Delete で消せる。
     q で tag: を打っている間は、タグの候補を出す */
  let SH = { on: false, q: [], fr: [] };
  async function shLoad() { try { const h = await api.searchHistGet(); if (h) SH = h; } catch (e) { /* 無くても動く */ } }
  shLoad();
  function shAdd(kind, text) {
    const s = kind === 'q' ? String(text || '').trim() : String(text || '');
    if (!SH.on || !s || SH[kind][0] === s) return;
    SH[kind] = pushSearch(SH[kind], s);   // すぐ候補に使う。main.js にも覚えてもらう
    api.searchHistAdd(kind, s).then(h => { if (h) SH = h; }, () => {});
  }
  const hp = { box: null, kind: '', input: null, items: [], at: -1 };
  const hpInput = kind => $(kind === 'q' ? 'q' : 'frFind');
  function hpClose() {
    if (hp.box) { hp.box.remove(); hp.box = null; }
    if (hp.input) hp.input.removeAttribute('aria-activedescendant');
    hp.items = []; hp.at = -1; hp.input = null; hp.kind = '';
  }
  // all: 欄が空でも出す(クリック・↓)。sel: 最初の候補を選んでおく(↓)。出せたら true
  function hpOpen(kind, all, sel) {
    const input = hpInput(kind), v = input.value;
    const items = SH.on && document.activeElement === input && !(kind === 'q' && tp.box) && (v || all) ? searchSuggest(SH[kind], v, 10) : [];
    if (!items.length) { if (hp.kind === kind) hpClose(); return false; }
    if (hp.kind !== kind) hpClose();
    hp.kind = kind; hp.input = input; hp.items = items; hp.at = sel ? 0 : -1;
    hpPaint();
    return true;
  }
  function hpPaint() {
    if (!hp.box) {
      hp.box = document.createElement('ul');
      hp.box.className = 'emopick tagpick histpick';
      hp.box.setAttribute('role', 'listbox');
      hp.box.setAttribute('aria-label', T('histPick'));
      // 押しても欄からフォーカスを外さない
      hp.box.addEventListener('mousedown', e => { e.preventDefault(); const li = e.target.closest('li'); if (li) hpChoose(+li.dataset.i); });
      document.body.appendChild(hp.box);
    }
    hp.box.textContent = '';
    hp.items.forEach((s, i) => {
      const li = document.createElement('li');
      li.id = 'histpick-' + i; li.dataset.i = i; li.title = T('histPickTip');
      li.setAttribute('role', 'option'); li.setAttribute('aria-selected', String(i === hp.at));
      const n = document.createElement('span'); n.className = 'tn'; n.textContent = s;
      li.appendChild(n);
      hp.box.appendChild(li);
    });
    if (hp.at >= 0) hp.input.setAttribute('aria-activedescendant', 'histpick-' + hp.at);
    else hp.input.removeAttribute('aria-activedescendant');
    const r = hp.input.getBoundingClientRect();
    hp.box.style.minWidth = Math.round(r.width) + 'px';
    hp.box.style.left = Math.max(8, Math.min(r.left, window.innerWidth - hp.box.offsetWidth - 8)) + 'px';
    hp.box.style.top = (r.bottom + 2) + 'px';
  }
  function hpChoose(i) {
    const s = hp.items[i], kind = hp.kind, input = hp.input;
    if (s === undefined) return;
    hpClose();
    input.value = s;
    input.setSelectionRange(s.length, s.length);
    if (kind === 'q') { clearTimeout(qTimer); runSearch(); shAdd('q', s); }
    else frRefresh();
  }
  // 候補が出ている間の ↑↓・Enter・Tab・Esc・Shift+Delete は候補の操作にする(欄の Esc・Enter の処理より先に受け取る)
  function hpKey(kind, e) {
    if (e.isComposing || e.keyCode === 229) return;
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
    if (hp.kind !== kind) {
      if (e.key === 'ArrowDown' && plain && hpOpen(kind, true, true)) { e.preventDefault(); e.stopImmediatePropagation(); }
      return;
    }
    const n = hp.items.length;
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && plain) {
      hp.at = e.key === 'ArrowDown' ? (hp.at + 1) % n : (hp.at <= 0 ? n - 1 : hp.at - 1);
      hpPaint();
    } else if ((e.key === 'Enter' || e.key === 'Tab') && plain && hp.at >= 0) hpChoose(hp.at);
    else if (e.key === 'Delete' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && hp.at >= 0) {
      const s = hp.items[hp.at];
      SH[kind] = SH[kind].filter(x => x !== s);
      api.searchHistDel(kind, s).then(h => { if (h) SH = h; }, () => {});
      hp.items.splice(hp.at, 1);
      if (!hp.items.length) hpClose();
      else { hp.at = Math.min(hp.at, hp.items.length - 1); hpPaint(); }
    } else if (e.key === 'Escape') hpClose();
    else { if (e.key === 'Enter' || e.key === 'Tab') hpClose(); return; }
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  for (const kind of ['q', 'fr']) {
    const input = hpInput(kind);
    input.addEventListener('keydown', e => hpKey(kind, e), true);
    input.addEventListener('input', e => { if (!e.isComposing) hpOpen(kind, false, false); });
    input.addEventListener('compositionstart', () => { if (hp.kind === kind) hpClose(); });
    input.addEventListener('compositionend', () => hpOpen(kind, false, false));
    input.addEventListener('mouseup', () => setTimeout(() => { if (!input.value && hp.kind !== kind) hpOpen(kind, true, false); }, 0));
    input.addEventListener('blur', () => { if (hp.kind === kind) hpClose(); });
  }
  window.addEventListener('resize', hpClose);

  /* ---------- メモの追加・削除 ---------- */
  /* ファイルを作れたときだけメモを作る(同じ名前があれば作り直す) */
  async function makeNote() {
    for (let tries = 0; tries < 3; tries++) {
      const n = newNote();
      let ok = false;
      try { ok = await api.create(n.id, n.c); } catch (e) { ok = false; }
      if (ok) return n;
    }
    return null;
  }
  async function createNote() {
    if (S.dirRO) { roBlocked(); return; }
    if (!(await pdfLeave())) return;
    PdfView.keep(null);   // 確かめたので、ここで閉じる(select でもう一度尋ねないように)
    const n = await makeNote();
    if (!n) { toast(T('createFailed')); return; }
    S.notes.push(n);
    S.mode = 'edit';
    await select(n.id);
    closeSide();
    $('editor').focus();
  }
  $('newBtn').addEventListener('click', createNote);
  $('delBtn').addEventListener('click', () => deleteNote(S.active));
  async function deleteNote(id) {
    const target = S.notes.find(n => n.id === id);
    if (!target) return;
    if (isRO(target)) { toast(T(S.dirRO ? 'dirRoBlocked' : 'roDelete')); return; }
    if (id === S.active && !(await pdfLeave())) return;
    let yes = false;
    try { yes = await api.confirmTrash(T('confirmTrash', { title: shownTitle(target.loaded ? titleOf(target.text) : target.title) })); } catch (e) { yes = false; }
    if (!yes || !S.notes.includes(target)) return;
    if (id !== S.active) {
      // 開いていないメモ: 開いているメモはそのまま
      pendingOps.delete(id);
      textDirty.delete(id);
      await chain;
      let ok = false;
      try { ok = await api.remove(id); } catch (e) { ok = false; }
      if (!ok) { toast(T('deleteFailed')); return; }
      S.notes = S.notes.filter(n => n.id !== id);
      renderList();
      sendRecent();
      if (S.q) runSearch();
      toast(T(ok === 'folder' ? 'deletedToFolder' : 'deleted'));
      return;
    }
    // 次に開くメモを先に読み込んでおく(読めないときは何も消さない)。
    // 次に開くのは、その前に見ていたメモ(最近見たメモの、消すメモの次)。無いか読めなければ、いちばん新しく更新したメモ
    const seen = recent.map(r => S.notes.find(n => n.id === r.id && n.id !== id)).find(Boolean) || null;
    const newest = sorted().find(n => n.id !== id) || null;
    let next = seen && (await ensureLoaded(seen.id)) ? seen : newest;
    if (next && !next.loaded && !(await ensureLoaded(next.id))) { toast(T('deleteAborted')); return; }
    if (S.active !== id) return;
    pendingOps.delete(id);
    textDirty.delete(id);
    await chain; // 書き込み中の分が終わるのを待つ
    let ok = false;
    try { ok = await api.remove(id); } catch (e) { ok = false; }
    if (!ok) { toast(T('deleteFailed')); return; }
    S.notes = S.notes.filter(n => n.id !== id);
    if (!next) { next = (await makeNote()) || newNote(); S.notes.push(next); }
    ++selTok;
    show(next.id);
    if (S.q) runSearch();
    toast(T(ok === 'folder' ? 'deletedToFolder' : 'deleted'));
  }

  /* ---------- 検索と置換(編集画面・プレビューの上に出すバー) ----------
     プレビュー・履歴の表示・読み取り専用のメモでは、何も書き換えられないので、検索だけにする(置換の行を出さない)。
     履歴の表示では、正規表現は使わない(タイムスライダーの帯を、編集した箇所の近くだけを調べ直して数えるため) */
  const FR = { cs: false, word: false, re: false };
  try { Object.assign(FR, JSON.parse(localStorage.getItem('everpad:fr') || '{}')); } catch (e) { /* 無くても動く */ }
  const frBtns = { cs: 'frCase', word: 'frWord', re: 'frRe' };
  const frRegex = () => buildRe($('frFind').value, S.mode === 'history' ? { cs: FR.cs, word: FR.word } : FR);
  const frCanReplace = () => S.mode === 'edit' && !isRO(cur());
  function frShow() {
    const on = S.frOpen, repl = frCanReplace(), hist = S.mode === 'history';
    // 検索のバーは本文の上にあるので、閉じると本文の表示の上端が上がり、見ていた所(見つけた所)が上にずれる。
    // 上がった分だけ戻して、見ていた所を画面の同じ高さに残す。開くときは、今までどおり本文を下に押す
    // (同じように戻すと、メモの最初の方を見ているとき、そこがバーの下に隠れる)
    const sc = hist ? $('hvBody') : S.mode === 'preview' ? $('preview') : $('editor');
    const top0 = sc.getBoundingClientRect().top;
    $('frbar').hidden = !on;
    $('frReplRow').hidden = !repl;
    const dy = sc.getBoundingClientRect().top - top0;
    if (dy < 0 && sc.clientHeight) sc.scrollTop += dy;
    $('frHistNav').hidden = !hist;
    $('frRe').disabled = hist;
    $('frRe').title = T(hist ? 'frReHistTitle' : 'frReTitle');
    for (const [id, k] of [['frbar', 'frAria'], ['frClose', 'frCloseAria']]) {
      $(id).dataset.i18nAria = repl ? k : k + 'Find';
      $(id).setAttribute('aria-label', T($(id).dataset.i18nAria));
    }
    if (!on || S.mode === 'edit') pvClear();
    if (!on || !hist) hbClear();
    queueGutter(); frPaintSoon();
  }
  function frLabel(text, bad) { const c = $('frCount'); c.textContent = text; c.classList.toggle('bad', !!bad); }
  function frRefresh() {
    for (const k in frBtns) $(frBtns[k]).setAttribute('aria-pressed', String(!!FR[k]));
    const re = frRegex();
    if (S.mode === 'history') { hbRefresh(); return pvRefresh(re); }
    if (S.mode === 'preview') return pvRefresh(re);
    if (!re) return frLabel('');
    if (re.error) return frLabel(T('badRegex'), true);
    const ed = $('editor'), all = findAll(ed.value, re);
    if (!all.length) return frLabel(T('noMatch'), true);
    const at = all.findIndex(x => x.s === ed.selectionStart && x.e === ed.selectionEnd);
    frLabel(at >= 0 ? T('matchAt', { at: at + 1, n: all.length }) : T('matchTotal', { n: all.length }));
  }
  /* 文字位置 pos が見える高さまでエディタをスクロールする(折り返しも見えない複製で測る) */
  function scrollToPos(pos) {
    const ta = $('editor'), cs = getComputedStyle(ta);
    const padL = parseFloat(cs.paddingLeft) || 0, padR = parseFloat(cs.paddingRight) || 0, padT = parseFloat(cs.paddingTop) || 0;
    const lh = parseFloat(cs.lineHeight);
    if (!ta.clientWidth || !(lh > 0)) return;
    mirror.style.font = cs.font; mirror.style.lineHeight = cs.lineHeight; mirror.style.letterSpacing = cs.letterSpacing;
    mirror.style.tabSize = cs.tabSize; mirror.style.overflowWrap = cs.overflowWrap; mirror.style.wordBreak = cs.wordBreak;
    mirror.style.width = (ta.clientWidth - padL - padR) + 'px';
    mirror.textContent = ta.value.slice(0, pos);
    const mk = document.createElement('span');
    mk.textContent = '\u200b';
    mirror.appendChild(mk);
    const y = mk.offsetTop + padT;
    mirror.innerHTML = '';
    if (y < ta.scrollTop + lh || y + 2 * lh > ta.scrollTop + ta.clientHeight) ta.scrollTop = Math.max(0, y - ta.clientHeight / 3);
  }
  /* 検索ボックスにフォーカスがあるとエディタの選択は見えなくなるので、同じ範囲を色付きで重ねて見せる */
  function frPaint() {
    const ta = $('editor'), layer = $('frhl'), inner = $('frhlin');
    inner.innerHTML = '';
    if (!S.frOpen || S.mode !== 'edit' || document.activeElement === ta || ta.selectionEnd <= ta.selectionStart || !ta.clientWidth) { layer.style.display = 'none'; return; }
    const cs = getComputedStyle(ta), padL = parseFloat(cs.paddingLeft) || 0, padR = parseFloat(cs.paddingRight) || 0, padT = parseFloat(cs.paddingTop) || 0;
    mirror.style.font = cs.font; mirror.style.lineHeight = cs.lineHeight; mirror.style.letterSpacing = cs.letterSpacing;
    mirror.style.tabSize = cs.tabSize; mirror.style.overflowWrap = cs.overflowWrap; mirror.style.wordBreak = cs.wordBreak;
    mirror.style.width = (ta.clientWidth - padL - padR) + 'px';
    mirror.textContent = ta.value;
    const node = mirror.firstChild;
    if (!node) { layer.style.display = 'none'; return; }
    const range = document.createRange();
    range.setStart(node, ta.selectionStart); range.setEnd(node, ta.selectionEnd);
    const mr = mirror.getBoundingClientRect();
    let html = '';
    for (const r of range.getClientRects()) {
      if (r.width < 1) continue;
      html += '<i style="left:' + (r.left - mr.left + padL) + 'px;top:' + (r.top - mr.top + padT) + 'px;width:' + r.width + 'px;height:' + r.height + 'px"></i>';
    }
    mirror.innerHTML = '';
    layer.style.cssText = 'display:block;left:' + ta.offsetLeft + 'px;top:' + ta.offsetTop + 'px;width:' + ta.clientWidth + 'px;height:' + ta.clientHeight + 'px';
    inner.innerHTML = html;
    inner.style.transform = 'translateY(' + (-ta.scrollTop) + 'px)';
  }
  const frPaintSoon = () => setTimeout(frPaint, 0);
  $('editor').addEventListener('scroll', () => { if ($('frhl').style.display === 'block') $('frhlin').style.transform = 'translateY(' + (-$('editor').scrollTop) + 'px)'; });
  $('editor').addEventListener('focus', frPaintSoon);
  $('editor').addEventListener('blur', frPaintSoon);
  if (window.ResizeObserver) new ResizeObserver(frPaintSoon).observe($('editor'));

  /* プレビューと履歴の表示の中の検索。見えている文字を探す(数式と図の中は探さない。
     変更箇所の表示では、この版で消した文字と改行の印も探さない)。
     一致した箇所には色を重ねるだけで、表示の中身は書き換えない(CSS Custom Highlight)。
     pv = { hits: [Range], cur: いまの箇所の番号(まだ無ければ -1) } */
  let pv = null;
  const PV_BLOCK = 'p, li, h1, h2, h3, h4, h5, h6, td, th, pre, blockquote, dt, dd, summary, figcaption, caption, div, article';
  const PV_SKIP = '.math, .diagram, a.fnback, script, style, svg, .diff del, .diff .nl, .diff .n';
  const pvRoot = () => (S.mode === 'history' ? $('hvBody') : $('preview'));
  function pvClear() {
    pv = null;
    if (window.CSS && CSS.highlights) { CSS.highlights.delete('fr-all'); CSS.highlights.delete('fr-cur'); }
  }
  function pvRefresh(re) {
    pvClear();
    if (!re) return frLabel('');
    if (re.error) return frLabel(T('badRegex'), true);
    const pieces = [], nodes = [];
    const w = document.createTreeWalker(pvRoot(), NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, { acceptNode: n => {
      if (n.nodeType !== 1) return NodeFilter.FILTER_ACCEPT;
      if (n.matches(PV_SKIP)) return NodeFilter.FILTER_REJECT;
      return n.tagName === 'BR' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    } });
    while (w.nextNode()) {
      const n = w.currentNode;
      if (n.nodeType === 1) { pieces.push({ br: true }); nodes.push(null); }
      else { pieces.push({ text: n.nodeValue, block: n.parentElement.closest(PV_BLOCK) }); nodes.push(n); }
    }
    const j = joinPieces(pieces), hits = [];
    for (const sp of pieceSpans(pieces, j.at, findAll(j.text, re))) {
      if (!sp) continue;
      const r = document.createRange();
      r.setStart(nodes[sp.a.i], sp.a.off);
      r.setEnd(nodes[sp.b.i], sp.b.off);
      hits.push(r);
    }
    pv = { hits, cur: -1 };
    if (!hits.length) return frLabel(T('noMatch'), true);
    if (window.CSS && CSS.highlights) { const h = new Highlight(); hits.forEach(r => h.add(r)); CSS.highlights.set('fr-all', h); }
    frLabel(T('matchTotal', { n: hits.length }));
  }
  function pvGo(dir) {
    if (!pv) pvRefresh(frRegex());
    if (!pv || !pv.hits.length) return null;
    const root = pvRoot(), rr = root.getBoundingClientRect(), n = pv.hits.length;
    let k, wrapped = false;
    if (pv.cur >= 0) {
      k = pv.cur + (dir >= 0 ? 1 : -1);
      if (k >= n || k < 0) { k = (k + n) % n; wrapped = true; }
    } else if (dir >= 0) {   // まだ選んでいなければ、いま見えているところから探す
      k = pv.hits.findIndex(r => r.getBoundingClientRect().top >= rr.top);
      if (k < 0) { k = 0; wrapped = true; }
    } else {
      k = -1;
      for (let i = n - 1; i >= 0; i--) if (pv.hits[i].getBoundingClientRect().bottom <= rr.bottom) { k = i; break; }
      if (k < 0) { k = n - 1; wrapped = true; }
    }
    return pvPick(k, wrapped);
  }
  // k 番目の一致を今の箇所にして、見えていなければ上から 1/3 の高さに出す
  function pvPick(k, wrapped) {
    const root = pvRoot(), rr = root.getBoundingClientRect(), n = pv.hits.length;
    pv.cur = k;
    if (window.CSS && CSS.highlights) { const h = new Highlight(pv.hits[k]); h.priority = 1; CSS.highlights.set('fr-cur', h); }
    const r = pv.hits[k].getBoundingClientRect();
    if (r.top < rr.top || r.bottom > rr.bottom) root.scrollTop += r.top - rr.top - root.clientHeight / 3;
    frLabel(T('matchAt', { at: k + 1, n }) + (wrapped ? T('wrapped') : ''));
    return k;
  }
  /* 検索結果をプレビューで開いたとき: 元の文の位置 s の箇所へスクロールする。
     find なら同じ検索語で検索のバーを開き、その行のかたまりの中の一致を今の箇所にする(Enter / F3 で次へ)。
     プレビューで見える一致が無ければ(リンクの URL の中など)、その行のかたまりを出して光らせる。
     図や画像があとから描かれて高さが変わっても、同じ箇所を見せ続ける(keepAnchor) */
  function pvShowFound(s, find) {
    const sc = $('preview'), text = $('editor').value;
    let line = 0;
    for (let p = text.indexOf('\n'); p >= 0 && p < s; p = text.indexOf('\n', p + 1)) line++;
    sc.scrollTop = 0;
    lastClick = null;
    if (find && S.qText) { $('frFind').value = S.qText; S.frOpen = true; frShow(); frRefresh(); }
    if (pv && pv.hits.length) {
      const blockOf = r => { const nd = r.startContainer; return (nd.nodeType === 1 ? nd : nd.parentElement).closest('[data-line]'); };
      const span = b => { const a = +b.dataset.line; return { a, z: Math.max(a + 1, +b.dataset.end || 0) }; };
      // その行を含むかたまりの一致(入れ子なら、いちばん内側のかたまり)。無ければ、その行より後の最初の一致
      let k = -1, best = Infinity;
      pv.hits.forEach((r, i) => { const b = blockOf(r); if (!b) return; const { a, z } = span(b); if (line >= a && line < z && z - a < best) { best = z - a; k = i; } });
      if (k < 0) k = pv.hits.findIndex(r => { const b = blockOf(r); return b && +b.dataset.line >= line; });
      if (k >= 0) {
        pvPick(k, false);
        const b = blockOf(pv.hits[k]);
        if (b) {
          const br = b.getBoundingClientRect(), hr = pv.hits[k].getBoundingClientRect();
          lastClick = { el: b, frac: br.height > 0 ? Math.min(1, Math.max(0, (hr.top - br.top) / br.height)) : 0 };
          const a = syncCapture();
          if (a.target) keepAnchor(a, sc, domAnchors(sc));
        }
        return;
      }
    }
    syncApply({ line, offset: sc.clientHeight / 3, edge: null, caretLine: -1, target: false }, false);
  }

  /* 履歴の表示: タイムスライダーの下に、検索語がある版の範囲を帯で示す(数えるのは core.js の historyCounter。
     メモの元の文字で数える)。「前の変化」「次の変化」で、検索語の数が変わった版(書いた版・消した版)へ移る。
     hb = { key, counts: 版ごとの数, done: 数え終わったか } */
  let hb = null, hbTok = 0;
  function hbClear() {
    hbTok++;
    hb = null;
    $('fhits').innerHTML = '';
    $('tlNote').textContent = T('gapNote');
    hbButtons();
  }
  async function hbRefresh() {
    const n = cur(), q = $('frFind').value;
    if (!S.frOpen || S.mode !== 'history' || !n || !q) { hbClear(); return; }
    const key = [n.id, n.ops.length, FR.cs, FR.word, q].join('\n');
    if (hb && hb.key === key) { if (hb.done) hbPaint(); return; }
    const tok = ++hbTok, c = historyCounter(n.ops, frRegex(), q.length);
    hb = { key, counts: c.counts, done: false };
    $('fhits').innerHTML = '';
    $('tlNote').textContent = T('tlHitsBusy');
    hbButtons();
    while (!c.step(4000)) { await yieldUi(); if (tok !== hbTok) return; }   // 長い履歴でも画面を止めない
    hb.done = true;
    hbPaint();
  }
  function hbPaint() {
    const n = cur(), N = n.ops.length, lo = histLo(n), span = N - lo, cn = hb.counts, g = $('fhits');
    const x = k => (span > 0 ? (k - lo) / span : 0), half = span > 0 ? 0.5 / span : 0.5;
    const frag = document.createDocumentFragment();
    let a = -1, bands = 0;
    for (let k = lo; k <= N + 1; k++) {
      const on = k <= N && cn[k] > 0;
      if (on && a < 0) a = k;
      else if (!on && a >= 0) {
        const left = Math.max(0, x(a) - half), right = Math.min(1, x(k - 1) + half);
        const i = document.createElement('i');
        i.style.left = 'calc(10px + (100% - 20px) * ' + left + ')';
        i.style.width = 'max(3px, calc((100% - 20px) * ' + (right - left) + '))';
        frag.appendChild(i);
        bands++;
        a = -1;
      }
    }
    g.innerHTML = '';
    g.appendChild(frag);
    $('tlNote').textContent = T(bands ? 'tlHits' : 'tlHitsNone', { q: $('frFind').value });
    hbButtons();
  }
  // 版 k の前後で、検索語の数が変わった次の版(dir=1)・前の版(dir=-1)。無ければ -1
  function hbNextChange(dir) {
    if (!hb || !hb.done || S.mode !== 'history') return -1;
    const n = cur(), N = n.ops.length, lo = Math.max(1, histLo(n)), cn = hb.counts;
    for (let k = S.rev + dir; k >= lo && k <= N; k += dir) if (cn[k] !== cn[k - 1]) return k;
    return -1;
  }
  function hbButtons() {
    $('frPrevChg').disabled = hbNextChange(-1) < 0;
    $('frNextChg').disabled = hbNextChange(1) < 0;
  }
  function hbGo(dir) {
    const k = hbNextChange(dir);
    if (k < 0) return;
    go(k);
    const n = cur(), d = hb.counts[k] - hb.counts[k - 1];
    toast(T(d > 0 ? 'chgAdded' : 'chgRemoved', { k: baseOf(n) + k, n: Math.abs(d) }));
  }
  $('frPrevChg').addEventListener('click', () => hbGo(-1));
  $('frNextChg').addEventListener('click', () => hbGo(1));

  /* 検索ボックスにいたまま、エディタの文字を選んで画面内に出す */
  function frSelect(s, e) {
    const ed = $('editor'), prev = document.activeElement;
    ed.focus();
    ed.setSelectionRange(s, e);
    scrollToPos(s);
    if (prev && prev !== ed && $('frbar').contains(prev)) prev.focus();
    frPaint();
  }
  /* 範囲 s〜e を str に置き換える。元に戻す(Ctrl+Z)が効くよう、エディタへの入力として行う */
  function frInsert(s, e, str) {
    if (isRO(cur())) { roBlocked(); return; }   // 書式・置換・自動インデント・添付などは、すべてここを通る
    const ed = $('editor'), prev = document.activeElement;
    ed.focus();
    ed.setSelectionRange(s, e);
    let ok = false;
    try { ok = str ? document.execCommand('insertText', false, str) : document.execCommand('delete'); } catch (err) { ok = false; }
    if (!ok || ed.value.slice(s, s + str.length) !== str) {
      ed.setSelectionRange(s, e);
      ed.setRangeText(str, s, e, 'end');
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (prev && prev !== ed && $('frbar').contains(prev)) prev.focus();
  }
  /* 選んだ行をまとめて引用・箇条書き・番号付き・コードブロックにする(すでにその書式なら外す)。
     選んだ文字を太字・斜体・取り消し線・コードにする(複数行なら行ごと。core.js の inlineFormat)。
     1回の編集として履歴に残り、Ctrl+Z で戻せる。編集画面でだけ使える */
  function applyFormat(kind) {
    const deco = ['bold', 'italic', 'strike', 'icode'].indexOf(kind) >= 0;
    // プレビューでかたまりを編集している間は、その編集欄に対して行う。表のセルの編集欄では装飾だけ(セルの中は1行なので、引用や箇条書きにはならない)
    const blk = S.mode === 'preview' && (pe.kind === 'block' || (pe.kind === 'cell' && deco));
    if ((S.mode !== 'edit' && !blk) || !$('modal').hidden) return;
    const ed = blk ? pe.box : $('editor');
    const r = kind === 'indent' || kind === 'outdent'
      ? indentEdit(ed.value, ed.selectionStart, ed.selectionEnd, EDIT.indentWidth, kind === 'outdent')
      : deco ? inlineFormat(ed.value, ed.selectionStart, ed.selectionEnd, kind)
        : formatLines(ed.value, ed.selectionStart, ed.selectionEnd, kind);
    if (!r) return;
    if (ed.value.slice(r.from, r.to) !== r.insert) { if (blk) peReplace(r.from, r.to, r.insert); else frInsert(r.from, r.to, r.insert); }
    ed.focus();
    ed.setSelectionRange(r.selStart, r.selEnd);
    queueStatus();
  }
  /* 本文で Enter / Tab を押したとき: 自動インデント・箇条書きの続き・字下げ(core.js の newlineEdit / tabEdit)。
     1回の編集として履歴に残り、Ctrl+Z で戻せる。日本語入力の変換中は何もしない。
     本文の中では、Tab をボタンなどへの移動に使わない(検索と置換のバーなど、ほかの入力欄では今までどおり) */
  $('editor').addEventListener('keydown', e => {
    if ((e.key !== 'Enter' && e.key !== 'Tab') || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.altKey || e.metaKey) return;
    if (S.mode !== 'edit' || !$('modal').hidden) return;
    const ed = $('editor');
    let r;
    if (e.key === 'Tab') {
      e.preventDefault();
      r = tabEdit(ed.value, ed.selectionStart, ed.selectionEnd, EDIT.indentWidth, e.shiftKey);
    } else {
      r = newlineEdit(ed.value, ed.selectionStart, ed.selectionEnd, { indent: EDIT.autoIndent, list: EDIT.autoList, soft: e.shiftKey });
      if (!r) return;   // 普通の改行(ブラウザに任せる)
      e.preventDefault();
    }
    if (!r) return;
    if (ed.value.slice(r.from, r.to) !== r.insert) frInsert(r.from, r.to, r.insert);
    ed.setSelectionRange(r.selStart, r.selEnd);
    queueStatus();
  });
  function frGo(dir) {
    const re = frRegex();
    if (re && !re.error) shAdd('fr', $('frFind').value);   // 探した言葉を候補に覚える
    if (S.mode !== 'edit') return pvGo(dir);   // プレビュー・履歴の表示
    if (!re || re.error) { frRefresh(); return null; }
    const ed = $('editor');
    const r = findFrom(ed.value, re, dir >= 0 ? ed.selectionEnd : ed.selectionStart, dir);
    if (!r) { frLabel(T('noMatch'), true); return null; }
    frSelect(r.s, r.e);
    frLabel(T('matchAt', { at: r.index + 1, n: r.total }) + (r.wrapped ? T('wrapped') : ''));
    return r;
  }
  function frReplaceOne() {
    if (!frCanReplace()) return;
    const re = frRegex();
    if (!re || re.error) { frRefresh(); return; }
    const ed = $('editor'), s = ed.selectionStart, e = ed.selectionEnd;
    const hit = e > s ? findAll(ed.value, re).find(x => x.s === s && x.e === e) : null;
    if (hit) frInsert(s, e, expandRepl($('frRepl').value, hit.m, FR.re));
    frGo(1);
  }
  function frReplaceAll() {
    if (!frCanReplace()) return;
    const re = frRegex();
    if (!re || re.error) { frRefresh(); return; }
    const ed = $('editor'), t = ed.value;
    shAdd('fr', $('frFind').value);
    const r = replaceAllText(t, re, $('frRepl').value, FR.re);
    if (!r.count) { frLabel(T('noMatch'), true); return; }
    frInsert(r.first, r.last, r.text.slice(r.first, r.text.length - (t.length - r.last)));
    frRefresh();
    toast(T('replaced', { n: r.count }));
  }
  function frOpen() {
    S.frOpen = true;
    let sel = '';
    if (S.mode === 'edit') { const ed = $('editor'); sel = ed.value.slice(ed.selectionStart, ed.selectionEnd); }
    else { const ws = window.getSelection(); if (ws.rangeCount && pvRoot().contains(ws.anchorNode)) sel = ws.toString(); }
    if (sel && sel.length < 200 && sel.indexOf('\n') < 0) $('frFind').value = sel;
    frShow(); frRefresh();
    $('frFind').focus(); $('frFind').select();
  }
  function frClose() { S.frOpen = false; frShow(); if (S.mode === 'edit') $('editor').focus(); }
  for (const k in frBtns) $(frBtns[k]).addEventListener('click', () => {
    FR[k] = !FR[k];
    try { localStorage.setItem('everpad:fr', JSON.stringify(FR)); } catch (e) { /* 無くても動く */ }
    frRefresh();
  });
  $('frFind').addEventListener('input', frRefresh);
  $('frFind').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); frGo(e.shiftKey ? -1 : 1); } });
  $('frRepl').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); frReplaceOne(); } });
  $('frbar').addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); frClose(); } });
  $('frNext').addEventListener('click', () => frGo(1));
  $('frPrev').addEventListener('click', () => frGo(-1));
  $('frOne').addEventListener('click', frReplaceOne);
  $('frAll').addEventListener('click', frReplaceAll);
  $('frClose').addEventListener('click', frClose);
  $('editor').addEventListener('input', () => { if (S.frOpen) setTimeout(() => { frRefresh(); frPaint(); }, 0); });
  document.addEventListener('keydown', e => {
    if (e.key === 'F3' && S.frOpen) { e.preventDefault(); frGo(e.shiftKey ? -1 : 1); }
  });

  /* ---------- 画像・添付ファイル ----------
     本文には ![名前](attach:ID)(画像)/ [名前](attach:ID)(ファイル)と書かれ、実体はメモごとのフォルダに残る。
     本文から消しても履歴には残るので、ファイルは削除しない。 */
  const MAX_ATTACH_MB = 50;
  const missingEl = alt => { const s = document.createElement('span'); s.className = 'att-missing'; s.textContent = T('imageMissing', { alt: alt }); return s; };
  /* ---------- コードブロックの長い行(プレビューと、履歴のプレビュー) ----------
     コードブロックの行を1行ずつ span(.cl)で囲み、右上に「折り返す/横にスクロール」のボタンを付ける。
     文字と改行はそのまま(改行は各行の終わりに残す)なので、コピー・検索・クリックした位置はこれまでどおり。
     折り返すとき(初めはこちら)は、折り返した2行目からを字下げして左に矢印を出し、もとの改行と見分けられるようにする(styles.css)。
     切り替えはすべてのコードブロックに効き、次回も同じ(localStorage) */
  let codeWrap = true;
  try { codeWrap = localStorage.getItem('everpad:codeWrap') !== '0'; } catch (e) { /* 無くても動く */ }
  document.body.classList.toggle('code-nowrap', !codeWrap);
  const codeWrapTitle = () => T(codeWrap ? 'codeWrapOn' : 'codeWrapOff');
  function codeBlocks(root) {
    root.querySelectorAll('pre > code').forEach(code => {
      const pre = code.parentElement;
      if (pre.classList.contains('cb') || pre.closest('.diagram, .math')) return;
      const text = code.textContent, lines = text.split('\n');
      const spans = [];
      if (code.childNodes.length <= 1) {
        // ふつうは文字だけ
        lines.forEach((l, i) => { const s = document.createElement('span'); s.className = 'cl'; s.textContent = l + (i < lines.length - 1 ? '\n' : ''); spans.push(s); });
        code.textContent = '';
      } else {
        // 中に要素がある(履歴の変更箇所の印など): 1行ずつ切り出す(行をまたぐ要素は、行ごとに分かれる)
        for (let i = 0; i < lines.length; i++) {
          const len = lines[i].length + (i < lines.length - 1 ? 1 : 0);
          const r = document.createRange();
          r.setStart(code, 0);
          const end = codeOffset(code, len);
          if (end) r.setEnd(end.node, end.offset); else r.setEnd(code, code.childNodes.length);
          const s = document.createElement('span');
          s.className = 'cl';
          s.appendChild(r.extractContents());
          spans.push(s);
        }
        code.textContent = '';
      }
      spans.forEach(s => code.appendChild(s));
      pre.classList.add('cb');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'code-wrap';
      b.title = codeWrapTitle();
      b.setAttribute('aria-label', b.title);
      b.setAttribute('aria-pressed', String(codeWrap));
      b.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3.5h12M2 8h9a2.5 2.5 0 0 1 0 5H8.5M2 12.5h3.5"/><path d="M10 11l-1.8 2L10 15"/></svg>';
      pre.appendChild(b);
    });
  }
  // code の中の、先頭から n 文字目の位置(文字のノードと、その中の位置)
  function codeOffset(code, n) {
    const w = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let seen = 0;
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      if (seen + t.data.length >= n) return { node: t, offset: n - seen };
      seen += t.data.length;
    }
    return null;
  }
  // ボタン: 折り返すと横にスクロールを切り替える。押したコードブロックが、画面の同じ高さに残るようにする
  document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('.code-wrap');
    if (!b) return;
    e.preventDefault();
    const pre = b.closest('pre'), sc = pre.closest('#preview, #hvBody'), top = pre.getBoundingClientRect().top;
    codeWrap = !codeWrap;
    try { localStorage.setItem('everpad:codeWrap', codeWrap ? '1' : '0'); } catch (err) { /* 無くても動く */ }
    document.body.classList.toggle('code-nowrap', !codeWrap);
    document.querySelectorAll('.code-wrap').forEach(x => { x.title = codeWrapTitle(); x.setAttribute('aria-label', x.title); x.setAttribute('aria-pressed', String(codeWrap)); });
    if (sc) sc.scrollTop += pre.getBoundingClientRect().top - top;
    toast(T(codeWrap ? 'codeWrapDone' : 'codeScrollDone'));
  });
  PdfView.init({ T: T, api: api });
  const attSizes = new Map();   // 読んだことのある添付の画像の大きさ(添付の名前 → { w, h })
  function hydrate(root, noteId, diagramOpts) {
    root.querySelectorAll('img[data-att]').forEach(img => {
      img.addEventListener('error', () => img.replaceWith(missingEl(img.alt)), { once: true });
      // 一度読んだ画像は、大きさを先に付けておく(作り直すたびに、読み込むまで高さが 0 になって、下の文やスクロールバーが跳ねないように。
      // 履歴の再生では版ごとに作り直す)。添付の名前は中身のハッシュなので、同じ名前なら同じ画像。
      // メモに書いた HTML の <img width> は、その大きさのまま(上書きしない)
      // 縦横の比(--ar)も付ける: 幅を付けたまま高さの上限(max-height)で縮むと横に伸びるので、CSS で幅の上限を「高さの上限 × 縦横の比」までにする
      // 幅を書いてあれば、高さの上限では縮めない(styles.css の .sized)
      if (img.hasAttribute('width')) img.classList.add('sized');
      const sz = attSizes.get(img.dataset.att);
      if (sz) img.style.setProperty('--ar', String(sz.w / sz.h));
      if (sz && !img.hasAttribute('width') && !img.hasAttribute('height')) { img.width = sz.w; img.height = sz.h; }
      else img.addEventListener('load', () => {
        if (!img.naturalWidth) return;
        attSizes.set(img.dataset.att, { w: img.naturalWidth, h: img.naturalHeight });
        img.style.setProperty('--ar', String(img.naturalWidth / img.naturalHeight));
      }, { once: true });
      img.src = api.fileUrl(noteId, img.dataset.att);
    });
    // 添付の元のメモ(コピーして別のメモに貼ったとき、ファイルもコピーするため。画像は src からも分かる)
    root.querySelectorAll('a.att-file[data-att]').forEach(a => { a.dataset.attNote = noteId; });
    root.querySelectorAll('a.note-link').forEach(a => {
      const n = S.notes.find(x => x.id === a.dataset.note);
      a.classList.toggle('missing', !n);
      a.removeAttribute('title');
      a.dataset.status = n ? T('linkStatusNote', { title: shownTitle(n.title) }) : T('linkStatusMissing');
    });
    root.querySelectorAll('.fm .tag-link').forEach(b => { b.title = T('tagLinkTitle'); });
    // Mermaid の図(diagram.js)。印刷と書き出しは、描き終わるのを待つ
    return Diagrams.render(root, diagramOpts || noteDiag()).catch(() => {});
  }
  // ダークモードが変わったら、メモの色を変えて(明るい画面とダークで別の設定)、プレビューと履歴の図を描き直す
  Diagrams.onThemeChange(() => { applyNoteColors(true); Diagrams.render($('preview'), noteDiag()); Diagrams.render($('hvBody'), noteDiag()); });
  async function openAttachment(id) {
    let r = 'none';
    try { r = await api.attachOpen(S.active, id); } catch (e) { r = 'none'; }
    if (r === 'shown') toast(T('shownInFolder'));
    else if (r === 'missing') toast(T('fileMissing'));
  }
  /* リンクにマウスを重ねている間、行き先を左下に出す */
  /* フロントマターの設定を、整形した本文 root に当てる(プレビュー・履歴の表示・印刷・HTML・MHTML)。
     lang: 本文の言語(漢字の字形などが変わる)。書いていなければ、画面の言語のまま。
     toc: 本文の先頭(フロントマターの枠・題名の部分の次)に、見出しへのリンクの目次を入れる。入れる見出しは、いちばん外側の
     (引用やリストの中ではない)、toc-depth までの深さのもの。見出しには prefix + 番号の id を付ける。
     目次の見出しの言葉は、文書の言語が日本語か英語ならその言葉、ほかは画面の言葉。目次の言葉を返す */
  function tocLabel(lang) {
    const l = /^ja(?:-|$)/i.test(lang) ? 'ja' : /^en(?:-|$)/i.test(lang) ? 'en' : LANG;
    return I18N.t(l, 'tocTitle');
  }
  function applyDocOpts(root, opts, prefix) {
    if (!root) return;
    if (opts.lang) root.lang = opts.lang; else root.removeAttribute('lang');
    if (!opts.toc) return;
    const hs = [...root.children].filter(h => /^H[1-6]$/.test(h.tagName) && +h.tagName[1] <= opts.tocDepth);
    const items = hs.map((h, i) => {
      h.id = prefix + (i + 1);
      // 目次の中ではリンクにしない(リンクの中にリンクを入れない)。脚注の番号と画像は出さない
      const c = h.cloneNode(true);
      c.querySelectorAll('a, .link-other').forEach(a => a.replaceWith(...a.childNodes));
      c.querySelectorAll('sup.fnref, img, .att-missing').forEach(x => x.remove());
      return { level: +h.tagName[1], id: h.id, html: c.innerHTML };
    });
    const html = tocHtml(items, tocLabel(opts.lang));
    if (!html) return;
    const first = [...root.children].find(x => !x.matches('.fm, .doc-head'));
    const box = document.createElement('div');
    box.innerHTML = html;
    root.insertBefore(box.firstChild, first || null);
  }
  // 目次の項目をクリック: その見出しへ(プレビューと履歴の表示)
  document.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('#preview .toc a, #hvBody .toc a');
    if (!a) return;
    e.preventDefault();
    const id = (a.getAttribute('href') || '').slice(1);
    const h = id && [...a.closest('#preview, #hvBody').querySelectorAll('h1, h2, h3, h4, h5, h6')].find(x => x.id === id);
    if (h) h.scrollIntoView({ block: 'start' });
  });
  const LINK_SEL = '#preview a, #hvBody a, #preview .link-other, #hvBody .link-other';
  function linkStatusText(el) {
    if (el.closest('.toc')) return '';   // 目次の項目(同じメモの見出しへ)
    if (el.classList.contains('note-link')) return el.dataset.status || '';
    // 脚注の番号: 注の文を出す。「本文に戻る」はマウスを重ねたときの説明だけ
    if (el.classList.contains('fnback')) return '';
    if (el.parentElement && el.parentElement.matches('sup.fnref')) {
      const li = el.closest('#preview, #hvBody').querySelector('.footnotes li[data-fn="' + el.dataset.fn + '"]');
      return li ? li.textContent.replace(/↩︎?/g, '').replace(/\s+/g, ' ').trim().slice(0, 200) : '';
    }
    if (el.classList.contains('att-file')) return T('linkStatusAttach', { name: el.textContent });
    if (el.classList.contains('link-other')) { const t = el.dataset.target || ''; return t[0] === '#' ? t : T('linkStatusOther', { href: t }); }
    return el.getAttribute('href') || '';
  }
  document.addEventListener('mouseover', e => {
    const el = e.target.closest && e.target.closest(LINK_SEL);
    const box = $('linkStatus');
    const text = el ? linkStatusText(el) : '';
    box.textContent = text;
    box.hidden = !text;
  });
  document.addEventListener('scroll', () => { $('linkStatus').hidden = true; }, true);
  /* ---------- 長い題名 ----------
     題名が「…」で切れている行(メモの一覧・検索の結果・ブックマーク・メモへのリンクの一覧)と、本文の上の題名にマウスを重ねると、題名の全体を出す。
     一覧の題名は先頭の60文字(TITLE_MAX)なので、それより長いかもしれないときは本文から読む */
  const TIP_LABEL = { note: '.nt', hit: '.ht', 'bm-row': '.bm-nm', 'link-row': '.lt' };
  const TIP_SEL = '#noteList .note, #results .hit, .bm-tree .bm-row, .linkpick .link-row, #docTitle';
  const TIP_MAX = 300;   // 1行目が長い文章のメモでも、吹き出しが大きくなりすぎないように
  const clipTitle = full => shownTitle(full.length > TIP_MAX ? full.slice(0, TIP_MAX) + '…' : full);   // 吹き出しと、プロパティの題名
  async function longTitle(n) {
    if (n.loaded) return titleLong(n.text);
    if (n.title.length < TITLE_MAX) return n.title;
    try { const r = await api.readTexts([n.id]); return r && r[n.id] != null ? titleLong(r[n.id]) : n.title; } catch (err) { return n.title; }
  }
  document.addEventListener('mouseover', async e => {
    const row = e.target.closest && e.target.closest(TIP_SEL);
    if (!row || row.contains(e.relatedTarget)) return;
    const id = row.id === 'docTitle' ? S.active : row.dataset.id, n = S.notes.find(x => x.id === id);
    if (!n) return;
    const cls = Object.keys(TIP_LABEL).find(c => row.classList.contains(c)), label = cls ? row.querySelector(TIP_LABEL[cls]) : row;
    if (!label) return;
    const cut = label.scrollWidth > label.clientWidth, head = n.loaded ? titleOf(n.text) : n.title;
    const show = full => {
      if (cut || full !== head || cls === 'bm-row') row.title = clipTitle(full);
      else row.removeAttribute('title');
    };
    show(head);
    if (head.length < TITLE_MAX) return;
    const full = await longTitle(n);
    if (row.isConnected && row.matches(':hover')) show(full);
  });
  // EverPad では開けないリンク(相対パスなど): クリックしたら行き先を知らせる
  document.addEventListener('click', e => {
    const t = e.target.closest && e.target.closest('#preview .link-other, #hvBody .link-other');
    if (!t) return;
    e.preventDefault();
    const target = t.dataset.target || '';
    if (target[0] === '#') {
      // 同じメモの中の見出しへ(GitHub と同じ規則で、見出しの文字からページ内リンクの名前を作って探す)
      let want = target.slice(1); try { want = decodeURIComponent(want); } catch (err) { /* そのまま */ }
      want = want.toLowerCase();
      const root = t.closest('#preview, #hvBody');
      const seen = {};
      const h = [...root.querySelectorAll('h1, h2, h3, h4, h5, h6')].find(el => { const s = headingSlug(el.textContent); const k = seen[s] ? s + '-' + seen[s] : s; seen[s] = (seen[s] || 0) + 1; return k === want; });
      const tb = h ? null : [...root.querySelectorAll('table[data-label]')].find(el => el.dataset.label.toLowerCase() === want);
      if (h || tb) (h || tb).scrollIntoView({ block: 'start' }); else toast(T('linkUnsupported', { href: target }));
      return;
    }
    toast(T('linkUnsupported', { href: target }));
  });
  // 脚注: 番号をクリックすると注へ、注の ↩ をクリックすると本文の参照へ移り、少しの間、色を付ける
  document.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('#preview sup.fnref a, #hvBody sup.fnref a, #preview a.fnback, #hvBody a.fnback');
    if (!a) return;
    e.preventDefault();
    const root = a.closest('#preview, #hvBody');
    const to = a.classList.contains('fnback') ? root.querySelector('sup.fnref a[data-fn="' + a.dataset.fnback + '"]') : root.querySelector('.footnotes li[data-fn="' + a.dataset.fn + '"]');
    if (!to) return;
    to.scrollIntoView({ block: 'center' });
    to.classList.add('fn-flash');
    setTimeout(() => to.classList.remove('fn-flash'), 1500);
  });
  // メモへのリンク: プレビューと履歴の「Markdown表示」ではクリック、編集画面では Ctrl+クリック(Mac は ⌘+クリック)で移動する
  document.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('#preview a.note-link, #hvBody a.note-link');
    if (!a) return;
    e.preventDefault();
    openNoteById(a.dataset.note, 'linkMissing');
  });
  $('editor').addEventListener('click', e => {
    if (!(IS_MAC ? e.metaKey : e.ctrlKey) || S.mode !== 'edit') return;   // Mac の Ctrl+クリックは右クリックなので ⌘+クリック
    const id = noteLinkAt($('editor').value, $('editor').selectionStart);
    if (id) { e.preventDefault(); openNoteById(id, 'linkMissing'); }
  });
  document.addEventListener('click', e => {
    const t = e.target.closest && e.target.closest('#preview [data-att], #hvBody [data-att], #attStrip [data-att]');
    if (!t) return;
    e.preventDefault();
    openAttachment(t.dataset.att);
  });
  // 右クリック: 画像は「コピー・開く・場所を開く・名前をつけて保存」、ファイルは「開く・場所を開く」(左クリックはこれまでどおり開く)
  // 数式・図を右クリック: 元の LaTeX・図の元の文をコピーできる
  document.addEventListener('contextmenu', async e => {
    const m = e.target.closest && e.target.closest('#preview .math, #hvBody .math, #preview .diagram, #hvBody .diagram');
    if (!m || (window.getSelection().toString().trim() && !window.getSelection().isCollapsed)) return;
    e.preventDefault();
    const diagram = m.classList.contains('diagram');
    let r = null;
    const canEdit = !!m.closest('#preview') && peAllowed();
    try { r = await api.mathMenu(diagram ? m.dataset.src || '' : m.dataset.tex || '', diagram ? 'diagram' : 'math', canEdit); } catch (err) { r = null; }
    if (r && r.status === 'copied') toast(T(diagram ? 'diagramCopied' : 'texCopied'));
    else if (r && r.status === 'edit' && m.isConnected) { if (diagram) peDiagramEdit(m); else peMathEdit(m); }
    else if (r && r.status === 'view' && diagram) diagramView(m);
    else if (r && r.status === 'para' && m.isConnected) peOpenAdd(m);
  });
  document.addEventListener('contextmenu', e => {
    const t = e.target.closest && e.target.closest('#preview [data-att], #hvBody [data-att], #attStrip [data-att]');
    if (!t) return;
    e.preventDefault();
    const chip = t.closest('.att-chip'), img = t.tagName === 'IMG' ? t : t.querySelector('img');
    const name = (chip && chip.dataset.name) || (img && img.alt) || t.title || t.textContent.trim();
    // 「ごみ箱に入れる…」は、編集画面の添付の一覧とプレビューだけ(履歴の表示は過去の版なので出さない)
    // PDF は、プレビューでは「ここに表示」「リンクに戻す」も選べる(スライドでは、いつもリンクなので出さない)
    const pdf = isPdfName(t.dataset.att) && t.closest('#preview') && !t.closest('.slide') && peAllowed() ? t : null;
    // 大きさを決めてある画像・PDF は、自動の大きさに戻せる
    const sized = t.closest('#preview') && !t.closest('.slide') && peAllowed() && (t.matches('img.att-img.sized') || (t.matches('a.att-pdf') && (t.dataset.w || t.dataset.h))) ? t : null;
    attachMenu(t.dataset.att, name, isImageName(t.dataset.att), e.clientX, e.clientY, !t.closest('#hvBody'), pdf, sized);
  });
  async function attachMenu(fileId, name, image, x, y, canTrash, pdf, sized) {
    let r = null;
    try { r = await api.attachMenu(S.active, fileId, name, image, x, y, !!canTrash && !isRO(cur()), pdf ? (pdf.classList.contains('att-pdf') ? 'embed' : 'link') : '', !!sized); } catch (err) { r = null; }
    const st = r && r.status;
    if (st === 'trash') trashAttachment(fileId, name);
    else if (st === 'embed' || st === 'unembed') pdfEmbed(pdf, st === 'embed');
    else if (st === 'unsize') attResize(sized, null);
    else if (st === 'missing') toast(T('fileMissing'));
    else if (st === 'copied') toast(T('imageCopied'));
    else if (st === 'copyFailed') toast(T('imageCopyFailed'));
    else if (st === 'saved') toast(T('attSaved', { path: r.path }));
    else if (st === 'saveFailed') toast(T('attSaveFailed'));
    else if (st === 'shown') toast(T('shownInFolder'));
  }
  /* プレビューの PDF のリンク a を、その場に表示するか、リンクに戻す(元の文の ! を付け外しする。1回の編集なので、「元に戻す」で戻せる) */
  async function pdfEmbed(a, on) {
    if (!a || !a.isConnected || !peAllowed()) return;
    if (!on && (!(await pdfLeave()) || !a.isConnected)) return;
    if (pe.box) peClose();
    const el = a.closest('[data-line]'), before = cur().text;
    const from = el ? +el.dataset.line : 0, to = el ? (el.dataset.end != null ? +el.dataset.end : from + 1) : null;
    const same = [...(el || $('preview')).querySelectorAll('a.att-file')].filter(x => x.dataset.att === a.dataset.att);
    const text = setPdfEmbed(before, a.dataset.att, on, from, to, same.indexOf(a));
    if (text == null) return;
    const top = el ? el.getBoundingClientRect().top : null;
    if (peSetText(text)) { peRecord(before, cur().text); peRerender(el ? from : null, top); }
  }
  /* プレビューの画像か PDF(リンクか枠)の大きさを size({ w, h }。null なら自動)にする。本文を1回書き換える(「元に戻す」で戻せる)。書き換えたら true */
  function attResize(el, size) {
    if (!el || !el.isConnected || !peAllowed()) return false;
    const pv = $('preview'), node = el.classList.contains('pdf-box') ? el.previousElementSibling : el;
    if (!node || !node.dataset.att) return false;
    if (!size && !(node.classList.contains('sized') || node.dataset.w || node.dataset.h)) return false;
    const before = cur().text, block = node.closest('[data-line]'), id = node.dataset.att;
    const all = [...pv.querySelectorAll(node.tagName === 'IMG' ? 'img.att-img' : 'a.att-pdf')].filter(x => x.dataset.att === id);
    let text = null;
    if (block) {
      const same = all.filter(x => x.closest('[data-line]') === block);
      text = setAttachSize(before, id, size, +block.dataset.line, +block.dataset.end, same.indexOf(node), same.length);
    }
    // 行の範囲では決まらないとき(HTML のかたまりの途中など)は、メモ全体で数える。脚注は本文と順番が違うので、1つだけのときに限る
    if (text == null && (all.length === 1 || !all.some(x => x.closest('.footnotes')))) text = setAttachSize(before, id, size, 0, null, all.indexOf(node), all.length);
    if (text == null) { toast(T('attSizeFailed')); return false; }
    const top = block ? block.getBoundingClientRect().top : null;
    if (!peSetText(text)) return false;
    peRecord(before, cur().text);
    peRerender(block ? +block.dataset.line : null, top);
    return true;
  }
  AttSize.init({ T: T, view: $('preview'), allowed: () => peAllowed() && !pe.box, commit: attResize });
  /* PDF ビューアのペンで書き込んで「メモの PDF を置き換える」を選んだとき: 書き込みの入った PDF は、もう新しい添付 r.to になっている。
     本文のリンクを付け替える(1回の編集なので、「元に戻す」で前の PDF に戻せる) */
  api.onPdfReplaced(r => {
    const n = cur();
    if (!r || !n || n.id !== r.note || isRO(n) || S.mode === 'history') return;
    if (pe.box) peClose();
    const from = PdfView.current(n.id, r.from), before = n.text, text = replaceAttachId(before, from, r.to);
    if (text === before) { toast(T('pdfInkSame')); return; }
    PdfView.rename(n.id, from, r.to);
    const top = $('preview').scrollTop;
    if (!peSetText(text)) return;
    peRecord(before, n.text);
    if (S.mode === 'preview') { peRerender(null, null); $('preview').scrollTop = top; }
    toast(T('pdfInkReplaced'));
  });
  /* 添付をごみ箱に入れ、本文からその添付へのリンクを消す。リンクを消すのは編集画面での1回の編集なので、「元に戻す」で戻せる
     (プレビューから選んだときは、編集画面に切り替えてから消す)。ファイルはごみ箱から戻せる */
  async function trashAttachment(fileId, name) {
    const n = cur();
    if (!n) return;
    if (isRO(n)) { roBlocked(); return; }
    if (isPdfName(fileId) && !(await pdfLeave())) return;
    const refs = removeAttachRefs(n.text, fileId).count;
    let r = null;
    try { r = await api.attachTrash(n.id, fileId, name, refs); } catch (e) { r = { status: 'failed' }; }
    const st = r && r.status;
    if (st === 'cancelled') return;
    if (st === 'missing') { toast(T('fileMissing')); return; }
    if (st !== 'trashed') { toast(T('attTrashFailed')); return; }
    if (cur() === n) {
      const res = removeAttachRefs(n.text, fileId);
      if (res.count) {
        if (S.mode !== 'edit') setMode('edit', true);
        const op = makeOp(n.text, res.text, 0);
        frInsert(op.p, op.p + op.d.length, op.i);   // input の処理で、履歴に1回の編集として入る
      }
    }
    toast(T(r.where === 'folder' ? 'attTrashedFolder' : 'attTrashed', { name: name }));
  }
  /* 編集画面の下に、いまの本文で使っている添付を並べる */
  let stripSig = '';
  function updateStrip() {
    const strip = $('attStrip');
    const refs = S.mode === 'edit' && cur() ? attachRefs(cur().text) : [];
    const sig = S.active + '|' + refs.map(r => r.id + r.name).join(',');
    strip.hidden = !refs.length;
    if (sig === stripSig) return;
    stripSig = sig;
    strip.innerHTML = '';
    for (const r of refs) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'att-chip'; b.dataset.att = r.id; b.dataset.name = r.name; b.title = T('clickToOpen', { name: r.name });
      if (r.image) { const im = document.createElement('img'); im.dataset.att = r.id; im.alt = r.name; b.appendChild(im); }
      else b.insertAdjacentHTML('beforeend', '<span class="att-ico" aria-hidden="true">📎</span>');
      const sp = document.createElement('span'); sp.textContent = r.name; b.appendChild(sp);
      strip.appendChild(b);
    }
    hydrate(strip, S.active);
  }
  let stripTimer = 0;
  $('editor').addEventListener('input', () => { clearTimeout(stripTimer); stripTimer = setTimeout(updateStrip, 250); });

  const extOfType = t => ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp', 'image/avif': 'avif' }[t] || 'png');
  const stamp = () => { const d = new Date(); return '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()); };
  /* 取り込んだ添付を書く。「テキスト」表示ではカーソルの位置(表の行の中なら横に並べて、表を壊さない)。
     プレビューでは where で決める(peInsertAttachments) */
  function insertAttachments(items, where) {
    if (!items.length) return;
    if (where && S.mode === 'preview') peInsertAttachments(items, where);
    else {
      const ed = $('editor');
      const s = ed.selectionStart, e = ed.selectionEnd;
      const ls = ed.value.lastIndexOf('\n', s - 1) + 1;
      const inTable = /^\s*\|/.test(ed.value.slice(ls, ed.value.indexOf('\n', s) < 0 ? undefined : ed.value.indexOf('\n', s)));
      const text = items.map(i => attachMarkup(i.name, i.fileId, i.image)).join(inTable ? ' ' : '\n');
      frInsert(s, e, text);
      ed.focus();
    }
    toast(T('itemsAdded', { n: items.length, images: items.every(i => i.image) }));
    updateStrip();
  }
  /* プレビューで添付を書く。where.box(開いていた編集欄)がまだ開いていれば、そのカーソルの位置(表のセルなら横に並べる)。
     そうでなければ、かたまり where.el の次(el が無ければメモの最後)に、1つのかたまりとして入れる */
  function peInsertAttachments(items, where) { peInsertMarks(items.map(i => attachMarkup(i.name, i.fileId, i.image)), where); }
  // marks(添付やリンクの書き方)を where に入れる。where.at: 編集欄の中の位置(無ければカーソル)
  function peInsertMarks(marks, where) {
    if (where.box && pe.box === where.box) {
      const b = pe.box, s = where.at != null ? where.at : b.selectionStart, e = where.at != null ? where.at : b.selectionEnd;
      if (pe.kind === 'block') { peReplace(s, e, marks.join('\n')); peFit(true); return; }
      const v = marks.join(' ');
      b.focus();
      b.setSelectionRange(s, e);
      try { if (!document.execCommand('insertText', false, v)) throw new Error('x'); } catch (x) { b.setRangeText(v, s, e, 'end'); }
      peSync();
      return;
    }
    if (pe.box) peClose();
    const live = x => x && x.isConnected && $('preview').contains(x) ? x : null;
    const el = live(where.el), first = el ? null : live(where.before);
    const before = cur().text;
    // where.before: そのかたまりの前に(その最初の行の前の行の次に)入れる
    const r = blockInsert(before, el ? peAfter(el) : first ? +first.dataset.line - 1 : before.split('\n').length, marks);
    const ref = el || first;
    const top = ref ? ref.getBoundingClientRect().top : null;
    if (!peSetText(r.text)) return;
    peRecord(before, r.text);
    const id = S.active;
    // 入れたかたまりが見えるようにするのは、位置が落ち着いてから(落ち着く前は、まだ仮の高さで測ってしまう)
    peRerender(el ? +el.dataset.line : r.at, top).then(() => {
      const added = S.active === id && S.mode === 'preview' ? peBlockAt(r.at) : null;
      if (added) added.scrollIntoView({ block: 'nearest' });
    });
  }
  /* プレビューで、ファイルを落とした場所: 編集欄を開いていればそのカーソル、そうでなければ落としたかたまり(その次に入れる) */
  /* 落とした高さで決める: かたまりの上半分ならその前、下半分ならその次。かたまりの無い所(余白)なら、上のかたまりの次
     (いちばん上より上なら最初のかたまりの前、いちばん下より下ならメモの最後)。フロントマターの前と脚注の中には入れない */
  function peDropTarget(e) { return peDropTargetAt(e.target, { x: e.clientX, y: e.clientY }); }
  function peDropTargetAt(t, pt) {
    if (pe.box) return { box: pe.box };
    const pv = $('preview');
    const blocks = [...pv.children].filter(c => c.dataset && c.dataset.line != null && !c.classList.contains('footnotes'));
    const canBefore = b => !b.classList.contains('fm');
    let el = t && t.closest && pv.contains(t) ? t.closest('[data-line]') : null;
    if (el && (!pv.contains(el) || el.closest('.footnotes'))) el = null;
    if (!pt) return { el: el };
    if (el) {
      // 中のかたまり(引用や表の中など)も、いちばん外のかたまりで前か次かを決める
      let top = el;
      while (top.parentElement && top.parentElement !== pv) top = top.parentElement;
      const r = top.getBoundingClientRect();
      return pt.y < r.top + r.height / 2 && canBefore(top) && top.dataset.line != null ? { before: top } : { el: el };
    }
    if (!blocks.length) return { el: null };
    if (pt.y < blocks[0].getBoundingClientRect().top && canBefore(blocks[0])) return { before: blocks[0] };
    let above = null;
    for (const b of blocks) { if (b.getBoundingClientRect().top <= pt.y) above = b; else break; }
    return { el: above || blocks[0] };
  }
  function reportErrors(errors) { if (errors.length) toast(errors[0] + (errors.length > 1 ? T('moreErrors', { n: errors.length - 1 }) : '')); }
  // where: プレビューでの入れる場所(peDropTarget の形)。無ければ、開いている編集欄のカーソルか、メモの最後
  async function ingestFiles(files, where) {
    if (isRO(cur())) { roBlocked(); return; }
    if (S.mode === 'preview') {
      if (!peAllowed()) return;
      if (!where) where = pe.box ? { box: pe.box } : { el: null };
    } else if (S.mode !== 'edit') { toast(T('attachEditOnly')); return; }
    const noteId = S.active, items = [], errors = [];
    // インターネットのショートカット(.url。エクスプローラーから落としたものなど)は、添付にせず [名前](URL) にする
    const links = [];
    for (const f of files.slice()) {
      if (!/\.url$/i.test(f.name || '') || f.size > 64 * 1024) continue;
      let u = '';
      try { u = HtmlMd.shortcutUrl(await f.text()); } catch (err) { u = ''; }
      if (!u) continue;
      links.push(HtmlMd.linkMd(u, EDIT.pasteRich ? f.name.replace(/\.url$/i, '') : ''));
      files.splice(files.indexOf(f), 1);
    }
    if (links.length) {
      if (S.active !== noteId) { toast(T('pasteAborted')); return; }
      insertLinks(links, where);
    }
    for (const f of files) {
      if (f.size > MAX_ATTACH_MB * 1024 * 1024) { errors.push(T('tooLarge', { name: f.name || T('file'), mb: MAX_ATTACH_MB })); continue; }
      const name = f.name && !/^image\.\w+$/i.test(f.name) ? f.name : T('imageName') + '-' + stamp() + '.' + extOfType(f.type);
      try {
        const r = await api.attachSave(noteId, name, await f.arrayBuffer());
        items.push(...r.items); errors.push(...r.errors);
      } catch (err) { errors.push(T('saveFailed', { name: name })); }
    }
    if (S.active !== noteId) { toast(T('pasteAborted')); return; }
    insertAttachments(items, where);
    reportErrors(errors);
  }
  /* 「添付」ボタン・メニュー。プレビューでは、開いている編集欄のカーソルの位置か、メモの最後に入れる */
  async function pickAttachments() {
    if (isRO(cur())) { roBlocked(); return; }
    if (S.mode === 'preview' && !peAllowed()) return;
    if (S.mode !== 'edit' && S.mode !== 'preview') setMode('edit', false);
    const noteId = S.active, where = S.mode === 'preview' ? (pe.box ? { box: pe.box } : { el: null }) : null;
    let r;
    try { r = await api.attachPick(noteId); } catch (err) { r = { items: [], errors: [T('attachFailed')] }; }
    if (S.active === noteId) insertAttachments(r.items, where);
    reportErrors(r.errors);
  }
  $('attBtn').addEventListener('click', pickAttachments);
  /* ---------- 整形された文書(HTML)の貼り付け ----------
     見出し・太字・リスト・表・リンク・数式などの整形があれば、Markdown にして入れる(renderer/htmlmd.js)。
     今までどおり文字のまま貼るのは: 設定の「貼り付けで書式を保つ」がオフのとき、Ctrl+Shift+V(Mac は ⌘⇧V。「テキストとして貼り付け」)の直後、
     コードブロックの中、整形の無い HTML(色やフォントだけのコードエディタからのコピーなど)。画像だけのコピーは、今までどおり添付にする。
     画像そのもの(data:)は添付にする。1回の貼り付けは1回の編集(Ctrl+Z で戻せる) */
  const PASTE_HTML_MAX = 4 * 1024 * 1024;
  let plainPasteAt = 0;
  document.addEventListener('keydown', e => { if ((IS_MAC ? e.metaKey : e.ctrlKey) && e.shiftKey && !e.altKey && e.code === 'KeyV') plainPasteAt = Date.now(); }, true);
  function pastedMarkdown(cd, inline) {
    if (!EDIT.pasteRich || Date.now() - plainPasteAt < 1500 || !cd) return null;
    const html = cd.getData('text/html');
    if (!html || html.length > PASTE_HTML_MAX) return null;
    let tree = null;
    try {
      // Excel などは、セルの太字や配置を <style> のクラスで指定するので、それも表のセルに足す
      const doc = new DOMParser().parseFromString(html, 'text/html');
      tree = HtmlMd.fromDom(doc.body);
      if (tree) HtmlMd.applyClassStyles(tree, [...doc.querySelectorAll('style')].map(x => x.textContent).join('\n'));
      if (tree && !HtmlMd.fromOffice(html)) HtmlMd.unwrapLayoutTables(tree);   // 昔の Web ページの、段組みや余白のための表
    } catch (err) { tree = null; }
    if (!tree || !HtmlMd.isRich(tree)) return null;
    if (cd.files && cd.files.length && !HtmlMd.hasText(tree)) return null;   // 画像だけ(Web ページの画像のコピーなど)は添付に
    const r = HtmlMd.toMarkdown(tree, { inline: inline, imageLabel: T('imageName') });
    return r.md || r.images.length ? r : null;
  }
  // 貼り付けた中の画像そのもの(data:)と Word・Excel の一時ファイル(file:)を添付にして、目印を添付の書き方に置き換える。
  // 途中で別のメモに移ったら null
  async function fillPastedImages(r) {
    // Web ページの画像(インターネットの画像)は、ダウンロードせずにリンクにした(EverPad はインターネットに接続しない)。その数と、画像も入れる方法を知らせる
    if (r.remote) toast(T('pasteRemoteImages', { n: r.remote }), 8000);
    if (!r.images.length) return r.md;
    const noteId = S.active, marks = [], errors = [];
    for (const src of r.images.slice(0, 50)) {
      const m = src.match(/^data:(image\/[a-z0-9.+-]+);base64,([\s\S]*)$/i);
      let item = null;
      try {
        if (!m) {   // 一時ファイルは main.js が確かめてから読む
          const res = await api.attachClip(noteId, src, T('imageName') + '-' + stamp());
          item = res.items[0] || null;
          errors.push(...res.errors);
          marks.push(item ? attachMarkup(item.name, item.fileId, item.image) : '');
          continue;
        }
        const bin = atob(m[2].replace(/\s+/g, ''));
        if (bin.length > MAX_ATTACH_MB * 1024 * 1024) { errors.push(T('tooLarge', { name: T('imageName'), mb: MAX_ATTACH_MB })); marks.push(''); continue; }
        const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
        const name = T('imageName') + '-' + stamp() + '.' + extOfType(m[1].toLowerCase());
        const res = await api.attachSave(noteId, name, bytes.buffer);
        item = res.items[0] || null;
        errors.push(...res.errors);
      } catch (err) { errors.push(T('saveFailed', { name: T('imageName') })); }
      marks.push(item ? attachMarkup(item.name, item.fileId, item.image) : '');
    }
    reportErrors(errors);
    if (S.active !== noteId) { toast(T('pasteAborted')); return null; }
    return r.md.replace(/\u0000(\d+)\u0000/g, (x, i) => marks[+i] || '');
  }
  /* 別のメモの添付を貼ったときは、ファイルもこのメモにコピーする(添付の ID は中身のハッシュなので、書き方はそのまま)。
     元のメモは、プレビューからのコピーなら添付の data-att-note か画像の src、「テキスト」表示や編集欄からのコピー・切り取りなら、
     そのとき覚えておいたメモ(貼る文字が、コピーした文字と同じときだけ)。元に無いものは、書き方を残して知らせる */
  let lastCopy = null;
  function rememberCopy(e) {
    const b = e.target;
    if (!b || typeof b.selectionStart !== 'number') return;
    const t = b.value.slice(b.selectionStart, b.selectionEnd);
    lastCopy = /attach:[0-9a-f]{16}/.test(t) ? { note: S.active, text: t.replace(/\r\n/g, '\n') } : null;
  }
  function copiedAtts(cd) {
    if (!lastCopy || lastCopy.note === S.active) return [];
    if ((cd.getData('text/plain') || '').replace(/\r\n/g, '\n') !== lastCopy.text) return [];
    return [...lastCopy.text.matchAll(/attach:([0-9a-f]{16}(?:\.[a-z0-9]{1,8})?)/g)].map(m => ({ note: lastCopy.note, file: m[1] }));
  }
  async function copyPastedAttachments(atts, toNote) {
    const by = new Map();
    for (const a of atts || []) {
      if (!a.note || a.note === toNote || !a.file) continue;
      if (!by.has(a.note)) by.set(a.note, []);
      by.get(a.note).push(a.file);
    }
    let missing = 0;
    for (const [from, files] of by) {
      try { missing += (await api.attachCopy(from, toNote, files)).missing; } catch (err) { missing += files.length; }
    }
    if (missing) toast(T('attCopyMissing', { n: missing }));
  }
  // 複数行を行の途中に貼るときは、前後の文と混ざらないよう空行で分ける
  function separateBlocks(v, s, e, md) {
    if (md.indexOf('\n') < 0) return md;
    const ls = v.lastIndexOf('\n', s - 1) + 1, le = v.indexOf('\n', e);
    return (v.slice(ls, s).trim() ? '\n\n' : '') + md + (v.slice(e, le < 0 ? v.length : le).trim() ? '\n\n' : '');
  }
  async function pasteIntoEditor(r) {
    const ed = $('editor'), v0 = ed.value, noteId = S.active;
    let s = ed.selectionStart, e = ed.selectionEnd;
    await copyPastedAttachments(r.atts, noteId);
    const md = await fillPastedImages(r);
    if (md == null || S.active !== noteId || S.mode !== 'edit') return;
    if (ed.value !== v0) { s = ed.selectionStart; e = ed.selectionEnd; }   // 画像を保存している間に書き換えた
    frInsert(s, e, separateBlocks(ed.value, s, e, md));
    ed.focus();
  }
  async function pasteIntoBox(box, r) {
    const v0 = box.value;
    let s = box.selectionStart, e = box.selectionEnd;
    await copyPastedAttachments(r.atts, S.active);
    const md = await fillPastedImages(r);
    if (md == null || pe.box !== box) return;
    if (box.value !== v0) { s = box.selectionStart; e = box.selectionEnd; }
    if (pe.kind === 'block') { peReplace(s, e, separateBlocks(box.value, s, e, md)); peFit(true); return; }
    box.focus();
    box.setSelectionRange(s, e);
    try { if (!document.execCommand('insertText', false, md)) throw new Error('x'); } catch (x) { box.setRangeText(md, s, e, 'end'); }
    peSync();
  }
  // 貼り付け: 整形された文書は Markdown に。画像やコピーしたファイルは添付に。文字も一緒にあるとき(表計算などからのコピー)は、文字をそのまま貼る
  $('editor').addEventListener('paste', e => {
    const cd = e.clipboardData, ed = $('editor');
    if (!cd) return;
    const r = !inFenceAt(ed.value, ed.selectionStart) && pastedMarkdown(cd, false);
    if (r) { e.preventDefault(); pasteIntoEditor(r); return; }
    const atts = copiedAtts(cd);
    if (atts.length) copyPastedAttachments(atts, S.active);   // 文字はそのまま貼る(コードブロックの中や Ctrl+Shift+V でも)
    if (!cd.files || !cd.files.length || cd.getData('text/plain')) return;
    e.preventDefault();
    ingestFiles([...cd.files]);
  });
  // プレビューの編集欄(かたまり・表のセル)への貼り付けも同じ(セルは1行なので、見出しやリストは作らない)
  $('preview').addEventListener('paste', e => {
    const cd = e.clipboardData;
    if (e.target !== pe.box || !cd) return;
    const box = pe.box;
    const r = !inFenceAt(box.value, box.selectionStart) && pastedMarkdown(cd, pe.kind === 'cell');
    if (r) { e.preventDefault(); pasteIntoBox(box, r); return; }
    const atts = copiedAtts(cd);
    if (atts.length) copyPastedAttachments(atts, S.active);
    if (!cd.files || !cd.files.length || cd.getData('text/plain')) return;
    e.preventDefault();
    ingestFiles([...cd.files], { box: pe.box });
  });
  // 「テキスト」表示とプレビューの編集欄からのコピー・切り取りは、どのメモの添付かを覚えておく
  for (const ev of ['copy', 'cut']) {
    $('editor').addEventListener(ev, rememberCopy);
    $('preview').addEventListener(ev, e => { if (e.target === pe.box) rememberCopy(e); });
  }
  // ドラッグ&ドロップ(ウィンドウのどこでも。ファイルを落としてもページが切り替わらないようにする)
  document.addEventListener('dragover', e => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  // その場に表示している PDF の枠は、マウスを受け取ってしまう。ファイルをドラッグしている間は素通しにして、上にドロップしても添付になるようにする
  document.addEventListener('dragenter', e => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) document.body.classList.add('file-drag'); }, true);
  for (const t of ['drop', 'dragend', 'mousemove', 'mousedown', 'keydown']) document.addEventListener(t, () => document.body.classList.remove('file-drag'), true);
  document.addEventListener('drop', e => {
    if (!e.dataTransfer || !e.dataTransfer.files.length) return;
    e.preventDefault();
    ingestFiles([...e.dataTransfer.files], S.mode === 'preview' ? peDropTarget(e) : null);
  });

  /* ---------- ブラウザから落としたリンク ----------
     Chrome・Edge のアドレスバーの左のアイコンや、ページの中のリンクを落とすと、落とした場所に [ページのタイトル](URL) を入れる。
     ページからはリンクのタイトルを読めない(dataTransfer に無い)が、contenteditable に落とすと Chromium が <a href=URL>タイトル</a> を入れる。
     そこで、リンクのドラッグが入ってきたら、透明な contenteditable(linkDrop)を「テキスト」表示かプレビューの上に重ねて受け、
     入ったリンクの文字を読んで、すぐに消す。HTML があるとき(ページの中のリンク)は、その <a> の文字を使う(重ねた欄には入れない)。
     入れる場所: 「テキスト」表示は落とした位置。プレビューは、開いている編集欄の上なら落とした位置、そうでなければ落としたかたまりの次。
     設定の「貼り付けで書式を保つ」がオフのときと、コードブロックの中では、URL だけを入れる。
     ページの画像など、リンクのほかにファイルもあるときは、今までどおり添付にする。1回のドロップは1回の編集 */
  const linkDrop = document.createElement('div');
  linkDrop.contentEditable = 'true';
  linkDrop.setAttribute('aria-hidden', 'true');
  linkDrop.style.cssText = 'position:fixed;display:none;z-index:2147483646;opacity:0;outline:none;overflow:hidden;white-space:pre';
  document.body.appendChild(linkDrop);
  let linkPending = null, linkTimer = 0, ownDrag = false;
  const linkDragOk = () => !!cur() && !isRO(cur()) && $('modal').hidden && (S.mode === 'edit' || peAllowed());
  function hideLinkDrop() { linkDrop.style.display = 'none'; linkDrop.textContent = ''; }
  // EverPad の中から始めたドラッグ(プレビューのリンクを少し動かしたときなど)では重ねない
  document.addEventListener('dragstart', () => { ownDrag = true; }, true);
  document.addEventListener('dragend', () => { ownDrag = false; }, true);
  document.addEventListener('dragenter', e => {
    if (ownDrag || linkDrop.style.display === 'block' || linkPending || !e.dataTransfer || ![...e.dataTransfer.types].includes('text/uri-list') || !linkDragOk()) return;
    const r = $(S.mode === 'edit' ? 'editor' : 'preview').getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return;
    Object.assign(linkDrop.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
  }, true);
  // 外に出たら(ウィンドウの外・メモ一覧の上など)、重ねた欄を消す。ドラッグをやめたときも、ここに来る
  linkDrop.addEventListener('dragleave', e => { if (!linkPending && (!e.relatedTarget || !linkDrop.contains(e.relatedTarget))) hideLinkDrop(); });
  // dragleave が来ないまま終わったときも、次のマウスやキーの操作で消す(ドラッグの間は、これらは来ない)
  for (const t of ['mousemove', 'mousedown', 'keydown', 'wheel']) document.addEventListener(t, () => { if (!linkPending && linkDrop.style.display === 'block') hideLinkDrop(); }, true);
  linkDrop.addEventListener('drop', e => {
    e.stopPropagation();   // 文書全体のドロップ(ファイルの添付)には渡さない
    const dt = e.dataTransfer, pt = { x: e.clientX, y: e.clientY }, files = [...dt.files];
    const url = HtmlMd.dropUrl(dt.getData('text/uri-list'));
    if (files.length && (!url || files.some(f => !/\.url$/i.test(f.name || '')))) {
      e.preventDefault(); hideLinkDrop();
      ingestFiles(files, S.mode === 'preview' ? peDropTargetAt(elementAt(pt), pt) : null);
      return;
    }
    if (files.length) {
      // .url のファイル(デスクトップのショートカットなど)。既定の処理に任せると、Chromium がその URL を新しい窓で開こうとして、
      // ブラウザが開いてしまう。タイトルはファイルの名前で足りるので、ここで止めて入れる(2つ以上なら、それぞれの中身を読む)
      e.preventDefault(); hideLinkDrop();
      if (files.length > 1) { ingestFiles(files, S.mode === 'preview' ? peDropTargetAt(elementAt(pt), pt) : null); return; }
      const name = EDIT.pasteRich ? files[0].name.replace(/\.url$/i, '') : '';
      insertAtPoint(pt, ctx => (ctx.code ? url : HtmlMd.linkMd(url, name, ctx)));
      return;
    }
    if (!url) {
      // http・https・mailto 以外は、文字だけ(アプリの中の URL などは入れない)
      e.preventDefault(); hideLinkDrop();
      const t = dt.getData('text/plain').trim();
      if (t && !/^(file|data|javascript|everpad[\w-]*):/i.test(t)) insertAtPoint(pt, () => t);
      return;
    }
    const html = dt.getData('text/html');
    if (html || !EDIT.pasteRich) {
      e.preventDefault(); hideLinkDrop();
      let title = '';
      if (html && EDIT.pasteRich && html.length <= PASTE_HTML_MAX) { try { title = HtmlMd.anchorTitle(HtmlMd.fromDom(new DOMParser().parseFromString(html, 'text/html').body), url); } catch (err) { title = ''; } }
      insertAtPoint(pt, ctx => (ctx.code ? url : HtmlMd.linkMd(url, title, ctx)));
      return;
    }
    // タイトルは、このあと Chromium が重ねた欄に入れるリンクから読む(来なければ、URL だけ)
    linkPending = { url: url, pt: pt, name: '' };
    clearTimeout(linkTimer);
    linkTimer = setTimeout(() => finishLinkDrop(false), 500);
  });
  linkDrop.addEventListener('input', () => { if (linkPending) finishLinkDrop(true); else hideLinkDrop(); });
  function finishLinkDrop(got) {
    const p = linkPending;
    linkPending = null;
    clearTimeout(linkTimer);
    let title = '';
    if (got) {
      const a = [...linkDrop.querySelectorAll('a[href]')].find(x => x.href === p.url || x.getAttribute('href') === p.url) || linkDrop.querySelector('a[href]');
      if (a) title = a.textContent;
    }
    hideLinkDrop();
    if (!p) return;
    if (!title || title.trim() === p.url) title = p.name;
    insertAtPoint(p.pt, ctx => (ctx.code ? p.url : HtmlMd.linkMd(p.url, title, ctx)));
  }
  // その点の下の要素(重ねた欄は消してから呼ぶ)
  const elementAt = pt => document.elementsFromPoint(pt.x, pt.y).find(el => el !== linkDrop) || null;
  /* 落とした点に、文字を入れる。make(ctx) が入れる文字を返す(ctx.code: コードブロックの中、ctx.table: 表のセルの中) */
  function insertAtPoint(pt, make) {
    if (!linkDragOk()) { if (cur() && isRO(cur())) roBlocked(); return; }
    const cp = document.caretPositionFromPoint ? document.caretPositionFromPoint(pt.x, pt.y) : null;
    if (S.mode === 'edit') {
      const ed = $('editor');
      const at = cp && cp.offsetNode === ed ? cp.offset : ed.selectionStart;
      const ls = ed.value.lastIndexOf('\n', at - 1) + 1, le = ed.value.indexOf('\n', at);
      const text = make({ code: inFenceAt(ed.value, at), table: /^\s*\|/.test(ed.value.slice(ls, le < 0 ? undefined : le)) });
      if (!text) return;
      frInsert(at, at, text);
      ed.focus();
      return;
    }
    // 編集欄を開いていれば、その上に落としたときはその位置、外ならカーソルの位置(ファイルと同じ)
    const where = pe.box && cp && cp.offsetNode === pe.box ? { box: pe.box, at: cp.offset } : peDropTargetAt(elementAt(pt), pt);
    const pos = where.box ? (where.at != null ? where.at : where.box.selectionStart) : 0;
    const text = make(where.box ? { code: pe.kind === 'block' && inFenceAt(where.box.value, pos), table: pe.kind === 'cell' } : {});
    if (text) peInsertMarks([text], where);
  }
  // .url から作ったリンク(ingestFiles)。プレビューでは where、「テキスト」表示ではカーソルの位置に入れる
  function insertLinks(links, where) {
    if (where && S.mode === 'preview') { peInsertMarks(links, where); return; }
    const ed = $('editor');
    frInsert(ed.selectionStart, ed.selectionEnd, links.join('\n'));
    ed.focus();
  }

  /* ---------- サイドバー(狭い画面) ---------- */
  const narrow = () => window.matchMedia('(max-width: 759px)').matches;
  const openSide = () => { $('app').dataset.side = 'open'; };
  const closeSide = () => { $('app').dataset.side = 'closed'; };
  /* 広い画面: 左側を畳む/広げる(設定は次回も使う)。狭い画面: 引き出しとして開閉 */
  function setCollapsed(c, persist) {
    $('app').dataset.collapsed = c ? '1' : '0';
    $('menuBtn').setAttribute('aria-pressed', String(!c));
    if (persist) { try { localStorage.setItem('everpad:side', c ? 'hidden' : 'shown'); } catch (e) { /* 無くても動く */ } }
    queueGutter();
  }
  const showSide = () => { if (narrow()) openSide(); else setCollapsed(false, true); };
  function toggleSide() {
    if (narrow()) { if ($('app').dataset.side === 'open') closeSide(); else openSide(); }
    else setCollapsed($('app').dataset.collapsed !== '1', true);
  }
  $('menuBtn').addEventListener('click', toggleSide);
  $('scrim').addEventListener('click', closeSide);

  /* ---------- すべて選択 ----------
     入力欄ではその中身を、プレビュー・履歴表示ではメモの本文だけを選ぶ(サイドバーやボタンまでは選ばない)。 */
  function selectAllScoped() {
    const a = document.activeElement;
    if (a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && /^(text|search|)$/.test(a.type)))) { a.select(); return; }
    const root = S.mode === 'preview' ? $('preview') : S.mode === 'history' ? $('hvBody') : null;
    if (!root) { $('editor').focus(); $('editor').select(); return; }
    const sel = window.getSelection(), r = document.createRange();
    r.selectNodeContents(root);
    sel.removeAllRanges(); sel.addRange(r);
  }
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'a' || e.key === 'A')) { e.preventDefault(); selectAllScoped(); }
  });

  /* ---------- メニュー・終了時の保存 ---------- */
  /* ---------- プレビューでの編集 ----------
     プレビューでかたまり(段落・見出し・リストの項目・引用や注意書きの中の段落・コード・区切り線)をクリックすると、
     そのかたまりの元の文(md が付けた data-line〜data-end の行。リストの項目は、その下の項目も含む)を、その場の編集欄にする。
     表はセルごとに、そのセルの中身だけを編集する(core.js の tableEdit)。チェックボックスは押すと [ ] と [x] を切り替える。
     打った文字は「テキスト」表示と同じく、入力ごとに履歴に入る(元の文を直して commit)。書いていない所は変えない。
     Esc か、ほかの場所をクリックすると閉じて、整形した表示に戻す。数式と図はここでは編集しない(ダブルクリックで数式エディタ・図エディタ)。
     読み取り専用のメモでは編集しない。
     元に戻す: 編集欄の中ではその編集欄の Ctrl+Z。閉じたあとは、プレビューでの変更を1回ずつ戻す(peUndo。メモを移ると消える) */
  const PE_SKIP = 'a, img, .math, .diagram, sup.fnref, .fnback, .link-other, .note-link, .att-file, input, button, textarea, .alert-title, .footnotes, .att-missing, .pdf-box, .toc';
  const peAllowed = () => S.mode === 'preview' && !!cur() && !isRO(cur()) && $('modal').hidden;
  // 何も書いていないメモのプレビューなら、「空のメモ」の表示(そうでなければ null)
  const peBlank = () => $('preview').querySelector(':scope > p.empty');
  /* プレビューを作り直す。anchor(元の文の行)のかたまりが、作り直す前の top(画面の上からの高さ)と同じ高さに来るようにする */
  let pvAnchorTok = 0, pvShownId = null;
  function renderPreview(inPlace) {
    const pv = $('preview');
    // 中身をそっくり入れ替えると、次の描画で Chromium のスクロールアンカー(overflow-anchor)が位置をずらす
    // (検索で作り直すたびに、同じ向きに同じだけずれていった)。入れ替えた直後の描画の間だけ止める。
    // あとから図や画像の高さが変わったときは、今までどおりアンカーが見ている場所を保つ
    pv.style.overflowAnchor = 'none';
    const tok = ++pvAnchorTok;
    requestAnimationFrame(() => requestAnimationFrame(() => { if (tok === pvAnchorTok) pv.style.overflowAnchor = ''; }));
    // 見えているプレビューのまま、同じメモを作り直すときだけ、今の高さを保つ(「テキスト」から切り替えたときや、別のメモを開いたときは保たない)
    const oldH = inPlace && pv.clientHeight && pvShownId === cur().id ? pv.scrollHeight : 0;
    pvShownId = cur().id;
    // フロントマターに marp: true と書いたメモは、スライドの形(16:9 の枠を縦に並べる)で見せる
    const slides = slidesOn(cur().text);
    PdfView.park(pv);
    pv.innerHTML = md(cur().text, { lines: true, fm: true, slides: slides }) || '<p class="empty">' + esc(T('emptyNote')) + '</p>';
    applyDocOpts(pv, docOpts(cur().text), 'pv-h-');
    codeBlocks(pv);
    lastHydrate = hydrate(pv, cur().id);
    PdfView.place(pv, cur().id);
    if (slides) markSlides(pv, lastHydrate);
    highlight(pv, S.qText);
    peApplyRO();
    pvHold(pv, oldH, lastHydrate);
    cvAfter(pv, ':scope > *', lastHydrate);
  }
  // 幅が変わると(ウィンドウの大きさ・サイドパネル)、かたまりの高さも変わるので測り直す
  {
    const widths = new WeakMap(), timers = new WeakMap();
    const ro = new ResizeObserver(entries => {
      for (const e of entries) {
        const el = e.target, w = Math.round(e.contentRect.width);
        if (!w || widths.get(el) === w) continue;
        const first = !widths.has(el);
        widths.set(el, w);
        if (first || !cvSel.has(el)) continue;
        clearTimeout(timers.get(el));
        timers.set(el, setTimeout(() => cvAfter(el, cvSel.get(el), null), 300));
      }
    });
    ro.observe($('preview'));
    ro.observe($('hvBody'));
  }
  /* 作り直した直後は、見えていないかたまりの高さが仮の高さ(content-visibility の 1.6em)になり、画像(読み込み中)と図(描いている途中)
     にも高さが無いので、本文がずっと短くなる。最後のあたりまでスクロールしていると、スクロールの位置がその短さに合わせて縮み、
     あとで高さが戻っても、位置は戻らない(長いメモの終わりにリンクを落とすと、ずっと上へ飛んでいた)。
     位置を合わせ直して、画像の読み込みと図の描画が終わるまで(長くても4秒)、足りない高さを最後に足しておく */
  function pvHold(pv, oldH, drawn) {
    const imgs = [...pv.querySelectorAll('img')].filter(i => !i.complete);
    const short = oldH - pv.scrollHeight;
    if (short <= 0) return;
    const sp = document.createElement('div');
    sp.className = 'pv-hold';
    sp.setAttribute('aria-hidden', 'true');
    sp.style.height = short + 'px';
    pv.appendChild(sp);
    const loaded = imgs.map(i => new Promise(r => { i.addEventListener('load', r, { once: true }); i.addEventListener('error', r, { once: true }); }));
    Promise.race([Promise.all(loaded.concat([Promise.resolve(drawn)])), new Promise(r => setTimeout(r, 4000))])
      .then(() => requestAnimationFrame(() => requestAnimationFrame(() => sp.remove())));
  }
  /* 16:9 の枠に入りきらないスライドは、文字を縮めて入れる(PowerPoint の「はみ出す場合だけ自動調整する」と同じ)。
     縮める割合は --fit(styles.css の .slide-in の font-size に掛ける)。文字の大きさは枠の幅に比例するので、割合は枠の大きさによらない。
     半分(FIT_MIN)まで縮めても入りきらないものには、mark が偽でなければ印(.over。下の縁が赤くなる)と説明を付ける(プレビューと履歴の表示)。
     見えていない(display: none の)スライドは測らない */
  const FIT_MIN = 0.5;
  function fitSlide(s, mark) {
    if (!s.clientHeight || s.querySelector('.pe-edit, .pe-cell')) return;   // 編集している間は伸ばしているので測らない
    s.style.removeProperty('--fit');
    let fit = 1;
    for (let k = 0; k < 8 && fit > FIT_MIN && s.scrollHeight > s.clientHeight + 1; k++) {
      // 中身の高さは、ほぼ文字の大きさに比例する。折り返しで合わないことがあるので、少し余分に縮めて測り直す
      fit = Math.max(FIT_MIN, Math.floor(fit * s.clientHeight / s.scrollHeight * 100) / 100 - (k ? 0.02 : 0));
      s.style.setProperty('--fit', String(fit));
    }
    if (mark === false) return;
    const over = s.scrollHeight > s.clientHeight + 1;
    s.classList.toggle('over', over);
    if (over) s.title = T('slideOver'); else s.removeAttribute('title');
  }
  const fitSlides = (root, mark) => root.querySelectorAll('.slide').forEach(s => fitSlide(s, mark));
  /* 書き出し(PDF・HTML)の前に、画面の外に幅 1280px で並べて測り、縮める割合をスライドに書いておく(書き出したものでも同じに見える)。
     印(.over)と説明は付けない */
  function fitForExport(md0, measure) {
    const host = md0.parentElement, next = md0.nextSibling, cls = md0.classList.contains('md');
    if (!cls) md0.classList.add('md');   // 書き出しの本文の入れ物(.md の規則が当たるように)
    const box = document.createElement('div');
    box.className = 'slide-measure';
    document.body.appendChild(box);
    box.appendChild(md0);
    fitSlides(md0, false);
    if (measure) measure(md0);
    if (!cls) md0.classList.remove('md');
    if (host) host.insertBefore(md0, next); else md0.remove();
    box.remove();
  }
  /* PowerPoint の書き出し(pptxexport.js)のために、スライドの中のいちばん外側のかたまりと画像の場所を測って書いておく
     (幅 1280px のスライドの左上からの px。data-box="x,y,幅,高さ")。表は行の範囲と、列の幅(data-cols)・行の高さ(data-rows)・表題の場所(data-cap)、
     図は描いた図そのものの場所。スライドには、文字を縮めた割合(data-fit) */
  function pptxLayout(md0) {
    const r1 = v => Math.round(v * 10) / 10;
    md0.querySelectorAll('.slide').forEach(s => {
      const sr = s.getBoundingClientRect(), k = 1280 / (s.clientWidth || 1280), ox = sr.left + s.clientLeft, oy = sr.top + s.clientTop;
      const box = r => [r.left - ox, r.top - oy, r.width, r.height].map(v => r1(v * k)).join(',');
      s.dataset.fit = s.style.getPropertyValue('--fit') || '1';
      const inner = s.querySelector('.slide-in');
      for (const c of inner ? inner.children : []) {
        const tb = c.classList.contains('tblwrap') && c.querySelector('table');
        const trs = tb ? [...tb.rows] : [];
        if (trs.length) {
          const a = trs[0].getBoundingClientRect(), b = trs[trs.length - 1].getBoundingClientRect();
          c.dataset.box = box({ left: a.left, top: a.top, width: a.width, height: b.bottom - a.top });
          c.dataset.rows = trs.map(tr => r1(tr.getBoundingClientRect().height * k)).join(',');
          // 列の幅: セルの左右の端の位置(近いものは1つにまとめる)の間
          const xs = [];
          for (const td of tb.querySelectorAll('th, td')) { const r = td.getBoundingClientRect(); for (const x of [r.left, r.right]) if (!xs.some(v => Math.abs(v - x) < 1.5)) xs.push(x); }
          xs.sort((p, q) => p - q);
          c.dataset.cols = xs.slice(1).map((x, i) => r1((x - xs[i]) * k)).join(',');
          const cap = tb.querySelector('caption');
          if (cap) c.dataset.cap = box(cap.getBoundingClientRect());
          continue;
        }
        const svg = c.classList.contains('diagram') && c.querySelector('svg');
        c.dataset.box = box((svg || c).getBoundingClientRect());
      }
      s.querySelectorAll('img').forEach(img => { img.dataset.box = box(img.getBoundingClientRect()); });
    });
  }
  /* プレビューと履歴の表示のスライドを、入りきるように縮める。画像の読み込みと図の描画(drawn)が終わったときにも測り直す */
  function markSlides(root, drawn) {
    const check = () => fitSlides(root);
    check();
    root.querySelectorAll('.slide img').forEach(img => { if (!img.complete) img.addEventListener('load', check, { once: true }); });
    Promise.resolve(drawn).then(() => requestAnimationFrame(check));
  }
  /* プレビューの、編集できるかどうかで変わる所を、今のメモの「読み取り専用」に合わせる(作り直さずに。読み取り専用を付け外ししたときにも使う) */
  function peApplyRO() {
    const pv = $('preview');
    const ro = isRO(cur());
    // チェックボックスは、編集できるメモでは押せるようにする(押したときは元の文を書き換える)
    pv.classList.toggle('pe-on', !ro);
    pv.querySelectorAll('li > input[type=checkbox]').forEach(cb => { cb.disabled = ro; });
    // 最後のかたまりの下の何もない所: 押すと、メモの最後に段落を書き足す編集欄を開く(図・数式・表で終わるメモでも書き足せるように)
    const tail = pv.querySelector(':scope > .pe-tail');
    if (ro || peBlank()) { if (tail) tail.remove(); }
    else if (!tail) {
      const t = document.createElement('div');
      t.className = 'pe-tail';
      t.dataset.hint = T('peAddHint');
      pv.appendChild(t);
    }
  }
  /* 作り直して、元の文の anchor 行のかたまりを、画面の高さ top に戻す。作り直した直後は、見えていないかたまりの高さが仮の高さなので、
     本当の高さになっていく間(描画が落ち着くまで。長くても1秒)、毎回の描画で合わせ直す。途中でスクロールやキーの操作があればやめる。
     落ち着いたら解決する Promise を返す */
  function peRerender(anchor, top) {
    const pv = $('preview');
    renderPreview(true);
    if (S.frOpen) frRefresh();
    if (anchor == null || top == null) return Promise.resolve();
    const tok = pvAnchorTok;
    const fix = () => {
      const el = peBlockAt(anchor) || [...pv.querySelectorAll('[data-line]')].find(x => +x.dataset.line >= anchor);
      if (!el) return 0;
      const d = el.getBoundingClientRect().top - top;
      if (Math.abs(d) >= 1) pv.scrollTop += d;
      return Math.abs(d) >= 1 ? 1 : 0;
    };
    fix();
    return new Promise(done => {
      let n = 0, calm = 0, stop = false;
      const quit = () => { stop = true; };
      const evs = ['wheel', 'mousedown', 'keydown', 'touchstart'];
      evs.forEach(t => window.addEventListener(t, quit, { capture: true, once: true }));
      const step = () => {
        if (!stop && tok === pvAnchorTok && ++n <= 60 && calm < 3) {
          calm = fix() ? 0 : calm + 1;
          requestAnimationFrame(step);
          return;
        }
        evs.forEach(t => window.removeEventListener(t, quit, { capture: true }));
        done();
      };
      requestAnimationFrame(step);
    });
  }
  /* 元の文を v にする(「テキスト」表示の編集欄にも入れて、履歴に入れる) */
  function peSetText(v) {
    const n = cur(), ed = $('editor');
    if (!n || isRO(n) || v === n.text) return false;
    const op = makeOp(ed.value, v, 0);
    ed.setRangeText(op.i, op.p, op.p + op.d.length, 'preserve');
    commit();
    return true;
  }
  function peRecord(before, after) {
    if (before === after) return;
    peUndo.push({ id: S.active, before: before, after: after });
    if (peUndo.length > 200) peUndo.shift();
    peRedo.length = 0;
  }
  function peUndoRedo(redo) {
    const from = redo ? peRedo : peUndo, to = redo ? peUndo : peRedo;
    const x = from[from.length - 1];
    if (!x || x.id !== S.active || cur().text !== (redo ? x.before : x.after)) { from.length = 0; return; }
    from.pop();
    const top = $('preview').getBoundingClientRect().top;
    const line = cur().text.slice(0, makeOp(cur().text, redo ? x.after : x.before, 0).p).split('\n').length - 1;
    const el = peBlockAt(line);
    const y = el ? el.getBoundingClientRect().top : top;
    peSetText(redo ? x.after : x.before);
    to.push(x);
    peRerender(line, y);
  }
  // 行 line から始まる、編集できるかたまり
  function peBlockAt(line) {
    return [...$('preview').querySelectorAll('[data-line="' + line + '"]')].find(x => !x.matches('.math, .diagram') && !x.closest('.footnotes')) || null;
  }
  // 編集できるかたまり(表は行)を、元の文の順に
  function peBlocks() {
    return [...$('preview').querySelectorAll('[data-line]')].filter(x => !x.matches('.math, .diagram') && !x.closest('.footnotes')).sort((a, b) => +a.dataset.line - +b.dataset.line);
  }
  /* クリックした場所を、作り直したあとでも探せる形で覚える: セルなら { row, col }、かたまりなら { line, before, total }
     (before はかたまりの中でクリックした場所より前の表示の文字、total は表示の文字の数。カーソルを置く場所を元の文で探すのに使う) */
  function peDescribe(e) {
    const t = e.target;
    if (!t.closest || !$('preview').contains(t) || t.closest(PE_SKIP)) return null;
    // 何も書いていないメモ(「空のメモ」の表示だけ)は、どこを押しても空の編集欄にする
    if (peBlank()) return { blank: true };
    // 最後のかたまりより下(書き足す所): メモの最後に段落を書き足す
    if (t.closest('.pe-tail')) return { add: true };
    if (t === $('preview')) {
      const last = [...t.children].filter(x => !x.matches('.pe-tail, .pe-edit')).pop();
      return last && e.clientY > last.getBoundingClientRect().bottom ? { add: true } : null;
    }
    const cell = t.closest('td, th');
    if (cell) { const tr = cell.closest('tr[data-line]'); return tr ? { row: +tr.dataset.line, col: cellCol(cell) } : null; }
    const el = t.closest('[data-line]');
    if (!el || el.matches('.math, .diagram, tr')) return null;
    let before = '';
    const r = document.caretRangeFromPoint ? document.caretRangeFromPoint(e.clientX, e.clientY) : null;
    if (r && el.contains(r.startContainer)) { const rr = document.createRange(); rr.setStart(el, 0); rr.setEnd(r.startContainer, r.startOffset); before = rr.toString(); }
    return { line: +el.dataset.line, before: before, total: el.textContent.length };
  }
  function peOpen(d) {
    if (!d || !peAllowed()) return;
    if (d.blank) { const el = peBlank(); if (el) peOpenBlock(el, { at: 'end', blank: true }); return; }
    if (d.add) { peOpenAdd(null); return; }
    if (d.row != null) {
      const cell = peCellEl(d.row, d.col);
      if (cell) peOpenCell(cell, d.end);
      return;
    }
    const el = peBlockAt(d.line);
    if (!el) return;
    if (el.tagName === 'TR') { const c = el.children[d.end === false ? 0 : el.children.length - 1] || el.children[0]; if (c) peOpenCell(c); return; }
    peOpenBlock(el, d);
  }
  function peOpenBlock(el, d) {
    const n = cur(), lines = n.text.split('\n');
    // 空のメモ(d.blank)は、元の文の全体(空か空白だけ)を編集する
    const s = d && d.blank ? 0 : +el.dataset.line;
    let e = d && d.blank ? lines.length : +el.dataset.end;
    if (!(d && d.blank)) el.querySelectorAll('[data-end]').forEach(x => { e = Math.max(e, +x.dataset.end); });
    e = Math.min(e, lines.length);
    const src = lines.slice(s, e).join('\n');
    const ta = document.createElement('textarea');
    ta.className = 'pe-edit';
    ta.spellcheck = false;
    ta.rows = 1;   // textarea は何もしないと2行分の高さになり、1行の中身でも使えない2行目が出る(peFit が中身の高さに合わせて伸ばす)
    ta.value = src;
    let holder = ta;
    if (el.tagName === 'LI') { holder = document.createElement('li'); holder.className = 'pe-li'; holder.appendChild(ta); }
    (el.tagName === 'CAPTION' ? el.closest('.tblwrap') || el : el).before(holder);
    el.hidden = true;
    Object.assign(pe, { box: ta, holder: holder, el: el, kind: 'block', add: null, s: s, e: e, n: e - s, start: n.text, pre: lines.slice(0, s).join('\n'), post: lines.slice(e).join('\n'), hasPost: e < lines.length });
    peFit(true);
    ta.focus({ preventScroll: true });
    const pos = d && d.pos != null ? Math.min(src.length, d.pos) : d && d.at === 'start' ? 0 : d && d.at === 'end' ? src.length : caretFromRendered(src, d ? d.before : '', d ? d.total : 0);
    ta.setSelectionRange(pos, pos);
    // 描き終えたあとにもう一度合わせる(フォントや折り返しが決まってから)
    requestAnimationFrame(() => { if (pe.box === ta) peFit(true); });
    sendUiState();
  }
  // かたまり el を含む、プレビューのいちばん外側のかたまり(引用・リスト・表の全体)。スライドの形のときは、スライドの中のいちばん外側
  function peTop(el) {
    const root = x => x === $('preview') || x.classList.contains('slide-in');
    let top = el;
    while (top && top.parentElement && !root(top.parentElement)) top = top.parentElement;
    return top && top.parentElement && root(top.parentElement) ? top : null;
  }
  /* 新しい段落を書き足す、空の編集欄を開く(「段落を挿入」・最後のかたまりの下を押したとき)。
     ref(図・数式・かたまり)があれば、それを含むいちばん外側のかたまりの次に、無ければメモの最後に入れる。
     書いた文は、まわりと空の行で分けた段落として元の文に入る。何も書かずに閉じれば、元の文は変わらない */
  function peOpenAdd(ref) {
    if (!peAllowed()) return;
    if (pe.box) peClose();
    const n = cur(), pv = $('preview');
    if (peBlank()) { peOpenBlock(peBlank(), { at: 'end', blank: true }); return; }
    const top = ref && ref.isConnected ? peTop(ref) : null;
    const after = top ? peBlockEnd(top) : n.text.split('\n').length;
    const ta = document.createElement('textarea');
    ta.className = 'pe-edit';
    ta.spellcheck = false;
    ta.rows = 1;   // textarea は何もしないと2行分の高さになり、1行の中身でも使えない2行目が出る(peFit が中身の高さに合わせて伸ばす)
    if (top) top.after(ta);
    else {
      const next = pv.querySelector(':scope > .footnotes, :scope > .pe-tail');
      if (next) next.before(ta); else pv.appendChild(ta);
    }
    const line = top ? [top].concat([...top.querySelectorAll('[data-line]')]).filter(x => x.dataset.line != null).map(x => +x.dataset.line)[0] : null;
    Object.assign(pe, { box: ta, holder: ta, el: null, kind: 'block', add: { after: after, ref: top, line: line == null ? null : line }, s: after + 1, e: after + 1, n: 1, start: n.text });
    peFit(true);
    ta.focus({ preventScroll: true });
    requestAnimationFrame(() => { if (pe.box === ta) peFit(true); });
    sendUiState();
  }
  // 書き足す編集欄で、まだ何も入れていない(元の文が開いたときのまま)
  const peAddEmpty = () => !!(pe.box && pe.add && cur().text === pe.start);
  // 何も入れていない書き足す編集欄を閉じて、入れる場所の前のかたまり(いちばん外側。メモの最後なら null)を返す。表・図をそこに入れるのに使う
  function peCloseAdd() {
    const line = pe.add.line;
    peClose();
    const x = line == null ? null : $('preview').querySelector('[data-line="' + line + '"]');
    return x ? peTop(x) : null;
  }
  function peOpenCell(cell, atEnd) {
    const tr = cell.closest('tr[data-line]');
    if (!tr) return;
    const row = +tr.dataset.line, col = cellCol(cell);
    // セルの中の改行(<br>)があるので、行の数に合わせて高さを変える編集欄(peCellFit)
    const inp = document.createElement('textarea');
    inp.rows = 1;
    inp.className = 'pe-cell';
    inp.spellcheck = false;
    // 中身の <br> は改行で、\| は | で見せる(書き戻すときに tableEdit が <br> と \| に戻す)
    inp.value = cellLines(tableCell(cur().text, row, col));
    Object.assign(pe, { box: inp, holder: inp, el: cell, kind: 'cell', add: null, row: row, col: col, start: cur().text, html: cell.innerHTML, init: inp.value });
    peLastCell = { row: row, col: col };
    cell.innerHTML = '';
    cell.appendChild(inp);
    peCellFit();
    inp.focus({ preventScroll: true });
    const p = atEnd === false ? 0 : inp.value.length;
    inp.setSelectionRange(p, p);
    sendUiState();
  }
  // セルの編集欄の高さを、中身(セルの中の改行と折り返し)に合わせる
  function peCellFit() {
    if (!pe.box || pe.kind !== 'cell') return;
    const ta = pe.box;
    ta.style.height = 'auto';
    ta.style.height = ta.scrollHeight + 2 + 'px';
  }
  // セルの中の改行を入れる(Shift+Enter・Alt+Enter。元に戻せるよう入力として行い、書き込むときは <br>)
  function peCellBreak() {
    if (!pe.box || pe.kind !== 'cell') return;
    peReplace(pe.box.selectionStart, pe.box.selectionEnd, '\n');
  }
  /* 編集欄の高さを中身に合わせる(折り返した行も含めて、全体が見えるように)。reveal なら、編集欄の全体が画面に入るように動かす
     (画面より高いときは、編集欄の上端を画面の上端に) */
  function peFit(reveal) {
    if (!pe.box || pe.kind !== 'block') return;
    const ta = pe.box, pv = $('preview');
    const keep = pv.scrollTop;
    ta.style.height = 'auto';
    ta.style.height = ta.scrollHeight + 2 + 'px';
    pv.scrollTop = keep;
    if (!reveal) return;
    const r = ta.getBoundingClientRect(), v = pv.getBoundingClientRect();
    if (r.height > v.height - 16 || r.top < v.top) pv.scrollTop += r.top - v.top - 8;
    else if (r.bottom > v.bottom) pv.scrollTop += r.bottom - v.bottom + 8;
  }
  window.addEventListener('resize', () => { peFit(); peCellFit(); });
  // 編集欄の中身を元の文に入れる
  function peSync() {
    if (!pe.box || peComposing) return;
    if (pe.add) {
      // 書き足す段落: 開いたときの文の、その場所に入れる(空なら開いたときのまま)
      const v = pe.box.value, r = v.trim() ? blockInsert(pe.start, pe.add.after, v.split('\n')) : null;
      pe.s = r ? r.at : pe.add.after + 1;
      peSetText(r ? r.text : pe.start);
      peFit();
    } else if (pe.kind === 'block') {
      peSetText(pe.pre + (pe.s > 0 ? '\n' : '') + pe.box.value + (pe.hasPost ? '\n' + pe.post : ''));
      peFit();
    } else {
      if (pe.box.value !== pe.init || cur().text !== pe.start) {
        // 何も変えずに閉じたときは書かない(セルの足りない行を補ったり、<br/> を <br> に直したりしない)
        const r = tableEdit(cur().text, pe.row, pe.col, 'cell', pe.box.value);
        if (r) peSetText(r.text);
      }
      peCellFit();
    }
  }
  /* 編集欄を閉じて、整形した表示に戻す。戻り値は、かたまりの行の数の増減(後ろのかたまりの行がずれる分) */
  function peClose(noRender) {
    if (!pe.box) return 0;
    peSync();
    let top = pe.holder.getBoundingClientRect().top;
    const lineCount = t => t.split('\n').length;
    const delta = pe.add ? lineCount(cur().text) - lineCount(pe.start) : pe.kind === 'block' ? pe.box.value.split('\n').length - pe.n : 0;
    let anchor = pe.kind === 'block' ? pe.s : pe.row;
    // 何も書かずに閉じた書き足す編集欄は、前のかたまりの位置を保つ
    if (peAddEmpty()) { anchor = pe.add.line; top = pe.add.ref && pe.add.ref.isConnected ? pe.add.ref.getBoundingClientRect().top : null; }
    peRecord(pe.start, cur().text);
    const wasFocused = pe.holder.contains(document.activeElement);
    pe.box = null;
    pe.holder = null;
    pe.kind = '';
    pe.add = null;
    peComposing = false;
    if (!noRender && S.mode === 'preview') {
      peRerender(anchor, top);
      if (wasFocused) $('preview').focus({ preventScroll: true });
    }
    sendUiState();
    return delta;
  }
  // 前後のかたまりの編集に移る(↑ で前、↓ で次。表は行の最初のセル)
  function peMove(dir) {
    const s = pe.s, end = peAddEmpty() ? pe.s : pe.s + pe.box.value.split('\n').length;
    peClose();
    const list = peBlocks();
    const el = dir < 0 ? list.filter(x => +x.dataset.line < s).pop() : list.find(x => +x.dataset.line >= end);
    if (!el) return;
    if (el.tagName === 'TR') { if (el.children[0]) peOpenCell(el.children[0], dir < 0); return; }
    peOpenBlock(el, { at: dir < 0 ? 'end' : 'start' });
  }
  // セルを移る(Tab で次・Shift+Tab で前、↑↓ で上下の行)。最後のセルで Tab を押すと、下に行を足す
  function peCellMove(dx, dy) {
    const row = pe.row, col = pe.col;
    peClose();
    const to = tableNav(cur().text, row, col, dx, dy);
    if (!to) return;
    if (to.append) {
      const t = tableAt(cur().text, row);
      if (t) peTable(t.rows.length ? t.rows[t.rows.length - 1] : t.head, 0, 'rowBelow');
      return;
    }
    peOpen({ row: to.row, col: to.col, end: true });
  }
  // セルの列(元の文の列。結合したセルは左上の列)
  const cellCol = cell => (cell.dataset.col != null ? +cell.dataset.col : [...cell.parentElement.children].indexOf(cell));
  // 元の文の row 行目・col 列目を覆うセル(結合したセルの中なら、そのセル)
  function peCellEl(row, col) {
    const a = tableAnchor(cur().text, row, col) || { row: row, col: col };
    const tr = $('preview').querySelector('tr[data-line="' + a.row + '"]');
    if (!tr) return null;
    return [...tr.children].find(c => cellCol(c) === a.col) || tr.children[Math.max(0, Math.min(tr.children.length - 1, a.col))] || null;
  }
  // 表のメニューに渡す、セルの状態(見出しの行か、見出しの行を消せるか、列の数、配置、結合の操作ができるか)
  function tableMenuState(text, t, row, col) {
    const sp = tableSpan(text, row, col) || {};
    const head = t.heads.indexOf(row === t.delim ? t.head : row) >= 0;
    return { inTable: true, head: head, headDel: head && t.heads.length > 1, cols: t.cols, align: t.align[col] || '', right: !!sp.right, down: !!sp.down, merged: !!sp.merged };
  }
  /* 表の操作(行・列の挿入と削除、列の配置、表の削除)。プレビューでは作り直して、挿入したときは新しいセルを編集にする */
  function peTable(row, col, action) {
    if (!peAllowed()) return;
    const before = cur().text;
    const r = tableEdit(before, row, col, action);
    if (!r) { const k = ({ mergeRight: 'tblNoMergeRight', mergeDown: 'tblNoMergeDown', unmerge: 'tblNotMerged' })[action]; if (k) toast(T(k)); return; }
    const tr = $('preview').querySelector('tr[data-line="' + row + '"]');
    const top = tr ? tr.getBoundingClientRect().top : null;
    peSetText(r.text);
    peRecord(before, r.text);
    peRerender(r.col < 0 ? r.row : row, top);
    if (/^(row|col)(Above|Below|Left|Right)$/.test(action)) peOpen({ row: r.row, col: r.col });
    else if (r.col >= 0) peLastCell = { row: r.row, col: r.col };
    else peLastCell = null;
  }
  /* 「テキスト」表示での表の操作: カーソルのあるセルに対して行い、元に戻せるよう編集欄への入力として書き換える */
  function textTable(action) {
    const ed = $('editor');
    if (isRO(cur())) { roBlocked(); return; }
    const at = tableCaret(ed.value, ed.selectionStart);
    const r = at && tableEdit(ed.value, at.row, at.col, action);
    if (!r) { toast(T(!at ? 'tblNotInTable' : ({ mergeRight: 'tblNoMergeRight', mergeDown: 'tblNoMergeDown', unmerge: 'tblNotMerged' })[action] || 'tblCannot')); return; }
    const op = makeOp(ed.value, r.text, 0);
    frInsert(op.p, op.p + op.d.length, op.i);
    const p = r.col >= 0 ? tableCellPos(ed.value, r.row, r.col) : Math.min(ed.value.length, op.p);
    ed.focus();
    ed.setSelectionRange(p, p);
    queueStatus();
  }
  /* 空の表を入れる(core.js の tableInsert)。「テキスト」表示ではカーソルの行の次(表・コードの中ならその後ろ)、
     プレビューでは編集中・右クリックしたかたまりの次(どこでもなければメモの最後)。入れたら見出しの最初のセルにカーソルを置く */
  function textInsertTable() {
    const ed = $('editor');
    if (isRO(cur())) { roBlocked(); return; }
    const r = tableInsert(ed.value, tableInsertAfter(ed.value, ed.selectionStart));
    const op = makeOp(ed.value, r.text, 0);
    frInsert(op.p, op.p + op.d.length, op.i);
    const p = tableCellPos(ed.value, r.row, 0);
    ed.focus();
    ed.setSelectionRange(p, p);
    queueStatus();
  }
  // かたまり el の最後の行(リストの項目は下の項目も含む)
  const peBlockEnd = el => { let e = +el.dataset.end || 0; el.querySelectorAll('[data-end]').forEach(x => { e = Math.max(e, +x.dataset.end); }); return e - 1; };
  // 表を入れる行: かたまりの次。引用・注意書き・表の中と、リストの項目の中のかたまり(字下げした段落・表・引用など)なら、
  // それを含むいちばん外側のかたまりの次(途中に字下げせずに入れると、分かれてしまうので)
  function peAfter(el) {
    if (!el.closest('blockquote, .tblwrap') && !(el.tagName !== 'LI' && el.parentElement && el.parentElement.closest('li'))) return peBlockEnd(el);
    let top = el;
    while (top.parentElement && top.parentElement !== $('preview')) top = top.parentElement;
    return peBlockEnd(top);
  }
  function peInsertTable(after, el) {
    if (!peAllowed()) return;
    const before = cur().text;
    const r = tableInsert(before, after == null ? before.split('\n').length : after);
    const top = el && el.isConnected ? el.getBoundingClientRect().top : null;
    peSetText(r.text);
    peRecord(before, r.text);
    const settled = peRerender(top == null ? null : +el.dataset.line, top);
    peOpen({ row: r.row, col: 0, end: true });
    const box = pe.box;
    if (box) settled.then(() => { if (pe.box === box) box.scrollIntoView({ block: 'nearest' }); });
  }
  function tableMenuAction(action) {
    if (action === 'insert') {
      if (S.mode === 'edit') { textInsertTable(); return; }
      if (S.mode !== 'preview' || isRO(cur())) return;
      if (peAddEmpty()) { const at = peCloseAdd(); peInsertTable(at ? peAfter(at) : null, at); return; }
      const line = pe.kind === 'block' ? pe.s : null, row = pe.kind === 'cell' ? pe.row : null;
      if (pe.box) peClose();
      const el = line != null ? peBlockAt(line) : row != null ? $('preview').querySelector('tr[data-line="' + row + '"]')
        : lastClick && lastClick.el && lastClick.el.isConnected && $('preview').contains(lastClick.el) ? lastClick.el : null;
      peInsertTable(el ? peAfter(el) : null, el);
      return;
    }
    if (S.mode === 'edit') { textTable(action); return; }
    if (S.mode !== 'preview' || isRO(cur())) return;
    const at = pe.kind === 'cell' ? { row: pe.row, col: pe.col } : peLastCell;
    if (pe.box) peClose();
    if (!at || !tableAt(cur().text, at.row)) { toast(T('tblNotInTable')); return; }
    peTable(at.row, at.col, action);
  }
  $('preview').addEventListener('click', e => {
    const cb = e.target.closest && e.target.closest('li > input[type=checkbox]');
    if (cb && $('preview').contains(cb)) {
      e.preventDefault();
      if (!peAllowed()) return;
      const li = cb.closest('li[data-line]');
      if (!li) return;
      const n = +li.dataset.line, before = cur().text, lines = before.split('\n');
      const m = /^((?:\s*>\s?)*\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])\]/.exec(lines[n] || '');
      if (!m) return;
      lines[n] = m[1] + (m[2] === ' ' ? 'x' : ' ') + lines[n].slice(m[1].length + 1);
      const top = li.getBoundingClientRect().top;
      if (peSetText(lines.join('\n'))) { peRecord(before, cur().text); peRerender(n, top); }
      return;
    }
    if (pe.box || !peAllowed() || !window.getSelection().isCollapsed) return;
    const d = peNext || peDescribe(e);
    peNext = null;
    peOpen(d);
  });
  // 編集欄の外を押したら閉じる(押した場所がプレビューのかたまりなら、閉じたあとでそこを編集にする)
  document.addEventListener('mousedown', e => {
    peNext = null;
    peRight = null;
    if (!pe.box || pe.holder.contains(e.target)) return;
    // ダイアログ(数式エディタなど)の中と背景は、編集欄を開いたまま押せる(閉じたあと、編集欄に戻って続けられる)
    if (!$('modal').hidden) return;
    // 「添付」ボタンは、編集欄を開いたまま押せる(カーソルの位置に入れる)
    if (e.target.closest && e.target.closest('#attBtn')) { e.preventDefault(); return; }
    let d = peDescribe(e);
    const kind = pe.kind, end = pe.e;
    const delta = peClose();
    if (d && kind === 'block') {
      if (d.line != null && d.line >= end) d.line += delta;
      if (d.row != null && d.row >= end) d.row += delta;
    }
    // 右クリックなどは閉じるだけ(そこを編集にしない。編集していないときと同じ右クリックのメニューにする)。
    // 閉じると表の列の幅が変わって、押した所がセルから外れることがあるので、閉じる前に調べたセルを覚えておく(peRightCell)
    if (e.button !== 0) { if (e.button === 2 && d && d.row != null) peRight = { d: d, at: Date.now() }; return; }
    peNext = d;
    if (d) e.preventDefault();   // 作り直した表示で文字の選択を始めない
  }, true);
  // 押した場所のかたまりは作り直して無くなっているので(click が来ない)、離したときに開く
  document.addEventListener('mouseup', () => {
    if (!peNext) return;
    const d = peNext;
    peNext = null;
    if (!pe.box && window.getSelection().isCollapsed) peOpen(d);
  }, true);
  // 数式をダブルクリック: 数式エディタで編集。図をダブルクリック: 図エディタで編集(読み取り専用のメモでは見るだけ)
  $('preview').addEventListener('dblclick', e => {
    const m = e.target.closest && e.target.closest('#preview .math, #preview .diagram[data-line]');
    if (!m || pe.box || !$('preview').contains(m)) return;
    if (m.classList.contains('math')) { if (peAllowed()) peMathEdit(m); }
    else if (peAllowed()) peDiagramEdit(m);
    else diagramView(m);
  });
  // 履歴の表示の図をダブルクリック: 見るだけの図エディタ
  $('hvBody').addEventListener('dblclick', e => {
    const m = e.target.closest && e.target.closest('.diagram[data-src]');
    if (m && $('hvBody').contains(m)) diagramView(m);
  });
  $('preview').addEventListener('input', e => { if (e.target === pe.box) peSync(); });
  $('preview').addEventListener('compositionstart', e => { if (e.target === pe.box) peComposing = true; });
  $('preview').addEventListener('compositionend', e => { if (e.target === pe.box) { peComposing = false; peSync(); } });
  $('preview').addEventListener('keydown', e => {
    if (e.target !== pe.box || e.isComposing || e.keyCode === 229) return;
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
    if (e.key === 'Escape') { e.preventDefault(); peClose(); return; }
    if (pe.kind === 'cell') {
      const ta = pe.box;
      // Shift+Enter(Typora・Obsidian と同じ)と Alt+Enter(Excel と同じ。Mac は ⌥+Enter): セルの中の改行。
      // 画面で止めると、メニューのキー(Windows の既定ではプロパティの Alt+Enter)は動かない
      if (e.key === 'Enter' && (e.shiftKey || e.altKey) && !e.ctrlKey && !e.metaKey) { e.preventDefault(); peCellBreak(); }
      else if (e.key === 'Tab' && plain) { e.preventDefault(); peCellMove(e.shiftKey ? -1 : 1, 0); }
      else if (e.key === 'Enter' && plain) { e.preventDefault(); peClose(); }
      else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && plain && !e.shiftKey) {
        // セルの中に行があれば、最初(↑)・最後(↓)の見た目の行にいるときだけ、上下のセルに移る
        const s = ta.selectionStart;
        if (s === ta.selectionEnd && ta.value) {
          const line = peCaretLine(ta, s, true);
          if (e.key === 'ArrowUp' ? line > 0 : line < peCaretLine(ta, ta.value.length, true)) return;
        }
        e.preventDefault();
        peCellMove(0, e.key === 'ArrowUp' ? -1 : 1);
      }
      return;
    }
    const ta = pe.box, v = ta.value, s = ta.selectionStart, en = ta.selectionEnd;
    // ↑↓: 見た目の最初・最後の行にいるときだけ、前後のかたまりに移る(折り返した行なら、同じかたまりの中で上下に動く)。
    // ↑↓・Home・End で動いた先の行を覚えておく(折り返しの境目では、文字位置だけでは前の行の終わりか次の行の初めか分からない)
    const vert = e.key === 'ArrowUp' || e.key === 'ArrowDown';
    if ((vert || e.key === 'Home' || e.key === 'End') && plain && !e.shiftKey && s === en) {
      const line = peCaretLine(ta, s);
      if (e.key === 'ArrowUp' && line <= 0) { e.preventDefault(); peMove(-1); return; }
      if (e.key === 'ArrowDown' && line >= peCaretLine(ta, v.length, true)) { e.preventDefault(); peMove(1); return; }
      const to = e.key === 'ArrowUp' ? line - 1 : e.key === 'ArrowDown' ? line + 1 : line;
      peCaret = null;
      setTimeout(() => { if (pe.box === ta && ta.selectionStart === ta.selectionEnd) peCaret = { ta: ta, v: ta.value, pos: ta.selectionStart, line: to }; }, 0);
    } else peCaret = null;
    // Enter / Tab: 「テキスト」表示と同じ、箇条書きの続き・自動インデント・字下げ
    if ((e.key === 'Enter' || e.key === 'Tab') && plain) {
      const r = e.key === 'Tab' ? tabEdit(v, s, en, EDIT.indentWidth, e.shiftKey) : newlineEdit(v, s, en, { indent: EDIT.autoIndent, list: EDIT.autoList, soft: e.shiftKey });
      if (!r) return;
      e.preventDefault();
      peReplace(r.from, r.to, r.insert);
      ta.setSelectionRange(r.selStart, r.selEnd);
    }
  });
  /* 編集欄 ta で、文字位置 pos のカーソルがある見た目の行の上端(折り返しも、見えない複製に全文を入れて測る)。
     pos の文字を印で囲むので、折り返しの境目では、カーソルと同じく次の行になる */
  function peLineTop(ta, pos) {
    const cs = getComputedStyle(ta), v = ta.value;
    mirror.style.font = cs.font; mirror.style.lineHeight = cs.lineHeight; mirror.style.letterSpacing = cs.letterSpacing;
    mirror.style.tabSize = cs.tabSize; mirror.style.overflowWrap = cs.overflowWrap; mirror.style.wordBreak = cs.wordBreak;
    mirror.style.width = (ta.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0)) + 'px';
    const ch = v.charAt(pos), one = ch && ch !== '\n' && !/[\uD800-\uDBFF]/.test(ch) ? ch : ch && ch !== '\n' ? v.slice(pos, pos + 2) : '';
    mirror.textContent = v.slice(0, pos);
    const mk = document.createElement('span');
    mk.textContent = one || '\u200B';
    mirror.appendChild(mk);
    mirror.appendChild(document.createTextNode(v.slice(pos + one.length)));
    const y = mk.offsetTop;
    mirror.innerHTML = '';
    return y;
  }
  /* カーソルのある見た目の行(0 から)。↑↓・Home・End・クリックで置いたところなら覚えている行、ほかは位置の文字のある行。
     fresh なら覚えている行を使わない(最後の行を数えるとき) */
  function peCaretLine(ta, pos, fresh) {
    if (!fresh && peCaret && peCaret.ta === ta && peCaret.pos === pos && peCaret.v === ta.value) return peCaret.line;
    const lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
    return Math.round(peLineTop(ta, pos) / lh);
  }
  // 編集欄をクリックしたら、押した高さの行を覚える
  $('preview').addEventListener('mousedown', e => { if (e.target === pe.box) peCaret = null; });
  $('preview').addEventListener('mouseup', e => {
    const ta = pe.box;
    if (e.target !== ta || pe.kind !== 'block') return;
    const cs = getComputedStyle(ta), lh = parseFloat(cs.lineHeight) || 20, r = ta.getBoundingClientRect();
    const y = e.clientY - r.top - ta.clientTop - (parseFloat(cs.paddingTop) || 0) + ta.scrollTop;
    setTimeout(() => {
      if (pe.box !== ta || ta.selectionStart !== ta.selectionEnd) return;
      const line = Math.max(0, Math.min(peCaretLine(ta, ta.value.length, true), Math.floor(y / lh)));
      peCaret = { ta: ta, v: ta.value, pos: ta.selectionStart, line: line };
    }, 0);
  });
  /* 編集欄の範囲を置き換える(元に戻せるよう、入力として行う) */
  function peReplace(from, to, str) {
    const ta = pe.box;
    if (ta.value.slice(from, to) === str) return;
    ta.focus();
    ta.setSelectionRange(from, to);
    let ok = false;
    try { ok = str ? document.execCommand('insertText', false, str) : document.execCommand('delete'); } catch (err) { ok = false; }
    if (!ok) { ta.setRangeText(str, from, to, 'end'); peSync(); }
  }
  // プレビューでの変更を元に戻す・やり直す(編集欄を開いていないとき)
  document.addEventListener('keydown', e => {
    if (S.mode !== 'preview' || pe.box || !(e.ctrlKey || e.metaKey) || e.altKey || !$('modal').hidden) return;
    const a = document.activeElement;
    if (a && a !== document.body && a !== $('preview') && /^(INPUT|TEXTAREA)$/.test(a.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); peUndoRedo(false); }
    else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); peUndoRedo(true); }
  });
  // 表のセルを右クリック: 表の操作のメニュー。
  // 編集しているセル(編集欄)の右クリックは、ここでは扱わない(貼り付けなどのメニューに「表」を足して main.js が出す)
  document.addEventListener('contextmenu', async e => {
    let cell = e.target.closest && e.target.closest('#preview td, #preview th');
    // 右ボタンで編集欄を閉じて、表が縮んでセルから外れたときは、閉じる前に調べたセル
    const rc = !cell && e.target.closest && $('preview').contains(e.target) ? peRightCell() : null;
    if (rc) cell = peCellEl(rc.row, rc.col);
    if (!cell || !peAllowed() || e.target.closest('input, textarea')) return;
    if (!window.getSelection().isCollapsed && window.getSelection().toString().trim()) return;
    e.preventDefault();
    const tr = cell.closest('tr[data-line]');
    if (!tr) return;
    let row = +tr.dataset.line;
    const col = cellCol(cell);
    if (pe.box) { const kind = pe.kind, end = pe.e, delta = peClose(); if (kind === 'block' && row >= end) row += delta; }
    const t = tableAt(cur().text, row);
    if (!t) return;
    let action = null;
    try { action = await api.tableMenu(tableMenuState(cur().text, t, row, col)); } catch (err) { action = null; }
    if (action === 'insert') peInsertTable(t.last, tr);   // 表の後ろ(下の表題も含めて)
    else if (action) peTable(row, col, action);
    else peLastCell = { row: row, col: col };
  });
  // 表の外を右クリック(文字を選んでいないとき): 「数式を挿入…」と「表を挿入」。かたまりの上ならその次、何もない所(空のメモも)ならメモの最後に入れる
  document.addEventListener('contextmenu', async e => {
    const t = e.target;
    if (!t.closest || !$('preview').contains(t) || t.closest('td, th, a, img, .math, .diagram, [data-att], input, textarea, .footnotes') || !peAllowed()) return;
    if (peRightCell() && peCellEl(peRightCell().row, peRightCell().col)) return;   // 右クリックしたのはセル(表の操作のメニューは上で出す)
    if (!window.getSelection().isCollapsed && window.getSelection().toString().trim()) return;
    e.preventDefault();
    const blk = t.closest('[data-line]');
    let line = blk ? +blk.dataset.line : null;
    if (pe.box) {
      const kind = pe.kind, end = pe.e, delta = peClose();
      if (kind === 'block' && line != null && line >= end) line += delta;
    }
    let action = null;
    try { action = await api.tableMenu({ inTable: false, fm: !!frontMatter(cur().text) }); } catch (err) { action = null; }
    if (action === 'frontmatter') { frontMatterCommand(); return; }   // どこを右クリックしても、メモの先頭
    if (action !== 'insert' && action !== 'math' && action !== 'diagram' && action !== 'para') return;
    const el = line != null ? peBlockAt(line) : null;
    if (action === 'para') peOpenAdd(el);
    else if (action === 'math') peInsertMath(el);
    else if (action === 'diagram') peInsertDiagram(el);
    else peInsertTable(el ? peAfter(el) : null, el);
  });
  // 「テキスト」表示と、プレビューで編集しているかたまり・セルの右クリック: メニューに「数式を挿入…」(カーソルが数式の中なら「数式を編集…」)と「表」を足す
  // (カーソルが表の中なら表の操作、外なら「表を挿入」だけ。main.js に先に知らせる)
  // 「フロントマター(タグ)を挿入」も足す(フロントマターがもうあれば「…を編集」。fm)
  document.addEventListener('contextmenu', e => {
    let info = null, math = false, cell = false, diagram = false, fm = false;
    if (e.target === $('editor') && S.mode === 'edit' && !isRO(cur())) {
      const ed = $('editor'), at = tableCaret(ed.value, ed.selectionStart);
      const t = at && tableAt(ed.value, at.row);
      info = t ? tableMenuState(ed.value, t, at.row, at.col) : { inTable: false };
      math = !!mathAt(ed.value, ed.selectionStart);
      diagram = !!diagramBlock(ed.value, ed.value.slice(0, ed.selectionStart).split('\n').length - 1);
      fm = !!frontMatter(ed.value);
    } else if (pe.box && e.target === pe.box && S.mode === 'preview' && !isRO(cur())) {
      cell = pe.kind === 'cell';
      const t = cell && tableAt(cur().text, pe.row);
      info = t ? tableMenuState(cur().text, t, pe.row, pe.col) : { inTable: false };
      math = !!mathAt(pe.box.value, pe.box.selectionStart);
      fm = !!frontMatter(cur().text);
    }
    api.editContext({ table: info, math: math, cell: cell, diagram: diagram, fm: fm, editable: !!info });
  }, true);

  /* ---------- 数式エディタ ----------
     「編集」→「数式を挿入…」(Ctrl+Shift+M)、右クリック、プレビューの数式のダブルクリックで開く窓。
     左はパレット(ひな型と、記号のタブ。mathpalette.js)、右上は LaTeX、右下はメモと同じ設定で描いたプレビュー。
     パレットの記号はカーソルの位置に入り、最初の空の {} にカーソルを置く(Tab で次の {}、Shift+Tab で前の {})。
     ひな型は、LaTeX が空ならそのまま入れ、空でなければカーソルの位置に入れる。書き方に誤りがあれば、誤りを出して「挿入」を押せなくする。
     入れる・置き換えるのは core.js の mathInsert・mathReplace(1回の編集として履歴に残る) */
  const mathCache = new Map();   // パレットのボタンの描画(LaTeX → HTML)
  let mathTab = 'tpl';
  function mathHtml(tex, display) {
    const key = (display ? 'D' : 'I') + tex;
    if (mathCache.has(key)) return mathCache.get(key);
    let h;
    try { h = katex.renderToString(tex, Object.assign({}, MATH_OPTS, { displayMode: !!display })); } catch (err) { h = esc(tex); }
    mathCache.set(key, h);
    return h;
  }
  // パレットのボタンに描く形(mathpalette.js の show)
  const mathShow = s => window.MATH_PALETTE.show(s);
  /* init: { tex, display, editing }。onOK(tex, display) */
  function openMathEditor(init, onOK) {
    const P = window.MATH_PALETTE;
    const L = LANG === 'en' ? 'en' : 'ja';
    const box = el('div', 'mathed');
    const left = el('div', 'me-left'), tabs = el('div', 'me-tabs'), pal = el('div', 'me-pal');
    tabs.setAttribute('role', 'tablist');
    left.append(tabs, pal);
    const right = el('div', 'me-right');
    const ta = el('textarea', 'me-tex');
    ta.spellcheck = false;
    ta.value = init.tex || '';
    ta.setAttribute('aria-label', T('mathTexLabel'));
    const pv = el('div', 'me-pv'), err = el('div', 'me-err');
    pv.setAttribute('aria-live', 'polite');
    right.append(el('div', 'me-lbl', T('mathTexLabel')), ta, el('div', 'me-lbl', T('mathPreviewLabel')), pv, err);
    box.append(left, right);
    // 下: 独立した行・文中の選択と、キャンセル・挿入
    const foot = el('div', 'me-foot');
    const radio = (v, label) => { const lb = el('label', 'me-mode'); const r = el('input'); r.type = 'radio'; r.name = 'meMode'; r.value = v; lb.append(r, document.createTextNode(label)); return { lb, r }; };
    const rd = radio('display', T('mathDisplay')), ri = radio('inline', T('mathInline'));
    if (init.inlineOnly) rd.r.disabled = true;
    (init.display && !init.inlineOnly ? rd : ri).r.checked = true;
    const modes = el('div', 'me-modes');
    modes.append(rd.lb, ri.lb);
    const cancel = el('button', 'btn', T('cancel'));
    const ok = el('button', 'btn primary', T(init.editing ? 'mathReplaceBtn' : 'mathInsertBtn'));
    cancel.type = ok.type = 'button';
    const btns = el('div', 'me-btns');
    btns.append(cancel, ok);
    foot.append(modes, btns);
    const display = () => rd.r.checked;
    function update() {
      const v = ta.value;
      let e = '';
      if (!v.trim()) { pv.innerHTML = ''; pv.classList.add('empty'); pv.textContent = T('mathEmpty'); }
      else {
        pv.classList.remove('empty');
        try { pv.innerHTML = katex.renderToString(v, Object.assign({}, MATH_OPTS, { displayMode: display() })); } catch (x) { e = String(x && x.message || x).replace(/^KaTeX parse error: /, ''); pv.textContent = v; }
      }
      err.textContent = e ? T('mathError', { msg: e }) : '';
      ok.disabled = !v.trim() || !!e;
    }
    // カーソルの位置に s を入れる(元に戻せるよう入力として)。最初の空の {} にカーソルを置く
    function put(s, replaceAll) {
      ta.focus();
      if (replaceAll) ta.setSelectionRange(0, ta.value.length);
      const a = ta.selectionStart;
      let done = false;
      try { done = document.execCommand('insertText', false, s); } catch (x) { done = false; }
      if (!done) { ta.setRangeText(s, ta.selectionStart, ta.selectionEnd, 'end'); }
      const i = s.indexOf('{}');
      const p = i >= 0 ? a + i + 1 : a + s.length;
      ta.setSelectionRange(p, p);
      update();
    }
    function showTab(id) {
      mathTab = id;
      tabs.querySelectorAll('button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === id)));
      pal.textContent = '';
      pal.className = 'me-pal' + (id === 'tpl' ? ' tpl' : '');
      if (id === 'tpl') {
        for (const g of P.templates) {
          pal.append(el('div', 'me-group', g[L]));
          for (const it of g.items) {
            const b = el('button', 'me-tplbtn');
            b.type = 'button';
            b.title = it[2];
            const name = el('span', 'me-name', L === 'en' ? it[1] : it[0]), m = el('span', 'me-math');
            m.innerHTML = mathHtml(it[2], false);
            b.append(name, m);
            b.addEventListener('click', () => put(it[2], !ta.value.trim()));
            pal.append(b);
          }
        }
        return;
      }
      const tab = P.tabs.find(x => x.id === id);
      for (const s of tab.items) {
        const b = el('button', 'me-sym');
        b.type = 'button';
        b.title = s;
        b.setAttribute('aria-label', s);
        b.innerHTML = mathHtml(mathShow(s), false);
        b.addEventListener('click', () => put(s));
        pal.append(b);
      }
    }
    for (const t of P.tabs) {
      const b = el('button', 'me-tab', t[L]);
      b.type = 'button';
      b.dataset.tab = t.id;
      b.setAttribute('role', 'tab');
      b.addEventListener('click', () => showTab(t.id));
      tabs.append(b);
    }
    ta.addEventListener('input', update);
    rd.r.addEventListener('change', update);
    ri.r.addEventListener('change', update);
    ta.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const p = emptyBraceAt(ta.value, e.shiftKey ? ta.selectionStart : ta.selectionEnd, e.shiftKey);
        if (p >= 0) { e.preventDefault(); ta.setSelectionRange(p, p); }
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); ok.click(); }
    });
    cancel.addEventListener('click', closeModal);
    ok.addEventListener('click', () => {
      update();
      if (ok.disabled) return;
      const tex = ta.value, disp = display();
      closeModal();
      onOK(tex, disp);
    });
    openModal(T(init.editing ? 'mathEditTitle' : 'mathInsertTitle'), box, null, { wide: true, foot: foot, focus: ta });
    showTab(P.tabs.some(t => t.id === mathTab) ? mathTab : 'tpl');
    ta.setSelectionRange(ta.value.length, ta.value.length);
    update();
  }
  /* 「数式を挿入…」: 「テキスト」表示ではカーソルの数式(あれば編集、無ければ挿入。文字を選んでいればそれを LaTeX にする)、
     プレビューでは編集中のかたまり・セルのカーソルの位置(数式の中なら編集)か、クリックしたかたまりの次(どこでもなければメモの最後) */
  function mathCommand() {
    const n = cur();
    if (!n || !$('modal').hidden) return;
    if (isRO(n)) { roBlocked(); return; }
    if (S.mode === 'edit') {
      const ed = $('editor'), s = ed.selectionStart, e = ed.selectionEnd;
      const at = mathAt(ed.value, s);
      const apply = r => {
        const op = makeOp(ed.value, r.text, 0);
        frInsert(op.p, op.p + op.d.length, op.i);
        ed.focus();
        ed.setSelectionRange(r.cursor, r.cursor);
        queueStatus();
      };
      if (at && (s === e || (s >= at.s && e <= at.e))) {
        openMathEditor({ tex: at.tex.trim(), display: at.display, editing: true }, (tex, disp) => {
          const r = mathReplace(ed.value, at, tex, disp);
          apply({ text: r.text, cursor: r.e });
        });
        return;
      }
      const sel = ed.value.slice(s, e);
      const line = ed.value.slice(ed.value.lastIndexOf('\n', s - 1) + 1, ed.value.indexOf('\n', e) < 0 ? ed.value.length : ed.value.indexOf('\n', e));
      openMathEditor({ tex: sel.indexOf('\n') < 0 ? sel : '', display: !sel && !line.trim() }, (tex, disp) => {
        const r = mathInsert(ed.value, s, e, tex, disp, disp ? tableInsertAfter(ed.value, s) : null);
        apply({ text: r.text, cursor: disp ? r.selEnd + 3 : r.selEnd + (r.text[r.selEnd] === '$' ? 1 : 2) });
      });
      return;
    }
    if (S.mode !== 'preview') return;
    if (pe.kind === 'block') {
      const ta = pe.box, s = ta.selectionStart, e = ta.selectionEnd;
      const at = mathAt(ta.value, s);
      if (at && (s === e || (s >= at.s && e <= at.e))) {
        openMathEditor({ tex: at.tex.trim(), display: at.display, editing: true }, (tex, disp) => {
          if (pe.box !== ta) return;   // 開いている間に編集欄が閉じたときは書き換えない
          const r = mathReplace(ta.value, at, tex, disp);
          const op = makeOp(ta.value, r.text, 0);
          peReplace(op.p, op.p + op.d.length, op.i);
          ta.focus();
          ta.setSelectionRange(r.e, r.e);
          peFit();
        });
        return;
      }
      const sel = ta.value.slice(s, e);
      openMathEditor({ tex: sel.indexOf('\n') < 0 ? sel : '', display: false }, (tex, disp) => {
        if (pe.box !== ta) return;   // 開いている間に編集欄が閉じたときは書き換えない
        const r = mathInsert(ta.value, s, e, tex, disp);
        const op = makeOp(ta.value, r.text, 0);
        peReplace(op.p, op.p + op.d.length, op.i);
        ta.focus();
        ta.setSelectionRange(r.selEnd, r.selEnd);
        peFit();
      });
      return;
    }
    if (pe.kind === 'cell') {
      const inp = pe.box, s = inp.selectionStart, e = inp.selectionEnd;
      const at = mathAt(inp.value, s);
      if (at && (s === e || (s >= at.s && e <= at.e))) {
        openMathEditor({ tex: at.tex.trim(), display: false, editing: true, inlineOnly: true }, tex => {
          if (pe.box !== inp) return;
          const op = makeOp(inp.value, mathReplace(inp.value, at, tex, false).text, 0);
          inp.focus();
          inp.setSelectionRange(op.p, op.p + op.d.length);
          try { if (!document.execCommand('insertText', false, op.i)) throw new Error('x'); } catch (x) { inp.setRangeText(op.i, op.p, op.p + op.d.length, 'end'); }
          peSync();
        });
        return;
      }
      openMathEditor({ tex: inp.value.slice(s, e), display: false, inlineOnly: true }, tex => {
        if (pe.box !== inp) return;
        inp.focus();
        inp.setSelectionRange(s, e);
        const v = mathInline(tex, inp.value[e]);
        try { if (!document.execCommand('insertText', false, v)) throw new Error('x'); } catch (x) { inp.setRangeText(v, s, e, 'end'); }
        peSync();
      });
      return;
    }
    peInsertMath(lastClick && lastClick.el && lastClick.el.isConnected && $('preview').contains(lastClick.el) ? lastClick.el : null);
  }
  /* プレビュー(編集欄を開いていないとき): かたまり el0 の次に数式を入れる(el0 が無ければメモの最後) */
  function peInsertMath(el0) {
    if (!peAllowed()) return;
    openMathEditor({ tex: '', display: true }, (tex, disp) => {
      const before = cur().text;
      const after = el0 ? peAfter(el0) : before.split('\n').length;
      const r = disp ? mathInsert(before, 0, 0, tex, true, after) : (() => { const b = blockInsert(before, after, [mathInline(tex, '')]); return { text: b.text }; })();
      const top = el0 && el0.isConnected ? el0.getBoundingClientRect().top : null;
      if (peSetText(r.text)) { peRecord(before, r.text); peRerender(el0 ? +el0.dataset.line : null, top); }
    });
  }
  /* プレビューの数式を編集する(ダブルクリック・右クリックの「数式を編集…」)。元の文の位置は、かたまりの中で何番目の数式かで探す */
  function peMathEdit(m) {
    if (!peAllowed() || !$('modal').hidden) return;
    if (pe.box) peClose();
    const text = cur().text;
    let at = null, anchor = null;
    if (m.matches('[data-line]')) {
      anchor = +m.dataset.line;
      const lines = text.split('\n');
      let p = 0;
      for (let i = 0; i < anchor; i++) p += lines[i].length + 1;
      at = mathAt(text, p);
    } else {
      const box = m.closest('[data-line]');
      if (!box) return;
      anchor = +box.dataset.line;
      const own = [...box.querySelectorAll('.math')].filter(x => x.closest('[data-line]') === box);
      at = mathInBlock(text, +box.dataset.line, +box.dataset.end, own.indexOf(m), m.dataset.tex || '');
    }
    if (!at) { toast(T('mathNotFound')); return; }
    const inTable = !!m.closest('td, th');
    openMathEditor({ tex: at.tex.trim(), display: at.display, editing: true, inlineOnly: inTable }, (tex, disp) => {
      const before = cur().text;
      if (before !== text) return;   // 開いている間に変わったときは書き換えない
      const r = mathReplace(before, at, tex, disp && !inTable);
      const blk = peBlockAt(anchor), top = blk ? blk.getBoundingClientRect().top : null;
      if (peSetText(r.text)) { peRecord(before, r.text); peRerender(anchor, top); }
    });
  }

  /* ---------- 図エディタ ----------
     「編集」→「図を挿入…」(Ctrl+Shift+D)、右クリック、プレビューの図のダブルクリックで開く窓。
     左はひな型(diagramtemplates.js)、中は Mermaid の文、右はビューア(入力が止まって少しすると描き直す)。
     ビューアは、ドラッグで動かし、ホイール(タッチパッドのピンチも)でマウスの場所を中心に拡大・縮小し、ダブルクリックで全体を表示する。
     動かすまでは図の全体が入る大きさに合わせ続け、動かしたあとは、描き直しても拡大の具合と場所を保つ。
     書き方に誤りがあれば誤りの内容を出し、最後に描けた図を薄くして残す(誤りがあっても入れられる。プレビューでは元の文が赤く出る)。
     読み取り専用のメモと履歴の表示では、見るだけ(view)。入れる・置き換えるのは core.js の diagramInsert・diagramReplace(1回の編集) */
  let diagRefresh = null;
  Diagrams.onThemeChange(() => { if (diagRefresh) diagRefresh(); });
  /* ビューアの移動と拡大縮小。図(stage の中の SVG)を transform で動かす。onZoom(倍率) で倍率を知らせる */
  function panZoom(view, stage, onZoom) {
    const z = { k: 1, x: 0, y: 0, w: 0, h: 0, fitted: true };
    const clamp = k => Math.min(16, Math.max(0.05, k));
    const apply = () => { stage.style.transform = 'translate(' + z.x + 'px, ' + z.y + 'px) scale(' + z.k + ')'; onZoom(z.k); };
    function fit() {
      z.fitted = true;
      const vw = view.clientWidth, vh = view.clientHeight;
      if (!z.w || !z.h || !vw || !vh) return;
      z.k = clamp(Math.min((vw - 32) / z.w, (vh - 32) / z.h, 1));
      z.x = (vw - z.w * z.k) / 2;
      z.y = (vh - z.h * z.k) / 2;
      apply();
    }
    function zoomAt(k, cx, cy) {
      if (!z.w) return;
      k = clamp(k);
      z.x = cx - (cx - z.x) * k / z.k;
      z.y = cy - (cy - z.y) * k / z.k;
      z.k = k;
      z.fitted = false;
      apply();
    }
    const zoomBy = f => zoomAt(z.k * f, view.clientWidth / 2, view.clientHeight / 2);
    const pan = (dx, dy) => { if (!z.w) return; z.x += dx; z.y += dy; z.fitted = false; apply(); };
    view.addEventListener('wheel', e => {
      e.preventDefault();
      const r = view.getBoundingClientRect();
      const d = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      // タッチパッドのピンチは Ctrl 付きの小さなホイールで来るので、よく効くようにする
      zoomAt(z.k * Math.exp(-d * (e.ctrlKey ? 0.01 : 0.002)), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    let drag = null;
    view.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      view.focus({ preventScroll: true });
      drag = { id: e.pointerId, px: e.clientX, py: e.clientY, x: z.x, y: z.y };
      view.setPointerCapture(e.pointerId);
      view.classList.add('dragging');
    });
    view.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id || !z.w) return;
      const dx = e.clientX - drag.px, dy = e.clientY - drag.py;
      if (!dx && !dy) return;
      z.x = drag.x + dx;
      z.y = drag.y + dy;
      z.fitted = false;
      apply();
    });
    const end = e => { if (drag && e.pointerId === drag.id) { drag = null; view.classList.remove('dragging'); } };
    view.addEventListener('pointerup', end);
    view.addEventListener('pointercancel', end);
    view.addEventListener('lostpointercapture', end);
    view.addEventListener('dblclick', e => { e.preventDefault(); fit(); });
    view.addEventListener('keydown', e => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const step = e.shiftKey ? 160 : 40;
      const k = { ArrowLeft: () => pan(step, 0), ArrowRight: () => pan(-step, 0), ArrowUp: () => pan(0, step), ArrowDown: () => pan(0, -step),
        '+': () => zoomBy(1.25), '=': () => zoomBy(1.25), ';': () => zoomBy(1.25), '-': () => zoomBy(0.8), '0': fit, '1': () => zoomAt(1, view.clientWidth / 2, view.clientHeight / 2) }[e.key];
      if (k) { e.preventDefault(); k(); }
    });
    // 窓の大きさが変わったら、全体を表示しているときは合わせ直す
    const ro = new ResizeObserver(() => { if (z.fitted) fit(); });
    ro.observe(view);
    return {
      // 図の大きさ(初めての図か、全体を表示しているときは全体を表示する。そうでなければ今の倍率と場所のまま)
      size(w, h) { const first = !z.w; z.w = w; z.h = h; if (first || z.fitted) fit(); else apply(); },
      clear() { z.w = z.h = 0; z.fitted = true; },
      fit, zoomBy,
      actual: () => zoomAt(1, view.clientWidth / 2, view.clientHeight / 2),
      stop: () => ro.disconnect()
    };
  }
  /* init: { src, editing, view }。onOK(元の文) */
  function openDiagramEditor(init, onOK) {
    const L = LANG === 'en' ? 'en' : 'ja';
    const view = !!init.view;
    const box = el('div', 'diaged' + (view ? ' view' : ''));
    const ta = el('textarea', 'de-src');
    ta.spellcheck = false;
    ta.wrap = 'off';
    ta.value = init.src || '';
    ta.readOnly = view;
    ta.placeholder = T('diagPlaceholder');
    ta.setAttribute('aria-label', T('diagSrcLabel'));
    // ひな型: 選ぶと、書いた文と置き換える(入力として入れるので Ctrl+Z で戻せる)
    if (!view) {
      const left = el('div', 'de-left'), list = el('div', 'de-tpls');
      list.setAttribute('role', 'list');
      for (const t of window.DIAGRAM_TEMPLATES || []) {
        const b = el('button', 'de-tpl', t[L]);
        b.type = 'button';
        b.addEventListener('click', () => {
          ta.focus();
          ta.setSelectionRange(0, ta.value.length);
          let done = false;
          try { done = document.execCommand('insertText', false, t.src[L]); } catch (x) { done = false; }
          if (!done) ta.setRangeText(t.src[L], 0, ta.value.length, 'end');
          ta.setSelectionRange(0, 0);
          ta.scrollTop = 0;
          pz.clear();
          changed(true);
        });
        list.append(b);
      }
      left.append(el('div', 'de-lbl', T('diagTemplates')), list, el('div', 'de-hint', T('diagTplHint')));
      box.append(left);
    }
    const mid = el('div', 'de-mid');
    mid.append(el('div', 'de-lbl', T('diagSrcLabel')), ta);
    const right = el('div', 'de-right'), bar = el('div', 'de-bar');
    const zb = (text, title, f, cls) => {
      const b = el('button', 'de-zb' + (cls ? ' ' + cls : ''), text);
      b.type = 'button';
      b.title = title;
      b.setAttribute('aria-label', title);
      b.addEventListener('click', f);
      return b;
    };
    const vw = el('div', 'de-view'), stage = el('div', 'de-stage'), msg = el('div', 'de-msg'), err = el('div', 'de-err');
    vw.tabIndex = 0;
    vw.title = T('diagViewHint');
    vw.setAttribute('aria-label', T('diagViewLabel') + '. ' + T('diagViewHint'));
    vw.append(stage, msg);
    const pct = zb('100%', T('diagActual'), () => pz.actual(), 'de-pct');
    const zbs = el('div', 'de-zbs');
    zbs.append(zb('−', T('diagZoomOut'), () => pz.zoomBy(0.8)), pct, zb('+', T('diagZoomIn'), () => pz.zoomBy(1.25)), zb(T('diagFit'), T('diagFitTitle'), () => pz.fit(), 'de-fit'));
    bar.append(el('div', 'de-lbl', T('diagViewLabel')), el('div', 'de-vhint', T('diagViewHint')), zbs);
    right.append(bar, vw, err);
    box.append(mid, right);
    const pz = panZoom(vw, stage, k => { pct.textContent = Math.round(k * 100) + '%'; });
    // 下: キャンセル・挿入(見るだけなら「閉じる」だけ)
    const foot = el('div', 'de-foot'), btns = el('div', 'de-btns');
    const cancel = el('button', 'btn' + (view ? ' primary' : ''), T(view ? 'close' : 'cancel'));
    const ok = el('button', 'btn primary', T(init.editing ? 'mathReplaceBtn' : 'mathInsertBtn'));
    cancel.type = ok.type = 'button';
    btns.append(cancel);
    if (!view) btns.append(ok);
    foot.append(btns);
    // 描く: 入力が止まって 0.3 秒(ひな型を選んだときはすぐ)。古い入力の図は捨てる
    let seq = 0, timer = 0, hasSvg = false, alive = true;
    async function draw() {
      clearTimeout(timer);
      const my = ++seq, src = ta.value;
      if (!src.trim()) {
        stage.textContent = '';
        hasSvg = false;
        pz.clear();
        msg.textContent = T(view ? 'diagNothing' : 'diagEmpty');
        msg.hidden = false;
        err.textContent = '';
        vw.classList.remove('stale');
        return;
      }
      let r;
      try { r = await Diagrams.svgOf(src); } catch (x) { r = { error: String((x && x.message) || x) }; }
      if (!alive || my !== seq) return;
      if (r.svg) {
        stage.innerHTML = r.svg;
        const svg = stage.querySelector('svg');
        const vb = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
        svg.removeAttribute('style');
        let w = vb[2], h = vb[3];
        if (!(w > 0 && h > 0)) { const b = svg.getBoundingClientRect(); w = b.width; h = b.height; }
        svg.setAttribute('width', w);
        svg.setAttribute('height', h);
        hasSvg = true;
        msg.hidden = true;
        err.textContent = '';
        vw.classList.remove('stale');
        pz.size(w, h);
      } else {
        err.textContent = r.error ? T('diagError', { msg: r.error }) : T('diagLoadFail');
        if (hasSvg) vw.classList.add('stale');
        else { stage.textContent = ''; msg.hidden = true; }
      }
    }
    function changed(now) {
      ok.disabled = !ta.value.trim();
      clearTimeout(timer);
      if (now) draw(); else timer = setTimeout(draw, 300);
    }
    ta.addEventListener('input', () => changed(false));
    ta.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (!view) ok.click(); return; }
      if (view || e.ctrlKey || e.altKey || e.metaKey) return;
      const v = ta.value, s = ta.selectionStart, en = ta.selectionEnd;
      let r = null;
      // Tab / Shift+Tab: 字下げ(Mermaid の図には、字下げで形が決まるものがある)。Enter: 前の行と同じだけ字下げする
      if (e.key === 'Tab') r = tabEdit(v, s, en, EDIT.indentWidth, e.shiftKey);
      else if (e.key === 'Enter' && !e.shiftKey) {
        const ind = /^[ \t]*/.exec(v.slice(v.lastIndexOf('\n', s - 1) + 1, s))[0];
        r = { from: s, to: en, insert: '\n' + ind, selStart: s + 1 + ind.length, selEnd: s + 1 + ind.length };
      } else return;
      e.preventDefault();
      if (!r) return;
      ta.setSelectionRange(r.from, r.to);
      let done = false;
      try { done = document.execCommand('insertText', false, r.insert); } catch (x) { done = false; }
      if (!done) { ta.setRangeText(r.insert, r.from, r.to, 'end'); changed(false); }
      ta.setSelectionRange(r.selStart, r.selEnd);
    });
    cancel.addEventListener('click', closeModal);
    ok.addEventListener('click', () => {
      const src = diagramNorm(ta.value);
      if (!src) return;
      closeModal();
      onOK(src);
    });
    diagRefresh = () => draw();
    openModal(T(view ? 'diagViewTitle' : init.editing ? 'diagEditTitle' : 'diagInsertTitle'), box, () => {
      alive = false;
      clearTimeout(timer);
      pz.stop();
      diagRefresh = null;
    }, { wide: true, full: true, foot: foot, focus: view ? vw : ta });
    ta.setSelectionRange(0, 0);
    ta.scrollTop = 0;
    changed(true);
  }
  /* 「図を挿入…」: 「テキスト」表示では、カーソルが図の中ならその図を編集、外ならカーソルの行の次(表・コード・数式の中ならその後ろ)に入れる。
     プレビューでは、編集中のかたまり・セル(表全体)の次か、クリックしたかたまりの次(図をクリックしていればその図を編集。どこでもなければメモの最後) */
  function diagramCommand() {
    const n = cur();
    if (!n || !$('modal').hidden) return;
    if (isRO(n)) { roBlocked(); return; }
    if (S.mode === 'edit') {
      const ed = $('editor'), text = ed.value;
      const b = diagramBlock(text, text.slice(0, ed.selectionStart).split('\n').length - 1);
      const apply = r => {
        if (ed.value !== text) return;
        const op = makeOp(ed.value, r.text, 0);
        frInsert(op.p, op.p + op.d.length, op.i);
        // カーソルは図の閉じの行の終わりに
        const lines = ed.value.split('\n');
        let p = 0;
        for (let i = 0; i < r.end - 1 && i < lines.length; i++) p += lines[i].length + 1;
        p = Math.min(ed.value.length, p + (lines[r.end - 1] || '').length);
        ed.focus();
        ed.setSelectionRange(p, p);
        queueStatus();
      };
      if (b) openDiagramEditor({ src: b.src, editing: true }, src => apply(diagramReplace(ed.value, b, src)));
      else openDiagramEditor({ src: '' }, src => apply(diagramInsert(ed.value, tableInsertAfter(ed.value, ed.selectionStart), src)));
      return;
    }
    if (S.mode !== 'preview') return;
    let el0 = null;
    if (peAddEmpty()) { peInsertDiagram(peCloseAdd()); return; }
    if (pe.box) {
      const line = pe.kind === 'block' ? pe.s : pe.row;
      peClose();
      el0 = peBlockAt(line);
    } else if (lastClick && lastClick.el && lastClick.el.isConnected && $('preview').contains(lastClick.el)) el0 = lastClick.el;
    if (el0 && el0.matches('.diagram')) { peDiagramEdit(el0); return; }
    peInsertDiagram(el0);
  }
  /* プレビュー(編集欄を開いていないとき): かたまり el0 の次に図を入れる(el0 が無ければメモの最後) */
  function peInsertDiagram(el0) {
    if (!peAllowed()) return;
    openDiagramEditor({ src: '' }, src => {
      const before = cur().text;
      const el = el0 && el0.isConnected && $('preview').contains(el0) ? el0 : null;
      const r = diagramInsert(before, el ? peAfter(el) : before.split('\n').length, src);
      const top = el ? el.getBoundingClientRect().top : null;
      if (!peSetText(r.text)) return;
      peRecord(before, r.text);
      peRerender(el ? +el.dataset.line : r.line, top).then(() => {
        const d = S.mode === 'preview' && $('preview').querySelector('.diagram[data-line="' + r.line + '"]');
        if (d) d.scrollIntoView({ block: 'nearest' });
      });
    });
  }
  /* プレビューの図を編集する(ダブルクリック・右クリックの「図を編集…」) */
  function peDiagramEdit(m) {
    if (!peAllowed() || !$('modal').hidden) return;
    if (pe.box) peClose();
    const text = cur().text, line = +m.dataset.line;
    const b = diagramBlock(text, line);
    if (!b || b.line !== line) { toast(T('diagNotFound')); return; }
    openDiagramEditor({ src: b.src, editing: true }, src => {
      const before = cur().text;
      if (before !== text) return;   // 開いている間に変わったときは書き換えない
      const r = diagramReplace(before, b, src);
      const blk = $('preview').querySelector('.diagram[data-line="' + line + '"]'), top = blk ? blk.getBoundingClientRect().top : null;
      if (peSetText(r.text)) { peRecord(before, r.text); peRerender(line, top); }
    });
  }
  /* 図を見るだけ(読み取り専用のメモ・履歴の表示) */
  function diagramView(m) {
    if (!$('modal').hidden || !m.dataset.src) return;
    openDiagramEditor({ src: m.dataset.src, view: true });
  }

  /* 「編集」→「フロントマター(タグ)を挿入」: どこで選んでも、メモの先頭に入れる(core.js の frontMatterInsert)。
     もうあるときは、tags の値の終わりにカーソルを移すだけ。「テキスト」表示では1回の編集として Ctrl+Z で戻せる。
     プレビューでは、入れたあとフロントマターのかたまりの編集欄を開く */
  function frontMatterCommand() {
    const n = cur();
    if (!n || isRO(n)) return;
    if (S.mode === 'edit') {
      const ed = $('editor'), r = frontMatterInsert(ed.value);
      if (r.text !== ed.value) { const op = makeOp(ed.value, r.text, 0); frInsert(op.p, op.p + op.d.length, op.i); }
      ed.focus();
      ed.setSelectionRange(r.caret, r.caret);
      scrollTextareaTo(ed, r.caret);
      queueStatus();
      return;
    }
    if (!peAllowed()) return;
    if (pe.box) peClose();
    const before = cur().text, r = frontMatterInsert(before);
    if (r.text !== before) {
      if (!peSetText(r.text)) return;
      peRecord(before, r.text);
      peRerender(0, null);
    }
    $('preview').scrollTop = 0;
    const el = peBlockAt(0);
    if (el && el.matches('.fm')) peOpenBlock(el, { pos: r.caret });
  }

  api.onMenu(name => {
    // スライドショーの間にメニュー(キー)の操作が来たら、スライドショーを終えてから行う(設定が変わった知らせなどは除く)
    if (slideShow && !/^(?:show$|prefs:|keys:|updCanceled$)/.test(name)) endShow();
    if (name === 'show') startShow();
    else if (name === 'new') createNote();
    else if (name === 'frontmatter') frontMatterCommand();
    else if (name === 'pastePlain') { plainPasteAt = Date.now(); api.pastePlain(); }   // 次の貼り付けは文字のまま(Chromium の書式なしの貼り付け)
    else if (name === 'selectall') selectAllScoped();
    else if (name === 'lines') setLines(!S.lines, true);
    else if (name === 'replace') frOpen();
    else if (name === 'attach') pickAttachments();
    else if (name === 'side') toggleSide();
    else if (name === 'search') { showSide(); setSideTab('notes', true); $('q').focus(); $('q').select(); }
    else if (name === 'bookmark') bmStar();
    else if (name === 'bookmarks') bmShowPane();
    else if (name.startsWith('sort:')) setListSort(name.slice(5));
    else if (name === 'mode:history') toggleHistory();
    else if (name === 'prune') pruneHistory();
    else if (name.indexOf('fmt:') === 0) applyFormat(name.slice(4));
    else if (name.indexOf('tbl:') === 0) tableMenuAction(name.slice(4));
    else if (name === 'math') mathCommand();
    else if (name === 'diagram') diagramCommand();
    else if (name.indexOf('prefs:') === 0) { try { Object.assign(EDIT, JSON.parse(name.slice(6))); } catch (err) { /* 読めなければ今のまま */ } applyViewPrefs(); }
    else if (name.indexOf('keys:') === 0) { try { Object.assign(KEYD, JSON.parse(name.slice(5))); applyKeyTitles(); bmSync(); } catch (err) { /* 読めなければ今のまま */ } }
    else if (name === 'keys') showKeys();
    else if (name === 'updCanceled') toast(T('updCanceled'));
    else if (name === 'settings') showSettings();
    else if (name.indexOf('open:') === 0) openNoteById(name.slice(5), 'noteDeleted');
    else if (name === 'back') goBack();
    else if (name === 'recent:clear') clearRecent();
    else if (name === 'link') pickNoteLink();
    else if (name === 'props') showProps();
    else if (name === 'readonly') { if (S.active) toggleReadOnly(S.active); }
    else if (name === 'export') exportNote();
    else if (name === 'markdown') exportMd();
    else if (name === 'archive') exportArchive();
    else if (name === 'print') printNote('print');
    else if (name === 'pdf' || name === 'slidespdf') printNote(name);
    else if (name === 'html' || name === 'mhtml' || name === 'adoc' || name === 'docx' || name === 'tex' || name === 'slides' || name === 'pptx') exportPage(name);
    else if (name.indexOf('mode:') === 0) switchBase(name.slice(5));
  });
  /* ---------- 印刷・PDF ----------
     いまのメモを、プレビューと同じ整形した見た目で出す。履歴表示中は、見ている版を出す。
     ページの上に題名と最終編集の日時、下に印刷(作成)の日時とページ番号を入れる。 */
  const cssStr = v => '"' + String(v).replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  let printing = false;
  async function printNote(kind, target) {
    const n = target || cur();
    if (!n || printing) return;
    printing = true;
    const N = n.ops.length, k = !target && S.mode === 'history' ? Math.max(0, Math.min(N, S.rev)) : N;
    const text = k === N ? n.text : textAt(n, k);
    const op = k > 0 ? n.ops[k - 1] : null;
    const title = shownTitle(titleOf(text));
    // フロントマターに題名・著者・日付があれば、本文の先頭に出す。PDF の文書のタイトルは、窓の題名から付くので、その間だけ題名にする
    const meta = docMeta(text), winTitle = document.title;
    // フロントマターの目次・言語・用紙の大きさと向き
    const opts = docOpts(text), size = pageSizeCss(opts);
    // スライドの PDF(kind が 'slidespdf'): 区切り線で分けたスライドを、1枚ずつ 16:9 のページにする。題名・日時・ページ番号は入れない
    const slides = kind === 'slidespdf', pdf = kind === 'pdf' || slides;
    const area = $('printArea');
    area.classList.toggle('slides-print', slides);
    area.innerHTML = '<div class="md">' + (slides ? md(text, { slides: true }) : titleBlockHtml(meta, T('authorSep')) + md(text)) + '</div>';
    applyDocOpts(area.firstChild, slides ? Object.assign({}, opts, { toc: false }) : opts, 'ep-h-');
    document.title = meta.title || title;
    await hydrate(area, n.id, { light: true });
    const edited = (op ? T('printEdited', { when: fmtFull(op.t) }) : '') + (k !== N ? T('sep') + T('revNo', { k: baseOf(n) + k, n: baseOf(n) + N }) : '');
    const stampText = T(pdf ? 'printCreated' : 'printPrinted', { when: fmtFull(Date.now()) });
    const box = 'font-family: ' + getComputedStyle(document.body).fontFamily.replace(/[;{}]/g, '') + '; font-size: 8.5pt; color: #4A5468;';
    $('printPage').textContent = slides ? '@page { size: 254mm 142.875mm; margin: 0; background: #fff; }'
      : '@page { margin: 18mm 16mm; background: #fff;' + (size ? ' size: ' + size + ';' : '')
      + ' @top-left { content: ' + cssStr(title) + '; ' + box + ' }'
      + ' @top-right { content: ' + cssStr(edited) + '; ' + box + ' }'
      + ' @bottom-left { content: ' + cssStr(stampText) + '; ' + box + ' }'
      + ' @bottom-right { content: counter(page) " / " counter(pages); ' + box + ' } }';
    // 添付の画像が読み込まれるのを待つ(最長3秒)
    await Promise.race([
      Promise.all([...area.querySelectorAll('img')].map(img => (img.complete ? null : new Promise(r => { img.addEventListener('load', r, { once: true }); img.addEventListener('error', r, { once: true }); })))),
      new Promise(r => setTimeout(r, 3000))
    ]);
    if (slides) fitForExport(area.firstChild);
    try {
      if (pdf) {
        const r = await api.savePdf(title, slides ? {} : { paper: opts.paper, landscape: opts.landscape });
        if (r && r.status === 'saved') toast(T('pdfSaved', { path: r.path }));
        else if (r && r.status === 'failed') toast(T('pdfFailed'));
      } else {
        const r = await api.print({ paper: opts.paper, landscape: opts.landscape });
        if (r === 'failed') toast(T('printFailed'));
      }
    } catch (e) {
      toast(T(pdf ? 'pdfFailed' : 'printFailed'));
    } finally {
      area.classList.remove('slides-print');
      area.innerHTML = '';
      $('printPage').textContent = '';
      document.title = winTitle;
      printing = false;
    }
  }
  /* ---------- HTML・MHTML・AsciiDoc・Word・LaTeX ----------
     PDF と同じく、整形した本文(履歴表示中は見ている版)を書き出す。HTML・MHTML は、上に題名と最終編集の日時、下に作成の日時。
     kind: 'html'(画像を埋め込んだ HTML)、'mhtml'、'adoc'(AsciiDoc)、'docx'(Word)、'tex'(LaTeX)。
     HTML・MHTML: 画像は読み込めたものだけ cid:<ファイルID>@everpad にして、main.js がファイルの中に入れる。
     AsciiDoc・Word・LaTeX: 画像はファイル ID と大きさ(data-w・data-h)を持たせる。数式は中身を空にして、Word には MathML(data-mml)も付ける。
     図は、Word と LaTeX には PNG(data-png)にして持たせる
     (main.js の docexport.js が、本文を見出し・段落などの構造にしてから書き出す)。
     EverPad の外では開けないリンク(他のメモ・添付ファイル・相対パスなど)は、ただの文字にする */
  let pageBusy = false;
  async function exportPage(kind, target) {
    const n = target || cur();
    if (!n || pageBusy) return;
    pageBusy = true;
    try {
      const N = n.ops.length, k = !target && S.mode === 'history' ? Math.max(0, Math.min(N, S.rev)) : N;
      const text = k === N ? n.text : textAt(n, k);
      const op = k > 0 ? n.ops[k - 1] : null;
      const box = document.createElement('div');
      const meta = docMeta(text), opts = docOpts(text);
      // HTML・MHTML: フロントマターの題名・著者・日付と目次を本文の先頭に出す(AsciiDoc・Word・LaTeX は、meta と opts からそれぞれの形で書く)。
      // スライド(kind が 'slides'): 区切り線で分けたスライドだけを出す(画像・数式・図の扱いは HTML と同じ)
      // PowerPoint(kind が 'pptx')も、スライドに分けて、測った場所に置く(pptxexport.js)
      const pptx = kind === 'pptx', slides = kind === 'slides' || pptx, web = kind === 'html' || kind === 'mhtml' || kind === 'slides';
      box.innerHTML = slides ? md(text, { slides: true }) : (web ? titleBlockHtml(meta, T('authorSep')) : '') + md(text);
      if (web && kind !== 'slides') applyDocOpts(box, opts, 'ep-h-');   // 言語は、main.js が <html lang> に書く
      await Diagrams.render(box, { light: true });
      for (const el of box.querySelectorAll('.diagram[data-src]')) {
        el.removeAttribute('data-theme');
        if (!(kind === 'adoc' || kind === 'docx' || kind === 'tex' || pptx)) continue;
        const svg = el.querySelector('svg');
        const p = (kind === 'docx' || kind === 'tex' || pptx) && svg ? await Diagrams.toPng(svg) : null;
        if (p) { el.dataset.png = p.png; el.dataset.w = p.w; el.dataset.h = p.h; }
        if (!pptx) el.textContent = '';   // PowerPoint は、図の場所を測ってから消す
      }
      const plain = (el, prefix) => { const s = document.createElement('span'); s.className = el.classList.contains('att-file') ? 'att-file' : ''; s.textContent = (prefix || '') + el.textContent; el.replaceWith(s); };
      box.querySelectorAll('a.note-link, .link-other').forEach(el => plain(el));
      box.querySelectorAll('a.att-file').forEach(el => plain(el, '📎 '));
      // 画像: 読み込めるかを確かめる(最長3秒)。読めなかったものは「画像が見つかりません」にする
      const imgs = [...box.querySelectorAll('img[data-att]')];
      await Promise.race([
        Promise.all(imgs.map(img => new Promise(r => {
          img.removeAttribute('loading');
          img.addEventListener('load', () => r(), { once: true });
          img.addEventListener('error', () => { img.replaceWith(missingEl(img.alt)); r(); }, { once: true });
          img.src = api.fileUrl(n.id, img.dataset.att);
        }))),
        new Promise(r => setTimeout(r, 3000))
      ]);
      if (slides) fitForExport(box, pptx ? pptxLayout : null);
      if (pptx) box.querySelectorAll('.diagram[data-src]').forEach(el => { el.textContent = ''; });
      const doc = kind === 'adoc' || kind === 'docx' || kind === 'tex' || pptx;
      box.querySelectorAll('img[data-att]').forEach(img => {
        if (!img.complete || !img.naturalWidth) { img.replaceWith(missingEl(img.alt)); return; }
        if (doc) { img.dataset.w = img.naturalWidth; img.dataset.h = img.naturalHeight; img.removeAttribute('src'); return; }
        // 縦横の比(--ar): HTML に幅(<img width>)を書いた縦に長い画像が、高さの上限で横に伸びないように(styles.css の .md img.att-img)
        img.style.setProperty('--ar', String(img.naturalWidth / img.naturalHeight));
        if (img.hasAttribute('width')) img.classList.add('sized');
        img.src = 'cid:' + img.dataset.att + '@everpad';
        img.removeAttribute('data-att');
      });
      if (doc) {
        box.querySelectorAll('.math[data-tex]').forEach(el => {
          if ((kind === 'docx' || pptx) && !el.classList.contains('math-error') && typeof katex !== 'undefined') {
            const display = el.classList.contains('math-display');
            try { el.dataset.mml = katex.renderToString(el.dataset.tex, Object.assign({}, MATH_OPTS, { output: 'mathml', displayMode: display })); } catch (err) { el.classList.add('math-error'); }
          }
          el.textContent = '';
        });
      }
      const head = (op ? T('printEdited', { when: fmtFull(op.t) }) : '') + (k !== N ? T('sep') + T('revNo', { k: baseOf(n) + k, n: baseOf(n) + N }) : '');
      const r = await api.exportPage(n.id, { title: shownTitle(titleOf(text)), head: head, foot: T('printCreated', { when: fmtFull(Date.now()) }), bodyHtml: box.innerHTML, meta: meta, opts: Object.assign({ tocTitle: tocLabel(opts.lang) }, opts),
        // PowerPoint の文字のフォント: 画面で測ったときのフォント(本文のフォントの最初の名前)
        font: (getComputedStyle(document.body).fontFamily.split(',')[0] || '').replace(/["']/g, '').trim() }, kind);
      if (r && r.status === 'saved') toast(T(kind + 'Saved', { path: r.path }));
      else if (r && r.status === 'failed') toast(T(kind + 'Failed'));
    } catch (e) {
      toast(T(kind + 'Failed'));
    } finally {
      pageBusy = false;
    }
  }
  /* ---------- スライドショー(「表示」→「スライドショー」) ----------
     本文(履歴の表示中は見ている版)を区切り線で分けたスライドを、全画面にして1枚ずつ出す(marp: true が無いメモでも使える)。
     今見ている所(「テキスト」ではカーソルの行)のスライドから始める。色はプレビューと同じ(メモの色の設定も使う)。
     → ↓ PageDown Space Enter・クリック・ホイールを下で次、← ↑ PageUp Backspace・ホイールを上で前、Home・End で最初・最後、Esc で終わる。
     2秒ほどマウスを動かさないと、マウスの矢印とスライドの番号を隠す */
  let slideShow = null;
  // 今見ている所の、元の文の行
  function viewLine() {
    if (S.mode === 'edit') { const ed = $('editor'); return ed.value.slice(0, ed.selectionStart).split('\n').length - 1; }
    const sc = viewEl();
    return yToLine(domAnchors(sc), sc.scrollTop + 1);
  }
  function startShow() {
    const n = cur();
    if (!n || slideShow || !$('modal').hidden || printing) return;
    if (pe.box) peClose();
    stop();
    const N = n.ops.length, k = S.mode === 'history' ? Math.max(0, Math.min(N, S.rev)) : N;
    const text = k === N ? n.text : textAt(n, k);
    const html = md(text, { slides: true, lines: true });
    if (!html) { toast(T('showEmpty')); return; }
    const box = document.createElement('div');
    box.className = 'show';
    box.tabIndex = -1;
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', T('mShow'));
    box.innerHTML = '<div class="md">' + html + '</div><div class="show-no" aria-live="polite"></div>';
    for (const v of ['--surface', '--fg', '--fg-2', '--surface-2', '--line']) { const x = $('preview').style.getPropertyValue(v); if (x) box.style.setProperty(v, x); }
    applyDocOpts(box.firstChild, Object.assign({}, docOpts(text), { toc: false }), 'show-h-');
    const slides = [...box.firstChild.children].filter(x => x.classList.contains('slide'));
    const line = viewLine();
    let i = 0;
    slides.forEach((s, j) => { if (+s.dataset.from <= line) i = j; });
    slideShow = { box: box, slides: slides, i: -1, back: document.activeElement, idle: null, wheelAt: 0 };
    document.body.appendChild(box);
    const drawn = hydrate(box, n.id);
    showGo(i);
    box.querySelectorAll('img').forEach(img => img.addEventListener('load', () => { if (slideShow && slideShow.box === box) fitSlide(slideShow.slides[slideShow.i], false); }));
    Promise.resolve(drawn).then(() => { if (slideShow && slideShow.box === box) fitSlide(slideShow.slides[slideShow.i], false); });
    showActive();
    box.focus();
    window.addEventListener('keydown', showKey, true);
    box.addEventListener('mousemove', showActive);
    box.addEventListener('click', e => { e.preventDefault(); showGo(slideShow.i + 1); });
    box.addEventListener('contextmenu', e => { e.preventDefault(); showGo(slideShow.i - 1); });
    box.addEventListener('wheel', e => {
      e.preventDefault();
      const now = Date.now();
      if (now - slideShow.wheelAt < 350 || !e.deltaY) return;
      slideShow.wheelAt = now;
      showGo(slideShow.i + (e.deltaY > 0 ? 1 : -1));
    }, { passive: false });
    api.showFullScreen(true).catch(() => {});
  }
  function showGo(k) {
    if (!slideShow) return;
    const i = Math.max(0, Math.min(slideShow.slides.length - 1, k));
    if (i === slideShow.i) return;
    slideShow.i = i;
    slideShow.slides.forEach((s, j) => s.classList.toggle('cur', j === i));
    fitSlide(slideShow.slides[i], false);
    slideShow.box.querySelector('.show-no').textContent = (i + 1) + ' / ' + slideShow.slides.length;
  }
  // マウスを動かしたら、矢印と番号を出して、2秒後にまた隠す
  function showActive() {
    if (!slideShow) return;
    slideShow.box.classList.remove('idle');
    clearTimeout(slideShow.idle);
    slideShow.idle = setTimeout(() => { if (slideShow) slideShow.box.classList.add('idle'); }, 2000);
  }
  function showKey(e) {
    if (!slideShow) return;
    const k = e.key;
    if (e.ctrlKey || e.metaKey || e.altKey || /^F\d+$/.test(k)) return;   // メニューのキー(F5・F11 など)はそのまま通す
    if (k === 'ArrowRight' || k === 'ArrowDown' || k === 'PageDown' || k === ' ' || k === 'Enter') showGo(slideShow.i + 1);
    else if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'PageUp' || k === 'Backspace') showGo(slideShow.i - 1);
    else if (k === 'Home') showGo(0);
    else if (k === 'End') showGo(slideShow.slides.length - 1);
    else if (k === 'Escape') endShow();
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  function endShow() {
    if (!slideShow) return;
    const s = slideShow;
    slideShow = null;
    clearTimeout(s.idle);
    window.removeEventListener('keydown', showKey, true);
    s.box.remove();
    api.showFullScreen(false).catch(() => {});
    // スライドの形のプレビューなら、終えたスライドが見えるようにする
    const from = s.slides[s.i] && s.slides[s.i].dataset.from;
    const card = S.mode === 'preview' && from != null && $('preview').querySelector('.slide[data-from="' + from + '"]');
    if (card) card.scrollIntoView({ block: 'nearest' });
    if (s.back && s.back.isConnected && s.back.focus) s.back.focus({ preventScroll: true });
  }
  /* ---------- 画面の上に出す小さな窓 ---------- */
  let modalBack = null;
  let modalOnClose = null;   // 閉じるときに呼ぶ(キーボードショートカットの割り当てをやめるなど)
  /* opts: { wide(広い窓), foot(「閉じる」の代わりに下に出すボタンなど), focus(最初に入力する場所) } */
  function openModal(title, body, onClose, opts) {
    if (modalOnClose) { const f = modalOnClose; modalOnClose = null; f(); }
    modalOnClose = onClose || null;
    modalBack = document.activeElement;
    $('modalTitle').textContent = title;
    const b = $('modalBody'); b.textContent = ''; b.appendChild(body);
    const o = opts || {};
    $('modal').classList.toggle('wide', !!o.wide);
    $('modal').classList.toggle('full', !!o.full);
    const foot = $('modalClose').parentElement;
    foot.querySelectorAll('.modal-extra').forEach(x => x.remove());
    $('modalClose').hidden = !!o.foot;
    if (o.foot) { o.foot.classList.add('modal-extra'); foot.prepend(o.foot); }
    $('modal').hidden = false;
    (o.focus || $('modalClose')).focus();
  }
  function closeModal() {
    if ($('modal').hidden) return;
    if (modalOnClose) { const f = modalOnClose; modalOnClose = null; f(); }
    $('modal').hidden = true;
    $('modal').classList.remove('wide', 'full');
    $('modalClose').parentElement.querySelectorAll('.modal-extra').forEach(x => x.remove());
    $('modalClose').hidden = false;
    $('modalBody').textContent = '';
    if (modalBack && modalBack.focus) modalBack.focus({ preventScroll: true });
  }
  $('modalClose').addEventListener('click', closeModal);
  // 外側を押したら閉じる。中で押して外で離したとき(文字の選択や図のドラッグ)は閉じない
  let modalDown = null;
  $('modal').addEventListener('mousedown', e => { modalDown = e.target; });
  $('modal').addEventListener('click', e => { if (e.target === $('modal') && modalDown === $('modal')) closeModal(); modalDown = null; });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('modal').hidden) { e.preventDefault(); e.stopPropagation(); closeModal(); } }, true);
  const el = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; };
  const fmtSize = b => (b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(1) + ' KB' : (b / 1048576).toFixed(1) + ' MB');

  /* ---------- プロパティ: いま開いているメモの情報と、実体のファイル ---------- */
  async function showProps(target) {
    const n = target || cur();
    if (!n) return;
    // 書き込み待ちの編集と本文(.md)を先に書き出して、ファイルの大きさを最新にする
    await flush();
    if (textDirty.has(n.id)) { textDirty.delete(n.id); try { await api.saveText(n.id, n.text); } catch (e) { /* .md は控え */ } }
    let info = null;
    try { info = await api.noteInfo(n.id); } catch (e) { info = null; }
    if (!info || !S.notes.includes(n) || (!target && cur() !== n)) return;
    const t = el('table', 'props');
    const row = (label, ...cells) => { const tr = el('tr'); tr.appendChild(el('th', '', label)); const td = el('td'); cells.forEach(c => td.appendChild(typeof c === 'string' ? document.createTextNode(c) : c)); tr.appendChild(td); t.appendChild(tr); };
    const fileCell = (p, sub, kind, exists) => {
      const box = el('div');
      box.appendChild(el('div', 'path', p));
      if (sub) box.appendChild(el('div', 'sub', sub));
      if (exists) {
        const acts = el('div', 'acts');
        const reveal = el('button', 'btn', T('propReveal')); reveal.type = 'button'; reveal.addEventListener('click', () => api.revealNote(n.id, kind));
        const copy = el('button', 'btn', T('propCopy')); copy.type = 'button'; copy.addEventListener('click', async () => { try { await api.copyText(p); toast(T('propCopied')); } catch (e) { /* 何もしない */ } });
        acts.append(reveal, copy); box.appendChild(acts);
      }
      return box;
    };
    const stats = textStats(n.text);
    row(T('propName'), clipTitle(titleLong(n.text)));   // 一覧の60文字で切らず、全体を出す
    row(T('propId'), el('span', 'path', n.id));
    row(T('propCreated'), fmtFull(n.c));
    row(T('propEdited'), fmtFull(n.ops.length ? n.ops[n.ops.length - 1].t : n.c));
    if (n.imported) row(T('propImported'), fmtFull(n.imported));
    row(T('propVersions'), (baseOf(n) + n.ops.length).toLocaleString('en-US'));
    row(T('propReadOnly'), T(isRO(n) ? 'propRoOn' : 'propRoOff'));
    // 古い履歴を削除したメモは、見られる履歴の範囲と、削除した日時を出す(版数と、見られる版の数が違うことを示す)
    if (baseOf(n)) row(T('propHistory'), T('propHistoryVal', { from: baseOf(n) + 1, to: baseOf(n) + n.ops.length, b: baseOf(n), when: n.pruned ? fmtFull(n.pruned) : '' }));
    row(T('propChars'), stats.chars.toLocaleString('en-US'));
    row(T('propWords'), stats.words.toLocaleString('en-US'));
    row(T('propLines'), stats.lines.toLocaleString('en-US'));
    row(T('propJsonl'), fileCell(info.jsonl.path, info.jsonl.size != null ? fmtSize(info.jsonl.size) : T('propNotYet'), 'jsonl', info.jsonl.size != null));
    row(T('propMd'), fileCell(info.md.path, info.md.size != null ? fmtSize(info.md.size) : T('propNotYet'), 'md', info.md.size != null));
    if (info.files.exists) row(T('propFiles'), fileCell(info.files.path, T('propFilesVal', { n: info.files.count, size: fmtSize(info.files.total) }), 'files', true));
    else row(T('propFiles'), T('propNone'));
    const linkRow = el('div', 'acts');
    const copyLink = el('button', 'btn', T('propCopyLink')); copyLink.type = 'button';
    copyLink.addEventListener('click', async () => { try { await api.copyText('[' + (linkText(shownTitle(titleOf(n.text))) || n.id) + '](note:' + n.id + ')'); toast(T('linkCopied')); } catch (e) { /* 何もしない */ } });
    linkRow.appendChild(copyLink);
    const body = el('div'); body.append(t, linkRow);
    openModal(T('propTitle'), body);
  }

  $('noteList').addEventListener('click', e => { const b = e.target.closest('.note[data-id]'); if (!b) return; select(b.dataset.id); closeSide(); });
  async function sortMenu(x, y) {
    let k = null;
    try { k = await api.listSortMenu(x, y); } catch (err) { k = null; }
    if (k && k.startsWith('sort:')) setListSort(k.slice(5));
  }
  $('noteList').addEventListener('contextmenu', e => { if (e.target.closest('.note[data-id]')) return; e.preventDefault(); sortMenu(e.clientX, e.clientY); });
  $('listSort').addEventListener('click', () => { const r = $('listSort').getBoundingClientRect(); sortMenu(r.left, r.bottom); });

  /* ---------- 左の一覧(と検索結果)の右クリックメニュー ----------
     今開いているメモとは関係なく、右クリックしたメモに対して操作する。メニューを開いている間は、その行に枠を付ける。
     アプリケーションキー(Shift+F10)でも出る(フォーカスのある行が対象) */
  document.addEventListener('contextmenu', async e => {
    const row = e.target.closest && e.target.closest('#noteList .note[data-id], #resList .hit[data-id]');
    if (!row) return;
    e.preventDefault();
    const id = row.dataset.id, n = S.notes.find(x => x.id === id);
    if (!n) return;
    document.querySelectorAll('.ctx-target').forEach(x => x.classList.remove('ctx-target'));
    row.classList.add('ctx-target');
    let action = null;
    try { action = await api.noteMenu(shownTitle(n.loaded ? titleOf(n.text) : n.title), isRO(n), bmHas(id)); } catch (err) { action = null; }
    row.classList.remove('ctx-target');
    if (action) noteAction(action, id);
  });
  async function noteAction(action, id) {
    if (action === 'open') { openNoteById(id, 'noteDeleted'); return; }
    if (action === 'delete') { deleteNote(id); return; }
    if (action === 'readonly') { toggleReadOnly(id); return; }
    if (action === 'bookmark') { bmToggleNote(id); return; }
    if (action === 'copyLink') {
      const n = S.notes.find(x => x.id === id);
      if (!n) return;
      try { await api.copyText('[' + (linkText(shownTitle(n.loaded ? titleOf(n.text) : n.title)) || id) + '](note:' + id + ')'); toast(T('linkCopied')); } catch (err) { /* 何もしない */ }
      return;
    }
    // プロパティ・エクスポートは中身が要るので、開いていないメモは読み込む(最近見たメモには記録しない)
    const n = await ensureLoaded(id);
    if (!n) { toast(T('loadFailed')); return; }
    if (action === 'props') showProps(n);
    else if (action === 'exportText') exportNote(n);
    else if (action === 'exportMd') exportMd(n);
    else if (action === 'exportPdf') printNote('pdf', n);
    else if (action === 'exportHtml') exportPage('html', n);
    else if (action === 'exportMhtml') exportPage('mhtml', n);
    else if (action === 'exportAdoc') exportPage('adoc', n);
    else if (action === 'exportDocx') exportPage('docx', n);
    else if (action === 'exportTex') exportPage('tex', n);
    else if (action === 'exportSlides') exportPage('slides', n);
    else if (action === 'exportSlidesPdf') printNote('slidespdf', n);
    else if (action === 'exportPptx') exportPage('pptx', n);
    else if (action === 'exportArchive') exportArchive(n);
  }

  /* ---------- ブックマーク ----------
     左の欄の「ブックマーク」タブに、保存先の .everpad-bookmarks.json のツリー(形と操作は renderer/bmtree.js)を出す。
     メモは今の題名で出し、削除したメモは「(削除されたメモ)」として残す(ごみ箱から戻せば、また開ける)。
     変えるたびに、ツリーを丸ごと main.js に送って書く。読み取り専用で開いているときは、見る・開くだけ。
     フォルダの開け閉めと、最後に使ったフォルダは、パソコンごとの見え方なので、保存先ごとに localStorage に置く。
     ほかのアプリから戻ったとき(保存先を読み直すとき)に、ほかの EverPad が書き換えていれば読み直す */
  const BM_DRAG = 'application/x-everpad-bookmark';
  const BM_FOLDER_SVG = '<svg class="bm-ic bm-ic-f" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h4l2 2h7A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/></svg>';
  // フォルダを開け閉めする三角(開いているときは CSS で90度回す)
  const BM_TW_SVG = '<svg viewBox="0 0 16 16"><path d="M5 2.5 12 8l-7 5.5z"/></svg>';
  const BM_NOTE_SVG = '<svg class="bm-ic bm-ic-n" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm7 1.5V9h5.5z"/></svg>';
  const bmOpenKey = () => 'everpad:bmOpen:' + S.dir;
  const bmLastKey = () => 'everpad:bmLast:' + S.dir;
  let bmOpen = new Set();          // 開いているフォルダの ID
  let bmSel = null;                // 選んでいる項目の key('n:<ID>' か 'f:<ID>')
  let bmEditing = null;            // 名前を変えているフォルダの ID
  let bmDrag = null;               // ドラッグしている項目の key
  let bmHover = { id: null, t: 0 };   // ドラッグ中に、閉じたフォルダの上で止まっているとき(少しすると開く)
  let bmPending = 0, bmSaving = Promise.resolve(), bmStarOn = null;
  const bmTree = () => $('bmTree');
  const bmItems = () => [...bmTree().querySelectorAll('li[role="treeitem"]')];   // 見えている項目(閉じたフォルダの中は作らない)
  const bmLi = key => bmItems().find(li => li.dataset.key === key) || null;
  const bmShown = () => !$('bmPane').hidden;
  const bmHas = id => !!(S.bmReady && id && BmTree.hasNote(S.bm, id));
  function bmTitleOf(id) {
    const n = S.notes.find(x => x.id === id);
    return n ? shownTitle(n.loaded ? titleOf(n.text) : n.title) : null;
  }
  function bmFolderName(id) {
    const h = id ? BmTree.find(S.bm, 'f:' + id) : null;
    return h ? h.item.name || T('bmNoName') : T('bmTop');
  }
  function bmLoadOpen() {
    try { const a = JSON.parse(localStorage.getItem(bmOpenKey()) || '[]'); bmOpen = new Set(Array.isArray(a) ? a.filter(x => typeof x === 'string') : []); } catch (e) { bmOpen = new Set(); }
  }
  function bmSaveOpen() { try { localStorage.setItem(bmOpenKey(), JSON.stringify([...bmOpen].slice(-2000))); } catch (e) { /* 覚えられなくても動く */ } }
  function bmLastFolder() {
    let id = null;
    try { id = localStorage.getItem(bmLastKey()); } catch (e) { id = null; }
    return id && BmTree.find(S.bm, 'f:' + id) ? id : null;
  }
  function bmSetLast(id) { try { if (id) localStorage.setItem(bmLastKey(), id); else localStorage.removeItem(bmLastKey()); } catch (e) { /* 覚えられなくても動く */ } }

  /* 左の欄のタブ: 'notes'(メモの一覧と検索)か 'bm'(ブックマーク)。どちらを出していたかは次に起動したときも使う */
  function setSideTab(tab, persist) {
    const bm = tab === 'bm';
    $('tabNotes').setAttribute('aria-selected', String(!bm));
    $('tabBm').setAttribute('aria-selected', String(bm));
    $('tabNotes').tabIndex = bm ? -1 : 0;
    $('tabBm').tabIndex = bm ? 0 : -1;
    $('notesPane').hidden = bm;
    $('bmPane').hidden = !bm;
    if (bm && S.bmReady) renderBm();
    if (persist) { try { localStorage.setItem('everpad:sideTab', bm ? 'bm' : 'notes'); } catch (e) { /* 無くても動く */ } }
  }
  $('sideTabs').addEventListener('click', e => { const b = e.target.closest('button[data-pane]'); if (b) setSideTab(b.dataset.pane, true); });
  $('sideTabs').addEventListener('keydown', e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = bmShown() ? 'notes' : 'bm';
    setSideTab(next, true);
    $(next === 'bm' ? 'tabBm' : 'tabNotes').focus();
  });
  // 「ブックマークを表示」(Ctrl+Shift+O): 左の欄を出して、ブックマークのタブにし、ツリーに移る
  function bmShowPane() {
    showSide();
    setSideTab('bm', true);
    const li = bmItems().find(x => x.tabIndex === 0);
    if (li) li.focus(); else $('bmAddBtn').focus();
  }

  async function bmInit() {
    bmLoadOpen();
    let tab = 'notes';
    try { tab = localStorage.getItem('everpad:sideTab') === 'bm' ? 'bm' : 'notes'; } catch (e) { /* メモの一覧 */ }
    setSideTab(tab, false);
    await bmReload(true);
  }
  /* 保存先から読み直す(force でなければ、ファイルが変わっていたときだけ)。名前の変更・ドラッグ・書き込みの途中は、次の機会にする */
  async function bmReload(force) {
    if (!force && (bmEditing || bmDrag || bmPending)) return;
    let r = null;
    try { r = await api.bmLoad(); } catch (e) { r = null; }
    if (!r || !r.data) return;
    if (!force && (r.mtime === S.bmMtime || bmEditing || bmDrag || bmPending)) return;
    S.bm = r.data;
    S.bmMtime = r.mtime;
    S.bmReady = true;
    if (r.bad && force) toast(T('bmBadFile'), 8000);
    bmSync();
  }
  /* ツリーを変えて、書く。変えられないとき(読み取り専用・同じツリー)は false */
  function bmCommit(next) {
    if (!S.bmReady || !next || next === S.bm) return false;
    if (S.dirRO) { toast(T('bmRo')); return false; }
    S.bm = next;
    bmSync();
    bmPending++;
    bmSaving = bmSaving.then(async () => {
      let r = null;
      try { r = await api.bmSave(S.bm); } catch (e) { r = null; }
      if (r && r.ok) S.bmMtime = r.mtime;
      else toast(T(r === 'readonly' ? 'bmRo' : 'bmSaveFailed'));
    }).finally(() => { bmPending--; });
    return true;
  }
  /* 今のメモがブックマークに入っているか(★)と、ツリーを画面に合わせる。メモの一覧を作り直すたびにも呼ぶ(題名・開いているメモ) */
  function bmSync() {
    if (!S.bmReady) return;
    updateStar();
    if (bmShown()) renderBm();
  }
  function updateStar() {
    const on = bmHas(S.active);
    const k = KEYD.bookmark ? ' (' + KEYD.bookmark + ')' : '';
    const star = $('bmStar'), t = T(on ? 'bmStarEdit' : 'bmStarAdd', { k: k });
    star.setAttribute('aria-pressed', String(on));
    star.title = t;
    star.setAttribute('aria-label', t);
    const add = $('bmAddBtn');
    add.textContent = T(on ? 'bmAddedBtn' : 'bmAddBtn');
    add.title = T(on ? 'bmAddedBtnTitle' : 'bmAddBtnTitle', { k: k });
    add.disabled = !S.active || (!on && S.dirRO);
    $('bmFolderBtn').disabled = S.dirRO;
    if (on !== bmStarOn) { bmStarOn = on; sendUiState(); }
  }
  function renderBm() {
    if (bmEditing) return;   // 名前を変えている欄を消さない(終わったら作り直す)
    const ul = bmTree(), ro = S.dirRO, top = ul.scrollTop;
    const hadFocus = ul.contains(document.activeElement);
    ul.textContent = '';
    (function walk(list, lv, parent) {
      for (const it of list) {
        const key = BmTree.keyOf(it);
        const li = document.createElement('li');
        li.setAttribute('role', 'treeitem');
        li.setAttribute('aria-level', String(lv + 1));
        li.dataset.key = key;
        li.tabIndex = -1;
        li.draggable = !ro;
        if (key === bmDrag) li.classList.add('dragging');
        const row = document.createElement('div');
        row.className = 'bm-row';
        row.style.setProperty('--lv', String(lv));
        const open = !!it.f && bmOpen.has(it.f);
        row.innerHTML = '<span class="bm-tw" aria-hidden="true">' + (it.f ? BM_TW_SVG : '') + '</span>' + (it.f ? BM_FOLDER_SVG : BM_NOTE_SVG) + '<span class="bm-nm"></span>';
        let name;
        if (it.f) {
          li.setAttribute('aria-expanded', String(open));
          name = it.name || T('bmNoName');
        } else {
          const t = bmTitleOf(it.n);
          if (t == null) li.classList.add('gone');
          if (it.n === S.active) { li.classList.add('cur'); li.setAttribute('aria-current', 'true'); }
          name = t == null ? T('bmGone') : t;
        }
        row.querySelector('.bm-nm').textContent = name;
        row.title = name;
        if (it.n) row.dataset.id = it.n;   // 長い題名の全体を出すのに使う
        li.appendChild(row);
        if (open && it.items.length) {
          const g = document.createElement('ul');
          g.setAttribute('role', 'group');
          walk(it.items, lv + 1, g);
          li.appendChild(g);
        }
        parent.appendChild(li);
      }
    })(S.bm.items, 0, ul);
    if (bmSel && !BmTree.find(S.bm, bmSel)) bmSel = null;
    const items = bmItems();
    let tab = bmSel ? items.find(li => li.dataset.key === bmSel) : null;
    if (!tab) tab = items.find(li => li.classList.contains('cur')) || items[0] || null;
    for (const li of items) li.setAttribute('aria-selected', String(!!bmSel && li.dataset.key === bmSel));
    if (tab) tab.tabIndex = 0;
    ul.scrollTop = top;
    const empty = !S.bm.items.length;
    $('bmEmpty').hidden = !empty;
    if (empty) $('bmEmpty').textContent = T('bmEmpty', { k: KEYD.bookmark || '' });
    if (hadFocus && tab) tab.focus({ preventScroll: true });
  }
  // 項目を選ぶ(作り直さずに、選んだ印とキーで移る先だけを変える)。focus なら、その項目に移る
  function bmSelect(key, focus) {
    bmSel = key;
    for (const li of bmItems()) {
      const on = li.dataset.key === key;
      li.setAttribute('aria-selected', String(on));
      li.tabIndex = on ? 0 : -1;
      if (on && focus) { li.focus(); li.scrollIntoView({ block: 'nearest' }); }
    }
  }
  function bmFocusSel() { const li = bmSel && bmLi(bmSel); if (li) { li.focus(); li.scrollIntoView({ block: 'nearest' }); } }
  function bmToggle(id, open) {
    const on = open === undefined ? !bmOpen.has(id) : open;
    if (on) bmOpen.add(id); else bmOpen.delete(id);
    bmSaveOpen();
    renderBm();
  }
  // メモを、入っているフォルダをすべて開いて見せ、選ぶ
  function bmReveal(id, focus) {
    const h = BmTree.find(S.bm, 'n:' + id);
    if (!h) return;
    for (const f of h.path) bmOpen.add(f.f);
    bmSaveOpen();
    bmSel = 'n:' + id;
    renderBm();
    if (focus) bmFocusSel(); else { const li = bmLi(bmSel); if (li) li.scrollIntoView({ block: 'nearest' }); }
  }
  function bmOpenNote(id) { openNoteById(id, 'noteDeleted'); }

  /* メモをブックマークに入れる(folder を省くと、最後に使ったフォルダ。無ければいちばん上) */
  function bmAddNote(id, folder) {
    const to = folder !== undefined ? folder : bmLastFolder();
    if (!bmCommit(BmTree.addNote(S.bm, id, to))) return false;
    toast(T('bmAdded', { title: bmTitleOf(id) || '', folder: bmFolderName(to) }));
    if (bmShown()) bmReveal(id);
    return true;
  }
  // 一覧の右クリックの「ブックマークに追加」・「ブックマークから外す」
  function bmToggleNote(id) {
    if (!S.bmReady) return;
    if (!BmTree.hasNote(S.bm, id)) { bmAddNote(id); return; }
    if (bmCommit(BmTree.remove(S.bm, 'n:' + id))) toast(T('bmRemoved', { title: bmTitleOf(id) || T('bmGone') }));
  }
  /* 題名の横の ☆(と Ctrl+D): 入っていなければ入れる。入っていれば、入れるフォルダを選び直すか外すメニューを出す */
  async function bmStar() {
    const n = cur();
    if (!n || !S.bmReady) return;
    if (S.dirRO) { toast(T('bmRo')); return; }
    const f = BmTree.folderOf(S.bm, n.id);
    if (f === undefined) { bmAddNote(n.id); return; }
    const r = $('bmStar').getBoundingClientRect();
    let act = null;
    try { act = await api.bmStarMenu({ folders: BmTree.folders(S.bm), cur: f || '', x: r.left, y: r.bottom }); } catch (e) { act = null; }
    if (!act || !BmTree.hasNote(S.bm, n.id)) return;
    const title = bmTitleOf(n.id) || '';
    if (act === 'remove') { if (bmCommit(BmTree.remove(S.bm, 'n:' + n.id))) toast(T('bmRemoved', { title: title })); return; }
    if (act.indexOf('move:') !== 0) return;
    const to = act.slice(5) || null;
    if (to === f) return;
    if (bmCommit(BmTree.move(S.bm, 'n:' + n.id, to, null))) {
      bmSetLast(to);
      toast(T('bmMoved', { title: title, folder: bmFolderName(to) }));
      if (bmShown()) bmReveal(n.id);
    }
  }
  $('bmStar').addEventListener('click', bmStar);
  // 「☆ このメモを追加」: 選んでいるフォルダ(メモを選んでいれば、そのメモのフォルダ)に入れる。もう入っていれば、ツリーの中で示す
  $('bmAddBtn').addEventListener('click', () => {
    const n = cur();
    if (!n || !S.bmReady) return;
    if (BmTree.hasNote(S.bm, n.id)) { bmReveal(n.id, true); return; }
    const h = bmSel ? BmTree.find(S.bm, bmSel) : null;
    const to = h ? (h.item.f ? h.item.f : h.folder ? h.folder.f : null) : undefined;
    if (bmAddNote(n.id, to) && to !== undefined) bmSetLast(to);
  });
  /* 新しいフォルダ: near(key)がフォルダならその中の最後、メモならその次、無ければいちばん上の最後。作ったら名前を変える欄を開く */
  function bmNewFolder(near) {
    if (!S.bmReady) return;
    if (S.dirRO) { toast(T('bmRo')); return; }
    const h = near ? BmTree.find(S.bm, near) : null;
    let parent = null, index = null;
    if (h && h.item.f) { parent = h.item.f; bmOpen.add(parent); bmSaveOpen(); }
    else if (h) { parent = h.folder ? h.folder.f : null; index = h.index + 1; }
    const r = BmTree.addFolder(S.bm, parent, T('bmNewFolder'), index);
    if (!r.id) return;
    bmSel = 'f:' + r.id;
    if (bmCommit(r.tree)) bmRename(r.id);
  }
  $('bmFolderBtn').addEventListener('click', () => bmNewFolder(bmSel));
  /* フォルダの名前を、その行の中で変える(Enter で決める、Esc でやめる、ほかをクリックしても決める) */
  function bmRename(id) {
    if (S.dirRO) { toast(T('bmRo')); return; }
    if (!bmShown()) setSideTab('bm', true);
    const h = BmTree.find(S.bm, 'f:' + id);
    if (!h) return;
    for (const f of h.path) bmOpen.add(f.f);
    bmSel = 'f:' + id;
    renderBm();
    const li = bmLi('f:' + id);
    if (!li) return;
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.value = h.item.name;
    inp.maxLength = BmTree.MAX_NAME;
    inp.spellcheck = false;
    inp.setAttribute('aria-label', T('bmFolderName'));
    li.querySelector('.bm-nm').replaceWith(inp);
    li.draggable = false;
    bmEditing = id;
    inp.focus();
    inp.select();
    let done = false;
    const finish = ok => {
      if (done) return;
      done = true;
      bmEditing = null;
      const cur0 = BmTree.find(S.bm, 'f:' + id);
      if (!(ok && cur0 && BmTree.cleanName(inp.value) !== cur0.item.name && bmCommit(BmTree.rename(S.bm, id, inp.value)))) renderBm();
      bmFocusSel();
    };
    inp.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    inp.addEventListener('blur', () => finish(true));
    for (const t of ['click', 'mousedown', 'dblclick']) inp.addEventListener(t, e => e.stopPropagation());
  }
  /* 外す・削除する(フォルダは中身ごと。中身があれば先に確かめる)。選んでいた印は、次の項目(無ければ前の項目)に移す */
  async function bmDeleteItem(key) {
    if (S.dirRO) { toast(T('bmRo')); return; }
    const h = BmTree.find(S.bm, key);
    if (!h) return;
    if (h.item.f) {
      const c = BmTree.contents(S.bm, h.item.f);
      if ((c.notes || c.folders) && !(await api.bmConfirmDelete(h.item.name || T('bmNoName'), c.notes, c.folders))) return;
    }
    const items = bmItems(), i = items.findIndex(li => li.dataset.key === key), gone = items[i];
    const nb = gone ? items.slice(i + 1).find(x => !gone.contains(x)) || items[i - 1] : null;
    const hadFocus = bmTree().contains(document.activeElement);
    bmSel = nb ? nb.dataset.key : null;
    if (!bmCommit(BmTree.remove(S.bm, key))) return;
    if (!h.item.f) toast(T('bmRemoved', { title: bmTitleOf(h.item.n) || T('bmGone') }));
    if (hadFocus) bmFocusSel();
  }

  bmTree().addEventListener('click', e => {
    const li = e.target.closest('li[role="treeitem"]');
    if (!li || bmEditing) return;
    const key = li.dataset.key;
    bmSelect(key);
    if (key.indexOf('f:') === 0) { bmToggle(key.slice(2)); bmFocusSel(); }
    else bmOpenNote(key.slice(2));
  });
  bmTree().addEventListener('keydown', e => {
    if (bmEditing || e.target.tagName === 'INPUT' || e.altKey || e.ctrlKey || e.metaKey) return;
    const li = e.target.closest('li[role="treeitem"]');
    if (!li) return;
    const items = bmItems(), i = items.indexOf(li), key = li.dataset.key, fid = key.indexOf('f:') === 0 ? key.slice(2) : null;
    let to = null;
    if (e.key === 'ArrowDown') to = items[i + 1];
    else if (e.key === 'ArrowUp') to = items[i - 1];
    else if (e.key === 'Home') to = items[0];
    else if (e.key === 'End') to = items[items.length - 1];
    else if (e.key === 'ArrowRight') { if (fid && !bmOpen.has(fid)) { bmToggle(fid, true); bmFocusSel(); } else if (fid) to = li.querySelector('li[role="treeitem"]'); }
    else if (e.key === 'ArrowLeft') { if (fid && bmOpen.has(fid)) { bmToggle(fid, false); bmFocusSel(); } else to = li.parentElement.closest('li[role="treeitem"]'); }
    else if (e.key === 'Enter') { if (fid) { bmToggle(fid); bmFocusSel(); } else bmOpenNote(key.slice(2)); }
    else if (e.key === 'F2') { if (fid) bmRename(fid); }
    else if (e.key === 'Delete') bmDeleteItem(key);
    else return;
    e.preventDefault();
    if (to) bmSelect(to.dataset.key, true);
  });
  // ツリーの上でフォーカスを受けたら(Tab で入ったとき)、その項目を選んだことにする
  bmTree().addEventListener('focusin', e => {
    const li = e.target.closest && e.target.closest('li[role="treeitem"]');
    if (li && !bmEditing && li.dataset.key !== bmSel) bmSelect(li.dataset.key);
  });
  /* 右クリックのメニュー(アプリケーションキー・Shift+F10 でも。そのときはフォーカスのある項目) */
  $('bmPane').addEventListener('contextmenu', async e => {
    if (e.target.closest('input')) return;
    e.preventDefault();
    e.stopPropagation();
    if (!S.bmReady || bmEditing) return;
    const li = e.target.closest('#bmTree li[role="treeitem"]');
    const key = li ? li.dataset.key : null, h = key ? BmTree.find(S.bm, key) : null;
    const row = li ? li.querySelector('.bm-row') : null, rr = row ? row.getBoundingClientRect() : null;
    const x = e.clientX || e.clientY ? e.clientX : rr ? rr.left + 24 : undefined;
    const y = e.clientX || e.clientY ? e.clientY : rr ? rr.bottom : undefined;
    let st;
    if (h && h.item.f) st = { kind: 'folder', title: h.item.name || T('bmNoName') };
    else if (h) { const t = bmTitleOf(h.item.n); st = { kind: 'note', title: t == null ? T('bmGone') : t, gone: t == null }; }
    else st = { kind: 'blank', added: !cur() || bmHas(S.active) };
    st.ro = S.dirRO; st.x = x; st.y = y;
    if (key) bmSelect(key);
    let act = null;
    try { act = await api.bmMenu(st); } catch (err) { act = null; }
    if (act === 'open' && h && !h.item.f) bmOpenNote(h.item.n);
    else if (act === 'remove' || act === 'deleteFolder') bmDeleteItem(key);
    else if (act === 'rename' && h && h.item.f) bmRename(h.item.f);
    else if (act === 'newFolder') bmNewFolder(key);
    else if (act === 'addCurrent' && cur()) bmAddNote(cur().id);
  });

  /* ドラッグ&ドロップ: 行の上の方・下の方に落とすとその前・後ろ、フォルダの真ん中に落とすとその中(最後)。
     開いているフォルダの下の方は、そのフォルダの先頭。ツリーの下の空いた所は、いちばん上の最後。
     閉じたフォルダの上で少し止まると、そのフォルダを開く。フォルダを自分の中には入れられない */
  function bmDropAt(e) {
    const li = e.target.closest && e.target.closest('#bmTree li[role="treeitem"]');
    if (!li) return { folder: null, index: null, row: null, cls: '' };
    const row = li.querySelector('.bm-row'), r = row.getBoundingClientRect();
    const y = r.height > 0 ? (e.clientY - r.top) / r.height : 0;
    const key = li.dataset.key, h = BmTree.find(S.bm, key);
    if (!h) return null;
    if (h.item.f && y > 0.25 && y < 0.75) return { folder: h.item.f, index: null, row: row, cls: 'drop-into', hover: h.item.f };
    const after = y >= 0.5;
    if (after && h.item.f && bmOpen.has(h.item.f) && h.item.items.length) return { folder: h.item.f, index: 0, row: row, cls: 'drop-after' };
    return { folder: h.folder ? h.folder.f : null, index: h.index + (after ? 1 : 0), row: row, cls: after ? 'drop-after' : 'drop-before' };
  }
  function bmClearDrop() {
    bmTree().classList.remove('drop-end');
    for (const r of bmTree().querySelectorAll('.drop-into, .drop-before, .drop-after')) r.classList.remove('drop-into', 'drop-before', 'drop-after');
  }
  function bmEndDrag() {
    clearTimeout(bmHover.t);
    bmHover = { id: null, t: 0 };
    bmClearDrop();
    for (const li of bmTree().querySelectorAll('.dragging')) li.classList.remove('dragging');
    bmDrag = null;
  }
  bmTree().addEventListener('dragstart', e => {
    const li = e.target.closest && e.target.closest('li[role="treeitem"]');
    if (!li || S.dirRO || bmEditing) { e.preventDefault(); return; }
    bmDrag = li.dataset.key;
    e.dataTransfer.setData(BM_DRAG, bmDrag);
    e.dataTransfer.effectAllowed = 'move';
    li.classList.add('dragging');
    bmSelect(bmDrag);
  });
  bmTree().addEventListener('dragover', e => {
    if (!bmDrag) return;
    const d = bmDropAt(e);
    bmClearDrop();
    const self = d && d.row && d.row.parentElement.dataset.key === bmDrag;
    if (!d || self || !BmTree.move(S.bm, bmDrag, d.folder, d.index)) {
      e.dataTransfer.dropEffect = 'none';
      clearTimeout(bmHover.t); bmHover = { id: null, t: 0 };
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (d.row) d.row.classList.add(d.cls); else bmTree().classList.add('drop-end');
    if (d.hover && !bmOpen.has(d.hover)) {
      if (bmHover.id !== d.hover) {
        clearTimeout(bmHover.t);
        const id = d.hover;
        bmHover = { id: id, t: setTimeout(() => { if (bmDrag) bmToggle(id, true); }, 700) };
      }
    } else { clearTimeout(bmHover.t); bmHover = { id: null, t: 0 }; }
  });
  bmTree().addEventListener('dragleave', e => { if (!e.relatedTarget || !bmTree().contains(e.relatedTarget)) bmClearDrop(); });
  bmTree().addEventListener('drop', e => {
    if (!bmDrag) return;
    e.preventDefault();
    e.stopPropagation();
    const key = bmDrag, d = bmDropAt(e);
    bmEndDrag();
    if (!d || (d.row && d.row.parentElement.dataset.key === key)) return;
    const next = BmTree.move(S.bm, key, d.folder, d.index);
    if (!next) { toast(T('bmCantMove')); return; }
    bmSel = key;
    if (d.cls === 'drop-into' && d.folder) { bmOpen.add(d.folder); bmSaveOpen(); }
    bmCommit(next);
    bmFocusSel();
  });
  // ドラッグを、ツリーの外で終えたとき(dragend は、元の行を作り直していると来ないことがあるので、次のマウスの操作でも終える)
  bmTree().addEventListener('dragend', bmEndDrag);
  document.addEventListener('pointerdown', () => { if (bmDrag) bmEndDrag(); }, true);

  /* ---------- 最近見たメモ ----------
     保存先ごとに localStorage に控える(題名も控えるので、削除したメモも一覧に出せる)。
     今のメモを除いた最大10件を main.js に送り、「ファイル」→「最近見たメモ」を作ってもらう */
  const RECENT_MAX = 11;   // 今のメモ + 10件
  let recent = [];
  const recentKey = () => 'everpad:recent:' + S.dir;
  function loadRecent() {
    try { recent = (JSON.parse(localStorage.getItem(recentKey()) || '[]') || []).filter(r => r && typeof r.id === 'string').slice(0, RECENT_MAX); } catch (e) { recent = []; }
  }
  function saveRecent() { try { localStorage.setItem(recentKey(), JSON.stringify(recent)); } catch (e) { /* 控えられなくても動く */ } }
  function sendRecent() {
    sendUiState();
    api.setRecent(recent.filter(r => r.id !== S.active).slice(0, 10).map(r => ({ id: r.id, title: shownTitle(r.title), deleted: !S.notes.some(n => n.id === r.id) })));
  }
  function touchRecent(n) { if (!n) return; recent = pushRecent(recent, n.id, titleOf(n.text), RECENT_MAX); saveRecent(); sendRecent(); }
  function retitleRecent(n) {
    const r = n && recent.find(x => x.id === n.id), t = n && titleOf(n.text);
    if (r && r.title !== t) { r.title = t; saveRecent(); }
  }
  function clearRecent() { recent = recent.filter(r => r.id === S.active); saveRecent(); sendRecent(); }
  /* ---------- メモごとの、見ていた場所とカーソル ----------
     別のメモに移るとき・EverPad を閉じるときに、今のメモの見ていた場所(元の文の行と、画面の上からの高さ。表示の切り替えと同じ syncCapture)と
     カーソルを覚え、そのメモをまた開いたときに戻す。保存先ごとに localStorage に置き(閉じても残る)、新しい順に POS_MAX 件まで */
  const POS_MAX = 300;
  let posMemo = {};
  const posKey = () => 'everpad:pos:' + S.dir;
  function loadPos() {
    try { const v = JSON.parse(localStorage.getItem(posKey()) || '{}'); posMemo = v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch (e) { posMemo = {}; }
  }
  function rememberPos() {
    const n = cur();
    if (!n || !S.booted) return;
    const ed = $('editor');
    const old = posMemo[n.id];
    // 履歴の表示では、見ている版が違うので、見ていた場所は前のまま(カーソルだけ覚える)
    const a = S.mode === 'history' ? (old || { line: 0, offset: 0, edge: 'top' }) : syncCapture();
    posMemo[n.id] = { line: Math.max(0, +a.line || 0), offset: Math.round(+a.offset || 0), edge: a.edge === 'top' || a.edge === 'bottom' ? a.edge : null, s: ed.selectionStart, e: ed.selectionEnd, t: Date.now() };
    const ids = Object.keys(posMemo);
    if (ids.length > POS_MAX) ids.sort((x, y) => (posMemo[y].t || 0) - (posMemo[x].t || 0)).slice(POS_MAX).forEach(k => { delete posMemo[k]; });
    try { localStorage.setItem(posKey(), JSON.stringify(posMemo)); } catch (e) { /* 覚えられなくても動く */ }
  }
  function restorePos() {
    const n = cur(), p = n && posMemo[n.id], ed = $('editor'), len = ed.value.length;
    if (!p) {
      // 初めて開くメモは先頭から
      ed.setSelectionRange(0, 0);
      ed.scrollTop = 0;
      $('preview').scrollTop = 0;
      $('hvBody').scrollTop = 0;
      return;
    }
    ed.setSelectionRange(Math.min(+p.s || 0, len), Math.min(+p.e || 0, len));
    if (S.mode === 'history') { $('hvBody').scrollTop = 0; return; }
    syncApply({ line: +p.line || 0, offset: +p.offset || 0, edge: p.edge || null, caretLine: -1, target: false }, true);
  }
  /* メモを開く(最近見たメモ・リンク・戻る)。削除されていれば知らせる */
  async function openNoteById(id, missingKey) {
    if (!S.notes.some(n => n.id === id)) { toast(T(missingKey)); return; }
    if (id === S.active || !(await pdfLeave())) return;
    PdfView.keep(null);
    if (S.mode === 'history') { stop(); S.mode = S.hbase; }
    closeModal();
    await select(id);
    closeSide();
  }
  // 前に見たメモ(最近見たメモの、今のメモの次)。続けて使うと、2つのメモを行き来する
  function goBack() { const r = recent.find(x => x.id !== S.active); if (r) openNoteById(r.id, 'noteDeleted'); }

  /* ---------- メモへのリンクを挿入する ----------
     題名で絞り込める一覧から選ぶと、カーソルの位置に [題名](note:メモID) を書く(1回の編集) */
  function pickNoteLink() {
    if (!cur()) return;
    if (S.mode !== 'edit') setMode('edit', false);
    const ed = $('editor'), selS = ed.selectionStart, selE = ed.selectionEnd;
    const box = el('div', 'linkpick');
    const input = el('input'); input.type = 'search'; input.placeholder = T('linkFilter'); input.setAttribute('aria-label', T('linkFilter'));
    const ul = el('ul'); ul.setAttribute('role', 'listbox');
    box.append(input, ul);
    let shown = [], at = 0;
    const choose = n => {
      closeModal();
      const text = '[' + (linkText(shownTitle(n.title)) || n.id) + '](note:' + n.id + ')';
      frInsert(selS, selE, text);
      ed.focus();
      ed.setSelectionRange(selS + text.length, selS + text.length);
    };
    const paint = () => {
      const q = input.value.trim().toLowerCase();
      shown = sorted().filter(n => n.id !== S.active && (!q || shownTitle(n.title).toLowerCase().includes(q))).slice(0, 200);
      at = Math.min(at, Math.max(0, shown.length - 1));
      ul.textContent = '';
      if (!shown.length) { ul.appendChild(el('li', 'none', T('linkNoMatch'))); return; }
      shown.forEach((n, i) => {
        const li = el('li'), b = el('button', 'link-row'); b.type = 'button'; b.dataset.id = n.id; b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(i === at));
        b.append(el('span', 'lt', shownTitle(n.title)), el('span', 'lm', fmtShort(n.t) + T('sep') + T('versions', { n: n.n })));
        b.addEventListener('click', () => choose(n));
        li.appendChild(b); ul.appendChild(li);
      });
      const sel = ul.querySelector('[aria-selected="true"]'); if (sel) sel.scrollIntoView({ block: 'nearest' });
    };
    input.addEventListener('input', () => { at = 0; paint(); });
    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); at = Math.min(at + 1, shown.length - 1); paint(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); at = Math.max(at - 1, 0); paint(); }
      else if (e.key === 'Enter') { e.preventDefault(); if (shown[at]) choose(shown[at]); }
    });
    paint();
    openModal(T('linkPickTitle'), box);
    input.focus();
  }

  /* ---------- キーボードショートカット(「ファイル」→「キーボードショートカット…」) ----------
     一覧と判定は main.js(keymap.js)。行をダブルクリックするか、選んで Enter を押すと、割り当てを始める。
     割り当て中に押したキーは main.js が読んで知らせる(そのあいだ、メニューのキーは効かない)。Enter で決め、Esc でやめる */
  let keysCap = null;          // 割り当て中: { id, accel, shown, error, conflict }
  let keysOnCaptured = null;   // 開いている一覧の、押したキーの受け取り
  api.onKeysCaptured(r => { if (keysOnCaptured) keysOnCaptured(r); });
  async function showKeys() {
    let data = await api.keysList();
    if (!data || !data.items.length) return;
    let sel = data.items[0].id;
    const box = el('div', 'keys');
    const input = el('input'); input.type = 'search'; input.placeholder = T('keysFilter'); input.setAttribute('aria-label', T('keysFilter'));
    const list = el('div', 'keys-list'); list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', T('keysTitle'));
    const msg = el('p', 'keys-msg'); msg.setAttribute('aria-live', 'polite');
    const btn = (label, fn) => { const b = el('button', 'btn', label); b.type = 'button'; b.addEventListener('click', fn); return b; };
    const bChange = btn(T('keysChange'), () => startCap(sel));
    const bClear = btn(T('keysClear'), () => setKey(sel, ''));
    const bReset = btn(T('keysReset'), () => setKey(sel, null));
    const bAll = btn(T('keysResetAll'), async () => { stopCap(); const r = await api.keysResetAll(); if (r) data = r; paint(); });
    const bar = el('div', 'keys-bar'), left = el('div', 'keys-btns');
    left.append(bChange, bClear, bReset);
    bar.append(left, bAll);
    box.append(el('p', 'lead', T('keysLead')), input, list, msg, bar);
    const item = id => data.items.find(x => x.id === id);
    const filterText = () => input.value.trim().toLowerCase();
    const shown = () => data.items.filter(x => !filterText() || (x.group + ' ' + x.label + ' ' + x.shown).toLowerCase().includes(filterText()));
    const errText = e => T(e === 'needMod' ? 'keysErrNeedMod' : e === 'reserved' ? 'keysErrReserved' : e === 'winKey' ? 'keysErrWinKey' : 'keysErrBadKey', { mods: T(IS_MAC ? 'keysModsMac' : 'keysModsWin') });
    const defText = x => (x.def ? T('keysDefault', { key: x.def }) : T('keysDefaultNone'));
    function stopCap() { if (!keysCap) return; keysCap = null; api.keysCapture(null); }
    function startCap(id) { if (!item(id)) return; sel = id; keysCap = { id: id }; api.keysCapture(id); paint(true); }
    async function setKey(id, accel) { stopCap(); const r = await api.keysSet(id, accel); if (r) data = r; paint(true); }
    function paint(focus) {
      const keepFocus = focus || list.contains(document.activeElement);
      const items = shown();
      if (!keysCap && items.length && !items.some(x => x.id === sel)) sel = items[0].id;
      list.textContent = '';
      let group = null, selBtn = null;
      if (!items.length) list.appendChild(el('div', 'keys-none', T('keysNoMatch')));
      for (const x of items) {
        if (x.group !== group) { group = x.group; list.appendChild(el('div', 'keys-group', group)); }
        const b = el('button', 'keys-row'); b.type = 'button'; b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(x.id === sel));
        const cap = keysCap && keysCap.id === x.id;
        const k = el('span', 'keys-key' + (cap ? ' cap' : x.has ? '' : ' none'), cap ? (keysCap.shown || T('keysPress')) : x.has ? x.shown : T('keysNone'));
        const badge = el('span', 'keys-badge', x.changed ? T('keysChanged') : '');
        if (x.changed) badge.title = defText(x);
        b.append(el('span', 'keys-label', x.label), k, badge);
        b.addEventListener('click', () => { if (keysCap && keysCap.id !== x.id) stopCap(); sel = x.id; paint(true); });
        b.addEventListener('dblclick', () => startCap(x.id));
        list.appendChild(b);
        if (x.id === sel) selBtn = b;
      }
      const fixed = data.fixed.filter(f => !filterText() || (f.label + ' ' + f.shown).toLowerCase().includes(filterText()));
      if (fixed.length) {
        list.appendChild(el('div', 'keys-group', T('keysFixed')));
        for (const f of fixed) { const r = el('div', 'keys-row fixed'); r.append(el('span', 'keys-label', f.label), el('span', 'keys-key', f.shown), el('span', 'keys-badge', '')); list.appendChild(r); }
      }
      const cur = item(sel);
      bChange.disabled = !cur; bClear.disabled = !cur || !cur.has; bReset.disabled = !cur || !cur.changed;
      msg.className = 'keys-msg';
      if (keysCap) {
        if (keysCap.error) { msg.textContent = errText(keysCap.error); msg.classList.add('err'); }
        else if (keysCap.conflict) { msg.textContent = T('keysConflict', { key: keysCap.shown, cmd: keysCap.conflict }); msg.classList.add('warn'); }
        else msg.textContent = T(keysCap.accel ? 'keysEnter' : 'keysPressHint');
      } else msg.textContent = cur && cur.changed ? defText(cur) : '';
      if (selBtn && keepFocus) { selBtn.focus({ preventScroll: true }); selBtn.scrollIntoView({ block: 'nearest' }); }
    }
    list.addEventListener('keydown', e => {
      if (keysCap) return;
      const items = shown(), i = items.findIndex(x => x.id === sel);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const j = Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
        if (items[j]) { sel = items[j].id; paint(true); }
      } else if (e.key === 'Enter' && e.target.classList.contains('keys-row') && !e.target.classList.contains('fixed')) { e.preventDefault(); startCap(sel); }
    });
    input.addEventListener('input', () => paint());
    input.addEventListener('keydown', e => { if (e.key === 'ArrowDown' && shown().length) { e.preventDefault(); paint(true); } });
    keysOnCaptured = r => {
      if (!keysCap || !r) return;
      if (r.cancel) { stopCap(); paint(true); return; }
      if (r.enter) { if (keysCap.accel && !keysCap.error) setKey(keysCap.id, keysCap.accel); return; }
      keysCap = r.partial !== undefined
        ? { id: keysCap.id, shown: r.partial }
        : { id: keysCap.id, accel: r.error ? null : r.accel, shown: r.shown, error: r.error || null, conflict: r.conflict || null };
      paint(true);
    };
    paint();
    openModal(T('keysTitle'), box, () => { stopCap(); keysOnCaptured = null; });
    input.focus();
  }

  /* ---------- 設定(「ファイル」→「設定…」。Mac ではアプリ名のメニュー) ----------
     編集・表示・そのほかの設定を1つの窓にまとめる。変えるとすぐに効く(「OK」は無い)。
     編集の設定・言語・起動時の更新の確認は main.js が config.json に覚え、行番号は画面の側で覚える(localStorage)。
     言語を変えると画面を読み直すので、読み直したあとにこの窓を開き直す(saveView・restoreView) */
  let settingsOpen = false;
  async function showSettings() {
    let P = await api.prefsGet();
    if (!P) return;
    const box = el('div', 'settings');
    const setPref = async (k, v) => { const r = await api.prefsSet(k, v); if (r) P = r; };
    const section = title => { const sec = el('section', 'set-sec'); sec.appendChild(el('h3', null, title)); box.appendChild(sec); return sec; };
    const text = (label, hint, labelTag) => {
      const t = el('span', 'set-txt');
      const l = el(labelTag || 'span', 'set-label', label);
      t.appendChild(l);
      if (hint) t.appendChild(el('span', 'set-hint', hint));
      return { t, l };
    };
    const check = (sec, label, hint, on, fn) => {
      const row = el('label', 'set-row');
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!on;
      cb.addEventListener('change', () => fn(cb.checked));
      row.append(cb, text(label, hint).t);
      sec.appendChild(row);
      return cb;
    };
    const ed = section(T('setEdit'));
    const first = check(ed, T('setAutoIndent'), T('setAutoIndentHint'), P.editor.autoIndent, v => setPref('autoIndent', v));
    check(ed, T('setAutoList'), T('setAutoListHint'), P.editor.autoList, v => setPref('autoList', v));
    check(ed, T('setPasteRich'), T('setPasteRichHint'), P.editor.pasteRich, v => setPref('pasteRich', v));
    const iw = el('div', 'set-row set-choice');
    const iwText = text(T('setIndentWidth'));
    iwText.l.id = 'setIwLabel';
    const opts = el('span', 'set-opts');
    opts.setAttribute('role', 'radiogroup'); opts.setAttribute('aria-labelledby', 'setIwLabel');
    for (const n of [2, 4]) {
      const l = el('label'), r = el('input');
      r.type = 'radio'; r.name = 'setIw'; r.value = String(n); r.checked = P.editor.indentWidth === n;
      r.addEventListener('change', () => { if (r.checked) setPref('indentWidth', n); });
      l.append(r, document.createTextNode(T(n === 2 ? 'setIndent2' : 'setIndent4')));
      opts.appendChild(l);
    }
    iw.append(iwText.t, opts);
    ed.appendChild(iw);
    const vw = section(T('setView'));
    check(vw, T('setLineHl'), T('setLineHlHint'), P.editor.lineHl, v => setPref('lineHl', v));
    check(vw, T('setScrollPast'), T('setScrollPastHint'), P.editor.scrollPast, v => setPref('scrollPast', v));
    check(vw, T('setLines'), T('setLinesHint'), S.lines, v => setLines(v, true));
    noteColorRows(vw, P.editor.noteColor, v => setPref('noteColor', v));
    const lr = el('div', 'set-row set-choice');
    const lt = text(T('mLanguage'), T('setLangHint'), 'label');
    const sel = el('select'); sel.id = 'setLang'; lt.l.htmlFor = 'setLang';
    for (const x of P.langs) { const o = el('option', null, x.label); o.value = x.id; o.selected = x.id === P.lang; sel.appendChild(o); }
    sel.addEventListener('change', () => { api.prefsSet('lang', sel.value); });
    lr.append(lt.t, sel);
    vw.appendChild(lr);
    // 検索した言葉の候補: オン・オフ(オフにすると覚えた言葉も消す)と、覚えている数・「覚えた言葉を消す」
    const sr = section(T('setSearch'));
    const shRow = el('div', 'set-row set-choice');
    const shText = text(T('setSearchHistCount', { n: 0 }));
    const shBtn = el('button', 'btn', T('setSearchHistClear')); shBtn.type = 'button';
    const shPaint = () => {
      shText.l.textContent = T('setSearchHistCount', { n: P.searchHist.n });
      shBtn.disabled = !P.searchHist.n;
      shRow.hidden = !P.searchHist.on;
    };
    const shCb = check(sr, T('setSearchHist'), T('setSearchHistHint'), P.searchHist.on, async v => { await setPref('searchHist', v); await shLoad(); shPaint(); });
    // 消したらボタンは押せなくなるので、フォーカスをチェックに移す
    shBtn.addEventListener('click', async () => { await setPref('searchHistClear', true); await shLoad(); shPaint(); shCb.focus(); });
    shRow.append(shText.t, shBtn);
    sr.appendChild(shRow);
    shPaint();
    // インポート: Obsidian の保管庫から取り込むとき、本文の #タグ をフロントマターにも足すか(既定はオフ)
    const im = section(T('setImport'));
    check(im, T('setObsTags'), T('setObsTagsHint'), P.import && P.import.obsTags, v => setPref('obsTags', v));
    const ot = section(T('setOther'));
    if (P.update) check(ot, T('setCheckOnStart'), null, P.update.checkOnStart, v => setPref('checkOnStart', v));
    // 「送る」メニューへの登録(Windows のインストール版と portable 版)。作れなかったときは、実際の状態に戻す
    if (P.sendTo !== null && P.sendTo !== undefined) {
      const st = check(ot, T('setSendTo'), T('setSendToHint'), P.sendTo, async v => { await setPref('sendTo', v); st.checked = !!P.sendTo; });
    }
    const kr = el('div', 'set-row set-choice');
    const kb = el('button', 'btn', T('mKeys')); kb.type = 'button';
    kb.addEventListener('click', () => { closeModal(); showKeys(); });
    kr.append(text(T('setKeysHint')).t, kb);
    ot.appendChild(kr);
    settingsOpen = true;
    openModal(T('setTitle'), box, () => { settingsOpen = false; }, { focus: first });
  }
  /* 設定の窓の「メモの色」: 明るい画面とダークモードのそれぞれに、標準・白黒・カスタム(背景と文字の色)。
     色を選んでいる間は画面にだけ当て(input)、決めたら覚える(change)。文字が読みにくい色(コントラスト比 4.5 未満)は知らせるだけで止めない */
  function noteColorRows(sec, initial, save) {
    let nc = NoteColor.sanitize(initial);
    const head = el('div', 'set-row set-nc-head');
    const ht = el('span', 'set-txt');
    const hl = el('span', 'set-label', T('setNoteColor')); hl.id = 'setNcLabel';
    ht.append(hl, el('span', 'set-hint', T('setNoteColorHint')));
    head.appendChild(ht);
    sec.appendChild(head);
    const preview = () => { EDIT.noteColor = nc; applyNoteColors(); };
    const now = darkMq.matches ? 'dark' : 'light';
    for (const k of ['light', 'dark']) {
      const row = el('div', 'set-row set-choice');
      row.setAttribute('role', 'group');
      const name = el('span', 'set-nc-name', T(k === 'dark' ? 'setNcDark' : 'setNcLight'));
      name.id = 'setNc-' + k;
      if (k === now) name.appendChild(el('span', 'set-now', T('setNcNow')));
      row.setAttribute('aria-labelledby', 'setNcLabel setNc-' + k);
      const opts = el('span', 'set-opts');
      opts.setAttribute('role', 'radiogroup'); opts.setAttribute('aria-labelledby', 'setNc-' + k);
      for (const m of ['std', 'bw', 'custom']) {
        const l = el('label'), r = el('input');
        r.type = 'radio'; r.name = 'setNc-' + k; r.value = m; r.checked = nc[k].mode === m;
        r.addEventListener('change', () => { if (!r.checked) return; nc[k].mode = m; preview(); save(nc); update(); });
        l.append(r, document.createTextNode(T({ std: 'setNcStd', bw: 'setNcBw', custom: 'setNcCustom' }[m])));
        opts.appendChild(l);
      }
      const sample = el('span', 'nc-sample', T('setNcSample'));
      sample.setAttribute('aria-hidden', 'true');
      row.append(name, opts, sample);
      sec.appendChild(row);
      // カスタムの背景と文字の色
      const cr = el('div', 'set-row set-choice set-nc-custom');
      const bgL = el('label'), bg = el('input');
      bg.type = 'color'; bg.value = nc[k].bg;
      bgL.append(document.createTextNode(T('setNcBg')), bg);
      const fgL = el('label'), fg = el('input');
      fg.type = 'color'; fg.value = nc[k].fg === 'auto' ? NoteColor.sample(nc, k).fg : nc[k].fg;
      fgL.append(document.createTextNode(T('setNcFg')), fg);
      const autoL = el('label'), auto = el('input');
      auto.type = 'checkbox'; auto.checked = nc[k].fg === 'auto';
      autoL.title = T('setNcAutoHint');
      autoL.append(auto, document.createTextNode(T('setNcAuto')));
      const warn = el('span', 'set-warn');
      warn.setAttribute('role', 'status');
      const opt = el('span', 'set-opts');
      opt.append(bgL, fgL, autoL);
      cr.append(opt, warn);
      sec.appendChild(cr);
      const live = () => { nc[k].bg = bg.value; nc[k].fg = auto.checked ? 'auto' : fg.value; preview(); update(); };
      bg.addEventListener('input', live);
      fg.addEventListener('input', live);
      bg.addEventListener('change', () => { live(); save(nc); });
      fg.addEventListener('change', () => { live(); save(nc); });
      auto.addEventListener('change', () => { live(); save(nc); });
      function update() {
        const s = NoteColor.sample(nc, k);
        sample.style.background = s.bg; sample.style.color = s.fg;
        cr.hidden = nc[k].mode !== 'custom';
        fg.disabled = auto.checked;
        // 自動のときは、自動で決まった文字色を出しておく(自動を外したときの始まりの色)
        if (auto.checked) fg.value = s.fg;
        const ratio = nc[k].mode === 'custom' ? NoteColor.contrast(s.bg, s.fg) : 21;
        warn.hidden = ratio >= 4.5;
        warn.textContent = ratio >= 4.5 ? '' : T('setNcLow', { ratio: ratio.toFixed(1) });
      }
      update();
    }
  }

  /* ---------- テキストの取り込み・書き出し ----------
     取り込み: main.js が読んで文字コードを見分けたテキストを、1ファイル1つの新しいメモにする(最初の行が題名)。
     読めなかったファイルは、まとめて一覧で知らせる。 */
  // 保存した Web ページ: 本文を選び出して Markdown にし、テキストのファイルと同じ形(text・images)にする
  async function webText(it) {
    let r = null;
    try { r = await WebPage.convert({ html: it.html, url: it.url, mode: it.mode, imageLabel: T('imageName'), resolve: lists => api.webImages(it.web, lists) }); } catch (e) { r = null; }
    it.html = '';
    if (!r || !(r.title || r.md)) return false;
    const when = it.date ? T('impWebSaved', { when: fmtFull(it.date) }) : '';
    it.text = WebPage.noteText(r, r.url ? T('impWebFrom', { url: HtmlMd.linkMd(r.url, '') }) + (when && ' ' + when) : when);
    it.imageIds = [...new Set([...it.text.matchAll(/attach:([0-9a-f]{16}\.[a-z0-9]{1,8})/g)].map(m => m[1]))];
    if (it.imageIds.length) { it.images = it.web; it.imageCount = it.imageIds.length; }
    it.remote = r.remote; it.whole = r.whole;
    return true;
  }
  api.onImport(async items => {
    const bad = items.filter(i => !i.ok).map(i => ({ name: i.name, message: i.message }));
    let last = null, made = 0, lastItem = null;
    let lastArc = null;
    // 先に、取り込むファイルのメモをすべて作る(Obsidian のメモどうしのリンクを、作ったメモへのリンクにするため。key → メモ)
    const madeBy = new Map();
    for (const it of items.filter(i => i.ok && i.kind !== 'archive')) {
      if (it.kind === 'web' && !(await webText(it))) { bad.push({ name: it.name, message: T('impWebBroken') }); it.ok = false; continue; }
      const n = await makeNote();
      if (!n) { bad.push({ name: it.name, message: T('createFailed') }); continue; }
      madeBy.set(it.key, n);
    }
    for (const it of items.filter(i => i.ok)) {
      if (it.kind === 'archive') {
        const n = await adoptNote(it.id);
        if (!n) { bad.push({ name: it.name, message: T('loadFailed') }); continue; }
        last = n; lastItem = it; lastArc = n; made++;
        continue;
      }
      const n = madeBy.get(it.key);
      if (!n) continue;
      // 本文の画像(ファイルと同じフォルダかその下にあるもの。Obsidian の保管庫なら保管庫の中のファイルも)を、本文より先に添付にする
      // (本文は main.js が attach: に書き換えてある)
      if (it.images) {
        let r = { saved: 0, failed: it.imageCount || 0 };
        try { r = await api.importImages(it.images, n.id, it.imageIds); } catch (e) { /* 入らなかった分を知らせる */ }
        it.imagesSaved = r.saved;
        if (r.failed) bad.push({ name: it.name, message: T(it.obs ? 'impObsFilesFailed' : 'impImagesFailed', { n: r.failed }) });
      }
      // Obsidian のメモへのリンク: 一緒に取り込んだメモへのリンクにする(無ければ文字だけ)
      const text = it.obs ? obsNoteLinks(it.text || '', it.links, k => (madeBy.get(k) || {}).id || null) : it.text;
      if (text) { const op = makeOp('', text, Date.now()); n.ops.push(op); n.text = text; syncMeta(n); queueOp(n, op); }
      S.notes.push(n);
      last = n; lastItem = it; made++;
    }
    if (last) {
      closeModal();
      if (S.mode === 'history') stop();
      S.mode = 'edit';
      await select(last.id);
      flush();
    }
    if (bad.length) {
      const box = el('div');
      box.appendChild(el('p', 'lead', T('impErrSummary', { ok: made, bad: bad.length })));
      const ul = el('ul', 'implist');
      for (const b of bad) { const li = el('li'); li.appendChild(el('div', 'fname', b.name)); li.appendChild(el('div', 'why', b.message)); ul.appendChild(li); }
      box.appendChild(ul);
      openModal(T('impErrTitle'), box);
    } else if (made === 1 && lastArc) toast(T(lastItem.replaced ? 'arcReplaced' : 'arcDone', { title: shownTitle(lastArc.title) }));
    else if (made === 1 && lastItem.kind === 'web') toast(T('impWebDone', { name: lastItem.name }) + (lastItem.imagesSaved ? T('impImages', { n: lastItem.imagesSaved }) : '')
      + (lastItem.remote ? T('impWebRemote', { n: lastItem.remote }) : '') + (lastItem.whole ? T('impWebWhole') : ''), 8000);
    else if (made === 1) toast(T('impDone', { name: lastItem.name, enc: lastItem.encoding }) + (lastItem.obs ? T('impObs') : '')
      + (lastItem.imagesSaved ? T(lastItem.obs ? 'impObsFiles' : 'impImages', { n: lastItem.imagesSaved }) : ''));
    else if (made > 1) toast(T('impDoneN', { n: made }) + (items.some(i => i.ok && i.obs) ? T('impObs') : ''));
  });
  /* main.js が保存先に書いたメモを読み込み、一覧に入れる(同じ ID が既にあれば、中身を差し替える) */
  async function adoptNote(id) {
    let r = null;
    try { r = await api.loadNote(id); } catch (e) { r = null; }
    if (!r) return null;
    let n = S.notes.find(x => x.id === id);
    if (!n) { n = { id: id }; S.notes.push(n); }
    pendingOps.delete(id); textDirty.delete(id);
    fillNote(n, r);
    if (n.id === S.active && $('editor').value !== n.text) { $('editor').value = n.text; }   // 同じ本文なら書き換えない(元に戻すの記録を消さない)
    if (n.id === S.active) { applyRO(); sendUiState(); }
    return n;
  }
  /* 保存先から読んだメモ(api.loadNote の結果)で、メモの中身を置き換える */
  function fillNote(n, r) {
    n.c = r.c; n.imported = r.imported || 0; n.base = r.base || 0; n.pruned = r.pruned || 0; n.ro = !!r.ro;
    n.ops = r.ops.map(o => ({ p: o[0], d: o[1], i: o[2], t: o[3] }));
    n._cp = null;
    n.text = textAt(n, n.ops.length);
    n.loaded = true; n.used = ++useSeq;
    syncMeta(n);
  }

  /* ---------- 同じ保存先を開いている、ほかの EverPad ----------
     保存先を OneDrive などで共有していると、別の PC の EverPad が同じフォルダを開くことがある(main.js・datalock.js)。
     あとから開いたほうは読み取り専用で開き(S.dirRO)、上の帯に、編集中の EverPad と「編集を引き継ぐ」を出す。
     ほかの EverPad が書き換えたメモに書き足そうとしたときは(store.js が止める)、こちらの編集を新しいメモに分けて残す */
  S.dirSt = { mode: 'edit' };
  S.dirRO = false;
  function whoText(by) {
    if (!by) return T('dirByOther');
    if (by.remote) return T('dirByHost', { host: by.host });
    if (by.kind === 'portable') return T('lockByPortable', { dir: by.dir });
    if (by.kind === 'installed') return T('lockByInstalled');
    return T('dirByOther');
  }
  function renderDirBar() {
    const st = S.dirSt, bar = $('dirBar');
    // 編集中に、ほかの EverPad から引き継ぎを頼まれたときは、渡すかどうかを選んでもらう
    const ask = st.mode === 'edit' && st.ask ? st.ask : null;
    $('dirAllow').hidden = $('dirDeny').hidden = !ask;
    if (st.mode !== 'ro' && !ask) { bar.hidden = true; return; }
    const who = whoText(ask || st.by);
    let msg, take = '';
    if (ask) msg = T('dirAsked', { who: who });
    else if (st.waiting) {
      msg = !st.free ? T(st.seen ? 'dirWaitAnswer' : 'dirWaitOther', { who: who }) : st.left ? T('dirWaitSync', { n: st.left }) : T('dirWaitStart');
      if (st.canForce) msg += ' ' + T(st.free ? 'dirNoSync' : st.seen ? 'dirNoReply' : 'dirNoAnswer');
    } else if (st.free) { msg = T('dirFree'); take = T('dirEdit'); }
    else if (st.denied) { msg = T('dirDenied', { who: who }); take = T('dirTake'); }
    else { msg = T(st.reason === 'handed' ? 'dirHanded' : st.reason === 'taken' ? 'dirTaken' : 'dirBusy', { who: who }); take = T('dirTake'); }
    $('dirText').textContent = msg;
    $('dirReload').hidden = !!ask;
    $('dirTake').hidden = !take;
    $('dirTake').textContent = take;
    $('dirForce').hidden = !(st.waiting && st.canForce);
    $('dirCancel').hidden = !st.waiting;
    bar.hidden = false;
  }
  async function applyDirState(st) {
    if (!st) return;
    S.dirSt = st;
    if (st.mode === 'edit') {
      // 編集を始める前に、保存先から読み直す(ほかの EverPad が書いた内容に合わせる。起動の途中なら、起動が読む)
      if (st.reload && S.booted) await refreshFromDisk();
      S.dirRO = false;
      if (pendingOps.size) flush();   // 読み取り専用の間に書けなかった分
    } else S.dirRO = true;
    renderDirBar();
    bmSync();   // ブックマークを変えられるか(ボタン・ドラッグ)
    if (!cur()) return;
    applyRO();
    sendUiState();
    updateStatus();
    if (S.mode === 'history') renderHist();
  }
  api.onDirState(st => { applyDirState(st); });
  // 読み取り専用になる前に: 入力を止め、プレビューの編集欄を閉じ、書き込み待ちの編集と本文を書き出す
  api.onDirPrepare(async () => {
    try {
      if (pe.box) peClose();
      S.dirRO = true;
      if (cur()) applyRO();
      await flush();
      for (const id of Array.from(textDirty)) {
        textDirty.delete(id);
        const n = S.notes.find(x => x.id === id);
        if (n && n.loaded) { try { await api.saveText(id, n.text); } catch (e) { /* .md は控え */ } }
      }
    } finally { api.dirPrepared(); }
  });
  $('dirTake').addEventListener('click', async () => { try { applyDirState(await api.dirAction('takeover')); } catch (e) { /* 次の状態の知らせで直る */ } });
  $('dirCancel').addEventListener('click', async () => { try { applyDirState(await api.dirAction('cancel')); } catch (e) { /* 同上 */ } });
  $('dirForce').addEventListener('click', async () => { try { await api.dirAction('force'); } catch (e) { /* 同上 */ } });
  $('dirAllow').addEventListener('click', async () => { try { applyDirState(await api.dirAction('allow')); } catch (e) { /* 同上 */ } });
  $('dirDeny').addEventListener('click', async () => { try { applyDirState(await api.dirAction('deny')); } catch (e) { /* 同上 */ } });
  $('dirReload').addEventListener('click', async () => { await refreshFromDisk(); toast(T('dirReloaded')); });

  /* 保存先から読み直す: 一覧(増えた・消えたメモ、開いていないメモの題名など)と、ほかから書き換えられた開いているメモ。
     書き込み待ちの編集があるメモは読み直さない(書くときに食い違いを見つけて、別のメモに残す) */
  let refreshing = null;
  function refreshFromDisk() {
    if (!refreshing) refreshing = doRefresh().catch(() => {}).then(() => { refreshing = null; });
    return refreshing;
  }
  async function doRefresh() {
    await chain;
    let data = null;
    try { data = await api.load(); } catch (e) { data = null; }
    if (!data || !Array.isArray(data.notes)) return;
    const onDisk = new Map(data.notes.map(r => [r.id, r]));
    let changed = {};
    try { changed = (await api.changedNotes(S.notes.filter(n => n.loaded).map(n => n.id))) || {}; } catch (e) { changed = {}; }
    const busy = id => pendingOps.has(id) || (writing && S.active === id);
    let listChanged = false, activeGone = false;
    // 保存先から無くなったメモ(ほかの EverPad で削除した)
    for (const n of S.notes.slice()) {
      if (onDisk.has(n.id) || busy(n.id)) continue;
      S.notes = S.notes.filter(x => x !== n);
      textDirty.delete(n.id);
      listChanged = true;
      if (n.id === S.active) activeGone = true;
    }
    // 増えたメモと、開いていないメモの一覧用の情報
    for (const r of data.notes) {
      const n = S.notes.find(x => x.id === r.id);
      const meta = { c: r.c, t: r.t, imported: r.imported || 0, base: r.base || 0, n: r.n, title: r.title, len: r.len || 0, tags: r.tags || [], ro: !!r.ro };
      if (!n) { S.notes.push(Object.assign({ id: r.id, loaded: false }, meta)); listChanged = true; }
      else if (!n.loaded && !n.loading && (n.t !== meta.t || n.n !== meta.n || n.title !== meta.title || n.len !== meta.len || n.ro !== meta.ro)) { Object.assign(n, meta); listChanged = true; }
    }
    // 開いているメモのうち、ほかから書き換えられたもの
    for (const id of Object.keys(changed)) {
      if (changed[id] !== 'changed' || busy(id)) continue;
      const n = S.notes.find(x => x.id === id);
      if (!n || !n.loaded) continue;
      if (id !== S.active) { textDirty.delete(id); unload(n); Object.assign(n, metaOf(onDisk.get(id))); listChanged = true; continue; }
      await reloadActive(id);
      listChanged = true;
    }
    if (activeGone || !cur()) {
      if (!S.notes.length) S.notes.push((S.dirRO ? null : await makeNote()) || newNote());
      const next = sorted()[0];
      ++selTok;
      if (!(await ensureLoaded(next.id))) return;
      show(next.id);
    } else if (listChanged) renderList();
    if (S.q) runSearch({ view: false });
    await bmReload();   // ほかの EverPad がブックマークを変えていれば読み直す
  }
  const metaOf = r => (r ? { c: r.c, t: r.t, imported: r.imported || 0, base: r.base || 0, n: r.n, title: r.title, tags: r.tags || [], ro: !!r.ro } : {});
  /* 開いているメモを保存先から読み直して、表示し直す(スクロールの位置とカーソルはなるべく保つ) */
  async function reloadActive(id) {
    let r = null;
    try { r = await api.loadNote(id); } catch (e) { r = null; }
    const n = S.notes.find(x => x.id === id);
    if (!r || !n || pendingOps.has(id)) return false;
    textDirty.delete(id);
    fillNote(n, r);
    if (S.active !== id) return true;
    const ed = $('editor'), selS = ed.selectionStart, selE = ed.selectionEnd, top = ed.scrollTop, pvTop = $('preview').scrollTop;
    const pvA = S.mode === 'preview' ? pvTopCapture() : null;   // プレビューは、上端の行で合わせる
    show(id, { pos: false });
    ed.setSelectionRange(Math.min(selS, ed.value.length), Math.min(selE, ed.value.length));
    ed.scrollTop = top;
    if (pvA) pvTopApply(pvA); else $('preview').scrollTop = pvTop;
    return true;
  }
  /* 書き足そうとしたメモが、ほかの EverPad で書き換えられていた(kind: 'changed')・削除されていた('gone')。
     こちらの本文を新しいメモに分けて残し(同じ題名のメモが2つになる)、元のメモは保存先の内容に戻す */
  async function keepConflict(id, kind) {
    const n = S.notes.find(x => x.id === id);
    if (!n || !n.loaded) { pendingOps.delete(id); textDirty.delete(id); return; }
    const title = shownTitle(titleOf(n.text)), keep = !!n.text;
    const m = keep ? await makeNote() : null;
    // ここから先は、待たずに続ける(この間の入力が、元のメモに入らないように)
    const text = n.text;
    pendingOps.delete(id);
    textDirty.delete(id);
    if (m) {
      S.notes.push(m);
      const op = makeOp('', text, Date.now()); m.ops.push(op); m.text = text; syncMeta(m); queueOp(m, op);
    }
    const wasActive = S.active === id;
    if (wasActive && m) { ++selTok; show(m.id); }
    if (kind === 'gone') S.notes = S.notes.filter(x => x !== n);
    else {
      let r = null;
      try { r = await api.loadNote(id); } catch (e) { r = null; }
      if (r) fillNote(n, r); else unload(n);
    }
    if (wasActive && !m) {
      const next = S.notes.includes(n) ? n : sorted()[0];
      if (next && (await ensureLoaded(next.id))) { ++selTok; show(next.id); }
    } else renderList();
    if (keep) toast(T(!m ? 'conflictLost' : kind === 'gone' ? 'conflictGone' : 'conflictKept', { title: title }));
  }
  // ほかのアプリから戻ってきたときに、保存先から読み直す(ほかの EverPad で書き換えたメモを取り込む)
  let lastRefreshAt = 0;
  window.addEventListener('focus', () => {
    const now = Date.now();
    if (now - lastRefreshAt < 2000 || !S.booted || !cur()) return;
    lastRefreshAt = now;
    refreshFromDisk();
  });
  // EverPad アーカイブとしてエクスポート: 書き込み待ちの編集と本文を先に書き出してから、main.js にまとめてもらう
  async function exportArchive(target) {
    const n = target || cur();
    if (!n) return;
    await flush();
    if (textDirty.has(n.id)) { textDirty.delete(n.id); try { await api.saveText(n.id, n.text); } catch (e) { /* .md は控え */ } }
    let r = null;
    try { r = await api.exportArchive(n.id, shownTitle(titleOf(n.text))); } catch (e) { r = { status: 'failed' }; }
    if (r && r.status === 'saved') toast(T('arcExported', { path: r.path }));
    else if (r && r.status === 'failed') toast(T('arcExportFailed'));
  }
  // 書き出し: いまのメモを(履歴の表示中は見ている版を)テキストファイルにする
  async function exportNote(target) {
    const n = target || cur();
    if (!n) return;
    const N = n.ops.length, k = !target && S.mode === 'history' ? Math.max(0, Math.min(N, S.rev)) : N;
    const text = k === N ? n.text : textAt(n, k);
    let r = null;
    try { r = await api.exportText(shownTitle(titleOf(text)), text); } catch (e) { r = { status: 'failed' }; }
    if (r && r.status === 'saved') toast(T('expDone', { path: r.path }));
    else if (r && r.status === 'failed') toast(T('expFailed'));
  }

  /* Markdown としてエクスポート: 書き出す添付(1つずつ選べる)・添付を入れる場所・書き方を変えるかを選ぶ窓。
     書き出すファイルとフォルダは main.js が持つ(mdx:*)。添付の選択は覚えず、いつもすべて選んで始める(前に外したことを忘れて、
     画像の抜けたまま公開しないように)。場所と書き方は覚える */
  async function exportMd(target) {
    const n = target || cur();
    if (!n) return;
    const N = n.ops.length, k = !target && S.mode === 'history' ? Math.max(0, Math.min(N, S.rev)) : N;
    const text = k === N ? n.text : textAt(n, k);
    let st = null;
    try { st = await api.mdxOpen(n.id, shownTitle(titleOf(text)), text); } catch (e) { st = null; }
    if (!st) { toast(T('expFailed')); return; }
    const box = el('div', 'mdx');
    const btn = (label, cls) => { const b = el('button', 'btn' + (cls ? ' ' + cls : ''), label); b.type = 'button'; return b; };
    const check = (type, name) => { const c = document.createElement('input'); c.type = type; if (name) c.name = name; return c; };
    // 書き出すファイル
    const fileRow = el('div', 'mdx-row'), filePath = el('span', 'mdx-path'), filePick = btn(T('mdxBrowse'));
    fileRow.append(el('span', 'mdx-label', T('mdxFile')), filePath, filePick);
    box.append(fileRow);
    // 添付
    const usable = st.files.filter(f => f.size != null), on = new Set(usable.map(f => f.id));
    const head = el('label', 'mdx-check'), all = check('checkbox'), count = el('span', 'mdx-count');
    head.append(all, el('span', '', T('mdxAttach')), count);
    box.append(head);
    const part = el('div', 'mdx-part'), boxes = [];
    if (st.files.length) {
      const ul = el('ul', 'mdx-files');
      for (const f of st.files) {
        const li = el('li'), lab = el('label'), c = check('checkbox');
        c.disabled = f.size == null;
        let pic;
        if (f.image && f.size != null) { pic = document.createElement('img'); pic.src = api.fileUrl(n.id, f.id); pic.alt = ''; pic.loading = 'lazy'; } else pic = el('span', 'mdx-ext', (f.id.split('.')[1] || '?').toUpperCase());
        const nm = el('span', 'mdx-name', f.name);
        nm.title = f.name;
        lab.append(c, pic, nm, el('span', 'mdx-size', f.size == null ? T('mdxMissing') : fmtSize(f.size)));
        c.addEventListener('change', () => { if (c.checked) on.add(f.id); else on.delete(f.id); update(); });
        boxes.push({ c: c, id: f.id });
        if (f.size == null) li.classList.add('off');
        li.append(lab); ul.append(li);
      }
      part.append(ul);
    } else part.append(el('div', 'set-hint', T('mdxNoAttach')));
    const left = el('div', 'set-hint');
    part.append(left);
    // 添付を入れる場所
    const place = el('div', 'mdx-place'), rs = check('radio', 'mdxPlace'), ro = check('radio', 'mdxPlace');
    const sub = check('text'), other = el('span', 'mdx-path'), dirPick = btn(T('mdxBrowse'));
    sub.value = st.sub; sub.maxLength = 200; sub.spellcheck = false; sub.setAttribute('aria-label', T('mdxSub'));
    (st.place === 'other' ? ro : rs).checked = true;
    const r1 = el('div', 'mdx-row'), l1 = el('label'), r2 = el('div', 'mdx-row'), l2 = el('label');
    l1.append(rs, el('span', '', T('mdxSub'))); r1.append(l1, sub);
    l2.append(ro, el('span', '', T('mdxOther'))); r2.append(l2, other, dirPick);
    const ex = el('div', 'mdx-ex');
    ex.setAttribute('role', 'status');
    place.append(r1, r2, ex);
    part.append(place);
    box.append(part);
    // 書き方: 書いたまま・GitHub 向け・Obsidian 向け
    // 3つを1行に並べ、選んだものの説明だけを下に出す
    const styles = el('div', 'mdx-styles'), row = el('div', 'mdx-row'), opts = el('span', 'set-opts'), hint = el('div', 'set-hint'), sr = {};
    const KEYS = { raw: 'Raw', github: 'Github', obsidian: 'Obsidian' };
    opts.setAttribute('role', 'radiogroup');
    opts.setAttribute('aria-label', T('mdxStyle'));
    for (const k of Object.keys(KEYS)) {
      const l = el('label'), r = check('radio', 'mdxStyle');
      r.value = k;
      r.checked = st.style === k;
      l.append(r, el('span', '', T('mdxStyle' + KEYS[k])));
      opts.append(l);
      sr[k] = r;
    }
    row.append(el('span', 'mdx-label', T('mdxStyle')), opts);
    styles.append(row, hint);
    const style = () => Object.keys(sr).find(k => sr[k].checked) || 'raw';
    box.append(styles);
    const foot = el('div', 'mdx-foot'), cancel = btn(T('cancel')), ok = btn(T('mdxOk'), 'primary');
    foot.append(cancel, ok);
    let tok = 0, busy = false;
    async function update() {
      const sel = usable.filter(f => on.has(f.id));
      all.checked = sel.length > 0 && sel.length === usable.length;
      all.indeterminate = sel.length > 0 && sel.length < usable.length;
      all.disabled = !usable.length;
      for (const b of boxes) b.c.checked = on.has(b.id);
      count.textContent = usable.length ? T('mdxCount', { n: sel.length, all: usable.length, size: fmtSize(sel.reduce((a, f) => a + f.size, 0)) }) : '';
      // 外した添付(と、見つからない添付)が本文でどうなるか
      hint.textContent = T('mdxStyle' + KEYS[style()] + 'Hint') + T('mdxStyleNote');
      left.textContent = sel.length < st.files.length ? T(style() !== 'raw' ? 'mdxLeftText' : 'mdxLeftRef') : '';
      for (const x of [rs, ro]) x.disabled = !sel.length;
      sub.disabled = !sel.length || !rs.checked;
      dirPick.disabled = !sel.length || !ro.checked;
      place.classList.toggle('off', !sel.length);
      const my = ++tok;
      const v = await api.mdxView(ro.checked ? 'other' : 'sub', sub.value, sel.length ? sel[0].id : '');
      if (my !== tok || !v) return;
      filePath.textContent = filePath.title = v.file;
      other.textContent = other.title = v.other || T('mdxOtherNone');
      other.classList.toggle('none', !v.other);
      const bad = sel.length > 0 && !!v.error;
      ex.classList.toggle('bad', bad);
      ex.textContent = !sel.length ? '' : bad ? T('mdxErr_' + v.error) : T('mdxExample', { path: v.example });
      ok.disabled = bad || busy;
    }
    all.addEventListener('change', () => { const full = on.size === usable.length; on.clear(); if (!full) for (const f of usable) on.add(f.id); update(); });
    for (const x of [rs, ro].concat(Object.values(sr))) x.addEventListener('change', update);
    sub.addEventListener('input', update);
    sub.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); ok.click(); } });
    filePick.addEventListener('click', async () => { if (await api.mdxPick('file')) update(); });
    dirPick.addEventListener('click', async () => { if (await api.mdxPick('dir')) update(); });
    cancel.addEventListener('click', closeModal);
    ok.addEventListener('click', async () => {
      if (busy) return;
      await update();
      if (ok.disabled) return;
      busy = ok.disabled = true;
      let r = null;
      try { r = await api.mdxSave({ ids: usable.filter(f => on.has(f.id)).map(f => f.id), place: ro.checked ? 'other' : 'sub', sub: sub.value, style: style() }); } catch (e) { r = null; }
      busy = ok.disabled = false;
      if (r && r.status === 'saved') { if (box.isConnected) closeModal(); toast(T(r.count ? 'mdxDoneAtt' : 'mdxDone', { path: r.path, n: r.count })); } else if (!r || r.status === 'failed') toast(T('mdxFailed'));
    });
    await update();
    openModal(T('mdxTitle'), box, null, { foot: foot, focus: ok });
  }

  api.onFlushRequest(() => { flushSync(); api.flushed(); });
  // アプリの中からの更新: ダウンロードの進み具合
  api.onUpdateProgress(p => {
    const bar = $('updBar');
    if (!p) { bar.hidden = true; return; }
    $('updText').textContent = p.text;
    $('updProg').value = p.frac;
    bar.hidden = false;
  });
  $('updCancel').addEventListener('click', () => api.updateCancel());
  window.addEventListener('pagehide', flushSync);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  $('openDirBtn').addEventListener('click', () => api.openFolder());
  $('switchDirBtn').addEventListener('click', () => {
    const r = $('switchDirBtn').getBoundingClientRect();
    api.dirMenu({ x: r.left, y: r.bottom });
  });
  document.addEventListener('selectionchange', queueStatus);
  ['keydown', 'keyup', 'mouseup', 'select', 'focus'].forEach(ev => $('editor').addEventListener(ev, queueStatus));

  /* ---------- 画面を読み直すとき(言語の切り替え)に、表示の状態を引き継ぐ ----------
     読み直す直前に sessionStorage へ預け、読み直した直後に1回だけ戻す。
     sessionStorage はアプリを閉じると消えるので、ふつうの起動には影響しない。 */
  const VIEW_KEY = 'everpad:view';
  function saveView() {
    if (!cur()) return;
    const ed = $('editor'), fe = document.activeElement;
    const v = {
      mode: S.mode, hbase: S.hbase, rev: S.rev, speed: S.speed,
      q: $('q').value, scope: S.scope,
      frOpen: S.frOpen, frFind: $('frFind').value, frRepl: $('frRepl').value,
      selS: ed.selectionStart, selE: ed.selectionEnd,
      scroll: { editor: ed.scrollTop, preview: $('preview').scrollTop, hvBody: $('hvBody').scrollTop },
      focus: fe && fe.id && fe !== document.body ? fe.id : '',
      settings: settingsOpen   // 設定の窓で言語を変えたときは、読み直したあとも開いておく
    };
    try { sessionStorage.setItem(VIEW_KEY, JSON.stringify(v)); } catch (e) { /* 引き継げなくても動く */ }
  }
  function takeView() {
    try { const v = JSON.parse(sessionStorage.getItem(VIEW_KEY) || 'null'); sessionStorage.removeItem(VIEW_KEY); return v; } catch (e) { return null; }
  }
  function restoreView(v) {
    const modes = ['edit', 'preview'];
    if ([...$('speed').options].some(o => +o.value === v.speed)) { S.speed = v.speed; $('speed').value = String(v.speed); }
    if (v.scope === 'latest' || v.scope === 'history') { S.scope = v.scope; updateHint(); }
    $('frFind').value = v.frFind || '';
    $('frRepl').value = v.frRepl || '';
    const ed = $('editor'), len = ed.value.length;
    ed.setSelectionRange(Math.min(+v.selS || 0, len), Math.min(+v.selE || 0, len));
    if (v.mode === 'history') {
      setMode(modes.includes(v.hbase) ? v.hbase : 'edit');
      setMode('history');
      S.rev = +v.rev || 0;
      renderHist();
    } else setMode(modes.includes(v.mode) ? v.mode : 'edit');
    if (v.frOpen) { S.frOpen = true; frShow(); frRefresh(); }
    if (v.q) { $('q').value = v.q; runSearch(); }
    // スクロールとフォーカスは、表示が組み上がってから戻す(描画が止まっていても動くよう setTimeout で)
    setTimeout(() => {
      const sc = v.scroll || {};
      for (const id of ['editor', 'preview', 'hvBody']) if (sc[id]) $(id).scrollTop = sc[id];
      const fe = v.focus && $(v.focus);
      if (fe && !fe.closest('[hidden]')) fe.focus({ preventScroll: true });
      else if (S.mode === 'edit') ed.focus({ preventScroll: true });
      if (v.settings) showSettings().then(() => { const l = $('setLang'); if (l) l.focus(); });
    }, 0);
  }
  window.addEventListener('pagehide', saveView);
  window.addEventListener('pagehide', rememberPos);   // EverPad を閉じるときも、今のメモの場所を覚える

  /* ---------- 起動 ---------- */
  (async function boot() {
    let data = null;
    try { data = await api.load(); } catch (e) { data = null; }
    if (!data) { toast(T('dirLoadFailed')); return; }
    $('dirPath').textContent = data.dir;
    S.dir = data.dir;
    // 保存先を読み取り専用で開いたか(ほかの EverPad が編集中)。メモを表示する前に決める
    try { const st = await api.dirState(); if (st) { S.dirSt = st; S.dirRO = st.mode === 'ro'; } } catch (e) { /* 編集できるとみなす */ }
    renderDirBar();
    loadRecent();
    loadPos();
    await bmInit();   // ブックマークと、左の欄のタブ(メモを開く前に。一覧を作るときに ★ も合わせる)
    // 起動時は一覧用の情報だけ受け取る。履歴を含む中身は、開いたメモの分だけ読む
    S.notes = data.notes.map(r => ({ id: r.id, c: r.c, t: r.t, imported: r.imported || 0, base: r.base || 0, n: r.n, title: r.title, len: r.len || 0, tags: r.tags || [], ro: !!r.ro, loaded: false }));
    if (!S.notes.length) S.notes.push((await makeNote()) || newNote());
    let last = null;
    try { last = localStorage.getItem('everpad:active:' + S.dir) || localStorage.getItem('everpad:active'); } catch (e) { /* 無くても動く */ }
    const first = S.notes.some(n => n.id === last) ? last : sorted()[0].id;
    try { setCollapsed(localStorage.getItem('everpad:side') === 'hidden', false); } catch (e) { /* 無くても動く */ }
    try { setLines(localStorage.getItem('everpad:lines') === '1', false); } catch (e) { /* 無くても動く */ }
    if (!(await select(first))) {
      // 前回のメモが読めないときは、ほかのメモを順に試す
      let okOpen = false;
      for (const n of sorted()) { if (n.id !== first && await select(n.id)) { okOpen = true; break; } }
      if (!okOpen) { toast(T('loadFailed')); return; }
    }
    // 保存先を切り替えて読み直したときは、メモごとの状態(カーソル・履歴の版・検索の言葉など)は引き継がず、
    // ほかのメモを開いたときと同じく、テキストかプレビューかと検索の範囲だけを引き継ぐ(履歴の表示中なら、そのもとの表示)
    const switched = query.get('sw');
    const view = takeView();
    S.booted = true;
    if (view && !switched) restoreView(view);
    else {
      // 起動したとき(預けた表示が無いとき)は、前回最後に使った表示(テキストかプレビューか)で始める
      let last = 'edit';
      try { last = localStorage.getItem('everpad:mode') || 'edit'; } catch (e) { /* 無くても動く */ }
      const m = view ? (view.mode === 'history' ? view.hbase : view.mode) : last;
      if (view && (view.scope === 'latest' || view.scope === 'history')) { S.scope = view.scope; updateHint(); }
      setMode(m === 'preview' ? 'preview' : 'edit', true);
      restorePos();
    }
    if (switched) toast(T('dirSwitched', { name: switched }));
    api.ready();
  })();
})();
