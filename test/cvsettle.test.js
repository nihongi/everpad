'use strict';
/* プレビューと履歴の表示: 画面の外のかたまり(content-visibility: auto)の高さを、手の空いた時間に測って本当の高さにしておく
   (見積もりのままだと、初めてスクロールしたときに全体の高さが変わり、スクロールバーのつまみがマウスからずれる) */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');

test('かたまりの高さ: 一時的に描いて測り、auto なしの仮の高さにする。少しずつ、手の空いた時間に', () => {
  const app = read('renderer/app.js');
  assert.ok(app.includes("batch.forEach(x => x.classList.add('cv-measure'));"));
  assert.ok(app.includes('const hs = batch.map(hvInner);'));
  assert.ok(app.includes("x.classList.remove('cv-measure');"));
  assert.ok(app.includes("if (hs[k] > 0) x.style.containIntrinsicSize = Math.round(hs[k] * 100) / 100 + 'px';"));
  assert.ok(app.includes('const end = performance.now() + 8;'));
  assert.ok(app.includes('requestIdleCallback(f, { timeout: 300 })'));
  // スライド・書き足す所・編集欄・変更箇所は、もともと省かないので測らない
  assert.ok(app.includes("const CV_SKIP = '.slide, .pe-tail, .pe-edit, .hv-open';"));
});

test('かたまりの高さ: 作り直したとき(プレビュー・履歴)、幅が変わったとき、画像を読み込んだときに測り直す。再生中は測らない', () => {
  const app = read('renderer/app.js');
  assert.ok(app.includes("    cvAfter(pv, ':scope > *', lastHydrate);\n  }"));
  assert.ok(app.includes("if (S.playing) cvStop(body); else cvAfter(body, ':scope > .md > *', lastHydrate);"));
  assert.ok(app.includes("if (S.playing) cvStop(body); else cvAfter(body, '.hck', null);"));
  assert.ok(app.includes("timers.set(el, setTimeout(() => cvAfter(el, cvSel.get(el), null), 300));"));
  assert.ok(app.includes("ro.observe($('preview'));") && app.includes("ro.observe($('hvBody'));"));
  assert.ok(app.includes("if (e.target.tagName !== 'IMG' || !cvSel.has(root)) return;"));
  // 図と数式を描き終えてから測る
  assert.ok(app.includes('Promise.resolve(drawn).catch(() => {}).then(() => { if (cvTok.get(root) === tok) cvSettle(root, sel); });'));
});

test('かたまりの高さ: 測る間だけ描く CSS(プレビュー・履歴のプレビュー・変更箇所の表示)', () => {
  const css = read('renderer/styles.css');
  assert.ok(css.includes('#preview > .cv-measure, #hvBody > .md > .cv-measure, .hck.cv-measure { content-visibility: visible; }'));
  // ふだんは今までどおり、画面の外を省く
  assert.ok(css.includes('#preview > *, #hvBody > .md > * { content-visibility: auto; contain-intrinsic-size: auto 1.6em; }'));
});
