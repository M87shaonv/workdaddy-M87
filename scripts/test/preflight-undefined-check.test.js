'use strict';
// 预检漏 return 时不能再抛 TypeError，也不能再谎报「检查通过」。
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const SCRIPT_DIR = path.join(__dirname, '..');
const ops = require(path.join(SCRIPT_DIR, 'session-ops.js'));

test('预检：检查函数漏了 return，失败项仍带可读原因', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-undefined-'));
  const result = await ops.preflight([
    () => ops.checkNoRecoveryLock(dir),
    // 这正是 daemon 会话删除/导入预检里「表存在才检查」的那种写法：
    // 条件不成立时没有 return，Promise 解析成 undefined。
    async () => {},
  ]);
  assert.equal(result.ok, false, '漏 return 不等于检查通过');
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].ok, false);
  assert.match(result.failed[0].error, /@preflight:undefined/);
  // 调用方按失败项取原因，不能再抛 TypeError。
  assert.doesNotThrow(() => result.failed[0].error);
});

test('预检：返回 false 或空错误时补出可读原因', async () => {
  const result = await ops.preflight([
    async () => ({ name: '无原因', ok: false }),
    async () => ({ ok: false, error: '' }),
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.failed.length, 2);
  assert.match(result.failed[0].error, /@preflight:no-error/);
  assert.equal(result.failed[1].error, '@preflight:no-error');
});

test('daemon 两处失败项读取都带兜底', () => {
  const source = fs.readFileSync(path.join(SCRIPT_DIR, 'daemon.js'), 'utf8');
  assert.equal(source.includes('ready.failed[0].error'), false, '不能再裸取 failed[0].error');
  assert.equal(source.includes("(ready.failed[0] || {}).error"), true);
});
