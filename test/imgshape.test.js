'use strict';
/* 添付の画像の形: 一度読んだ画像は幅と高さを先に付けるので、高さの上限(max-height)で縮んでも横に伸びないように、
   幅の上限を「高さの上限 × 縦横の比(--ar)」までにする */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');

test('添付の画像: 縦横の比(--ar)を、覚えた大きさと読み込んだ大きさから付ける', () => {
  const app = read('renderer/app.js');
  assert.ok(app.includes("if (sz) img.style.setProperty('--ar', String(sz.w / sz.h));"));
  assert.ok(app.includes("img.style.setProperty('--ar', String(img.naturalWidth / img.naturalHeight));"));
  // 幅と高さを先に付けるのは、今までどおり(作り直したときに下の文が跳ねないように)
  assert.ok(app.includes('if (sz && !img.hasAttribute(\'width\') && !img.hasAttribute(\'height\')) { img.width = sz.w; img.height = sz.h; }'));
});

test('添付の画像: 幅の上限は、高さの上限ごとに「高さの上限 × 縦横の比」まで(本文・表・スライド・印刷)', () => {
  const css = read('renderer/styles.css');
  assert.ok(css.includes('.md img.att-img { max-width: min(100%, calc(70vh * var(--ar, 1000))); max-height: 70vh; height: auto;'));
  assert.ok(css.includes('.md td img.att-img, .md th img.att-img { max-height: 40vh; max-width: min(100%, calc(40vh * var(--ar, 1000))); }'));
  assert.ok(css.includes('.md .slide-in img.att-img { max-height: 40cqw; max-width: min(100%, calc(40cqw * var(--ar, 1000))); }'));
  // 印刷の画像の決まりは、添付の画像の幅の上限を上書きしない
  assert.ok(css.includes('.print-area .md img:not(.att-img) { max-width: 100%; height: auto; }'));
  assert.ok(!css.includes('.print-area .md img { max-width: 100%; height: auto; }'));
});
