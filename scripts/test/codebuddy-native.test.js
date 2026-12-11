'use strict';

// CodeBuddy 适配层的结构守卫：认证服务发现、会话总线（1.12x）读写、宿主外观镜像。
// 这三处都依赖官方主进程内部结构，升级很容易在无报错的情况下「安静失效」，
// 因此用源码断言锁住关键约定（不做真实 CDP 连接）。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
// Windows CI 按 core.autocrlf 检出为 CRLF；统一换行后再做源码断言。
function readSource(...segments) {
  return fs.readFileSync(path.join(root, ...segments), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}
const nativeSource = readSource('codebuddy-native.js');
const injectSource = readSource('inject.js');

test('认证服务发现不再用固定成员数上限淘汰真实闭包', () => {
  // CodeBuddy CN 1.122.1 的认证 handler 闭包有 26 个成员；旧的 `> 24` 闸门会整段跳过，
  // 表现为「当前 CodeBuddy 版本的认证服务结构不兼容」。
  const limit = nativeSource.match(/const SCOPE_MEMBER_LIMIT = (\d+);/);
  assert.ok(limit, '必须声明 SCOPE_MEMBER_LIMIT');
  assert.ok(Number(limit[1]) >= 64, '闭包成员上限不能卡在几十个（真实闭包 26 个成员）');
  assert.doesNotMatch(nativeSource, /members\.result\.length > 24/, '禁止恢复 24 个成员的硬编码闸门');
  // 探测预算必须存在，避免退化成无界扫描。
  assert.match(nativeSource, /const SCOPE_OBJECT_PROBES = \d+;/);
  assert.match(nativeSource, /const TOTAL_OBJECT_PROBES = \d+;/);
  assert.match(nativeSource, /probes >= TOTAL_OBJECT_PROBES/, '对象探测必须有全局预算');
});

test('会话服务同时支持老入口与 1.12x 会话总线', () => {
  assert.match(nativeSource, /codebuddy:sessionBus:v2:list/, '1.12x 的会话总线通道');
  assert.match(nativeSource, /codebuddy:getSession/, '老版本通道保留为回落');
  // 总线优先、老入口兜底：ensureSession 里先 bus 后 legacy。
  const order = nativeSource.indexOf('sessionService = await findSessionBusService(');
  const legacy = nativeSource.indexOf('sessionService = await findLegacySessionService(');
  assert.ok(order > 0 && legacy > order, '必须优先尝试会话总线，再回落到老入口');
  // 老架构的字段校验只在老入口里出现。
  assert.match(nativeSource, /findSessionBusService\(send, onPause\)/);
  assert.match(nativeSource, /typeof this\.catalog==='function'/);
});

test('会话总线只通过官方 catalog 句柄读取，不做文件级写库', () => {
  assert.match(nativeSource, /await this\.catalog\(\)/, '必须走官方 catalog()');
  assert.match(nativeSource, /catalog\.db\.all\('SELECT \* FROM conversations'\)/, '行数据从会话表只读取出');
  assert.match(nativeSource, /conversationId: row\.id/);
  assert.match(nativeSource, /userId: row\.user_id/);
  assert.match(nativeSource, /updatedAt: row\.last_message_at/, 'updatedAt 需回落到 last_message_at');
  assert.doesNotMatch(nativeSource, /DatabaseSync|sqlite3|\.db-wal/, '禁止直接打开客户端数据库文件');
});

test('新架构写入走官方变更入口，跨账号转交走 catalog 事务', () => {
  assert.match(nativeSource, /this\.upsertFromMain\(\{/, '新建会话必须走 upsertFromMain');
  assert.match(nativeSource, /operation: 'create'/, '新建用官方 create 操作');
  assert.match(nativeSource, /this\.deleteFromMain\(\{/, '删除必须走 deleteFromMain');
  // 共享会话池需要把整批会话转交给当前账号；官方没有 transfer 操作，
  // 只能用 catalog 的 immediate 事务改 user_id 并广播失效。
  assert.match(nativeSource, /async function reassignSessionOwners\(/, '跨账号转交必须走 reassignSessionOwners');
  assert.match(nativeSource, /withImmediateTransaction\(/, '转交必须在官方事务内完成');
  assert.match(nativeSource, /broadcastCatalogInvalidation\(/, '转交后必须广播目录失效');
  // 写入入口不能再在搬文件之前提前拒绝跨账号变更。
  const write = nativeSource.indexOf("return call(writeSessionBusChanges,[changes],'sessions',");
  assert.ok(write > 0, '写入入口必须调用 writeSessionBusChanges');
  assert.ok(nativeSource.indexOf('const moves = new Map();') < write, '归属转移必须在写入入口内部收集');
});

test('宿主外观镜像覆盖 CodeBuddy 的 workbench 标记', () => {
  // CodeBuddy CN 只在 .monaco-workbench 上标 vs-dark，html/body 没有主题属性，
  // 面板的 html[data-theme="dark"] / body[data-vscode-theme-name] 规则会全部失效。
  assert.match(injectSource, /querySelector\('\.monaco-workbench'\)/);
  assert.match(injectSource, /vs-dark/, '必须识别 workbench 的 vs-dark');
  assert.match(injectSource, /function wbsDetectHostDark\(\)/);
  assert.match(injectSource, /function wbsSyncHostAppearance\(\)/);
  assert.match(injectSource, /setAttribute\('data-theme', next\)/, '镜像要写回 data-theme 供既有 CSS 生效');
  // data-vscode-theme-name 在文件里出现 30+ 次（绝大多数是 CSS 选择器），
  // 只匹配字符串等于永远为真，必须锁住真实写入 body 属性的那一行。
  const sync = injectSource.match(/function wbsSyncHostAppearance\(\) \{[\s\S]*?\n  \}\n/);
  assert.ok(sync, 'wbsSyncHostAppearance 必须存在');
  assert.match(sync[0], /!body\.hasAttribute\('data-vscode-theme-name'\)/, '缺失判断必须在镜像函数里');
  assert.match(sync[0], /body\.setAttribute\('data-vscode-theme-name',/, 'body 主题名缺失时必须真的补齐');
  // 外部（daemon / 官方设置）写入后必须让位，不能覆盖用户选择。
  assert.match(injectSource, /wbsHostMirror\.external = true/);
  // 主题真的翻转时才重新接管，避免 maximized 之类的 class 抖动抢回控制权。
  assert.match(injectSource, /wbsHostMirror\.hostDark !== info\.dark/);
  // 注入即执行，且 workbench 晚到时补一次；重复注入必须先拆掉上一轮监听。
  assert.match(injectSource, /\n  wbsObserveHostAppearance\(\);/);
  assert.match(injectSource, /if \(!wbsHostWorkbench\(\)\) window\.__wbsHostAppearanceTimer = setTimeout\(wbsObserveHostAppearance, 800\);/);
  assert.match(injectSource, /window\.__wbsHostAppearanceHandles = handles/, '观察器/媒体查询句柄必须登记，供下次注入拆除');
});

test('面板主题判定复用同一套宿主探测', () => {
  const block = injectSource.match(/function readNativeThemeId\(\) \{[\s\S]*?\n    \}/);
  assert.ok(block, 'readNativeThemeId 必须存在');
  assert.match(block[0], /wbsSyncHostAppearance\(\)/);
  assert.match(block[0], /wbsDetectHostDark\(\)/);
  assert.doesNotMatch(block[0], /data-vscode-theme-name'\) === 'IDE Night'/, '不能再只认 IDE Night');
});

// 同账号恢复/改名/改状态曾经直接 continue，接口仍按 changes.length 返回成功。
// 这里用内存 catalog 复核真实落盘与回读校验，避免只能靠源码断言。
function fakeConversationsCatalog(row) {
  const current = { ...row };
  const runs = [];
  return {
    current,
    runs,
    db: {
      all: async (sql) => {
        if (/PRAGMA table_info/.test(sql)) {
          return ['id', 'user_id', 'title', 'custom_title', 'status', 'deleted_at', 'archived_at', 'pinned_at', 'revision', 'updated_by']
            .map((name) => ({ name }));
        }
        if (/SELECT \* FROM conversations WHERE id/.test(sql)) return [{ ...current }];
        return [];
      },
    },
    withImmediateTransaction: async (fn) => fn({
      run: async (sql, params) => {
        runs.push({ sql, params });
        const sets = sql.slice('UPDATE conversations SET '.length, sql.indexOf(' WHERE ')).split(', ');
        let index = 0;
        for (const set of sets) {
          const assignment = set.match(/^(\w+) = \?$/);
          if (assignment) { current[assignment[1]] = params[index++]; continue; }
          const increment = set.match(/^(\w+) = \1 \+ 1$/);
          if (increment) current[increment[1]] = Number(current[increment[1]] || 0) + 1;
        }
        return { changes: 1 };
      },
    }),
    getVersion: async () => 42,
  };
}

test('同账号会话更新真正落盘：恢复回收站与改名不再静默丢弃', async () => {
  const { applySessionBusUpdate } = require('../codebuddy-native.js');
  const catalog = fakeConversationsCatalog({
    id: 'abc', user_id: 'u1', title: '旧标题', status: 'Pending', deleted_at: 111,
    revision: 1, updated_by: 'user',
  });
  const service = { _accountGeneration: 3, invalidations: 0, broadcastCatalogInvalidation() { this.invalidations++; } };
  const changed = await applySessionBusUpdate.call(service, catalog, 'abc',
    { conversationId: 'abc', userId: 'u1', title: '旧标题', status: 'Pending', deletedAt: 111 },
    { conversationId: 'abc', userId: 'u1', title: '新标题', status: 'Pending' });
  assert.equal(changed, true, '有字段变化时必须返回已提交');
  assert.equal(catalog.current.deleted_at, null, '恢复会话必须清空 deleted_at');
  assert.equal(catalog.current.title, '新标题', '标题更新必须落盘');
  assert.ok(catalog.runs[0].sql.includes('revision = revision + 1'), '更新必须推进 revision');
  assert.equal(service.invalidations, 1, '落盘后必须广播目录失效让窗口重拉');
  // 幂等更新不能算一次提交，也不能再写库。
  const repeated = await applySessionBusUpdate.call(service, catalog, 'abc',
    { conversationId: 'abc', userId: 'u1', title: '新标题', status: 'Pending' },
    { conversationId: 'abc', userId: 'u1', title: '新标题', status: 'Pending' });
  assert.equal(repeated, false);
  assert.equal(catalog.runs.length, 1);
});

test('会话提交数不等于变更数时由会话存储拒绝假成功', () => {
  const storeSource = readSource('codebuddy-session-store.js');
  assert.match(storeSource, /const handled = Number\(saved\?\.changed \|\| 0\) \+ Number\(saved\?\.skipped \|\| 0\) \+ Number\(saved\?\.moved \|\| 0\)/,
    '必须把真实提交、幂等跳过与归属迁移分别计数');
  assert.doesNotMatch(storeSource, /saved\?\.changed!==changes\.length/, '不能用变更总数冒充成功数');
  assert.doesNotMatch(nativeSource, /if \(current === String\(change\.after\.userId\)\) continue;/,
    '同归属变更不能再直接 continue');
  assert.match(nativeSource, /const updated = await applySessionBusUpdate\.call\(this, catalog, id, change\.before, change\.after\)/);
  assert.match(nativeSource, /return \{changed, skipped, moved:migrationRecords\.length, outcomes:migrationOutcomes\};/);
});
