'use strict';

// 共享会话池开启时，归属迁移会把所有账号的 spaces.user_id 统一成当前账号。
// 空间去重（dedupeSharedPoolSpaces）的分组键是「项目路径 + 账号」，所以去重一旦
// 排在迁移之后执行，三个账号里同路径的工作区就被视为同一组：127 条空间并成 44 条，
// 被删空间下的会话虽然改挂到保留的那条，但空间名、置顶、排序全部丢失，用户看到
// 侧边栏分组整片消失、会话跑到别的账号的工作区里。
//
// 这条用例把顺序钉死：去重只能在迁移之前、按各自账号执行；迁移函数里不得再兜底
// 重跑，否则「切换账号 / 启动对齐」这类同样走迁移的路径会在归属已经归一之后再合并
// 一次，破坏照样发生。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const daemon = fs.readFileSync(path.join(__dirname, '..', 'daemon.js'), 'utf8').replace(/\r\n/g, '\n');

function sliceFunction(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数: ' + signature);
  // 跳到函数体真正开始的 '{'（跳过参数表，默认值 options = {} 里也有大括号）。
  const parenClose = source.indexOf(') {', start);
  assert.notEqual(parenClose, -1, '找不到函数体起始: ' + signature);
  const bodyStart = parenClose + 2;
  // 从函数体起始处按大括号配对截出函数体，避免用正则跨函数误匹配。
  let depth = 0;
  for (let index = bodyStart; index < source.length; index += 1) {
    const ch = source[index];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(bodyStart, index + 1);
    }
  }
  throw new Error('函数体未闭合: ' + signature);
}

test('归属迁移函数里不得再调用空间去重', () => {
  const body = sliceFunction(daemon, 'async function migrateSharedPoolOwnershipExclusive(');
  assert.doesNotMatch(body, /dedupeSharedPoolSpaces\(/, '迁移后去重会把三个账号的同路径工作区压成一条');
  // 旧的「迁移后兜底合并」日志同样不该回来。
  assert.doesNotMatch(body, /重复工作区合并失败/);
  // 关键写语句仍在：迁移本身（改 user_id）没有被改坏。
  assert.match(body, /UPDATE spaces SET user_id = \? WHERE user_id <> \?;/);
  assert.match(body, /UPDATE sessions SET user_id = \? WHERE user_id <> \?;/);
});

test('开启流程在归属迁移之前按账号合并重复工作区', () => {
  const body = sliceFunction(daemon, 'async function enableSharedSessionPool(');
  const dedupeAt = body.indexOf("dedupeSharedPoolSpaces('shared-pool-enable-spaces')");
  const migrateAt = body.indexOf("migrateSharedPoolOwnership(uid, 'shared-pool-enable')");
  assert.notEqual(dedupeAt, -1, '开启流程必须在迁移前做一次按账号的空间去重');
  assert.notEqual(migrateAt, -1, '开启流程仍需迁移归属');
  assert.ok(dedupeAt < migrateAt, '去重必须排在迁移之前，否则账号维度已经丢失');
  // 备份必须先于任何删除：恢复备份是用户唯一的退路。
  const backupAt = body.indexOf('backupSharedPoolState({');
  assert.notEqual(backupAt, -1);
  assert.ok(backupAt < dedupeAt, '空间去重会删行，必须排在备份之后');
  // 去重失败只告警，不能中断开启。
  assert.match(body, /重复工作区合并失败 将在下次开启时重试/);
});

test('空间已归属同一账号且共享池开启时，去重自动跳过', () => {
  const body = sliceFunction(daemon, 'async function dedupeSharedPoolSpaces(');
  // 分组键含 user_id，只剩一个 owner 时同路径的多条空间来自不同账号：
  // 它们各有独立的显示名/置顶/排序，按路径合并就是丢数据。
  assert.match(body, /const ownerIds = new Set\(\);/);
  assert.match(body, /ownerIds\.add\(String\(space\.user_id \|\| ''\)\)/);
  assert.match(body, /if \(ownerIds\.size < 2\) \{/);
  assert.match(body, /if \(sharedSessionPoolEnabled\(\)\) \{/);
  assert.match(body, /空间已归属同一账号 跳过按路径合并/);
  // 守卫必须排在真正发删除事务之前。
  const guardAt = body.indexOf('ownerIds.size < 2');
  const deleteAt = body.indexOf('DELETE FROM spaces WHERE id IN (');
  assert.ok(guardAt !== -1 && deleteAt !== -1);
  assert.ok(guardAt < deleteAt, '账号维度守卫必须早于删除语句');
});

test('多账号并存时仍会合并同一账号内的重复空间', () => {
  const body = sliceFunction(daemon, 'async function dedupeSharedPoolSpaces(');
  // 守卫只拦「单账号 + 共享池已开启」，不能把正常的多账号去重一起关掉。
  assert.match(body, /const key = spaceGroupKey\(space\);/);
  assert.match(body, /if \(list\.length < 2\) continue;/);
  // 合并组内的会话与定时任务一并改挂到保留的空间。
  assert.match(body, /UPDATE sessions SET space_id = \? WHERE space_id IN \(/);
  assert.match(body, /UPDATE automations SET space_id = \? WHERE space_id IN \(/);
});

test('迁移前合并结果仍回传给面板提示', () => {
  const body = sliceFunction(daemon, 'async function enableSharedSessionPool(');
  assert.match(body, /if \(migrated && spaceDedupe\) migrated\.spaceDedupe = spaceDedupe;/);
  const inject = fs.readFileSync(path.join(__dirname, '..', 'inject.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(inject, /result\.migrated\.spaceDedupe && result\.migrated\.spaceDedupe\.removed/);
});
