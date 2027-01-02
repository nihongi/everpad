'use strict';
/*
 * 「エクスポート」の「Markdown…」: メモの本文を、GitHub などほかのソフトで見やすい Markdown のファイルにする
 * (Electron に依存しないので、テストできる)。することは2つ。
 *
 *  1. 添付(attach:<添付の名前>)を、ふつうのファイルとしてフォルダに出し、本文の参照を相対パスに書き換える。
 *       ![画面の例.png](attach:3fa9….png)  →  ![画面の例.png](images/画面の例.png)
 *  2. 書き方を変える(mode が 'github' か 'obsidian' のとき)。EverPad のプレビューと同じに見えるようにする。
 *       - 段落の中の改行: 行の最後に空白を2つ足す(GitHub のファイルの表示では、ただの改行は1行につながる)
 *       - セルを結合した表・見出しが2行以上の表・セルだけの配置のある表: HTML の表にする。表の題名は、表の上の太字の行にする
 *       - 数式: \( \)・\[ \] を $ $・$$ $$ にする。GitHub は $ $ の中の \\ や \{ を Markdown のエスケープとして読んで
 *         壊すので、そうなる式だけ、壊れない書き方($`…`$ と ```math のかたまり)にする
 *       - リストの中の字下げ・脚注の続きの字下げをそろえ、表・引用・リストのすぐ下の文の前に空の行を入れる
 *       - 他のメモへのリンクと、書き出さない添付は、名前の文字だけにする。絵文字の書き方(:smile:)は絵文字の文字にする
 *     'obsidian' は、Obsidian で確かめた違い(2026-12、Obsidian 1.15.1)に合わせる:
 *       - 数式はいつも $…$ と $$…$$(Obsidian は $`…`$ と ```math を数式として読まない。$ の中の \\ や \{ はそのまま読む)
 *       - 数式のある行の \$ はそのまま(<span>$</span> は、数式の区切りに読まれて崩れる)
 *       - HTML の表のセルは HTML で書き、空の行を入れない(Obsidian は HTML の中の Markdown を読まず、空の行で表が崩れる)
 *
 * かたまりの読み方は renderer/core.js の mdBlocks・mdList・inline と同じ順にする(プレビューと同じに読むため)。
 * コードブロックとコード表記の中は書き換えない。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const C = require('./renderer/core');

const ATT_ID = '[0-9a-f]{16}(?:\\.[a-z0-9]{1,8})?';
const ATT_IMG_RE = new RegExp('!\\[([^\\]]*)\\]\\(attach:(' + ATT_ID + ')\\)', 'g');
const ATT_FILE_RE = new RegExp('\\[([^\\]]+)\\]\\(attach:(' + ATT_ID + ')\\)', 'g');
const ATT_SRC_RE = new RegExp('(<img\\b[^>]*?\\bsrc\\s*=\\s*)(?:"\\s*attach:(' + ATT_ID + ')\\s*"|\'\\s*attach:(' + ATT_ID + ')\\s*\'|attach:(' + ATT_ID + ')(?=[\\s/>]))[^>]*>', 'gi');
const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

/* ---------- 文中 ---------- */
// 書き換えない部分を退避しておく目印(文字番号 1。本文からは先に取り除く)
const MARK = String.fromCharCode(1), MARK_RE = new RegExp(MARK + '(\\d+)' + MARK, 'g');
const dropMarks = s => s.split(MARK).join('');
function holder() {
  const kept = [];
  const back = s => { while (s.indexOf(MARK) >= 0) s = s.replace(MARK_RE, (_, i) => kept[+i] || ''); return s; };
  return { put: s => MARK + (kept.push(s) - 1) + MARK, back: back };
}
/* 文中のコード表記を、囲みのバッククォートごと退避する(core.js の codeSpans と同じ読み方) */
function holdCode(src, put) {
  let out = '', i = 0;
  const run = k => { let n = 0; while (src[k + n] === '`') n++; return n; };
  while (i < src.length) {
    const a = src.indexOf('`', i);
    if (a < 0) break;
    out += src.slice(i, a);
    const n = run(a);
    let close = -1;
    for (let k = a + n; ;) {
      const j = src.indexOf('`', k);
      if (j < 0) break;
      const m = run(j);
      if (m === n) { close = j; break; }
      k = j + m;
    }
    if (close < 0) { out += src.slice(a, a + n); i = a + n; continue; }
    out += put(src.slice(a, close + n));
    i = close + n;
  }
  return out + src.slice(i);
}
/* GitHub が $ $ の中を Markdown として読んで、式が変わってしまうか(\\ \{ \, などのエスケープ、* や _ の斜体、HTML、文字参照) */
function texAtRisk(tex) {
  if (/\\[!-/:-@[-`{-~]/.test(tex)) return true;
  if ((tex.match(/\*/g) || []).length > 1 || tex.indexOf('~~') >= 0) return true;
  if (/<[A-Za-z/!?]/.test(tex) || /&#?\w+;/.test(tex)) return true;
  return /(?:^|[\s!-/:-@[-^`{-~])_(?=\S)[\s\S]*_/.test(tex);
}
function inlineTex(tex, display, cx) {
  const t = tex.trim();
  if (cx.mode === 'obsidian') return display ? '$\\displaystyle ' + t + '$' : '$' + t + '$';   // 文中の $$ は、Obsidian では後ろを崩すことがある
  if (!texAtRisk(t) || t.indexOf('`') >= 0) return display ? '$$' + t + '$$' : '$' + t + '$';
  return '$`' + (display ? '\\displaystyle ' : '') + t + '`$';
}
/* 独立した行の数式。壊れる式(空の行や、リスト・見出しに読まれる行があるものも)は ```math のかたまりにする */
function blockTex(tex, cx) {
  const t = tex.trim(), lines = t.split('\n');
  if (cx.mode === 'obsidian') return ['$$'].concat(lines, ['$$']);
  const risky = texAtRisk(t) || lines.some(l => /^\s*$/.test(l) || /^\s*(?:[-+*#>=|]|\d+[.)]\s|`{3}|~{3})/.test(l));
  return risky && t.indexOf('```') < 0 ? ['```math'].concat(lines, ['```']) : ['$$'].concat(lines, ['$$']);
}
/* HTML の <img src="attach:…">。block は HTML のかたまりの中(Markdown が読まれない所)。
   枠の大きさを決めた PDF は、書いたままの書き方でなければ、リンクか、その場に表示する書き方にする */
function attachHtml(s, cx, block) {
  return s.replace(ATT_SRC_RE, (m, head, a, b, c) => {
    const id = a || b || c;
    const alt = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m), name = alt ? alt[1] || alt[2] || '' : '', pdf = C.isPdfName(id);
    const url = cx.att(id, name, !pdf);
    if (url != null && pdf && cx.compat) {
      const label = name || C.esc(cx.name(id));
      return block ? '<a href="' + url + '">' + label + '</a>' : (cx.mode === 'obsidian' ? '!' : '') + '[' + label.replace(/[[\]]/g, ' ') + '](' + url + ')';
    }
    if (url == null) return cx.compat ? name || C.esc(cx.name(id)) : m;
    return m.replace(/(\bsrc\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s>]+)/i, (_, p) => p + '"' + url + '"');
  });
}
/* 1行の文。cx: { compat, att(id, 本文での名前, 画像か) → 書き出した相対パス(書き出さなければ null), name(id) → 名前 } */
function inline(src, cx) {
  const h = holder();
  let s = holdCode(src, h.put);
  const dollars = [];
  let maths = 0;
  s = s.replace(/\\\$/g, m => { dollars.push(h.put(m)); return dollars[dollars.length - 1]; });
  const tex = (t, display, raw) => { const x = h.back(t); maths++; return h.put(cx.compat && x.trim() ? inlineTex(x, display, cx) : h.back(raw)); };
  s = s.replace(/\\\((.+?)\\\)/g, (m, t) => tex(t, false, m));
  s = s.replace(/\\\[(.+?)\\\]/g, (m, t) => tex(t, true, m));
  s = s.replace(/\$\$(.+?)\$\$/g, (m, t) => tex(t, true, m));
  s = C.inlineDollars(s, t => tex(t, false, '$' + t + '$'));
  s = s.replace(C.ESCAPE_RE, m => h.put(m));
  s = s.replace(C.HTML_TOKEN_RE, m => h.put(attachHtml(m, cx)));
  s = s.replace(ATT_IMG_RE, (m, alt, id) => {
    // その場に表示する PDF: GitHub は ![](….pdf) を壊れた画像にするので、リンクにする(Obsidian は、そのままその場に表示する)
    const pdf = C.isPdfName(id), url = cx.att(id, h.back(alt), !pdf);
    return h.put(url != null ? (pdf && cx.mode === 'github' ? '[' + (alt.trim() || cx.name(id)) + '](' : '![' + alt + '](') + url + ')' : cx.compat ? alt.trim() || cx.name(id) : m);
  });
  s = s.replace(ATT_FILE_RE, (m, t, id) => { const url = cx.att(id, h.back(t), false); return h.put(url != null ? '[' + t + '](' + url + ')' : cx.compat ? t : m); });
  if (cx.compat) s = C.emojiText(s.replace(C.NOTE_LINK_RE, (m, t) => t));
  // 数式のある行の \$: GitHub では数式の区切りと区別できないので、<span> で囲む(GitHub の説明にある書き方)
  if (cx.mode === 'github' && maths) for (const d of dollars) s = s.split(d).join('<span>$</span>');
  return h.back(s);
}

/* ---------- かたまり ---------- */
const isBlank = s => /^\s*$/.test(s);
const gap = out => { if (out.length && out[out.length - 1] !== '') out.push(''); };
const indent = (lines, n) => { const p = ' '.repeat(n); return lines.map(l => (l ? p + l : '')); };

/* コードブロック。字下げを外し、閉じの行が無ければ足す。{ lines, next } */
function fence(lines, i) {
  const ind = lines[i].match(/^\s*/)[0].length, open = lines[i].match(C.FENCE_OPEN_RE)[1];
  const dedent = new RegExp('^\\s{0,' + ind + '}');
  const out = [lines[i].trim()];
  for (i++; i < lines.length && !C.fenceCloses(lines[i], open); i++) out.push(lines[i].replace(dedent, ''));
  out.push(open);
  return { lines: out, next: i + 1 };
}
/* 段落。行の間は「空白2つ+改行」。EverPad ではただの文字でも、GitHub では見出しやリストになる行は、\ を足して文字にする */
function paragraph(lines, cx) {
  return lines.map((ln, k) => {
    let s = inline(ln, cx).replace(/^[ \t]+|[ \t]+$/g, '');
    if (/^(?:[-+*]|#{1,6})$/.test(s) || (k > 0 && s === '--')) s = '\\' + s;
    else if (/^\d{1,9}[.)]$/.test(s)) s = s.slice(0, -1) + '\\' + s.slice(-1);
    // <img …> だけの行は、GitHub では HTML のかたまりの始まりになり、次の行からの Markdown が読まれないので、<br> を付けて段落のままにする
    if (k === 0 && lines.length > 1 && /^<img\b[^<>]*>$/i.test(s)) return s + '<br>';
    return k < lines.length - 1 ? s + '  ' : s;
  });
}
/* Obsidian 向けのセル: 中身を EverPad と同じ読み方で HTML にし、EverPad だけの部分(添付・他のメモへのリンク・数式・絵文字)を直す。1行で返す */
const unent = s => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function cellHtml(text, cx) {
  // EverPad のセルと同じく、いつも1つの段落の文として読ませる(行の頭の - や # や <ul> を、リスト・見出し・HTML のかたまりにしない)
  const S = String.fromCharCode(2);
  let h = C.md(S + text).replace(/\n/g, '');
  h = h.replace(new RegExp('^<p>' + S + '([\\s\\S]*)</p>$'), '$1').split(S).join('');
  h = h.replace(/<img class="att-img" data-att="([^"]+)"([^>]*)>/g, (m, id, rest) => {
    const alt = /\balt="([^"]*)"/.exec(rest), name = alt ? unent(alt[1]) : '';
    const url = cx.att(id, name, true);
    return url == null ? C.esc(name || cx.name(id)) : '<img src="' + url + '"' + rest + '>';
  });
  h = h.replace(/<a class="att-file(?: att-pdf)?" href="#" data-att="([^"]+)" title="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (m, id, t, inner) => {
    const url = cx.att(id, unent(t), false);
    return url == null ? inner : '<a href="' + url + '">' + inner + '</a>';
  });
  h = h.replace(/<a class="note-link"[^>]*>([\s\S]*?)<\/a>/g, '$1');
  h = h.replace(/<span class="link-other" data-target="([^"]*)">([\s\S]*?)<\/span>/g, '<a href="$1">$2</a>');
  h = h.replace(/<span class="emoji"[^>]*>([\s\S]*?)<\/span>/g, '$1');
  h = h.replace(/<(span|div) class="math( math-display)?[^"]*" data-tex="([^"]*)"[^>]*>[\s\S]*?<\/\1>/g, (m, t, d, tex) => '$' + (d ? '\\displaystyle ' : '') + tex + '$');
  return h.replace(/<[^>]+>/g, tag => tag.replace(/\s(?:class|data-[\w-]+|loading|id|target|rel)="[^"]*"/g, ''));
}
/* HTML の表の1つのセル。ただの文字はそのまま、書式のある文は、GitHub では前後に空の行を入れて Markdown として読ませ、
   Obsidian では HTML にする */
function htmlCell(a, tag, align, cx) {
  const open = '<' + tag + (a.cs > 1 ? ' colspan="' + a.cs + '"' : '') + (a.rs > 1 ? ' rowspan="' + a.rs + '"' : '')
    + (align !== 'l' || tag === 'th' ? ' align="' + { l: 'left', c: 'center', r: 'right' }[align] + '"' : '') + '>';
  const close = '</' + tag + '>';
  const plain = a.text.split(/<br\s*\/?>/i);
  if (!plain.some(s => /[*_`$\\<>&[\]~:]|https?:|www\./i.test(s))) return [open + plain.join('<br>') + close];
  if (cx.mode === 'obsidian') return [open + cellHtml(a.text, cx) + close];
  let s = inline(a.text, cx);
  if (/^(?:(?:[-+*]|#{1,6}|\d{1,9}[.)])(?:\s|$)|>)/.test(s)) s = s.replace(/^(\d*)/, '$1\\');   // 行の頭でリストや見出しに読まれないように
  return [open, '', s, '', close];
}
/* 表(mdBlocks と同じ読み方)。heads・body は元の行。{ lines } */
function table(heads, delim, body, cap, cx) {
  const dl = C.splitRow(delim), al = dl.map(c => (/^:-+:$/.test(c) ? 'c' : /-:$/.test(c) ? 'r' : 'l'));
  const g = C.tableGrid(heads.concat(body).map(l => C.splitRaw(l)), heads.length, dl.length);
  const own = a => (a.al && a.al !== al[a.c] ? a.al : '');
  const out = [];
  if (cap) {
    const t = inline(cap.text, cx);
    out.push((cap.label ? '<a name="' + C.esc(cap.label) + '"></a>' : '') + (t.indexOf('*') < 0 ? '**' + t + '**' : t), '');
  }
  if (heads.length === 1 && !g.anchors.some(a => a.cs > 1 || a.rs > 1 || own(a))) {
    return out.concat([inline(heads[0], cx).trim(), delim.trim()], body.map(l => inline(l, cx).trim()));
  }
  out.push('<table>');
  g.byRow.forEach((row, r) => {
    out.push('<tr>');
    for (const a of row) out.push(...htmlCell(a, r < heads.length ? 'th' : 'td', own(a) || al[a.c], cx));
    out.push('</tr>');
  });
  out.push('</table>');
  return out;
}
/* リスト(mdList と同じ読み方)。字下げは、GitHub で同じ入れ子になる深さ(親の項目の文の始まり)にそろえる。終わりの次の行を返す */
function list(lines, i, out, cx) {
  const width = s => s.match(/^\s*/)[0].replace(/\t/g, '  ').length;
  const stack = [];   // { ind: 元の字下げ, col: 元の文の始まり, out: 出す字下げ, text: 出す文の始まり, tag }
  while (i < lines.length) {
    const m = lines[i].match(LIST_RE);
    if (!m) {
      let j = i;
      while (j < lines.length && isBlank(lines[j])) j++;
      if (!stack.length || j >= lines.length) break;
      const top = stack[stack.length - 1];
      const c = LIST_RE.test(lines[j]) ? null : C.listCont(lines, j, top.ind + 2, top.col, LIST_RE);
      if (c) {
        const first = c.lines[0];
        const block = C.BLOCK_START_RE.test(first) || C.htmlBlockStart(first, false) || /^\s*<!--/.test(first) || (c.lines.length > 1 && C.isDelim(c.lines[1]));
        if (j > i || block) gap(out); else out[out.length - 1] += '  ';   // 項目の文のすぐ下の文は、改行して続ける
        out.push(...indent(blocks(c.lines, cx), top.text));
        i = c.next;
        continue;
      }
      if (/^\s+/.test(lines[j]) && C.FENCE_OPEN.test(lines[j])) { const f = fence(lines, j); out.push(...indent(f.lines, top.text)); i = f.next; continue; }
      if (j > i && LIST_RE.test(lines[j])) {
        const n = lines[j].match(LIST_RE);
        if (width(lines[j]) > stack[0].ind || (/\d/.test(n[2]) ? 'ol' : 'ul') === stack[0].tag) { gap(out); i = j; continue; }
      }
      break;
    }
    const ind = width(m[1]), n = m[0].length - m[3].length - m[1].length - m[2].length;
    const col = ind + m[2].length + (n > 4 || !m[3] ? 1 : n);
    while (stack.length && ind < stack[stack.length - 1].ind) stack.pop();
    let top = stack[stack.length - 1];
    if (!top || ind !== top.ind) { top = { ind: ind, out: top ? top.text : 0, tag: /\d/.test(m[2]) ? 'ol' : 'ul' }; stack.push(top); }
    top.col = col;
    top.text = top.out + m[2].length + 1;
    out.push(' '.repeat(top.out) + (m[2] + ' ' + inline(m[3], cx)).trim());
    i++;
  }
  return i;
}
/* 行の並びを、書き方を変えた行の並びにする */
function blocks(lines, cx) {
  const out = [];
  let para = [], i = 0;
  let lazy = false;   // 直前が表・引用・リスト・脚注: すぐ下の文がその続きに読まれないよう、空の行を入れる
  const open = () => { if (lazy) gap(out); lazy = false; };
  const flush = () => { if (para.length) { open(); out.push(...paragraph(para, cx)); para = []; } };
  while (i < lines.length) {
    const ln = lines[i];
    const mb = /^\s*(?:`{3,}|~{3,})/.test(ln) ? null : C.mathBlock(lines, i);
    if (mb) { flush(); gap(out); out.push(...blockTex(mb.tex, cx)); lazy = true; i = mb.next; continue; }
    if (C.FENCE_OPEN.test(ln)) { flush(); open(); const f = fence(lines, i); out.push(...f.lines); i = f.next; continue; }
    if (isBlank(ln)) { flush(); out.push(''); lazy = false; i++; continue; }
    if (/^ {0,3}<!--/.test(ln)) {
      flush(); open();
      const from = ln.indexOf('<!--') + 4;
      out.push(attachHtml(ln, cx));
      i++;
      if (ln.indexOf('-->', from) < 0) while (i < lines.length) { const l = lines[i++]; out.push(attachHtml(l, cx)); if (l.indexOf('-->') >= 0) break; }
      continue;
    }
    const hb = C.htmlBlockStart(ln, para.length > 0);
    if (hb) {
      flush(); open();
      if (hb.until) { while (i < lines.length) { const l = lines[i++]; out.push(attachHtml(l, cx, true)); if (l.toLowerCase().indexOf('</' + hb.until) >= 0) break; } }
      else while (i < lines.length && !isBlank(lines[i])) out.push(attachHtml(lines[i++], cx, true));
      continue;
    }
    const hd = ln.match(/^(#{1,6})\s+(.*)$/);
    if (hd) { flush(); open(); out.push((hd[1] + ' ' + inline(hd[2], cx)).trim()); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(ln)) {
      flush();
      gap(out);   // 段落のすぐ下の --- は、GitHub では見出しになる
      out.push(out.length ? ln.trim() : '***');   // ファイルの最初の --- は、フロントマターに読まれる
      lazy = false; i++;
      continue;
    }
    if (/^>\s?/.test(ln)) {
      flush(); open();
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      const alert = /^\s*\[!(?:note|tip|important|warning|caution)\]\s*$/i.test(buf[0]);
      const inner = alert ? [buf[0].trim()].concat(blocks(buf.slice(1), cx)) : blocks(buf, cx);
      out.push(...inner.map(l => (l ? '> ' + l : '>')));
      lazy = true;
      continue;
    }
    if (LIST_RE.test(ln)) {
      const n = /^\s*(\d+)/.exec(ln), mid = para.length > 0;
      flush(); open();
      if (mid && n && +n[1] !== 1) gap(out);   // 1 以外から始まる番号は、段落のすぐ下ではリストにならない
      i = list(lines, i, out, cx);
      lazy = true;
      continue;
    }
    if (ln.indexOf('|') >= 0 && i + 1 < lines.length && C.isDelim(lines[i + 1]) && C.splitRaw(ln).length === C.splitRow(lines[i + 1]).length) {
      // 見出しの行を足す: 段落の終わりの、「|」で始まる行。その上の「[…]」だけの行は表題(mdBlocks と同じ)
      const heads = [ln];
      let cap = null;
      while (para.length && para[para.length - 1].trim()[0] === '|') heads.unshift(para.pop());
      if (para.length && (cap = C.tableCaption(para[para.length - 1]))) para.pop();
      flush(); gap(out); lazy = false;
      const delim = lines[i + 1], body = [];
      i += 2;
      while (i < lines.length && !isBlank(lines[i]) && lines[i].indexOf('|') >= 0 && !(lines[i].trim()[0] !== '|' && C.tableCaption(lines[i]))) body.push(lines[i++]);
      if (!cap && i < lines.length && (cap = C.tableCaption(lines[i]))) i++;
      out.push(...table(heads, delim, body, cap, cx));
      lazy = true;
      continue;
    }
    para.push(ln);
    i++;
  }
  flush();
  return out;
}

/* 書き方は変えずに、添付の参照だけを書き換える(行の数も形も変わらない) */
function plain(lines, cx) {
  let open = null, quoted = false;
  return lines.map(ln => {
    if (open) {
      if (quoted && !/^\s*>/.test(ln)) open = null;   // 引用が終われば、その中のコードブロックも終わる
      else { if (C.fenceCloses(quoted ? ln.replace(/^[\s>]+/, '') : ln, open)) open = null; return ln; }
    }
    const pre = /^(?:[ \t]*(?:>|[-*+][ \t]|\d{1,9}[.)][ \t]))*[ \t]*/.exec(ln)[0], rest = ln.slice(pre.length);
    if (C.FENCE_OPEN.test(rest)) { open = rest.match(C.FENCE_OPEN_RE)[1]; quoted = pre.indexOf('>') >= 0; return ln; }
    return inline(ln, cx);
  });
}

/* 書き方: 'raw'(書いたまま)・'github'・'obsidian' */
const MODES = ['raw', 'github', 'obsidian'];
const modeOf = o => (MODES.includes(o.mode) ? o.mode : o.compat ? 'github' : 'raw');
/* 本文を書き出す形にする。opts: { mode(または compat: 真なら 'github'), url(id) → 相対パスか null, name(id) → 名前 } */
function convert(text, opts) {
  const o = opts || {};
  const mode = modeOf(o);
  const cx = { mode: mode, compat: mode !== 'raw', att: id => (o.url ? o.url(id) : null), name: id => (o.name && o.name(id)) || id };
  const all = dropMarks(String(text)).replace(/\r\n?/g, '\n').split('\n');
  const skip = C.frontMatterLines(all);
  const head = all.slice(0, skip), lines = all.slice(skip);
  if (!cx.compat) return head.concat(plain(lines, cx)).join('\n');
  // 脚注の定義は、続きの行の字下げを GitHub と同じ4つにする(EverPad では2つでも続きになる)
  const src = lines.slice(), out = [];
  let at = 0;
  const add = part => { if (part.length && out.length && out[out.length - 1] !== '' && part[0] !== '') out.push(''); out.push(...part); };
  for (const f of C.footnoteDefs(lines).spans) {
    add(blocks(src.slice(at, f.from), cx));
    const body = blocks(f.lines, cx);
    if (out.length && out[out.length - 1] !== '' && !/^(?: {4}|\[\^)/.test(out[out.length - 1])) out.push('');
    out.push('[^' + f.label + ']:' + (body[0] ? ' ' + body[0] : ''), ...indent(body.slice(1), 4));
    at = f.to;
  }
  add(blocks(src.slice(at), cx));
  // フロントマターが無ければ、最初の --- をフロントマターに読まれないようにするのは blocks がする。あるときは、そのまま残す
  return head.concat(out).join('\n');
}

/* 本文に出てくる添付(コードの外)を、出てくる順に。{ id, name(本文での名前), image } */
function attachments(text) {
  const out = [], seen = new Set();
  const see = (id, name, image) => { if (!seen.has(id)) { seen.add(id); out.push({ id: id, name: name.trim(), image: image }); } return null; };
  const all = dropMarks(String(text)).replace(/\r\n?/g, '\n').split('\n');
  const body = all.slice(C.frontMatterLines(all));
  plain(body, { compat: false, att: see, name: id => id });
  // 1行の中では画像を先に読むので、出てくる順に並べ直す
  const all1 = body.join('\n'), at = new Map(out.map(r => [r.id, all1.indexOf('attach:' + r.id)]));
  return out.sort((x, y) => at.get(x.id) - at.get(y.id));
}

/* ---------- ファイル ---------- */
const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;
/* 書き出すファイルの名前: 本文での名前から作る(無ければ image-3fa9c1d2.png の形)。空白や、ファイル名・URL で困る記号は - にする */
function fileName(ref) {
  const dot = ref.id.indexOf('.'), ext = dot < 0 ? '' : ref.id.slice(dot);
  let s = String(ref.name || '').normalize('NFC').replace(/\\([!-/:-@[-`{-~])/g, '$1');
  if (ext && s.toLowerCase().endsWith(ext)) s = s.slice(0, -ext.length);
  else if (ref.image && C.isImageName(s)) s = s.replace(/\.[^.]*$/, '');
  s = Array.from(s, c => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c)).join('');
  s = s.replace(/[\s\\/:*?"<>|#%&{}$!'`@+=()[\],;^~]+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  s = Array.from(s).slice(0, 60).join('').replace(/[-.]+$/, '');
  if (!s) s = (ref.image ? 'image-' : 'file-') + ref.id.slice(0, 8);
  return (RESERVED.test(s) ? '_' : '') + s + ext;
}
/* 置いてあるファイルの中身が、その添付と同じか(添付の名前は、中身の SHA-256 の先頭16桁) */
function sameFile(file, id) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16) === id.slice(0, 16); } catch (e) { return false; }
}
/* refs(書き出す添付)の、dir での名前を決める。id → 名前。
   同じ名前で中身の違うもの(ほかの添付でも、前からあるファイルでも)は上書きせず、名前の後ろに記号を付ける。
   taken: 使わない名前(同じフォルダに書く .md のファイル) */
function fileNames(refs, dir, taken) {
  const names = new Map(), used = new Set((taken || []).map(x => x.toLowerCase()));
  for (const ref of refs) {
    const full = fileName(ref), dot = ref.id.indexOf('.') < 0 ? full.length : full.lastIndexOf('.');
    const stem = full.slice(0, dot), ext = full.slice(dot);
    for (let k = 0; ; k++) {
      const name = stem + (k ? '-' + ref.id.slice(0, 8) : '') + (k > 1 ? '-' + k : '') + ext;
      const p = path.join(dir, name);
      if (used.has(name.toLowerCase()) || (fs.existsSync(p) && !sameFile(p, ref.id))) continue;
      used.add(name.toLowerCase());
      names.set(ref.id, name);
      break;
    }
  }
  return names;
}
/* 添付を入れるフォルダの名前(images や docs/images)を確かめて、/ 区切りでそろえる。使えなければ null */
function cleanSub(s) {
  const parts = String(s == null ? '' : s).trim().split(/[\\/]+/).map(x => x.trim()).filter(x => x);
  if (!parts.length || /^\s*[\\/]/.test(String(s))) return null;
  const bad = x => /[:*?"<>|]/.test(x) || /[.]$/.test(x) || RESERVED.test(x) || x.length > 100 || Array.from(x).some(c => c.charCodeAt(0) < 32);
  return parts.length > 8 || parts.some(bad) ? null : parts.join('/');
}
const encodeSeg = s => s.replace(/[\s%#?()<>[\]"'&`|$*~\\]/g, c => { const e = encodeURIComponent(c); return e !== c ? e : '%' + c.charCodeAt(0).toString(16).toUpperCase(); });
/* Markdown のファイルから見た、フォルダ dir の中のファイルの相対パス(/ 区切り)。別のドライブなどで作れなければ null */
function relUrl(mdFile, dir, name) {
  const rel = path.relative(path.dirname(mdFile), dir);
  if (path.isAbsolute(rel)) return null;
  return rel.split(path.sep).filter(x => x).concat(name ? [name] : []).map(encodeSeg).join('/');
}
/* 書き出す。o: { text, file(.md のパス), mode(または compat), refs(書き出す添付 { id, name, image }), all(本文の添付すべて), dir(添付を入れるフォルダ), source(id) → 添付のファイルのパス }。
   添付を先に書き、最後に .md を書く(途中で失敗したときに、画像の無い .md だけが残らないように)。書き出した添付の数を返す */
function write(o) {
  const names = o.refs.length ? fileNames(o.refs, o.dir, path.relative(path.dirname(o.file), o.dir) === '' ? [path.basename(o.file)] : []) : new Map();
  const labels = new Map((o.all || o.refs).map(r => [r.id, r.name || fileName(r)]));
  const text = convert(o.text, {
    mode: modeOf(o),
    url: id => (names.has(id) ? relUrl(o.file, o.dir, names.get(id)) : null),
    name: id => labels.get(id)
  });
  if (names.size) fs.mkdirSync(o.dir, { recursive: true });
  for (const [id, name] of names) {
    const to = path.join(o.dir, name);
    if (!fs.existsSync(to)) fs.copyFileSync(o.source(id), to, fs.constants.COPYFILE_EXCL);
  }
  fs.writeFileSync(o.file, text.replace(/\n/g, '\r\n'), 'utf8');
  return names.size;
}

module.exports = { MODES, convert, attachments, fileName, fileNames, cleanSub, relUrl, write, texAtRisk };
