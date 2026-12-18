'use strict';
/* Obsidian の保管庫を丸ごと、EverPad のメモにする。
   node tools/import-obsidian.js <保管庫のフォルダ> <出力フォルダ> [--folders=tag|folder|none] [--body-tags] [--exclude=<フォルダ>] [--read-only]
   - 保管庫の中の .md をすべて変換する(. で始まるフォルダ(.obsidian・.trash など)と --exclude のフォルダは除く)。
   - 書き方の直し方は、EverPad の「インポート」と同じ obsimport.js(画像・添付・リンク・コールアウト・強調・コメント・脚注・タイトル)。
     保管庫の全部のメモを一度に変換するので、メモどうしの [[リンク]] はすべて EverPad のメモへのリンクになる。
   - --folders=tag(既定): フォルダの道筋をタグにする(「仕事/会議」。tag:仕事 で下のフォルダのメモも探せる)。
     folder: いちばん上のフォルダごとに出力のフォルダを分ける(それぞれを別の保存先として追加できる。保存先をまたぐリンクは開けない)。
     none: フォルダのことは残さない。
   - --body-tags: 本文の #タグ をフロントマターの tags にも足す(「設定」の「Obsidian のメモの本文の #タグ を、タグにする」と同じ)。
   - メモごとに <ID>.jsonl(履歴。Obsidian に過去の版は無いので、ファイルの更新日時の1版)と <ID>.md(本文)、添付は <ID>.files に置く。
     メモを作った日時は、ファイルの作成日時(無ければ更新日時)。
   - 添付にするのは、本文が参照している画像・ファイルだけ。どのメモからも参照されていないファイルは取り込まず、一覧に書く。
   - 出力フォルダは、無いか空でなければならない(今あるメモを上書きしないため)。保管庫の中も指定できない。保管庫は読むだけで変えない。
   - 元のファイル・題名とメモの ID の対応を obsidian-import-map.csv に書く。 */
const fs = require('fs');
const path = require('path');
const core = require('../renderer/core');
const obs = require('../obsimport');
const { decodeText, MAX_IMPORT } = require('../textcodec');

