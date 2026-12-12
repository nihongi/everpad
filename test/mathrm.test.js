'use strict';
/* GitHub と同じ化学式の書き方(\mathrm{CO_2})。数式の中の _ は書式にならず、KaTeX で下付きになる。
   数式エディタの「化学」のタブとひな型、ヘルプの例にも載せている */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const C = require('../renderer/core');
const P = require('../renderer/mathpalette');

const withKatex = fn => () => {
  global.katex = require('katex');
  require('katex/contrib/mhchem');
  try { fn(); } finally { delete global.katex; }
};
const texs = html => [...html.matchAll(/data-tex="([^"]*)"/g)].map(m => m[1]);

test('\\mathrm{CO_2}: 文中・独立した行・表・箇条書きで、誤りなく数式になる', withKatex(() => {
  const NL = String.fromCharCode(10);
  const cases = [
    ['水は $\\mathrm{H_2O}$、二酸化炭素は $\\mathrm{CO_2}$ です。', ['\\mathrm{H_2O}', '\\mathrm{CO_2}']],
    ['$$' + NL + '\\mathrm{2H_2 + O_2 \\rightarrow 2H_2O}' + NL + '$$', ['\\mathrm{2H_2 + O_2 \\rightarrow 2H_2O}']],
    ['| a | b |' + NL + '|---|---|' + NL + '| $\\mathrm{CO_2}$ | $\\mathrm{SO_4^{2-}}$ |', ['\\mathrm{CO_2}', '\\mathrm{SO_4^{2-}}']],
    ['- $\\mathrm{CO_2}$ と $\\mathrm{O_2}$', ['\\mathrm{CO_2}', '\\mathrm{O_2}']]
  ];
  for (const [src, want] of cases) {
    const h = C.md(src);
    assert.deepStrictEqual(texs(h), want, src);
    assert.doesNotMatch(h, /math-error|<em>/, src);
    assert.strictEqual((h.match(/class="katex"/g) || []).length, want.length, src);
  }
}));

test('数式エディタ: 「化学」のタブとひな型に \\mathrm の化学式がある', () => {
  const chem = P.tabs.find(t => t.id === 'chem').items;
  for (const s of ['\\mathrm{}', '\\mathrm{H_2O}', '\\mathrm{CO_2}', '\\mathrm{SO_4^{2-}}']) assert.ok(chem.includes(s), s);
  const tpl = P.templates.find(g => g.en === 'Chemistry').items;
  assert.ok(tpl.some(it => it[2] === '\\mathrm{2H_2 + O_2 \\rightarrow 2H_2O}'));
});

test('ヘルプと README: \\mathrm{CO_2} の書き方を日本語と英語で説明する', () => {
  const help = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'help-content.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(help, /GitHub と同じ書き方にするときは、\\\\mathrm\{CO_2\}/);
  assert.match(help, /same way as on GitHub, surround them with \\\\mathrm\{ \}/);
  assert.strictEqual((help.match(/\$\\\\mathrm\{CO_2\}\$/g) || []).length, 2);   // 例(日本語と英語)
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(readme, /the same way as on GitHub with `\\mathrm\{…\}`, for example `\$\\mathrm\{CO_2\}\$`/);
  assert.match(readme, /GitHub と同じ `\\mathrm\{…\}` の書き方\(例: `\$\\mathrm\{CO_2\}\$`\)/);
});
