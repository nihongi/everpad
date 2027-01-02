'use strict';
/* 自動テスト用の一時フォルダ。テストのプロセスが終わるときに、まとめて消す(テストが途中で失敗したときも)。
   test フォルダに置くと、それ自体がテストとして動いてしまうので、ここに置く */
const fs = require('fs');
const os = require('os');
const path = require('path');

const made = [];
function testTmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix || 'everpad-test-'));
  if (!made.length) process.on('exit', clean);
  made.push(dir);
  return dir;
}
function clean() {
  // 消せないフォルダがあっても、テストの結果は変えない
  for (const dir of made.splice(0)) try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* 使用中など */ }
}

module.exports = { testTmp };
