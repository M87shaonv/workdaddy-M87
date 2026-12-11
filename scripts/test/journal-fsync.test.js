'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const journal = require('../shared-pool-journal.js');
const atomic = require('../atomic-file-write.js');
const { renameWithRetry } = atomic;

// journal 是去重前的「操作计划」，rename 前必须先把内容刷盘：否则断电后可能
// 留下一个空 journal，下一次启动会把「状态未知」误判成「没有未完成的操作」。

function temporaryDataDir(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workdaddy-journal-fsync-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

// 用真实 fs 执行，只记录调用顺序；open 的 fd 按目标路径区分为文件/目录。
// Windows 不允许以只读方式打开目录（EPERM），此时给目录发一个虚拟 fd，
// 让「目录 fsync 在 rename 之后」的顺序在所有平台上都能真实校验。
function traceWrites(run, options = {}) {
  const events = [];
  const kinds = new Map();
  const virtual = new Set();
  let nextVirtualFd = 0x7fffff00;
  const original = {
    openSync: fs.openSync,
    closeSync: fs.closeSync,
    writeFileSync: fs.writeFileSync,
    fsyncSync: fs.fsyncSync,
    renameSync: fs.renameSync,
  };
  try {
    fs.openSync = function patchedOpen(file, flags, mode) {
      const name = String(file);
      if (options.failDirectory && /journal-fsync-/.test(name) && !/\.json/.test(name)) {
        const error = new Error('EISDIR: illegal operation on a directory, open');
        error.code = 'EISDIR';
        throw error;
      }
      let fd;
      try {
        fd = original.openSync.call(fs, file, flags, mode);
      } catch (error) {
        let isDirectory = false;
        try { isDirectory = fs.statSync(name).isDirectory(); } catch (_) { /* 路径不存在时保留原始错误 */ }
        if (!isDirectory) throw error;
        fd = nextVirtualFd++;
        virtual.add(fd);
        kinds.set(fd, 'dir');
        return fd;
      }
      kinds.set(fd, /shared-pool-journal\.json/.test(name) ? 'file' : 'dir');
      return fd;
    };
    fs.closeSync = function patchedClose(fd) {
      kinds.delete(fd);
      if (virtual.delete(fd)) return;
      return original.closeSync.call(fs, fd);
    };
    fs.writeFileSync = function patchedWrite(target) {
      if (typeof target === 'number') events.push('write');
      return original.writeFileSync.apply(fs, arguments);
    };
    fs.fsyncSync = function patchedFsync(fd) {
      events.push('fsync:' + (kinds.get(fd) || 'unknown'));
      if (virtual.has(fd)) return;
      return original.fsyncSync.call(fs, fd);
    };
    fs.renameSync = function patchedRename(from, to) {
      events.push('rename');
      return original.renameSync.call(fs, from, to);
    };
    return { events, result: run() };
  } finally {
    fs.openSync = original.openSync;
    fs.closeSync = original.closeSync;
    fs.writeFileSync = original.writeFileSync;
    fs.fsyncSync = original.fsyncSync;
    fs.renameSync = original.renameSync;
  }
}

test('journal 写入顺序：写文件 → fsync 文件 → rename → fsync 目录', (t) => {
  const dataDir = temporaryDataDir(t);
  const { events, result } = traceWrites(() => journal.startJournal(dataDir, {
    keep: [], remove: [], branches: [],
  }));
  assert.equal(result.stage, 'PREPARED');
  assert.equal(events[0], 'write', '必须先写临时文件');
  const fileFsync = events.indexOf('fsync:file');
  const rename = events.indexOf('rename');
  assert.ok(fileFsync >= 0, '临时文件必须 fsync');
  assert.ok(rename >= 0, '必须 rename 到正式 journal');
  assert.ok(fileFsync < rename, 'fsync 必须早于 rename');
  const dirFsync = events.indexOf('fsync:dir');
  assert.ok(dirFsync >= 0, 'rename 后必须 fsync 目录，否则目录项可能未落盘');
  assert.ok(dirFsync > rename, '目录 fsync 必须在 rename 之后');
});

test('journal 内容完整可读，格式不变', (t) => {
  const dataDir = temporaryDataDir(t);
  journal.startJournal(dataDir, {
    keep: [{ id: 'sess-1', uid: 'uid-a' }],
    remove: [],
    branches: [],
    backupDir: 'backup',
  });
  const parsed = journal.readJournal(dataDir);
  assert.equal(parsed.stage, 'PREPARED');
  assert.equal(parsed.backupDir, 'backup');
  assert.deepEqual(Array.from(parsed.keep, (item) => item.id), ['sess-1']);
  assert.equal(typeof parsed.operationId, 'string');
  assert.equal(typeof parsed.startedAt, 'string');
});

test('目录 fsync 失败被忽略，journal 仍然落盘', (t) => {
  const dataDir = temporaryDataDir(t);
  const { events } = traceWrites(
    () => journal.startJournal(dataDir, { keep: [], remove: [], branches: [] }),
    { failDirectory: true }
  );
  assert.equal(events.includes('fsync:dir'), false);
  assert.ok(events.indexOf('fsync:file') < events.indexOf('rename'));
  assert.equal(journal.readJournal(dataDir).stage, 'PREPARED');
});

// Windows 上裸 rename 偶发 EBUSY/EPERM；journal 的发布与隔离都依赖 rename，
// 瞬时错误必须有界重试，非瞬时错误必须立刻抛出而不是空转。
test('renameWithRetry 只对 Windows 瞬时错误做短间隔重试', () => {
  let calls = 0;
  const sleeps = [];
  renameWithRetry('from', 'to', {
    platform: 'win32',
    fs: { renameSync() { calls += 1; if (calls < 3) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); } },
    sleep: (ms) => sleeps.push(ms),
  });
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [10, 10]);

  assert.throws(() => renameWithRetry('from', 'to', {
    platform: 'win32',
    fs: { renameSync() { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); } },
    sleep: () => { throw new Error('非瞬时错误不应重试'); },
  }), { code: 'ENOENT' });

  let nonWindowsCalls = 0;
  assert.throws(() => renameWithRetry('from', 'to', {
    platform: 'linux',
    fs: { renameSync() { nonWindowsCalls += 1; throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); } },
    sleep: () => { throw new Error('非 Windows 不应重试'); },
  }), { code: 'EBUSY' });
  assert.equal(nonWindowsCalls, 1);
});

