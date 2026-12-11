'use strict';
/* 検索のバーを閉じたとき: 本文の表示の上端が上がった分だけスクロールを戻し、見ていた所(見つけた所)を画面の同じ高さに残す。
   開くときは今までどおり本文を下に押す(メモの最初の方がバーの下に隠れないように) */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');

test('検索のバーを閉じても、見ていた所が画面の同じ高さに残る(プレビュー・履歴・テキスト)', () => {
  const app = read('renderer/app.js');
  const i = app.indexOf('  function frShow() {');
  const body = app.slice(i, app.indexOf('\n  }\n', i));
  assert.ok(body.includes("const sc = hist ? $('hvBody') : S.mode === 'preview' ? $('preview') : $('editor');"));
  assert.ok(body.includes('const top0 = sc.getBoundingClientRect().top;'));
  // バーを出し入れした後の上端の差で戻す。上がったとき(閉じたとき)だけ
  assert.ok(body.indexOf("$('frbar').hidden = !on;") > body.indexOf('const top0'));
  assert.ok(body.includes('const dy = sc.getBoundingClientRect().top - top0;'));
  assert.ok(body.includes('if (dy < 0 && sc.clientHeight) sc.scrollTop += dy;'));
});
