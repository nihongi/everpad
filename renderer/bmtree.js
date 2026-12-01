'use strict';
/* ブックマークのツリー(画面にも Electron にも依存しないので、Node.js だけでテストできる)。
   main.js からは require で、画面からは <script> で読む(window.BmTree)。

   保存先の .everpad-bookmarks.json に、そのまま JSON で書く:
     { "v": 1, "items": [ { "f": "k3x9ab2q", "name": "仕事", "items": [ { "n": "<メモの ID>" }, … ] }, { "n": "<メモの ID>" }, … ] }
   f はフォルダ(f はフォルダの ID、name は名前、items は中身)、n はメモ(メモの ID だけを持ち、名前はいつもメモの今の題名を出す)。
   同じメモは1か所にだけ置く。フォルダの開け閉めは、パソコンごとの見え方なので、ここには持たない(画面が覚える)。
   どの関数も、渡したツリーは変えずに、新しいツリーを返す。 */
(function (root) {
  const VERSION = 1;
  const NOTE_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
  const FOLDER_ID_RE = /^[a-z0-9]{4,16}$/;
  const MAX_DEPTH = 16;        // これより深いフォルダは作らない(読んだときは、中のメモを上のフォルダに出す)
  const MAX_ITEMS = 10000;     // メモとフォルダを合わせた数の上限
  const MAX_NAME = 100;        // フォルダの名前の長さ(文字)

  const newFolderId = () => Math.random().toString(36).slice(2, 10).padEnd(8, '0');
  const keyOf = it => (it.f ? 'f:' + it.f : 'n:' + it.n);
  // フォルダの名前: 改行やタブは空白にし、前後の空白を除いて、長さをそろえる
  function cleanName(s) {
    const t = String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    return Array.from(t).slice(0, MAX_NAME).join('');
  }

  /* 読んだもの・画面から来たものを、正しい形にする(壊れた項目は捨て、同じメモの2つめと、深すぎるフォルダは除く) */
  function normalize(raw, makeId) {
    const mk = makeId || newFolderId;
    const seenN = new Set(), seenF = new Set();
    let count = 0;
    function walk(list, depth, out) {
      if (!Array.isArray(list)) return out;
      for (const it of list) {
        if (count >= MAX_ITEMS) break;
        if (!it || typeof it !== 'object') continue;
        if (typeof it.n === 'string') {
          if (!NOTE_ID_RE.test(it.n) || seenN.has(it.n)) continue;
          seenN.add(it.n); count++;
          out.push({ n: it.n });
        } else if (it.f !== undefined || Array.isArray(it.items)) {
          if (depth >= MAX_DEPTH) { walk(it.items, depth, out); continue; }   // 深すぎる: 中身を今の階層に出す
          let id = typeof it.f === 'string' && FOLDER_ID_RE.test(it.f) && !seenF.has(it.f) ? it.f : '';
          while (!id || seenF.has(id)) id = mk();
          seenF.add(id); count++;
          const f = { f: id, name: cleanName(it.name), items: [] };
          out.push(f);
          walk(it.items, depth + 1, f.items);
        }
      }
      return out;
    }
    return { v: VERSION, items: walk(raw && raw.items, 0, []) };
  }
  const empty = () => ({ v: VERSION, items: [] });
  const clone = t => JSON.parse(JSON.stringify(t && Array.isArray(t.items) ? t : empty()));

  /* key('n:<ID>' か 'f:<ID>')の項目を探す: { item, list(入っている配列), index, folder(入っているフォルダ。いちばん上なら null), path(上からのフォルダ) } */
  function find(tree, key) {
    let hit = null;
    (function walk(list, folder, pathArr) {
      for (let i = 0; i < list.length && !hit; i++) {
        const it = list[i];
        if (keyOf(it) === key) { hit = { item: it, list: list, index: i, folder: folder, path: pathArr }; return; }
        if (it.f) walk(it.items, it, pathArr.concat([it]));
      }
    })(tree && Array.isArray(tree.items) ? tree.items : [], null, []);
    return hit;
  }
  const hasNote = (tree, id) => !!find(tree, 'n:' + id);
  /* メモの入っているフォルダの ID(いちばん上なら null、入っていなければ undefined) */
  function folderOf(tree, id) {
    const h = find(tree, 'n:' + id);
    return h ? (h.folder ? h.folder.f : null) : undefined;
  }
  // 入れる先の配列(folderId が null か無いフォルダなら、いちばん上)
  function listOf(tree, folderId) {
    if (folderId == null) return tree.items;
    const h = find(tree, 'f:' + folderId);
    return h ? h.item.items : null;
  }
  function depthOf(tree, folderId) {
    if (folderId == null) return 0;
    const h = find(tree, 'f:' + folderId);
    return h ? h.path.length + 1 : -1;
  }
  function count(tree) {
    let n = 0;
    (function walk(list) { for (const it of list) { n++; if (it.f) walk(it.items); } })(tree.items);
    return n;
  }

  /* メモを入れる(フォルダの最後に。index があればその位置)。もう入っていれば、そのまま返す */
  function addNote(tree, id, folderId, index) {
    if (!NOTE_ID_RE.test(String(id)) || hasNote(tree, id)) return tree;
    const t = clone(tree);
    if (count(t) >= MAX_ITEMS) return tree;
    const list = listOf(t, folderId) || t.items;
    const i = index == null ? list.length : Math.max(0, Math.min(list.length, index));
    list.splice(i, 0, { n: id });
    return t;
  }
  /* フォルダを作る。{ tree, id } を返す(作れないとき tree は元のまま、id は null) */
  function addFolder(tree, parentId, name, index, makeId) {
    const t = clone(tree);
    const list = listOf(t, parentId);
    if (!list || depthOf(t, parentId) >= MAX_DEPTH || count(t) >= MAX_ITEMS) return { tree: tree, id: null };
    const mk = makeId || newFolderId;
    let id = mk();
    while (find(t, 'f:' + id) || !FOLDER_ID_RE.test(id)) id = newFolderId();
    const i = index == null ? list.length : Math.max(0, Math.min(list.length, index));
    list.splice(i, 0, { f: id, name: cleanName(name), items: [] });
    return { tree: t, id: id };
  }
  function rename(tree, folderId, name) {
    const t = clone(tree);
    const h = find(t, 'f:' + folderId);
    if (!h) return tree;
    h.item.name = cleanName(name);
    return t;
  }
  /* 項目を外す(フォルダなら中身ごと) */
  function remove(tree, key) {
    const t = clone(tree);
    const h = find(t, key);
    if (!h) return tree;
    h.list.splice(h.index, 1);
    return t;
  }
  /* 項目を、フォルダ folderId(null ならいちばん上)の index の位置に動かす。index は動かす前の並びでの位置
     (同じフォルダの中で後ろへ動かすときも、落とした場所の位置をそのまま渡せばよい)。
     フォルダを自分の中や、自分の下のフォルダに入れようとしたとき・深くなりすぎるときは null を返す */
  function move(tree, key, folderId, index) {
    const t = clone(tree);
    const h = find(t, key);
    if (!h) return null;
    const target = listOf(t, folderId);
    if (!target) return null;
    if (h.item.f) {
      if (folderId != null && (folderId === h.item.f || !!find({ items: h.item.items }, 'f:' + folderId))) return null;
      if (depthOf(t, folderId) + 1 + subDepth(h.item) > MAX_DEPTH) return null;
    }
    let i = index == null ? target.length : Math.max(0, Math.min(target.length, index));
    if (target === h.list && h.index < i) i--;
    h.list.splice(h.index, 1);
    target.splice(i, 0, h.item);
    return t;
  }
  // フォルダの中の深さ(中にフォルダが無ければ 0)
  function subDepth(f) {
    let d = 0;
    for (const it of f.items) if (it.f) d = Math.max(d, 1 + subDepth(it));
    return d;
  }
  /* フォルダの中のメモとフォルダの数(中の中も数える) */
  function contents(tree, folderId) {
    const h = find(tree, 'f:' + folderId);
    const out = { notes: 0, folders: 0 };
    if (!h) return out;
    (function walk(list) { for (const it of list) { if (it.f) { out.folders++; walk(it.items); } else out.notes++; } })(h.item.items);
    return out;
  }
  /* すべてのフォルダを上から順に: [{ id, name, depth }](depth はいちばん上のフォルダが 0) */
  function folders(tree) {
    const out = [];
    (function walk(list, d) { for (const it of list) if (it.f) { out.push({ id: it.f, name: it.name, depth: d }); walk(it.items, d + 1); } })(tree && Array.isArray(tree.items) ? tree.items : [], 0);
    return out;
  }
  /* 入っているメモの ID(上から順に) */
  function noteIds(tree) {
    const out = [];
    (function walk(list) { for (const it of list) { if (it.f) walk(it.items); else out.push(it.n); } })(tree && Array.isArray(tree.items) ? tree.items : []);
    return out;
  }

  const api = { VERSION, MAX_DEPTH, MAX_ITEMS, MAX_NAME, normalize, empty, keyOf, cleanName, find, hasNote, folderOf, addNote, addFolder, rename, remove, move, contents, folders, noteIds };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BmTree = api;
})(typeof window !== 'undefined' ? window : this);
