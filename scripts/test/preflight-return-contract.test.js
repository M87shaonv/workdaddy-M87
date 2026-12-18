'use strict';
// 预检项漏 return 会让删除/导入永久失败；这里守住「每一项都必须给出结论」。
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');

const SCRIPT_DIR = path.join(__dirname, '..');

test('daemon 预检里没有「有条件才检查」的裸 return 分支', () => {
  const source = fs.readFileSync(path.join(SCRIPT_DIR, 'daemon.js'), 'utf8');
  const start = source.indexOf('async function sessionDataPreflight(');
  assert.ok(start > 0, '必须能找到 sessionDataPreflight');
  const end = source.indexOf('async function hasSessionModelSwitchEventsTable(', start);
  assert.ok(end > start, '必须能找到下一个函数边界');
  const body = source.slice(start, end);
  // 裸 return; 等于把 undefined 交给 preflight，检查项会被当成失败。
  assert.equal(/return\s*;/.test(body), false, '预检项不能裸 return，跳过的分支也要返回 { ok: true }');
});

test('preflight 文档要求：漏 return 记为失败而不是通过', async () => {
  const ops = require(path.join(SCRIPT_DIR, 'session-ops.js'));
  const result = await ops.preflight([async () => {}, async () => ({ name: 'B', ok: true })]);
  assert.equal(result.ok, false);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].ok, false);
  assert.match(result.failed[0].error, /@preflight:undefined/);
});
