'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createSessionSearch } = require('../session-search.js');

function makeWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wbs-session-search-'));
  const projects = path.join(root, 'projects', 'demo');
  fs.mkdirSync(projects, { recursive: true });
  fs.writeFileSync(path.join(projects, 'session-1.jsonl'),
    JSON.stringify({ text: 'hello world 会话内容' }) + '\n', 'utf8');
  return { root, dbPath: path.join(root, 'index.sqlite') };
}

function session(id) {
  return { id, user_id: 'wdent_a', title: '标题 ' + id, cwd: 'E:\\demo', updated_at: Date.now() };
}

function cleanup(work, search) {
  try { search.close(); } catch (_) {}
  fs.rmSync(work.root, { recursive: true, force: true });
}

test('并发 start/reindex 只复用一次全量扫描', async () => {
  const work = makeWorkspace();
  let scanComplete = false;
  const loads = [];
  const search = createSessionSearch({
    dbPath: work.dbPath,
    dataRoot: work.root,
    listSessions: async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      loads.push(scanComplete);
      return [session('session-1'), session('session-2')];
    },
    log: () => {},
  });
  try {
    const first = search.start();
    const second = search.start();
    assert.equal(first, second, '并发 start() 必须返回同一个 Promise');
    const reindexing = search.reindex();
    await first.then(() => { scanComplete = true; });
    const result = await reindexing;
    assert.equal(result.ok, true);
    assert.equal(loads[0], false);
    assert.ok(loads.slice(1).every((done) => done === true),
      'reindex 必须等全量扫描结束后再读取会话列表');
    assert.equal(loads.length, 3);
    assert.equal(search.status().indexed, 2);
  } finally {
    cleanup(work, search);
  }
});

test('增量索引遇到墓碑但会话仍存在时清除墓碑并索引', async () => {
  const work = makeWorkspace();
  const search = createSessionSearch({
    dbPath: work.dbPath,
    dataRoot: work.root,
    listSessions: async () => [session('session-1')],
    log: () => {},
  });
  try {
    await search.start();
    assert.equal(search.status().indexed, 1);
    search.removeSession('session-1');
    assert.equal(search.status().indexed, 0);
    const result = await search.indexSessionNow('session-1');
    assert.equal(result.reason, 'indexed');
    assert.equal(search.status().indexed, 1);
  } finally {
    cleanup(work, search);
  }
});

test('恢复会话清除墓碑后可立即重新索引', async () => {
  const work = makeWorkspace();
  let sessions = [session('session-1')];
  const search = createSessionSearch({
    dbPath: work.dbPath,
    dataRoot: work.root,
    listSessions: async () => sessions.slice(),
    log: () => {},
  });
  try {
    await search.start();
    assert.equal(search.status().indexed, 1);

    search.removeSession('session-1');
    sessions = [];
    const blocked = await search.indexSessionNow('session-1');
    assert.equal(blocked.reason, 'removed');
    assert.equal(search.status().indexed, 0);

    sessions = [session('session-1')];
    assert.equal(search.clearRemoved('session-1'), true);
    assert.equal(search.clearRemoved('session-1'), false);
    const restored = await search.indexSessionNow('session-1');
    assert.equal(restored.reason, 'indexed');
    assert.equal(search.status().indexed, 1);
  } finally {
    cleanup(work, search);
  }
});

// 冷启动契约：daemon 有可能比客户端先起来（CodeDaddy 冷启动要几十秒才暴露原生
// 会话总线），首次全量索引必然读不到会话列表。start() 会把 started 复位并静默
// 返回，所以调用方必须补跑，否则索引空到 6 小时定时校正为止。
test('会话索引首次读完失败会退避补跑，不空等定时校正', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'daemon.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(src, /SESSION_SEARCH_START_DELAYS = \[3000, 5000, 15000, 30000, 60000, 120000\]/, '必须保留递增退避梯度');
  assert.match(src, /function scheduleSessionSearchStart\(attempt\)/, '必须有补跑调度函数');
  assert.equal((src.match(/scheduleSessionSearchStart\(attempt \+ 1\)/g) || []).length >= 2, true,
    '解析成功但 started 未复位、以及抛错两种失败都要补跑');
  assert.match(src, /scheduleSessionSearchStart\(0\)/, '启动时必须进入调度');
  assert.doesNotMatch(src, /const sessionSearchStartTimer = setTimeout/, '不能退回一次性定时器');
});