test('replaceFileWithRetry 在 rename 前 fsync，且重试有 2 秒总预算', () => {
  const events = [];
  const syncedFs = {
    openSync() { events.push('open'); return 7; },
    writeFileSync(fd) { assert.equal(fd, 7); events.push('write'); },
    fchmodSync() { events.push('fchmod'); },
    fsyncSync() { events.push('fsync'); },
    closeSync() { events.push('close'); },
    renameSync() { events.push('rename'); },
    unlinkSync() {},
    chmodSync() {},
  };
  atomic.replaceFileWithRetry('/tmp/wbs-atomic.json', '{}', 0o600, {
    fs: syncedFs, platform: 'win32', suffix: () => 'test', sleep: () => {},
  });
  assert.ok(events.indexOf('write') < events.indexOf('fsync'), '必须先写完再 fsync');
  assert.ok(events.indexOf('fsync') < events.indexOf('rename'), 'rename 前必须落盘');
  assert.ok(events.indexOf('fsync') < events.indexOf('close'), 'fsync 必须在 close 之前');

  let calls = 0;
  const sleeps = [];
  assert.throws(() => atomic.replaceFileWithRetry('/tmp/wbs-atomic-busy.json', '{}', 0o600, {
    platform: 'win32',
    suffix: () => 'test',
    fs: {
      writeFileSync() {},
      renameSync() { calls += 1; throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); },
      unlinkSync() {},
      chmodSync() {},
    },
    sleep: (ms) => sleeps.push(ms),
  }), { code: 'EBUSY' });
  const total = sleeps.reduce((sum, ms) => sum + ms, 0);
  assert.ok(total <= 2000, '同步重试总时长必须封顶在 2 秒，实际 ' + total + 'ms');
  assert.ok(calls <= 40, '重试次数必须下降，实际 ' + calls);
});
