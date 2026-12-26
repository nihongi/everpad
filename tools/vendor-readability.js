'use strict';
/* 保存した Web ページのインポートで、本文を選び出すのに使う Mozilla の Readability を renderer/vendor/readability に写す。
   npm start と npm run dist の前に自動で動く(package.json の prestart / predist)。 */
const fs = require('fs');
const path = require('path');

const src = path.dirname(require.resolve('@mozilla/readability/package.json'));
const out = path.join(__dirname, '..', 'renderer', 'vendor', 'readability');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
for (const f of ['Readability.js', 'LICENSE.md']) fs.copyFileSync(path.join(src, f), path.join(out, f));
console.log('Readability ' + require('@mozilla/readability/package.json').version + ' → renderer/vendor/readability');
