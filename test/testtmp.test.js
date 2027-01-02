'use strict';
/* テストの一時フォルダが残らないこと(tools/testtmp.js) */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

test('一時フォルダは、テストのプロセスが終わるときに消える(途中で失敗したときも)', () => {
  const lib = JSON.stringify(path.join(__dirname, '..', 'tools', 'testtmp.js'));
  for (const end of ['', 'throw new Error("x");', 'process.exit(3);']) {
    const code = 'const fs = require("fs"), { testTmp } = require(' + lib + '); const a = testTmp("everpad-tt-"), b = testTmp("everpad-tt-");'
      + 'fs.mkdirSync(a + "/sub"); fs.writeFileSync(a + "/sub/x", "x"); fs.writeSync(1, JSON.stringify([a, b, fs.existsSync(a + "/sub/x")]));' + end;
    const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' });
    const [a, b, was] = JSON.parse(r.stdout);
    assert.deepStrictEqual([was, a !== b, fs.existsSync(a), fs.existsSync(b)], [true, true, false, false], end);
  }
});

test('一時フォルダを自分で作るテストは、自分で消す(消さないなら testTmp を使う)', () => {
  const bad = fs.readdirSync(__dirname).filter(f => f.endsWith('.test.js') && f !== path.basename(__filename))
    .filter(f => { const s = fs.readFileSync(path.join(__dirname, f), 'utf8'); return s.includes('mkdtempSync(') && !s.includes('rmSync('); });
  assert.deepStrictEqual(bad, []);
});