const BOM = String.fromCharCode(0xfeff);
const pad2 = n => String(n).padStart(2, '0');
function stamp(ms) {
  const d = new Date(ms);
  return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
}
function suffix(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(36).padStart(4, '0').slice(-4);
}
const CTRL = new RegExp('[' + String.fromCharCode(0) + '-' + String.fromCharCode(31) + ']', 'g');
const folderName = s => String(s || '').replace(/[\\/:*?"<>|]/g, ' ').replace(CTRL, '').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim().slice(0, 80) || 'フォルダ';
const slash = p => p.split(path.sep).join('/');
function inside(child, parent) {
  const rel = path.relative(parent, child);
  return !rel || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
/* まだ無いフォルダも含めて、実際の場所にする(あるところまで上がって realpath し、無い部分を足す)。
   macOS の /var → /private/var や Windows のジャンクションを通ったパスでも、保管庫の中かを正しく比べるため */
function realish(p) {
  const rest = [];
  for (let cur = p; ;) {
    try { return path.join(fs.realpathSync(cur), ...rest.reverse()); } catch (e) { /* まだ無い */ }
    const up = path.dirname(cur);
    if (up === cur) return p;
    rest.push(path.basename(cur));
    cur = up;
  }
}

/* 保管庫の中のファイル(. で始まるフォルダ・exclude のフォルダ・シンボリックリンクは見ない)。保管庫からの相対パス(/ 区切り)の並び */
function walk(vault, exclude) {
  const out = [], stack = [''];
  while (stack.length) {
    const rel = stack.pop();
    let list;
    try { list = fs.readdirSync(path.join(vault, rel), { withFileTypes: true }); } catch (e) { continue; }
    for (const d of list) {
      if (d.name.startsWith('.')) continue;
      const r = rel ? rel + '/' + d.name : d.name;
      if (d.isDirectory()) { if (!exclude.has(r.toLowerCase())) stack.push(r); }
      else if (d.isFile()) out.push(r);
    }
  }
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/* vault を outDir に変換する。opts: { folders: 'tag'|'folder'|'none', bodyTags, readOnly, exclude: [フォルダ], log }。
   返すのは { notes, attachments, linksFound, linksMissing, unused: [相対パス], problems: [文字], report } */
function importObsidian(vaultDir, outDir, opts) {
  opts = opts || {};
  const log = opts.log || (() => {});
  const mode = opts.folders || 'tag';
  if (!['tag', 'folder', 'none'].includes(mode)) throw new Error('--folders は tag・folder・none のどれかです');
  let vault;
  try { vault = fs.realpathSync(vaultDir); } catch (e) { throw new Error('保管庫のフォルダが見つかりません: ' + vaultDir); }
  if (!fs.statSync(vault).isDirectory()) throw new Error('保管庫のフォルダではありません: ' + vaultDir);
  const out = path.resolve(outDir);
  const outReal = realish(out);
  if (inside(outReal, vault) || inside(vault, outReal)) throw new Error('出力フォルダは、保管庫の外の別のフォルダにしてください: ' + outDir);
  if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error('出力フォルダが空ではありません(今あるメモを上書きしないため、空のフォルダか、まだ無いフォルダを指定してください): ' + outDir);
  const exclude = new Set((opts.exclude || []).map(x => slash(String(x)).replace(/^\/+|\/+$/g, '').toLowerCase()).filter(Boolean));
  const all = walk(vault, exclude);
  const mds = all.filter(r => /\.md$/i.test(r));
  if (!fs.existsSync(path.join(vault, '.obsidian'))) log('注意: このフォルダには .obsidian がありません(Obsidian の保管庫として変換します)');
  log('メモ ' + mds.length + ' 件を変換します');
  fs.mkdirSync(out, { recursive: true });

  // 1. 読めるメモを読んで、ID を先に決める(メモどうしのリンクを ID にするため。読めないメモはリンクの行き先にしない)
  const used = new Set(), byPath = new Map(), items = [], folders = new Map(), problems = [], report = [];
  for (const rel of mds) {
    const abs = path.join(vault, rel);
    const st = fs.statSync(abs);
    const updated = Math.round(st.mtimeMs) || Date.now();
    const created = st.birthtimeMs > 0 && st.birthtimeMs <= updated ? Math.round(st.birthtimeMs) : updated;
    let text = null, why = '';
    if (st.size > MAX_IMPORT) why = '大きすぎるため変換しませんでした(' + MAX_IMPORT / 1024 / 1024 + 'MB まで)';
    else { const r = decodeText(fs.readFileSync(abs)); if (r.ok) text = r.text; else why = '文字として読めないため変換しませんでした'; }
    if (text == null) {
      report.push({ id: '', rel: rel, title: '', folder: '', created: created, updated: updated, attachments: 0, problems: [why] });
      problems.push(rel + ': ' + why);
      continue;
    }
    let id = stamp(created) + '-' + suffix(rel.toLowerCase());
    while (used.has(id)) id += 'x';
    used.add(id);
    const it = { k: items.length, rel: rel, abs: abs, real: fs.realpathSync(abs), id: id, created: created, updated: updated, text: text };
    items.push(it);
    byPath.set(it.real, it);
  }
  const dirFor = it => {
    const top = it.rel.includes('/') ? it.rel.split('/')[0] : '';
    if (mode !== 'folder' || !top) return out;
    if (!folders.has(top)) {
      let name = folderName(top), k = 2;
      while ([...folders.values()].includes(name)) name = folderName(top) + ' (' + k++ + ')';
      folders.set(top, name);
      fs.mkdirSync(path.join(out, name), { recursive: true });
    }
    return path.join(out, folders.get(top));
  };

  // 2. 変換して書く
  const cache = new Map(), referenced = new Set();
  let notes = 0, attachments = 0, linksFound = 0, linksMissing = 0;
  for (const it of items) {
    const probs = [];
    const rep = { id: it.id, rel: it.rel, title: '', folder: '', created: it.created, updated: it.updated, attachments: 0, problems: probs };
    try {
      const c = obs.convert(it.text, it.abs, vault, { tags: !!opts.bodyTags, cache: cache });
      it.text = null;
      // メモへのリンク: 行き先のメモの ID(保管庫の全部のメモを変換するので、見つからないのは無いメモへのリンクだけ)
      const links = c.links.map(l => {
        const p = obs.resolveNote(l.target, it.abs, vault, cache);
        const to = p && byPath.get(p);
        if (l.target) { if (to) linksFound++; else linksMissing++; }
        return { display: l.display, to: to ? to.k : -1 };
      });
      let text = core.obsNoteLinks(c.text, links, k => items[k].id);
      const lost = links.filter((l, i) => l.to < 0 && c.links[i].target).length;
      if (lost) probs.push('見つからないメモへのリンク(文字にしました): ' + lost);
      if (c.missing.length) probs.push('見つからない・取り込めないファイル: ' + [...new Set(c.missing)].join(', '));
      // フォルダの道筋をタグに
      const dir = it.rel.includes('/') ? it.rel.slice(0, it.rel.lastIndexOf('/')) : '';
      if (mode === 'tag' && dir) text = obs.addTags(text, [dir.replace(/"/g, '')]);
      const outDir = dirFor(it);
      rep.folder = mode === 'folder' && outDir !== out ? path.basename(outDir) : '';
      // 添付
      if (c.files.length) {
        const filesDir = path.join(outDir, it.id + '.files');
        fs.mkdirSync(filesDir, { recursive: true });
        for (const f of c.files) {
          const dest = path.join(filesDir, f.id);
          if (!fs.existsSync(dest)) fs.copyFileSync(f.path, dest);
          referenced.add(f.path);
        }
        attachments += c.files.length;
        rep.attachments = c.files.length;
      }
      const op = core.makeOp('', text, it.updated);
      const head = opts.readOnly ? { v: 1, id: it.id, c: it.created, ro: true } : { v: 1, id: it.id, c: it.created };
      const jf = path.join(outDir, it.id + '.jsonl'), mf = path.join(outDir, it.id + '.md');
      fs.writeFileSync(jf, JSON.stringify(head) + '\n' + JSON.stringify([op.p, op.d, op.i, op.t]) + '\n');
      fs.writeFileSync(mf, text);
      fs.utimesSync(jf, new Date(it.updated), new Date(it.updated));
      fs.utimesSync(mf, new Date(it.updated), new Date(it.updated));
      rep.title = core.titleOf(text);
      notes++;
      if (notes % 100 === 0) log(notes + ' / ' + items.length + ' 件を変換しました');
    } catch (e) {
      probs.push(e.message);
      rep.id = '';
    }
    report.push(rep);
    for (const p of probs) problems.push(it.rel + ': ' + p);
  }

  // 3. どのメモからも参照されていないファイル(取り込んでいない)
  const unused = all.filter(r => !/\.md$/i.test(r)).filter(r => { try { return !referenced.has(fs.realpathSync(path.join(vault, r))); } catch (e) { return true; } });

  // 4. 一覧(元のファイルの順)
  report.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const csvCell = s => '"' + String(s).replace(/"/g, '""') + '"';
  const rows = [['ID', '元のファイル', '題名'].concat(mode === 'folder' ? ['フォルダ'] : []).concat(['作成日時', '更新日時', '添付', '注意'])]
    .concat(report.map(r => [r.id, csvCell(r.rel), csvCell(r.title)].concat(mode === 'folder' ? [csvCell(r.folder)] : [])
      .concat([new Date(r.created).toISOString(), new Date(r.updated).toISOString(), r.attachments, csvCell(r.problems.join(' / '))])))
    .concat(unused.map(r => ['', csvCell(r), '""'].concat(mode === 'folder' ? ['""'] : []).concat(['', '', 0, csvCell(/\.canvas$/i.test(r) ? 'メモではないため変換していません(canvas)' : 'どのメモからも参照されていないため、取り込んでいません')])));
  fs.writeFileSync(path.join(out, 'obsidian-import-map.csv'), BOM + rows.map(r => r.join(',')).join('\n') + '\n');
  return { notes: notes, attachments: attachments, linksFound: linksFound, linksMissing: linksMissing, unused: unused, problems: problems, report: report };
}

module.exports = { importObsidian, walk };

if (require.main === module) {
  const USAGE = '使い方: node tools/import-obsidian.js <保管庫のフォルダ> <出力フォルダ> [--folders=tag|folder|none] [--body-tags] [--exclude=<フォルダ>] [--read-only]';
  const args = process.argv.slice(2), files = [], opts = { log: s => console.log(s), exclude: [] };
  for (const a of args) {
    let m;
    if (!a.startsWith('--')) files.push(a);
    else if ((m = /^--folders=(tag|folder|none)$/.exec(a))) opts.folders = m[1];
    else if (a === '--body-tags') opts.bodyTags = true;
    else if (a === '--read-only') opts.readOnly = true;
    else if ((m = /^--exclude=(.+)$/.exec(a))) opts.exclude.push(m[1]);
    else { console.error('知らないオプションです: ' + a + '\n' + USAGE); process.exit(2); }
  }
  if (files.length !== 2) { console.error(USAGE); process.exit(2); }
  try {
    const r = importObsidian(files[0], files[1], opts);
    console.log(r.notes + ' 件のメモ(添付 ' + r.attachments + ' 個)を ' + path.resolve(files[1]) + ' に書きました。');
    if (r.linksFound || r.linksMissing) console.log('メモどうしのリンク: ' + r.linksFound + ' 個をメモへのリンクにしました' + (r.linksMissing ? '。行き先のメモが無いもの: ' + r.linksMissing + ' 個(文字にしました)' : '') + '。');
    if (r.unused.length) console.log('どのメモからも参照されていないため取り込まなかったファイル: ' + r.unused.length + ' 個(obsidian-import-map.csv にあります)');
    if (r.problems.length) { console.log('注意(' + r.problems.length + ' 件。obsidian-import-map.csv の「注意」の列にもあります):'); for (const p of r.problems) console.log('  ' + p); }
  } catch (e) { console.error(e.message); process.exit(1); }
}
