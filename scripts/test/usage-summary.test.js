'use strict';

// 会话用量契约：
//   1. 缓存字段必须多别名容错，取不到时保留整行并标注未回报，不能显示成 0%；
//   2. 上下文分母只认宿主当前窗口，禁止 300K 硬编码兜底；
//   3. 开关默认全开/标准，集中放主题 Tab；
//   4. 汇总固定在输入区左侧空白并支持点击固定，明细以浮层展开、不推动会话滚动；
//   5. README 必须写明不建议与 wb-capsule 同装。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8')
  .replace(/^\uFEFF/, '')
  .replace(/\r\n/g, '\n');

const injectSource = read('scripts/inject.js');
const daddyUiCss = read('scripts/daddy-ui.css');
const readme = read('README.md');

function usageApi() {
  const start = injectSource.indexOf('var CONVERSATION_USAGE_THRESHOLDS');
  const end = injectSource.indexOf('function conversationUsageHeadline');
  assert.ok(start > 0 && end > start, '聚合函数与阈值常量必须保持在同一段');
  const code = injectSource.slice(start, end);
  const sandbox = {
    module: { exports: {} },
    localStorage: { getItem: () => null, setItem: () => {} },
    window: { dispatchEvent() {}, addEventListener() {}, removeEventListener() {} },
    CustomEvent: function CustomEvent() {},
    document: { documentElement: { setAttribute() {} } },
    isFinite,
    Math,
    Number,
    Object,
    Array,
    String,
    JSON,
  };
  vm.createContext(sandbox);
  vm.runInContext(code + '\nthis.__usage = { collectConversationUsage, conversationUsageCacheRead, conversationUsageCacheWrite, conversationUsagePromptTokens, conversationUsageCacheHitPct, conversationUsageReportsCache, conversationUsageContextTokens, conversationUsageContextLimit, conversationUsageTime, conversationUsageTimeStart, CONVERSATION_USAGE_THRESHOLDS, WBS_USAGE_PREFS };', sandbox, { filename: 'usage.extracted.js' });
  return sandbox.__usage;
}

test('缓存字段支持 snake、camel 与嵌套详情', () => {
  const api = usageApi();
  assert.equal(api.conversationUsageCacheRead({ cache_read_input_tokens: 800 }), 800);
  assert.equal(api.conversationUsageCacheRead({ cacheReadTokens: 640 }), 640);
  assert.equal(api.conversationUsageCacheRead({ prompt_tokens_details: { cached_tokens: 320 } }), 320);
  assert.equal(api.conversationUsageCacheRead({ inputTokensDetails: [{ cached_tokens: 128 }] }), 128);
  assert.equal(api.conversationUsageCacheRead({ details: { promptCacheHitTokens: 96 } }), 96, '宿主 details 结构同样要命中');
  assert.equal(api.conversationUsageCacheRead({}), 0, '没有字段时必须返回 0 供调用方判断未回报');
  assert.equal(api.conversationUsageCacheWrite({ cache_creation_input_tokens: 96 }), 96);
  assert.equal(api.conversationUsageCacheWrite({ cacheWriteTokens: 48 }), 48);
  assert.equal(api.conversationUsageCacheWrite({ details: { promptCacheWriteTokens: 32 } }), 32);
});

test('完全不回报缓存的模型不算未命中', () => {
  const api = usageApi();
  assert.equal(api.conversationUsageReportsCache({ inputTokens: 5000, outputTokens: 50 }), false, 'WorkBuddy 自有模型只给输入输出');
  assert.equal(api.conversationUsageReportsCache({ promptCacheHitTokens: 0 }), true, '显式 0 命中说明宿主有缓存口径');
  assert.equal(api.conversationUsageReportsCache({ details: { promptCacheWriteTokens: 0 } }), true);
});

test('上下文分母优先取 usage 自带窗口上限', () => {
  const api = usageApi();
  assert.equal(api.conversationUsageContextTokens({ lastTokens: 104221, inputTokens: 104221 }), 104221);
  assert.equal(api.conversationUsageContextLimit({ maxAllowedSize: 300000 }), 300000);
  assert.equal(api.conversationUsageContextLimit({ maxAllowedSize: '300K' }), 300000, '宿主给字符串上限时同样要解析，不能丢分母');
  assert.equal(api.conversationUsageContextLimit({ contextWindow: '1M' }), 1000000);
  assert.equal(api.conversationUsageContextLimit({ contextWindow: 200000 }), 200000);
  assert.equal(api.conversationUsageContextLimit({}), 0, '取不到时返回 0，交给页面兜底而不是猜窗口');
  assert.match(injectSource, /usageLengthValue\(last\.maxAllowedSize\)/, '指标必须使用宿主回报的分母，且容忍 300K/1M 字符串');
  assert.match(injectSource, /usageNumber\(last\.lastTokens\) \|\| usageNumber\(last\.promptTokens\)/);
});

test('消息级 finishTime/createTime 参与耗时计算', () => {
  const api = usageApi();
  assert.equal(api.conversationUsageTime({ finishTime: 1796780087659 }), 1796780087659);
  assert.equal(api.conversationUsageTimeStart({ createTime: 1796780031677 }), 1796780031677);
  assert.equal(api.conversationUsageTime({}), 0);
});

test('上下文占用量包含缓存读与缓存写', () => {
  const api = usageApi();
  assert.equal(api.conversationUsagePromptTokens(1000, 2000, 500), 3500);
  assert.equal(api.conversationUsagePromptTokens(1000, 0, 0), 1000, '没有缓存字段时退化为输入');
  assert.equal(api.conversationUsageCacheHitPct(2000, 3500), 57.1);
  assert.equal(api.conversationUsageCacheHitPct(0, 1000), null, '零缓存必须返回 null 而不是 0');
});

test('聚合结果带上缓存与未命中统计', () => {
  const api = usageApi();
  const state = api.collectConversationUsage([
    { id: 'a', complete: true, usage: { inputTokens: 1000, outputTokens: 100, cache_read_input_tokens: 800 } },
    { id: 'b', complete: true, usage: { inputTokens: 5000, outputTokens: 50 } },
    { id: 'c', complete: false, usage: { inputTokens: 9000, outputTokens: 0 } },
    { id: 'd', complete: true, usage: { inputTokens: 5000, outputTokens: 60, promptCacheHitTokens: 0 } },
  ]);
  assert.equal(state.calls, 3, '只统计终态请求');
  assert.equal(state.cacheRead, 800);
  assert.equal(state.cacheReported, true, '出现过缓存字段就标记为可展示');
  assert.equal(state.cacheMissCount, 1, '只对显式回报缓存且零命中的大输入记一次未命中');
  assert.equal(state.lastRecord.promptTokens, 5000);
  assert.ok(state.lastRecord.finishedAt === 0, '没有时间字段时保持 0');
});

test('思考与耗时进入记录，按用户消息切轮', () => {
  const api = usageApi();
  const state = api.collectConversationUsage([
    { id: 'u1', messageType: 'user', createTime: 1796780000000 },
    { id: 'a1', messageType: 'assistant', complete: true, createTime: 1796780000000, finishTime: 1796780003000,
      usage: { inputTokens: 1000, outputTokens: 200, reasoning_tokens: 300 } },
    { id: 'u2', messageType: 'user', createTime: 1796780005000 },
    { id: 'a2', messageType: 'assistant', complete: true, createTime: 1796780005000, finishTime: 1796780008000,
      usage: { inputTokens: 2000, outputTokens: 100, completion_tokens_details: { reasoning_tokens: 150 } } },
  ]);
  assert.equal(state.calls, 2);
  assert.equal(state.thinkingTokens, 450, '思考量按别名合并');
  assert.equal(state.records[0].thinking, 300);
  assert.equal(state.records[0].durationMs, 3000, '耗时由起止时间算出');
  assert.equal(state.records[1].durationMs, 3000);
  assert.equal(state.turns.length, 2, '每个用户消息切一轮');
  assert.equal(state.turns[0].calls, 1);
  assert.equal(state.turns[0].thinking, 300);
  assert.equal(state.turns[1].tokens, 2100);
});

test('思考中实时推进，半截用量不进累计', () => {
  const api = usageApi();
  const waiting = api.collectConversationUsage([
    { id: 'u1', messageType: 'user', createTime: Date.now() - 4000 },
  ]);
  assert.equal(waiting.live.phase, 'waiting', '刚发出用户消息时为等待模型');
  assert.ok(waiting.live.startedAt <= Date.now() - 3000, '等待计时从用户消息开始');
  assert.equal(waiting.calls, 0, '等待阶段不产生请求计数');

  const streaming = api.collectConversationUsage([
    { id: 'u1', messageType: 'user', createTime: Date.now() - 6000 },
    { id: 'a1', messageType: 'assistant', complete: false, createTime: Date.now() - 3000,
      usage: { inputTokens: 2000, outputTokens: 120 } },
  ]);
  assert.equal(streaming.live.phase, 'streaming', '助手开始输出后转为进行中');
  assert.equal(streaming.live.outputTokens, 120, '实时读数带出已生成量');
  assert.equal(streaming.tokens, 0, '未完成的请求不计入累计 Token');
  assert.equal(streaming.calls, 0, '未完成的请求不计入调用数');

  const done = api.collectConversationUsage([
    { id: 'u1', messageType: 'user', createTime: Date.now() - 6000 },
    { id: 'a1', messageType: 'assistant', complete: true, createTime: Date.now() - 3000,
      usage: { inputTokens: 2000, outputTokens: 120 } },
  ]);
  assert.equal(done.live, null, '终态后不再显示进行中');
  assert.equal(done.tokens, 2120, '落定后才写进累计');
});

test('进行中的轮次给会话一份实时增量，落定后不重复累加', () => {
  const api = usageApi();
  const base = { messageType: 'user', createTime: Date.now() - 6000 };
  const liveMessage = {
    id: 'a1', messageType: 'assistant', createTime: Date.now() - 3000,
    usage: { inputTokens: 2000, outputTokens: 120, credit: 3, elapsedMs: 2800, modelId: 'm1', modelName: '模型一' },
  };
  const streaming = api.collectConversationUsage([{ id: 'u1', ...base }, liveMessage]);
  // 历史统计与累计字段仍然只收终态：会话展示值靠 liveSession 单独补齐。
  assert.equal(streaming.tokens, 0, '累计 Token 不因半截用量而变化');
  assert.equal(streaming.calls, 0, '调用数不因半截用量而变化');
  assert.equal(streaming.turns.length, 0, '历史轮次统计不塞进行中的轮次');
  assert.ok(streaming.liveSession, '进行中给出一份会话实时增量');
  assert.equal(streaming.liveSession.calls, 1, '进行中的请求先算一次');
  assert.equal(streaming.liveSession.tokens, 2120, '实时增量 = 输入 + 输出');
  assert.equal(streaming.liveSession.credit, 3, '实时积分同源');
  assert.ok(streaming.liveSession.durationMs >= 2900, '会话耗时可起止时间走，和终态记录同口径');
  assert.equal(streaming.liveSession.generationMs, 2800, '速度用宿主回报的生成耗时，另存一份');
  assert.equal(streaming.liveTurn.tokens, streaming.liveSession.tokens, '会话增量与本轮指标同源');
  const liveModel = streaming.models.filter((row) => row.modelId === 'm1')[0];
  assert.ok(liveModel, '进行中的模型先挂一行');
  assert.equal(liveModel.calls, 1, '模型行的次数含进行中这一轮');
  assert.equal(liveModel.tokens, 2120, '模型行的 Token 含实时值，各行之和等于会话');
  assert.equal(liveModel.credit, 3, '模型行的积分含实时值');

  const done = api.collectConversationUsage([{ id: 'u1', ...base }, { ...liveMessage, complete: true }]);
  assert.equal(done.liveSession, null, '落定后实时增量退出');
  assert.equal(done.tokens, 2120, '终态记录补进累计，总额与实时值一致');
  assert.equal(done.models[0].tokens, 2120, '模型行落定后仍然只有一份');
});

test('同一请求已有终态快照时不再叠加实时增量', () => {
  const api = usageApi();
  const now = Date.now();
  const state = api.collectConversationUsage([
    { id: 'u1', messageType: 'user', createTime: now - 8000 },
    { id: 'a1', messageType: 'assistant', complete: true, createTime: now - 5000,
      extra: { conversationRequestId: 'r1' }, usage: { inputTokens: 2000, outputTokens: 120, credit: 3 } },
    { id: 'a2', messageType: 'assistant', complete: false, createTime: now - 3000,
      extra: { conversationRequestId: 'r1' }, usage: { inputTokens: 2000, outputTokens: 130, credit: 3 } },
  ]);
  assert.equal(state.liveSession, null, '已经按终态计过的请求不再实时加一遍');
  assert.equal(state.tokens, 2120, '会话合计只有终态那一次');
  assert.equal(state.models[0].tokens, 2120, '模型行同样只算一次');
});

test('缓存命中整项移除：宿主没有可信的命中率，就不留这个指标', () => {
  // 宿主只回报缓存读取/写入的 Token 数，命中率是本地算出来的，官方面板里没有这项。
  // 以前它只是一个永远不可见的设置项（行节点从来没被创建过），现在连开关一起删掉。
  assert.doesNotMatch(injectSource, /data-usage-metric="cache"/, '小窗里没有缓存命中行');
  assert.doesNotMatch(injectSource, /applyUsageCacheRow|cacheLastPct|cacheTotalPct/, '缓存命中行的渲染与字段全部删除');
  assert.doesNotMatch(injectSource, /\{ key: 'cache', label: '缓存命中'/, '指标表与显示内容都不再登记缓存命中');
  assert.doesNotMatch(injectSource, /cachePlace: \{ store: 'wbs-usage-place-cache'/, '缓存命中的显隐落点一并删除');
  assert.doesNotMatch(injectSource, /usageCacheWarmthText/, '过期提醒已移除，不再保留冷热文案');
  assert.doesNotMatch(injectSource, /noCache\.push/, '没有命中数据时不能推断冷热，否则文案自相矛盾');
  // 缓存读取/写入的 Token 仍要探测：上下文明细的分项占比要用它。
  assert.match(injectSource, /conversationUsageCacheRead\(usage, message\)/, '缓存 Token 的探测保留');
});

test('指标显隐集中在主题 Tab，打开方式是两段切换', () => {
  const keys = ['context', 'models', 'contextSlider', 'thinkingSlider'];
  for (const key of keys) {
    assert.ok(injectSource.includes(`  ${key}Place: { store: 'wbs-usage-place-`), `${key} 缺少显隐登记`);
  }
  assert.match(injectSource, /themePane\.innerHTML = avatarCard \+ fabCard \+ themeCard \+ wallpaperCard \+ usageCard \+ panelCard \+ liteCard/);
  assert.match(injectSource, /data-usage-transfer-root="1"/, '显示内容只保留一处双框列表');
  // 打开方式沿用「悬浮机器人」外观那套 chip 分段控件，默认悬浮。
  assert.match(injectSource, /wbs-theme-seg wbs-usage-mode-seg[\s\S]{0,240}data-usage-open-mode="hover"[\s\S]{0,120}悬浮</, '打开方式用 chip 分段，默认悬浮');
  assert.match(injectSource, /data-usage-open-mode="click"[\s\S]{0,120}点击</, '第二段是点击展开');
  assert.match(injectSource, /var mode = modeBtn\.getAttribute\('data-usage-open-mode'\) === 'click' \? 'click' : 'hover';/, '点哪段就是哪种打开方式');
  assert.match(injectSource, /openMode: \{ store: 'wbs-usage-open-mode', type: 'enum', fallback: 'hover', values: \['hover', 'click'\] \}/, '打开方式默认悬浮并落盘');
  assert.match(injectSource, /function setWbsUsagePlacement\(key, value\)/, '显隐结果必须落盘');
  assert.match(injectSource, /function renderUsageTransfer\(\)/, '面板要按显隐重建双框');
  assert.match(injectSource, /setWbsUsagePlacement\(key, on \? 'pop' : 'off'\)/, '点显示/隐藏就直接落盘');
  // 去重：显示内容只列真实模块，瓦片与重复项不再进列表。
  assert.match(injectSource, /var WBS_USAGE_MODULES = \[/, '显示内容用一张模块表驱动');
  assert.doesNotMatch(injectSource, /WBS_USAGE_METRICS\.forEach\(function \(metric\) \{\s*\/\/ speed \/ cumulative/, '不再把整张指标表直接铺进显示内容');
  assert.doesNotMatch(injectSource, /chip\.addEventListener\('dragstart'/, '不再支持拖拽落点');
  assert.doesNotMatch(injectSource, /data-usage-zone="row"/, '折叠行落点已移除');
  assert.doesNotMatch(injectSource, /data-usage-zone-list="row"/, '折叠行列表已移除');
  // 面板外观整卡已移除，旧单选不能残留。
  assert.doesNotMatch(injectSource, /'过期提醒'|'速度动效'|'面板密度'|'缓存图形'/, '非指标选项已移除');
  assert.doesNotMatch(injectSource, /name="wbs-panel-density"|name="wbs-cache-style"/, '不再保留面板外观单选');
  const usageSwitchAt = injectSource.indexOf('id="wbs-sess-usage-summary"');
  const enhanceAt = injectSource.indexOf('function buildEnhancePane');
  assert.ok(usageSwitchAt > 0 && usageSwitchAt < enhanceAt, '会话用量汇总应只在主题 Tab 出现一次');
  assert.equal(injectSource.split('id="wbs-sess-usage-summary"').length, 2, '会话用量汇总只允许一处登记');
  assert.match(injectSource, /wbs-pcard-title wbs-usage-card-head"><span>daddy小窗<\/span>[\s\S]{0,240}id="wbs-sess-usage-summary"/, '总开关放在 daddy小窗标题右侧');
  assert.doesNotMatch(injectSource, /显示用量<span class="wbs-ask-hint">/, '不再保留显示用量整行');
});

test('机器人图标在输入工具条「上下文」左侧，明细浮层不推动会话', () => {
  assert.match(injectSource, /function usageSummaryHost\(\)[\s\S]{0,200}conversation-input-area__input-stack/, '仍以输入区为存在前提');
  assert.match(injectSource, /function usageSummaryHost\(\)[\s\S]{0,300}conversation-input'\)/, '输入区缺失时还要退到会话输入容器');
  assert.match(injectSource, /function usageToolbarHost\(\)[\s\S]{0,240}cr-input-toolbar__right/, '入口挂在输入工具条上');
  assert.match(injectSource, /function usageContextSlot\(toolbar\)[\s\S]{0,180}cr-context-usage-tooltip-trigger/, '以「上下文」触发器为落点');
  assert.match(injectSource, /slot\.parentNode\.insertBefore\(unit, slot\)/, '机器人整体（图标+计时）插在「上下文」左边');
  assert.match(injectSource, /'daddy小窗'/, '指标窗统一叫 daddy小窗');
  assert.doesNotMatch(injectSource, /\.wbs-session-usage-summary\{/, '折叠小窗样式必须清零');
  assert.match(injectSource, /conversationUsage\.popover = popover;\s*mountPersistentOverlay\(popover\)/, '明细浮层挂 body，避免撑高会话容器');
  const detailRule = injectSource.match(/\.wbs-session-usage-popover\{position:fixed[^']*'/);
  assert.ok(detailRule, '明细必须有独立样式规则');
  assert.match(detailRule[0], /overflow:hidden/, '浮层内部不出现纵向滚动条');
  const usageBlock = injectSource.slice(injectSource.indexOf('function syncConversationUsage'), injectSource.indexOf('var toastRuntime'));
  assert.doesNotMatch(usageBlock, /wbs-session-usage-spacer/, '不再需要占位块');
  assert.doesNotMatch(usageBlock, /listen\(window, 'scroll'/, '不监听滚动来开关入口');
  assert.doesNotMatch(injectSource, /function showUsagePopover/, '旧的悬停浮层逻辑必须移除');
  assert.doesNotMatch(injectSource, /wbs-session-usage-toggle/, '不再需要专门的展开按钮');
  assert.doesNotMatch(injectSource, /setItem\('wbs-usage-detail-open'/, '展开状态不再落盘');
  assert.doesNotMatch(injectSource, /300000/, '上下文分母禁止硬编码 300K 兜底');
  const sync = injectSource.slice(injectSource.indexOf('function syncConversationUsage'), injectSource.indexOf('function setConversationUsageEnabled'));
  assert.ok(sync.indexOf('ensureUsageNodes()') > 0 && sync.indexOf('ensureUsageNodes()') < sync.indexOf('usageSurface()'), '先挂载入口再找会话数据，避免新会话里整块消失');
  assert.match(injectSource, /暂无会话/, '没有选中会话时要有静态占位，不能一直停在读取中');
});

test('浮层跟随机器人图标，底部不够时向上展开并夹进视口', () => {
  const vm = require('node:vm');
  const start = injectSource.indexOf('function usageOverlayRect');
  const end = injectSource.indexOf('function positionUsagePopover');
  assert.ok(start > 0 && end > start, '定位函数必须独立成段便于单测');
  const sandbox = {
    Math, Number, isFinite,
    // 宽度常量在浮层定位函数之外定义，单测沙箱里补一份同名常量。
    USAGE_POPOVER_MIN_WIDTH: 140,
    USAGE_POPOVER_DEFAULT_WIDTH: 300,
  };
  vm.createContext(sandbox);
  vm.runInContext(injectSource.slice(start, end) + [
    'function usageNumber(value) { var n = Number(value); return isFinite(n) ? n : 0; }',
    'this.__overlay = usageOverlayRect;',
  ].join('\n'), sandbox, { filename: 'usage-overlay.extracted.js' });
  // 图标在输入框右下角：上下都没有多少空间时仍要优先向上。
  const above = sandbox.__overlay({ left: 1180, top: 812, bottom: 840 }, { width: 1440, height: 900 }, 360);
  assert.equal(above.placement, 'above', '空间充足时向上展开');
  assert.equal(above.bottom, 900 - 812 + 8, '下边缘与图标之间留 8px');
  assert.ok(above.width === 360, '默认宽度 360px');
  assert.ok(above.left + above.width <= 1440 - 12, '右侧必须回夹进视口');
  assert.ok(above.maxHeight <= 900 - 24, '高度不超过视口减 24px');
  const below = sandbox.__overlay({ left: 240, top: 60, bottom: 88 }, { width: 1440, height: 900 }, 360);
  assert.equal(below.placement, 'below', '上方不足时翻到下方');
  assert.equal(below.top, 96, '下方展开紧贴图标');
  const narrow = sandbox.__overlay({ left: 1200, top: 500, bottom: 528 }, { width: 1240, height: 900 }, 360);
  assert.ok(narrow.left + narrow.width <= 1240 - 12, '窄屏同样不能溢出');
});

test('入口支持悬浮展开、点击固定与再次点击关闭', () => {
  assert.match(injectSource, /function toggleUsageDetailPin\(\)[\s\S]{0,220}pinUsageDetail/, '点击要在固定与解除之间切换');
  assert.match(injectSource, /function pinUsageDetail\(\)[\s\S]{0,240}conversationUsage\.pinned = true/, '固定状态要落变量');
  assert.match(injectSource, /function collapseUsageDetailIfIdle\(\)[\s\S]{0,220}conversationUsage\.pinned\) return/, '固定后移出指针不收起');
  assert.match(injectSource, /function collapseUsageDetailIfIdle\(\)[\s\S]{0,1400}unit\.matches\(':hover'\)/, '未固定时折叠前要确认指针已离开整块（含时间）');
  assert.match(injectSource, /popover\.matches\(':hover'\)/, '指针在浮层内也不能收起');
  assert.match(injectSource, /conversationUsage\.openMode !== 'hover' \|\| conversationUsage\.pinned/, '悬浮模式才自动弹出');
  // 交互挂在整块容器上：时钟与图标是一体的，点时间等于点图标。
  assert.match(injectSource, /function bindUsageUnitInteractions\(unit\)/, '整块容器要有自己的交互绑定');
  assert.match(injectSource, /listen\(unit, 'mouseenter', function \(\) \{/, '悬停整块展开明细');
  assert.match(injectSource, /listen\(unit, 'mouseleave', scheduleHideUsageDetail\)/, '移出整块要安排折叠');
  assert.match(injectSource, /listen\(unit, 'click', function \(event\) \{/, '点击整块切换固定');
  assert.match(injectSource, /if \(!conversationUsage\.popover \|\| conversationUsage\.popover\.hidden\) \{\s*setUsageDetailOpen\(true\);/, '第一次点击展开');
  assert.match(injectSource, /if \(!conversationUsage\.pinned\) \{\s*pinUsageDetail\(\);/, '第二次点击固定');
  assert.match(injectSource, /closeUsageDetail\(\);\s*\}\);/, '已固定后再点关闭');
  assert.match(injectSource, /if \(event\.key === 'Escape'\) \{ closeUsageDetail\(\); return; \}/, 'Esc 直接关闭');
  assert.doesNotMatch(injectSource, /listen\(document, 'pointerdown'[\s\S]{0,420}unpinUsageDetail\(\)/, '钉住后点外部不再解除，避免误触隐藏');
});

test('标题栏图钉钉住后禁拖动并可调宽', () => {
  assert.match(injectSource, /var pinButton = el\('button', 'wbs-session-usage-pin'\)/, '复制按钮左侧要有图钉');
  assert.match(injectSource, /titleActions\.appendChild\(pinButton\);[\s\S]{0,900}titleActions\.appendChild\(copyButton\)/, '图钉排在复制之前');
  assert.match(injectSource, /pinButton\.setAttribute\('aria-pressed', 'false'\)/, '图钉要有按下状态');
  assert.match(injectSource, /listen\(pinButton, 'click'[\s\S]{0,160}toggleUsagePinned\(\)/, '图钉点击只切换固定');
  assert.match(injectSource, /function toggleUsagePinned\(\) \{[\s\S]{0,140}if \(conversationUsage\.pinned\) unpinUsageDetail\(\);\n\s*else pinUsageDetail\(\);/, '图钉永远不带关闭语义');
  assert.match(injectSource, /function applyUsagePinState\(pinned\)[\s\S]{0,520}pin\.title = pinned \? '取消钉住' : '钉住小窗'/, '钉住后图钉文案要翻转');
  assert.doesNotMatch(injectSource, /function wireUsagePopoverDrag\(popover, handle\) \{\n\s*listen\(handle, 'pointerdown', function \(event\) \{\n\s*if \(conversationUsage\.pinned\) return;/, '钉住只表示常显，仍然可以拖动');
  assert.match(injectSource, /function wireUsagePopoverResize\(popover, handle\)/, '左边缘可拖调宽');
  assert.match(injectSource, /localStorage\.setItem\(USAGE_POPOVER_WIDTH_KEY/, '宽度要落盘');
  // 新建会话浮层默认悬浮打开（未钉住）：手柄不能只在钉住时出现，否则宽度看起来不可调。
  assert.match(injectSource, /\.wbs-session-usage-popover:not\(\[hidden\]\) \.wbs-session-usage-resize\{display:block\}/, '浮层打开就要出现调宽手柄，钉住只负责常显');
  const resize = injectSource.slice(injectSource.indexOf('function wireUsagePopoverResize'),
    injectSource.indexOf('var USAGE_MODULE_ORDER_KEY'));
  assert.doesNotMatch(resize, /if \(!conversationUsage\.pinned\) return;/, '调宽不能要求先钉住');
  assert.match(resize, /if \(!conversationUsage\.pinned\) pinUsageDetail\(\);/, '开始调宽要顺手钉住，松手后不会被悬浮收起逻辑关掉');
  assert.doesNotMatch(injectSource, /\.wbs-session-usage-popover\.is-pinned \.wbs-session-usage-detail-title-row[^']*cursor:default/, '钉住后标题仍显示可拖动光标');
  assert.match(injectSource, /function unpinUsageDetail\(\) \{[\s\S]{0,360}if \(conversationUsage\.openMode === 'hover'\) scheduleHideUsageDetail\(\)/, '取消钉住不直接消失，等指针移开才收起');
});

test('默认锚定机器人图标上方，位置与宽度持久化', () => {
  assert.match(injectSource, /var width = Math\.max\(USAGE_POPOVER_MIN_WIDTH, Math\.min\(usageNumber\(panelWidth\) \|\| USAGE_POPOVER_DEFAULT_WIDTH/, '默认宽度按最小/默认宽度收口，窄窗再按视口收');
  assert.match(injectSource, /var anchor = launcher && launcher\.parentNode \? launcher\.getBoundingClientRect\(\) : null/, '默认锚定机器人图标');
  assert.match(injectSource, /var box = usageOverlayRect\(anchor, \{ width: window\.innerWidth, height: window\.innerHeight \}, width\)/, '锚点上方展开');
  assert.match(injectSource, /localStorage\.getItem\(USAGE_POP_POS_KEY\)/, '位置落盘并在重进时恢复');
  assert.match(injectSource, /function keepUsagePopoverInView\(\)/, '内容变长后要整体上移避免被裁');
  assert.match(injectSource, /if \(conversationUsage\.interacting\) return;/, '拖动与调宽期间不自动挪位置');
});

test('档位文字常驻标题右侧，已滑过的刻度圆点隐藏', () => {
  const slider = injectSource.slice(injectSource.indexOf('function buildUsageSlider('), injectSource.indexOf('function ensureUsageNodes('));
  assert.match(slider, /head\.appendChild\(el\('span', 'wbs-session-usage-slider-title', title\)\)/, '标题常驻');
  assert.match(slider, /var value = el\('span', 'wbs-session-usage-slider-value', '—'\);[\s\S]{0,60}head\.appendChild\(value\)/, '档位文字常驻标题右侧');
  assert.doesNotMatch(injectSource, /wbs-session-usage-slider-bubble/, '不再使用跟手柄的气泡');
  assert.match(injectSource, /nodes\[j\]\.className = 'wbs-session-usage-slider-tick' \+ \(j <= index \? ' is-done' : ''\)/, '滑过的档位圆点打上已完成标记');
  assert.match(injectSource, /\.wbs-session-usage-slider-tick\.is-done\{display:none\}/, '已滑过的圆点直接隐藏');
  assert.match(injectSource, /valueNode\.textContent = usageWindowLabel\(lengths\[index\]\)/, '上下文档位文字随选择更新');
  assert.match(injectSource, /valueNode\.textContent = stops\[index\] \? stops\[index\]\.label/, '思考强度档位文字随选择更新');
});

test('胶囊样式五套配色在小窗设置面板里切换并带缩略预览', () => {
  assert.match(injectSource, /var USAGE_SLIDER_THEMES = \[/, '五套主题清单');
  assert.match(injectSource, /data-usage-slider-style-opt="' \+ theme\.key/, '样式项动态生成');
  assert.match(injectSource, /function usageSliderItemHtml\(theme, active\)/, '每项是一条完整胶囊');
  assert.match(injectSource, /class="wbs-usage-slider-item-name"/, '样式名写在胶囊上方');
  assert.match(injectSource, /if \(leftSpace >= minWidth\) \{[\s\S]{0,140}place\(popRect\.left - gap - leftWidth/, '面板优先贴左侧');
  assert.match(injectSource, /if \(rightSpace >= minWidth\) \{[\s\S]{0,140}place\(popRect\.right \+ gap/, '左侧放不下翻右侧');
  assert.match(injectSource, /var box = usageSliderConfigRect\(rect, \{ width: window\.innerWidth, height: window\.innerHeight \}, width, height\);/,
    '落点统一交给 usageSliderConfigRect 算，保证永远不压住小窗');
  // 滑条的显示与隐藏在设置「daddy小窗 → 显示内容」里，样式面板不再重复一套入口。
  assert.doesNotMatch(injectSource, /data-usage-slider-hide/, '主题样式面板不再提供隐藏项');
  assert.doesNotMatch(injectSource, /wbs-usage-slider-config-item\.is-hidden/, '隐藏项的专用样式一并移除');
  assert.match(injectSource, /key: 'deepseek', name: 'DeepSeek', tag: '深海蓝',[\s\S]{0,120}accent: '#4d6bfe'/, 'DeepSeek 用品牌蓝');
  assert.match(injectSource, /key: 'kimi', name: 'Kimi', tag: '银灰',[\s\S]{0,200}linear-gradient\(90deg,#18181b 0%,#3f3f46/, 'Kimi 用黑色系');
  assert.match(injectSource, /\.wbs-style-swatch\.is-off\{background:repeating-linear-gradient/, '隐藏项用置灰缩略');
  assert.match(injectSource, /\.wbs-session-usage-slider\.is-max \.wbs-session-usage-slider-track\{box-shadow/, '满档要有发光反馈');
  assert.match(injectSource, /var USAGE_SLIDER_SPARKS = \[/, '满档粒子参数表');
  assert.match(injectSource, /wbs-session-usage-slider-spark\{[^']*animation:wbs-slider-spark-float/, '粒子各自上浮呼吸');
  assert.match(injectSource, /@keyframes wbs-slider-spark-float\{/, '粒子关键帧');
  assert.match(injectSource, /\.wbs-session-usage-slider\.is-max \.wbs-session-usage-slider-sparks\{opacity:1\}/, '只有满档显示粒子');
  // 满档不再逐主题写第二份渐变：直接复用主题填充，避免又一处配色漂移。
  assert.match(daddyUiCss, /--wbs-slider-max-fill: var\(--wbs-slider-fill\);/, '满档渐变复用主题填充');
  assert.doesNotMatch(injectSource, /data-usage-slider-style="[a-z]+"\] \.wbs-session-usage-slider\{--wbs-slider-max-fill/, '满档不再逐主题写一份');
  assert.match(injectSource, /is-charged:not\(\.is-max\) \.wbs-session-usage-slider-fill\{box-shadow/, '低档也有末端辉光');
});

test('样式预览复用正式滑条结构、统一手柄与实时扫光', () => {
  const start = injectSource.indexOf('var USAGE_SLIDER_THEMES = [');
  const end = injectSource.indexOf('function renderUsageSliderConfig()');
  const offsetStart = injectSource.indexOf('var USAGE_SLIDER_KNOB =');
  const offsetEnd = injectSource.indexOf('// 星尘层', offsetStart);
  const iconStart = injectSource.indexOf('var USAGE_ICONS = {');
  const iconEnd = injectSource.indexOf('function buildUsageLauncher(', iconStart);
  assert.ok(start > 0 && end > start && offsetStart > 0 && offsetEnd > offsetStart && iconStart > 0 && iconEnd > iconStart);
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext([
    injectSource.slice(offsetStart, offsetEnd),
    injectSource.slice(iconStart, iconEnd),
    injectSource.slice(start, end),
    'this.__preview = usageSliderItemHtml(USAGE_SLIDER_THEMES[0], true);',
  ].join('\n'), sandbox);
  const html = sandbox.__preview;
  for (const className of ['wbs-session-usage-slider-track', 'wbs-session-usage-slider-fill',
    'wbs-session-usage-slider-energy', 'wbs-session-usage-slider-knob']) {
    assert.ok(html.includes(className), `预览必须复用正式 ${className}`);
  }
  assert.doesNotMatch(html, /wbs-session-usage-slider-sweep/, '预览不再带扫光层（胶囊中间那道亮线）');
  assert.match(html, /data-usage-slider-style="codex"/, '预览携带同一套主题标识');
  // 填充右端停到手柄圆心：圆角头被 24px 手柄整块盖住，上下不会露出月牙缝。
  assert.match(html, /width:calc\(12px \+ \(100% - 24px\) \* 0\.68\)/, '预览填充与手柄共用同一段位移');
  assert.match(html, /left:calc\(12px \+ \(100% - 24px\) \* 0\.68\)/, '预览手柄仍按 24px 手柄位移公式定位');
  const daddyUiCss = read('scripts/daddy-ui.css');
  assert.match(daddyUiCss, /@keyframes wbs-ui-capsule-drift/, '流动感改由填充渐变漂移承担');
  assert.doesNotMatch(daddyUiCss, /@keyframes wbs-ui-capsule-sheen|@keyframes wbs-ui-capsule-flow/, '扫光与横向亮带关键帧全部删除');
  assert.match(daddyUiCss, /\.wbs-session-usage-slider-sweep[\s\S]{0,60}display:\s*none/, '旧扫光层强制隐藏');
  // 星尘/火花/刻度不再被隐藏：视觉冲击力来自这三层，只把配色收进主题变量。
  assert.match(daddyUiCss, /\.wbs-session-usage-slider-stars\s*\{[\s\S]{0,200}display:\s*block/, '星尘层保留并铺满填充区');
  assert.match(daddyUiCss, /\.wbs-session-usage-slider-stars\s*\{[\s\S]{0,260}overflow:\s*hidden/, '星点裁进胶囊形状，不飘在圆角外');
  assert.match(daddyUiCss, /\.wbs-session-usage-slider-star-dot\s*\{[\s\S]{0,320}background:\s*var\(--wbs-slider-star/, '星点使用主题星色');
  assert.match(daddyUiCss, /@keyframes wbs-ui-star-twinkle/, '星点保留明暗呼吸');
  assert.doesNotMatch(daddyUiCss, /wbs-session-usage-slider-(?:stars|sparks|ticks)[\s\S]{0,120}display:\s*none !important/, '不再整层隐藏粒子');
  assert.match(injectSource, /data-usage-theme-name/, '主题名同步显示在标题栏');
  assert.doesNotMatch(injectSource, /实时动效预览/, '样式面板不再摆一行解释性小字');
  assert.match(injectSource, /var dock = usageDockRect\(width\) \|\| usageCornerRect\(width\);/, '默认先停靠会话列右侧空白带，放不下再落右下角');
  assert.match(injectSource, /box\.left = 12;/, '两侧都没空间时才退回视口最左侧');
});

test('主题面板行内移除冗余 tag 小字，只留名称与勾选，并带按压/键盘焦点反馈', () => {
  // 渐变条已经表达颜色，行内再挂「翡翠绿 / 紫色 / 银灰」属于重复的辅助说明文字。
  assert.doesNotMatch(injectSource, /wbs-usage-slider-item-tag/, '渲染与内联 CSS 不再产出 tag 节点');
  assert.doesNotMatch(daddyUiCss, /\.wbs-usage-slider-item-tag\b/, '外部 CSS 不再有 tag 样式');
  // USAGE_SLIDER_THEMES 的 tag 数据字段保留（其它逻辑可能消费），只删渲染。
  assert.match(injectSource, /tag: '翡翠绿'/, '主题表的 tag 数据字段保留');
  // 预览行只剩 name + check，结构完整。
  const start = injectSource.indexOf('var USAGE_SLIDER_THEMES = [');
  const end = injectSource.indexOf('function renderUsageSliderConfig()');
  const offsetStart = injectSource.indexOf('var USAGE_SLIDER_KNOB =');
  const offsetEnd = injectSource.indexOf('// 星尘层', offsetStart);
  const iconStart = injectSource.indexOf('var USAGE_ICONS = {');
  const iconEnd = injectSource.indexOf('function buildUsageLauncher(', iconStart);
  assert.ok(start > 0 && end > start && offsetStart > 0 && offsetEnd > offsetStart && iconStart > 0 && iconEnd > iconStart);
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext([
    injectSource.slice(offsetStart, offsetEnd),
    injectSource.slice(iconStart, iconEnd),
    injectSource.slice(start, end),
    'this.__preview = usageSliderItemHtml(USAGE_SLIDER_THEMES[1], false);',
  ].join('\n'), sandbox);
  const html = sandbox.__preview;
  assert.ok(html.includes('wbs-usage-slider-item-name'), '行内保留主题名');
  assert.ok(html.includes('wbs-usage-slider-item-check'), '行内保留勾选');
  assert.ok(!html.includes('wbs-usage-slider-item-tag'), '行内不再渲染 tag 小字');
  // 交互反馈：按压态、键盘焦点环与选中态辉光必须存在，且全部走语义强调色 token。
  assert.match(daddyUiCss, /\.wbs-usage-slider-config \.wbs-usage-slider-config-item:active\s*\{[\s\S]{0,60}transform:\s*scale/, '主题项有按压反馈');
  assert.match(daddyUiCss, /\.wbs-usage-slider-config \.wbs-usage-slider-config-item:focus-visible\s*\{[\s\S]{0,80}outline:\s*2px solid var\(--wbs-ui-ring\)/, '键盘切换主题有可见焦点环');
  assert.match(daddyUiCss, /\.wbs-usage-slider-config \.wbs-usage-slider-config-item\.is-active[\s\S]{0,280}box-shadow:[\s\S]{0,140}--wbs-ui-accent/, '选中态有主题色描边与辉光');
  assert.match(daddyUiCss, /\.wbs-session-usage-popover\.wbs-session-usage-popover::before[\s\S]{0,340}box-shadow:[\s\S]{0,80}--wbs-ui-accent/, '顶部主题光束带辉光');
  assert.doesNotMatch(daddyUiCss, /\[data-usage-slider-style="[a-z]+"\]\s*\{[\s\S]{0,200}--wbs-usage-accent/, '外部 CSS 仍不写第二份逐主题强调色');
});

test('本轮与会话统计进入消息末尾卡片，不再走旧的统计行', () => {
  assert.match(injectSource, /turn\.creditKnown = false;[\s\S]{0,80}turn\.credit \+= credit/, '积分按轮累计并记录未知');
  assert.match(injectSource, /turn\.outputTokens \+= output/, '输出 Token 单独累计用于算速度');
  assert.match(injectSource, /function usageTurnSpeedValue\(turn\)/, '本轮速度单独计算');
  assert.match(injectSource, /function latestUsageTurn\(state\)/, '取最近一条已完成轮次');
  assert.doesNotMatch(injectSource, /syncTurnUsageRows|wbs-turn-usage/, '不再走旧的统计行实现');
  assert.match(injectSource, /usageMessageStat\('Token', formatUsageTokens\(turn\.tokens\), prefix \+ '-token'\)/, '本轮 Token 进消息卡');
  assert.match(injectSource, /usageMessageStat\('耗时', duration > 0 \? formatUsageDuration\(duration\) : '—', prefix \+ '-duration'\)/, '本轮耗时进消息卡');
  assert.match(injectSource, /usageMessageStat\('Token', metrics \? formatUsageTokens\(metrics\.cumulativeTokens\) : '—', 'session-token'\)/, '会话总 Token 进最后一张卡');
  assert.match(injectSource, /usageMessageStat\('耗时', metrics && metrics\.cumulativeDurationMs > 0/, '会话总耗时进最后一张卡');
  // 积分的「已知」口径只有一处实现（usageCreditText），卡片、模型表与会话行共用，
  // 未知值仍由调用方先判成「—」，不把 ≥ 前缀混进卡片。
  assert.match(injectSource, /function usageCreditText\(value\) \{\s*return formatUsageCredit\(value, true\);/, '积分已知口径只留一个入口');
  assert.match(injectSource, /metrics && metrics\.cumulativeCreditKnown \? usageCreditText\(metrics\.cumulativeCredit\)/, '会话总积分保留已知口径');
});

test('浮层分段渲染函数不得与图表区重名', () => {
  // 图表区已有 renderUsageBreakdown(panel, days, ...)，同名会让浮层调用命中错误签名。
  assert.equal(injectSource.split('function renderUsageBreakdown(').length, 2, 'renderUsageBreakdown 只能保留图表区那一份');
  assert.match(injectSource, /function renderUsageContextBreakdown\(popover, metrics\)/);
  assert.match(injectSource, /renderUsageContextBreakdown\(popover, metrics\)/);
  assert.doesNotMatch(injectSource, /renderUsageBreakdown\(popover, metrics\)/, '浮层不能调用图表区的签名');
  assert.doesNotMatch(injectSource, /function renderUsageRecent\(|function renderUsageTurn\(/, '已删除的模块不能留空函数');
  for (const name of ['renderUsageContextHero', 'renderUsageStats', 'renderUsageModelTable',
    'renderUsageContextSelector', 'renderUsageThinking', 'ensureUsageLauncher', 'ensureUsageNodes',
    'usageOverlayRect', 'positionUsagePopover', 'usageLiveHidden', 'updateUsageLiveText', 'startUsageTicker',
    'stopUsageTicker', 'pinUsageDetail', 'unpinUsageDetail', 'toggleUsageDetailPin']) {
    assert.equal(injectSource.split(`function ${name}(`).length, 2, `${name} 只能有一份定义`);
  }
});

test('生成中的计时不因收起浮层而停摆', () => {
  const closeBranch = injectSource.slice(injectSource.indexOf('function setUsageDetailOpen'), injectSource.indexOf('function pinUsageDetail'));
  assert.doesNotMatch(closeBranch, /stopUsageTicker\(\)/, '收起浮层不能停表，汇总行还在显示实时计时');
  assert.doesNotMatch(injectSource, /，点击打开 daddy 小窗/, '悬浮提示不再拼「进行中 Ns」');
  assert.match(injectSource, /if \(launcher\.title !== label\) launcher\.title = label;/,
    '悬浮提示固定为「daddy小窗」，不随秒数刷新');
  assert.match(injectSource, /wbsTranslateString\('daddy小窗', WBS_LANGUAGE\)/, '提示文案跟随语言');
  assert.doesNotMatch(injectSource, /conversationUsage\.liveTimer/, '图标右侧的计时块已整体移除（本轮耗时只留在小窗里）');
  assert.match(injectSource, /function usageLiveHidden\(live\)[\s\S]{0,60}return !live;/, '进行中的状态只在有活动时出现');
  assert.match(injectSource, /if \(!\(current && current\.live\) && !open\) stopUsageTicker\(\);/, '计时器在 live 消失且浮层关闭后自行退出');
  assert.match(injectSource, /setInterval\(function \(\)/, '每秒推进一次');
});

test('浮层用大数字、堆叠条与图例，单模型不重复列表', () => {
  assert.match(injectSource, /var hero = el\('div', 'wbs-session-usage-hero'\)/, '上下文要做成大数字块');
  assert.match(injectSource, /wbs-session-usage-hero-pct/, '百分比要有独立节点');
  assert.match(injectSource, /function renderUsageHeroBar\(metrics\)/, '进度条按分解着色');
  assert.match(injectSource, /seg\.style\.width = Math\.max\(0\.4, percents\[index\] \|\| 0\) \+ '%'/, '分段宽度按拆分后的整窗占比');
  assert.match(injectSource, /function usageDistributePercents\(values, percentage\)/, '五项占比合计不超过总占比');
  assert.match(injectSource, /\.wbs-session-usage-hero-pct\{[^']*font-size:28px/, '主数字要明显大于正文');
  assert.match(injectSource, /\.wbs-session-usage-legend\{display:flex;flex-direction:column/, '图例单列排布');
  assert.match(injectSource, /\.wbs-session-usage-legend-pct\{[^']*text-align:right/, '百分比右对齐');
  assert.match(injectSource, /sort\(function \(a, b\) \{ return b\.value - a\.value; \}\)/, '图例按百分比从高到低排序');
  assert.match(injectSource, /\.wbs-session-usage-detail-head\[hidden\],\.wbs-session-usage-detail-body\[hidden\]\{display:none\}/, 'grid 布局会盖掉 hidden，必须显式补规则');
  assert.match(injectSource, /models\.length === 0/, '没有模型时才收起明细表');
  assert.match(injectSource, /state\.models\[0\]\.modelName \+ ' × ' \+ state\.models\[0\]\.calls/, '收明细时仍保留「模型名 × 次数」');
  assert.match(injectSource, /if \(line && state && state\.models && state\.models\.length\) \{[\s\S]{0,150}line\.hidden = false/, '放不下时用一行汇总顶替明细表');
});

test('本轮与会话瓦片按清单渲染并支持自定义显隐', () => {
  assert.match(injectSource, /var WBS_USAGE_TILES = \[/, '瓦片清单集中一份');
  for (const label of ['本轮 Token', '本轮积分', '本轮速度', '本轮耗时', '会话总 Token', '会话总积分', '会话平均速度', '会话总耗时']) {
    assert.ok(injectSource.includes(`label: '${label}'`), `${label} 瓦片要有登记`);
  }
  assert.equal((injectSource.match(/\{ key: '(turnDuration|turnSpeed|turnTokens|turnCredit|sessionDuration|sessionTokens|sessionCredit|averageSpeed)'/g) || []).length, 8, '抽屉列表固定八块');
  assert.match(injectSource, /\{ key: 'turnTokens', label: '本轮 Token'[\s\S]{0,400}key: 'sessionDuration', label: '会话总耗时'/, '默认顺序按本轮四项再会话四项');
  assert.match(injectSource, /tile\.setAttribute\('data-usage-tile', key\)/, '瓦片带统一 data 属性');
  assert.match(injectSource, /formatUsageCredit\(metrics\.cumulativeCredit, metrics\.cumulativeCreditKnown\)/, '积分按已知/未知格式化，0 也要显示');
  assert.doesNotMatch(injectSource, /wbs-session-usage-headline/, '标题下不再常驻摘要小字');
  assert.match(injectSource, /\.wbs-session-usage-stats\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/, '两列瓦片网格');
  assert.match(injectSource, /\.wbs-usage-tile\{[^']*flex-direction:column/, '瓦片标签在上数值在下');
  assert.doesNotMatch(injectSource, /wbs-session-usage-main/, '折叠小窗样式已删除');
});

test('指标搬到每条回答末尾：每轮四项，最后一轮才带会话总计与模型表', () => {
  assert.match(injectSource, /function buildUsageMessageCard\(turn, state, metrics, last, accent\)/, '每条回答生成本轮用量卡');
  assert.match(injectSource, /function syncMessageUsageCards\(state\)/, '虚拟列表重建后自动补卡');
  assert.match(injectSource, /if \(last\) \{[\s\S]{0,320}会话指标/, '只有最后一轮附带会话指标');
  assert.match(injectSource, /'本轮指标'/, '卡片标题是「本轮指标」而不是「本轮用量」');
  assert.doesNotMatch(injectSource, /'本轮用量'|'会话总计'/, '旧的「用量 / 总计」叫法全部换掉');
  assert.match(injectSource, /var liveTurn = state\.liveTurn \|\| null;/, '流式中的这一轮也出卡');
  assert.match(injectSource, /liveTurn\.lastAssistantId \? byId\[liveTurn\.lastAssistantId\] : null/, '流式消息有 id 就按 id 对齐');
  assert.match(injectSource, /if \(!liveAgent\) \{[\s\S]{0,260}agents\.length \? agents\[agents\.length - 1\] : null/, '流式消息还没 id 时挂到最后一条回答，本会话也能出卡');
  assert.match(injectSource, /if \(models\.length\) session\.appendChild\(usageMessageModelTable\(models\)\)/, '模型表只挂在最后一轮');
  assert.match(injectSource, /syncMessageUsageCards\(conversationUsage\.state\)/, '消息卡随每拍同步');
  assert.match(injectSource, /\.wbs-message-usage\{[^']*max-width:640px/, '消息卡宽度受控，不铺满正文');
  const syncBranch = injectSource.slice(injectSource.indexOf('function syncMessageUsageCards'), injectSource.indexOf('function buildUsageSlider'));
  assert.match(syncBranch, /agent\.querySelector\('\.cr-agent__body'\)/, '卡片插进回答正文容器');
  assert.match(syncBranch, /footerBlock[\s\S]{0,200}insertBefore\(card, footerBlock\)/, '卡片排在宿主操作栏之前');
  assert.match(syncBranch, /if \(!agents\.length\) \{\s*agents = Array\.prototype\.slice\.call\(document\.querySelectorAll\('\.cr-agent,\.cb-assistant-message'\)\);\s*\}/, '没有 data-message-id 时退回全部回答节点');
});

test('调宽后仍可拖动且松手不回跳', () => {
  const resize = injectSource.slice(injectSource.indexOf('function wireUsagePopoverResize'),
    injectSource.indexOf('var USAGE_MODULE_ORDER_KEY'));
  assert.match(resize, /handle\.setPointerCapture/, '调宽时捕获指针，指针移出窗口也能收到结束事件');
  assert.match(resize, /pointercancel/, '指针取消也要复位 interacting');
  assert.match(resize, /conversationUsage\.dragLeft = Math\.round\(live\.left\)/, '松手把最终 left 写回拖拽坐标');
  assert.match(resize, /positionUsagePopover\(\);/, '松手用最终坐标重新定位');
  const drag = injectSource.slice(injectSource.indexOf('function wireUsagePopoverDrag'),
    injectSource.indexOf('function wireUsagePopoverResize'));
  assert.match(drag, /handle\.setPointerCapture/, '拖动同样捕获指针');
  assert.match(drag, /pointercancel/, '拖动取消要复位状态');
  assert.match(drag, /lostpointercapture/, '指针捕获丢失也要收尾，避免旧监听叠加拉拽');
  assert.match(drag, /conversationUsage\.dragCleanup = cleanup/, '拖拽会话要登记，下一次按下前先清理残留');
  assert.match(drag, /classList\.add\('is-dragging'\)[\s\S]{0,260}getComputedStyle\(popover\)/, '起点优先用布局坐标，动画或主题 transform 不会带偏');
  assert.match(drag, /parseFloat\(computed\.left\)/, '拖动起点读 computed left');
  assert.match(injectSource, /@keyframes wbs-usage-pop-in\{from\{opacity:0\}to\{opacity:1\}\}/, '入场动画只淡入，不做位移缩放');
  assert.match(drag, /popover\.style\.width = Math\.round\(startWidth\) \+ 'px'/, '起步锁住宽度，第一下移动不会换算跳格');
  assert.match(drag, /clampUsagePopover\(startLeft \+ \(ev\.clientX - startX\)/, '移动只用起点加位移计算位置');
  assert.match(drag, /classList\.add\('no-pop-anim'\)/, '松手后禁掉入场动画重播，避免位置跳一下');
  assert.match(injectSource, /function collapseUsageDetailIfIdle\(\)[\s\S]{0,320}if \(conversationUsage\.interacting\) \{/, '拖动期间不能被悬浮收起逻辑打断');
  // 中断的调宽不能把小窗的拖动永久锁死：只有真的还在调宽才让位，残留状态就地清掉。
  assert.match(drag, /if \(conversationUsage\.interactionKind === 'resize'\) \{\s*if \(conversationUsage\.resizeCleanup\) return;/,
    '残留的 resize 状态要清掉继续拖动，不能直接 return');
  assert.match(resize, /if \(conversationUsage\.interactionKind === 'drag'\) \{\s*if \(conversationUsage\.dragCleanup\) return;/,
    '残留的 drag 状态同样不能永久挡住调宽');
  // 拖动小窗时样式面板跟手重排，不能一拖就消失：面板定位保证不与小窗相交，
  // 跟手重排不会抢走标题栏的按下。
  assert.match(drag, /var syncStylePanel = function \(force\)/, '拖动时样式面板跟手重排');
  assert.match(drag, /syncStylePanel\(true\);/, '按下标题栏先按当前位置摆好面板');
  assert.match(drag, /syncStylePanel\(false\);/, '拖动过程中跟着小窗走');
  assert.doesNotMatch(drag, /hideUsageSliderConfig\(\);/, '拖动不再收起样式面板');
  assert.match(injectSource, /var stylePanel = conversationUsage\.sliderConfig;[\s\S]{0,200}stylePanel\.matches\(':hover'\)/,
    '指针停在样式面板上时不自动收起小窗');
  // 拖动/调宽期间关掉背景模糊：换过主题后每帧重算毛玻璃，Windows 上会拖不动。
  assert.match(injectSource, /\.wbs-session-usage-popover\.is-dragging,[^']*backdrop-filter:none/,
    '拖动与调宽期间禁用 backdrop-filter，窗口跟手');
  // 小窗与两个 body 级浮层都要声明 no-drag，避免落在宿主窗口拖动区上被系统接管。
  assert.match(injectSource, /\.wbs-session-usage-popover\{position:fixed;-webkit-app-region:no-drag/,
    '小窗自身 no-drag');
  assert.match(injectSource, /\.wbs-usage-slider-config\{position:fixed;-webkit-app-region:no-drag/,
    '样式面板 no-drag');
});

test('daddy 小窗提供模型选择，旧的指标与模型表不再渲染', () => {
  assert.match(injectSource, /wbs-session-usage-model-trigger/, '小窗里有自绘模型选择控件');
  assert.match(injectSource, /var USAGE_MODEL_STATE_KEY = 'wbs-usage-model-state-v1'/, '模型列表与使用次数持久化');
  assert.match(injectSource, /saved\.counts\[idText\]/, '排序读取使用次数');
  assert.match(injectSource, /visible\.sort\(function \(a, b\) \{ return \(b\.count - a\.count\) \|\| \(a\.index - b\.index\); \}\)/, '按使用次数降序，同次数保持官方顺序');
  assert.match(injectSource, /saved\.counts\[id\] = usageNumber\(saved\.counts\[id\]\) \+ 1/, '切换一次模型记一次使用');
  assert.match(injectSource, /data-usage-model-del/, '每个模型可以删除');
  assert.match(injectSource, /data-usage-model-add/, '删除过的模型可以加回来');
  assert.match(injectSource, /'已删除'/, '删除区单独列出');
  assert.match(injectSource, /\.wbs-usage-model-menu\{position:fixed/, '下拉菜单挂在 body，跟主题变量走');
  assert.match(injectSource, /modelOptions: options\.map\(function \(item\)/, '选项来自宿主 model provider');
  assert.match(injectSource, /onModelChange: changeModelById/, '切换模型走宿主 onChange');
  assert.doesNotMatch(injectSource, /var stats = el\('div', 'wbs-session-usage-stats'\)/, '小窗不再创建指标瓦片');
  assert.doesNotMatch(injectSource, /popover\.appendChild\(detailHead\)/, '小窗不再创建模型明细表');
  assert.match(injectSource, /var modulePairs = \[\['context', hero\], \['model', modelSection\], \['controls', controls\]\]/, '设置模式只排列剩余模块');
  assert.doesNotMatch(injectSource, /\['live', liveLine\]/, '进行中不再是可排序模块，它属于机器人图标');
});

test('会话指标开关、消息卡浅色适配与样式面板收起', () => {
  assert.match(injectSource, /id="wbs-message-usage-enabled"/, '主题设置里有会话指标开关');
  assert.match(injectSource, /localStorage\.setItem\(MESSAGE_USAGE_ENABLED_KEY/, '会话指标开关落盘');
  assert.match(injectSource, /if \(!messageUsageEnabled\) \{\s*removeUsageMessageCards\(\);/, '关掉后移除已有卡片');
  assert.match(injectSource, /html\.cb-dark \.wbs-message-usage,html\[data-theme="dark"\] \.wbs-message-usage/, '消息卡跟随宿主深色');
  assert.match(injectSource, /\.wbs-message-usage-stat\{display:inline-flex/, '指标改成单行紧凑排版');
  assert.doesNotMatch(injectSource, /\.wbs-message-usage-tile\{/, '不再使用大瓦片');
  assert.doesNotMatch(injectSource, /\.wbs-message-usage-grid\{/, '不再使用四列网格');
  assert.match(injectSource, /wbs-usage-slider-config-title">' \+ usageIcon\('sparkles'\) \+ '主题样式<\/span>/, '样式面板标题固定为主题样式并使用内联图标');
  assert.doesNotMatch(injectSource, /kind === 'context' \? '上下文窗口' : '思考强度'/, '面板标题不再随滑条变化');
  assert.match(injectSource, /if \(sliderConfig\.hidden\) return;[\s\S]{0,140}sliderConfig\.contains\(event\.target\)[\s\S]{0,420}hideUsageSliderConfig\(\);/, '点面板外或小窗里其它位置就收起');
  assert.match(injectSource, /closeUsageModelMenu\(\);[\s\S]{0,120}hideUsageSliderConfig\(\);/, '小窗收起时模型菜单与样式面板一起消失');
  assert.match(injectSource, /if \(!conversationUsage\.pinned\) scheduleHideUsageDetail\(\);/, '拖到窗口外松手也会补一次收起检查');
});

test('只新增机器人图标，不改动官方按钮', () => {
  assert.doesNotMatch(injectSource, /wbs-usage-capsule/, '输入框胶囊已移除');
  assert.doesNotMatch(injectSource, /wbs-usage-chip/, '胶囊内小块已移除');
  assert.doesNotMatch(injectSource, /capsule: \{ store/, '胶囊偏好已移除');
  assert.match(injectSource, /insertBefore\(unit, slot\)/, '只插入自建入口（图标+计时整体），排在上下文左边');
  assert.doesNotMatch(injectSource, /\.cr-model-selector__trigger[^']{0,120}(opacity|display)\s*:\s*(0|none)/, '不得隐藏官方模型按钮');
  assert.doesNotMatch(injectSource, /wb-capsule-enhanced[^']{0,80}width\s*:\s*1px/, '不得复刻压扁 trigger 的写法');
});

test('阈值与上下文分母口径集中且不猜 300K', () => {
  const api = usageApi();
  assert.equal(api.CONVERSATION_USAGE_THRESHOLDS.contextWarnPct, 75);
  assert.equal(api.CONVERSATION_USAGE_THRESHOLDS.contextCriticalPct, 90);
  assert.equal(api.CONVERSATION_USAGE_THRESHOLDS.cacheWarnSeconds, 180);
  assert.equal(api.CONVERSATION_USAGE_THRESHOLDS.cacheColdSeconds, 240);
  const body = injectSource.slice(injectSource.indexOf('function resolveContextLimit'), injectSource.indexOf('function usageRequestKey'));
  assert.match(body, /conversationUsage\.limitCache = \{ id: id, value: value, at: Date\.now\(\) \}/);
  assert.doesNotMatch(body, /\|\|\s*300000/, '取不到分母时必须返回 0 并隐藏百分比');
});

test('主题样式与消息指标使用统一层级、间距和数字排版', () => {
  assert.match(injectSource, /wbs-session-usage-hero-label/, '上下文主数字上方有明确标签');
  assert.match(injectSource, /\.wbs-session-usage-model\{[^']*border:1px solid var\(--wbs-usage-border-subtle\)/, '模型区与上下文使用同层级卡片');
  assert.match(injectSource, /\.wbs-message-usage-stat\{[^']*flex-direction:column/, '消息指标标签在上、数值在下');
  assert.match(injectSource, /\.wbs-message-usage-stat-label\{[^']*font-size:11px/, '消息指标标签收紧为 11px');
  assert.match(injectSource, /\.wbs-message-usage-stat-value\{[^']*font-size:13px[^']*font-variant-numeric:tabular-nums/, '数值使用 13px 与等宽数字');
  assert.match(injectSource, /\.wbs-message-usage-session\{[^']*display:grid/, '会话总计形成独立信息区');
  assert.match(injectSource, /--wbs-message-muted:#a8adb7/, '深色主题提高次级文字对比度');
  assert.match(injectSource, /\.wbs-session-usage-popover\{[^']*font-size:12px;line-height:1.45/, '浮层正文有统一字号与行高');
});

test('小窗视觉令牌统一且关键文字不低于 12px', () => {
  assert.match(injectSource, /--wbs-usage-radius-panel:16px/, '浮层圆角使用令牌');
  assert.match(injectSource, /--wbs-usage-duration-exit:140ms/, '退出时长使用令牌');
  assert.match(injectSource, /--wbs-usage-progress-height:4px/, '指标进度高度使用令牌');
  assert.match(injectSource, /--wbs-usage-hero-progress-height:5px/, '主进度高度使用令牌');
  assert.match(injectSource, /\.wbs-usage-tile-label\{[^']*font-size:12px/, '瓦片标签 12px');
  assert.match(injectSource, /\.wbs-usage-tile-value\{[^']*font-size:15px/, '瓦片数值 15px');
  assert.match(injectSource, /\.wbs-session-usage-detail-row\{[^']*font-size:12px/, '明细文字不低于 12px');
  assert.doesNotMatch(injectSource, /\.wbs-session-usage-(?:slider-tick|detail-row|hero-limit)\{[^']*font-size:10px/, '小窗关键文字不再使用 10px');
  assert.match(injectSource, /\.wbs-session-usage-controls\{[^']*border:1px solid color-mix\(in srgb,var\(--wbs-usage-accent/, '控制区改成跟随主题的独立卡片');
  assert.match(injectSource, /--wbs-usage-theme-rail/, '每套样式带主题渐变梁');
  assert.doesNotMatch(injectSource, /wbs-usage-gauge/, '环形仪表已删除');
});

test('胶囊统一为 24px 轨道与 24px 手柄，不再有横向亮带', () => {
  const daddyUiCss = read('scripts/daddy-ui.css');
  assert.match(injectSource, /var USAGE_SLIDER_KNOB = 24;/, 'JavaScript 位移公式使用 24px 手柄');
  assert.match(injectSource, /calc\(' \+ \(USAGE_SLIDER_KNOB \/ 2\) \+ 'px \+ \(100% - ' \+ USAGE_SLIDER_KNOB/, '填充与手柄共用一段位移');
  assert.match(daddyUiCss, /\.wbs-session-usage-slider-track,\s*\.wbs-usage-slider-config-item\.wbs-usage-slider-config-item \.wbs-session-usage-slider-track\s*\{[\s\S]*?height:\s*24px/, '正式胶囊与预览共用 24px 轨道');
  assert.match(daddyUiCss, /\.wbs-session-usage-slider-knob,\s*\.wbs-usage-slider-config-item\.wbs-usage-slider-config-item \.wbs-session-usage-slider-knob\s*\{[\s\S]*?width:\s*24px;\s*height:\s*24px/, '正式胶囊与预览共用 24px 手柄');
  assert.match(daddyUiCss, /\.wbs-session-usage-slider-knob,[\s\S]*?border-radius:\s*50%;[\s\S]*?background:\s*#fff;/, '手柄统一为白色圆形');
  assert.match(daddyUiCss, /@keyframes wbs-ui-capsule-drift/, '流动只保留一条无亮带的渐变漂移');
  assert.doesNotMatch(daddyUiCss, /@keyframes wbs-ui-capsule-sheen/, '不再叠一层白光扫过');
  assert.match(daddyUiCss, /\.wbs-session-usage-slider-spark\s*\{[\s\S]{0,300}box-shadow/, '满档粒子保留发光');
  assert.match(daddyUiCss, /\.wbs-session-usage-slider-tick\s*\{[\s\S]{0,220}background:\s*rgba\(255, 255, 255/, '未到达档位仍有刻度点');
  assert.match(daddyUiCss, /var\(--wbs-slider-star/, '星尘与粒子统一走主题星色');
  assert.match(injectSource, /syncUsageSliderTicks\(host, count, index, locked\)/, '刻度状态仍由原逻辑维护，避免破坏交互契约');
  assert.match(injectSource, /ctxSlider\.track\.classList\.add\('is-dragging'\)/, '拖动中标记轨道');
  assert.match(injectSource, /listen\(ctxSlider\.input, 'change', queueCtxCommit\)/, '松手才提交');
  assert.match(injectSource, /sliderDraft: \{ context: null, thinking: null \}/, '滑条有本地草稿');
  assert.match(injectSource, /usageSliderDraftActive\('context', draft\)/, '拖动或刚提交时优先本地值');
  assert.match(injectSource, /usageSliderDraftActive\('thinking', draft\)/, '思考强度同样优先本地值');
  assert.match(injectSource, /var verifyCtxDraft = function/, '宿主回包后校验并解除占位');
  assert.match(injectSource, /var verifyThinkDraft = function/, '思考强度回包后校验');
  assert.match(injectSource, /confirmedAt/, '连续两次确认宿主已应用才释放');
  assert.match(injectSource, /if \(!lengths\.length\) \{/, '宿主重配空档时不释放草稿');
  assert.doesNotMatch(injectSource, /wbs-session-usage-slider-rail\b/, '旧 6px 轨道已删除');
  assert.doesNotMatch(injectSource, /appendUsageVortex\(|appendUsageRailStream\(/, '黑洞与流线层必须全部删除');
});

test('设置模式不依赖完成按钮，齿轮、Esc 与外部点击均退出且不关窗', () => {
  assert.doesNotMatch(injectSource, /wbs-usage-config-done/, '完成按钮必须彻底移除');
  // 从「样式面板生命周期」切起：收起面板统一走 hideUsageSliderConfig，
  // 计时器与判定函数必须和被测代码一起进沙箱，否则退出设置会抛 ReferenceError。
  const start = injectSource.indexOf('var STYLE_PANEL_IDLE_MS');
  const end = injectSource.indexOf('function usageLiveHidden(');
  assert.ok(start > 0 && end > start);
  const docListeners = [];
  const node = (contains = () => false) => ({
    hidden: true,
    attributes: {},
    classList: { toggle() {} },
    setAttribute(key, value) { this.attributes[key] = value; },
    getAttribute(key) { return this.attributes[key] || null; },
    removeAttribute(key) { delete this.attributes[key]; },
    addEventListener() {},
    contains,
    querySelector() { return null; },
  });
  const popover = node();
  const configButton = node();
  const configBar = node();
  const sliderConfig = node();
  const controls = node();
  const state = { configuring: false, pinned: true, sliderConfig: null };
  // 隐藏/取消隐藏要真正改落点，沙箱里用一个可写的小表代替 localStorage。
  const placement = { contextSlider: 'pop', thinkingSlider: 'pop' };
  const styleTarget = {};
  let savedStyle = null;
  let emptyChecks = 0;
  const document = {
    addEventListener(type, fn, capture) { docListeners.push({ type, fn, capture }); },
    removeEventListener() {},
  };
  const sandbox = {
    console,
    window: { addEventListener() {}, removeEventListener() {} },
    document,
    conversationUsage: state,
    listen(target, type, fn, capture) {
      target.listeners = target.listeners || {};
      target.listeners[type] = fn;
      target.addEventListener(type, fn, capture);
    },
    closeUsageModelMenu() {},
    // 打开样式面板时要挑一条滑条当默认作用对象，隐藏/恢复也要能改得动。
    wbsUsagePlacement(key) { return placement[key] || 'pop'; },
    applyUsageLayout() {},
    updateUsageLiveText() {},
    setWbsUsagePlacement(key, value) { placement[key] = value; },
    setWbsUsagePref(key, value) { if (key === 'sliderStyle') savedStyle = value; },
    applyUsageSliderStyle() {},
    syncUsageSliderConfig() {},
    readUsageModelState() { return { removed: {} }; },
    writeUsageModelState() {},
    renderUsageModelMenu() {},
    // 样式面板生命周期依赖的纯工具与计时器：沙箱里不跑真定时器。
    usageNumber(value) { const n = Number(value); return Number.isFinite(n) ? n : 0; },
    setTimeout() { return 1; },
    clearTimeout() {},
    renderUsageSliderConfig() {},
    positionUsageSliderConfig() {},
    setUsageDetailOpen() {},
    // 退出设置时的空态收窗走另一条路径（依赖浮层的显示内容状态），
    // 这里只验证「退出设置会问一声要不要收」，具体的收与不收由它自己判断。
    closeUsageIfEmpty() { emptyChecks++; },
  };
  vm.createContext(sandbox);
  vm.runInContext(injectSource.slice(start, end), sandbox, { filename: 'usage-config.extracted.js' });
  sliderConfig.contains = (target) => target === styleTarget;
  state.sliderConfig = sliderConfig;
  sandbox.wireUsageConfigMode(popover, configButton, configBar, sliderConfig, controls);
  const click = () => ({ preventDefault() {}, stopPropagation() {} });
  configButton.listeners.click(click());
  assert.equal(state.configuring, true, '齿轮进入设置');
  assert.equal(configBar.hidden, false);
  // 设置按钮本身就是「主题样式」入口：点一下就该看到面板，不用再点滑条。
  assert.equal(sliderConfig.hidden, false, '点设置直接显示主题样式');
  assert.equal(sliderConfig.attributes['data-kind'], 'context', '默认对当前可见的上下文滑条生效');
  configButton.listeners.click(click());
  assert.equal(state.configuring, false, '再次点齿轮退出设置');
  assert.equal(sliderConfig.hidden, true, '退出设置把样式面板一并收起');
  assert.equal(configButton.attributes['aria-label'], '设置');
  configButton.listeners.click(click());
  const escape = { key: 'Escape', preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
  docListeners.find((item) => item.type === 'keydown' && item.capture).fn(escape);
  assert.equal(state.configuring, false, 'Esc 退出设置');
  assert.equal(escape.prevented, true);
  assert.equal(escape.stopped, true, '设置模式下 Esc 不继续冒泡关窗');
  configButton.listeners.click(click());
  docListeners.find((item) => item.type === 'pointerdown' && item.capture).fn({ target: {} });
  assert.equal(state.configuring, false, '点外部退出设置');
  assert.equal(state.pinned, true, '退出设置不改变固定状态');
  assert.equal(popover.hidden, true, '退出设置不关闭小窗');
  assert.ok(emptyChecks >= 1, '退出设置会走一次空态检查');

  configButton.listeners.click(click());
  sliderConfig.hidden = false;
  docListeners.find((item) => item.type === 'pointerdown' && item.capture).fn({ target: styleTarget });
  assert.equal(state.configuring, true, '点击 body 级样式面板不能退出设置');
  assert.equal(sliderConfig.hidden, false, '点击样式面板不能把它自己收起');
  const styleButton = {
    attributes: { 'data-usage-slider-style-opt': 'claude' },
    closest(selector) { return selector === '[data-usage-slider-style-opt]' ? this : null; },
    getAttribute(name) { return this.attributes[name]; },
  };
  sliderConfig.listeners.click({ target: styleButton });
  assert.equal(savedStyle, 'claude', '样式选择正常落盘');
  assert.equal(state.configuring, true, '选完样式仍停留在设置模式');
  // 切换样式只换样式：面板必须继续挂着，用户还能接着比下一套。
  assert.equal(sliderConfig.hidden, false, '切换样式不收起面板');
  assert.equal(placement.contextSlider, 'pop', '选样式同时把该滑条放回小窗');

  // 隐藏态下直接选样式：同样必须恢复显示。
  placement.contextSlider = 'off';
  sliderConfig.listeners.click({ target: styleButton });
  assert.equal(placement.contextSlider, 'pop', '选样式即取消隐藏');
});

test('机器人入口只依赖输入工具条，空会话与固定状态都保持可见', () => {
  const start = injectSource.indexOf('function buildUsageLauncher(');
  const end = injectSource.indexOf('// 浮层宽度可拖左边缘调整');
  assert.ok(start > 0 && end > start);
  const toolbar = {
    children: [],
    contains(child) { return this.children.includes(child); },
    querySelector() { return null; },
    insertBefore(child) { child.parentNode = this; this.children.unshift(child); this.firstChild = child; },
    firstChild: null,
  };
  const state = { openMode: 'hover', pinned: true, restoringUsageFocus: false };
  const sandbox = {
    console,
    conversationUsage: state,
    document: { querySelectorAll() { return []; }, querySelector() { return null; } },
    USAGE_ROBOT_SVG: '<svg></svg>',
    usageIcon() { return ''; },
    updateUsageLiveText() {},
    el(className) {
      return {
        className, hidden: false, parentNode: null, attributes: {}, children: [],
        classList: { toggle() {} },
        setAttribute(key, value) { this.attributes[key] = value; },
        getAttribute(key) { return this.attributes[key]; },
        appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
        insertBefore(child) { this.children.unshift(child); child.parentNode = this; this.firstChild = child; return child; },
        querySelector() { return null; },
        firstChild: null,
        addEventListener() {},
      };
    },
    listen() {},
    setUsageDetailOpen() {},
    pinUsageDetail() {},
    closeUsageDetail() {},
    scheduleHideUsageDetail() {},
    applyUsagePinState() {},
    usageToolbarHost() { return toolbar; },
    usageContextSlot() { return null; },
    // 入口挂载时会顺手同步主题色；这个测试只校验挂载与显隐，给一个空实现即可。
    applyUsageSliderStyle() {},
  };
  vm.createContext(sandbox);
  vm.runInContext(injectSource.slice(start, end), sandbox, { filename: 'usage-launcher.extracted.js' });
  assert.equal(sandbox.ensureUsageLauncher(), true, '没有选中会话也能挂载入口');
  assert.equal(state.launcher.hidden, false, '入口不依赖会话数据');
  assert.equal(state.launcherUnit.parentNode, toolbar, '图标+计时整体留在输入工具条内');
  assert.equal(state.launcher.parentNode, state.launcherUnit, '图标与计时同属一个容器');
  state.pinned = false;
  sandbox.applyUsagePinState(true);
  assert.equal(state.launcher.hidden, false, '固定时入口仍可见');
  const ready = injectSource.match(/var ready = conversationUsageEnabled && ensureUsageLauncher\(\);/);
  assert.ok(ready, '显隐只认功能开关与输入工具条，不拿输入区或会话作前提');
  assert.match(injectSource, /if \(!conversationUsageEnabled \|\| !ensureUsageLauncher\(\)\)/, '同步入口不依赖选中会话');
  assert.match(injectSource, /\.wbs-usage-launcher\{[^']*visibility:visible;opacity:1/, '固定与悬浮状态都不能隐藏图标');
});

test('入口支持键盘、退出动画与焦点返回', () => {
  assert.match(injectSource, /launcher\.setAttribute\('aria-expanded', 'false'\)/, '入口声明展开状态');
  assert.match(injectSource, /launcher\.setAttribute\('aria-controls', 'wbs-session-usage-popover'\)/, '入口声明控制的浮层');
  assert.match(injectSource, /unit\.setAttribute\('role', 'button'\)/, '整块容器本身就是按钮');
  assert.match(injectSource, /unit\.setAttribute\('tabindex', '0'\)/, '整块可以键盘聚焦');
  assert.match(injectSource, /listen\(unit, 'click', function \(event\) \{/, '点击可切换固定');
  assert.match(injectSource, /listen\(unit, 'keydown', function \(event\) \{/, '整块支持 Enter / 空格 / Esc');
  assert.match(injectSource, /listen\(launcher, 'focus', function \(\) \{/, '键盘聚焦也能展开');
  assert.match(injectSource, /detail\.classList\.add\('is-closing'\)/, '关闭时播放退出动画');
  assert.match(injectSource, /prefers-reduced-motion: reduce/, '减少动态效果时直接关闭');
  assert.match(injectSource, /detail\.setAttribute\('aria-hidden', 'true'\)/, '关闭时从无障碍树隐藏');
  assert.match(injectSource, /conversationUsage\.restoringUsageFocus = true/, '焦点返回使用一次性标记');
  assert.match(injectSource, /if \(conversationUsage\.restoringUsageFocus\) return/, '焦点返回不能重新打开浮层');
  assert.match(injectSource, /conversationUsage\.launcherUnit\.setAttribute\('aria-expanded', 'true'\)/, '整块的展开状态随浮层同步');
});

test('上下文进度具备可访问语义和未知状态', () => {
  assert.match(injectSource, /launcher\.setAttribute\('aria-label', 'daddy小窗'\)/, '入口有可读名称');
  assert.match(injectSource, /metrics\.contextPct === null\s*\n?\s*\?\s*formatUsageTokens\(metrics\.usedTokens\)/, '没有分母时大数字改显示已用 token');
  assert.match(injectSource, /bar\.setAttribute\('role', 'progressbar'\)/, '主进度条具备角色');
  assert.match(injectSource, /bar\.removeAttribute\('aria-valuenow'\)/, '未知进度不暴露虚假数值');
  assert.match(injectSource, /is-unknown' : ''/, '上下文未知状态有独立视觉类');
  assert.match(injectSource, /repeating-linear-gradient/, '未知状态使用静态斜纹而不是假进度');
});

test('浮层宽度收敛到紧凑范围', () => {
  assert.match(injectSource, /if \(!saved\) return Math\.min\(USAGE_POPOVER_DEFAULT_WIDTH, max\)/, '默认浮层宽度收紧为 300px');
  assert.match(injectSource, /Math\.max\(USAGE_POPOVER_MIN_WIDTH, Math\.min\(USAGE_POPOVER_MAX_WIDTH, window\.innerWidth - 24\)\)/, '宽度上限同时受视口约束');
  assert.match(injectSource, /USAGE_POPOVER_MIN_WIDTH = 140/, '最小宽度 140px：小窗必须能缩到很小');
  assert.match(injectSource, /USAGE_POPOVER_DEFAULT_WIDTH = 300/, '默认宽度 300px');
  assert.match(injectSource, /if \(conversationUsage\.liveWidth\) return conversationUsage\.liveWidth;/, '调宽时用实时宽度避免回跳');
});

test('README 写明不建议与 wb-capsule 同装', () => {
  assert.match(readme, /wb-capsule/, 'README 必须提到 wb-capsule');
  assert.match(readme, /不建议[^。\n]*wb-capsule[^。\n]*同装|不建议与 wb-capsule/, 'README 必须明确不建议同装');
  assert.match(readme, /agy-capsule/, 'README 必须注明 agy-capsule 面向 Antigravity');
  assert.doesNotMatch(readme, /输入框胶囊/, 'README 不能继续描述已移除的胶囊');
});

test('缓存字段在 extra 与 usageMetadata 里同样能读到', () => {
  const api = usageApi();
  assert.equal(api.conversationUsageCacheRead({}, { extra: { usage: { cache_read_input_tokens: 512 } } }), 512, 'extra.usage');
  assert.equal(api.conversationUsageCacheRead({}, { usageMetadata: { cached_tokens: 256 } }), 256, 'usageMetadata');
  assert.equal(api.conversationUsageCacheRead({}, { rawUsage: { promptCacheHitTokens: 128 } }), 128, 'rawUsage');
  assert.equal(api.conversationUsageCacheWrite({}, { extra: { usage: { cache_creation_input_tokens: 64 } } }), 64, '写入字段同样探测');
  assert.equal(api.conversationUsageReportsCache({}, { extra: { usage: { promptCacheHitTokens: 0 } } }), true, '显式 0 也算有缓存口径');
});

test('旧版隐藏状态、积分签名与历史测速边界', () => {
  // 旧布尔显式存过 '0' 必须继续隐藏，不能被 fallback 重新打开。
  assert.match(injectSource, /if \(legacy === '0'\) return 'off'/, '旧版显式隐藏要迁移为 off');
  assert.match(injectSource, /if \(legacy !== null && legacy !== undefined\) return 'pop'/, '只有存过 true 才迁移为 pop');
  // 积分/思考/完成时间晚一拍写入同一条消息时也要触发重渲。
  assert.match(injectSource, /\(usage\.credit != null \? usage\.credit : ''\)/, '积分要进渲染签名');
  assert.match(injectSource, /conversationUsageThinkingTokens\(usage\)/, '思考量要进渲染签名');
  assert.match(injectSource, /conversationUsageTimeStart\(last\)/, '开始时间要进渲染签名');
  // 重开历史会话用上一条回答的完成时间补本轮起点。
  assert.match(injectSource, /if \(!fieldStart && fieldDone && previousDone && fieldDone > previousDone\)/, '历史会话按相邻消息补测速起点');
  // 工具条重建不能改钉住状态；关闭时才落盘。
  assert.doesNotMatch(injectSource, /conversationUsage\.pinned = false;\s*\n\s*stopUsageTicker/, '工具条消失不能取消钉住');
  assert.match(injectSource, /localStorage\.setItem\('wbs-usage-pinned', '0'\)/, '关闭浮层要同步落盘');
  // 热力图重建只能绑一次监听，tooltip 每次重新查询。
  assert.match(injectSource, /container\.__wbsHeatmapBound = true/, '热力图监听要防重复绑定');
  assert.match(injectSource, /function tooltipNode\(\) \{ return container\.querySelector\('\.wbs-heatmap-tooltip'\); \}/, 'tooltip 不能闭包旧节点');
  // 设置面板的指标显隐列表必须真实渲染，而不是只查选择器。
  assert.match(injectSource, /<div class="wbs-usage-transfer" data-usage-transfer-root="1"><\/div>/, '主题 Tab 必须渲染显示/隐藏双框容器');
  // 空闲时不再每秒全量重绘。
  assert.match(injectSource, /maybeRenderUsage\(conversationUsage\.messages\);/, '每秒按签名比对一次，空闲时不重建');
  assert.match(injectSource, /var liveTick = liveActive/, '流式期间把秒数打进签名，耗时与速度每秒真的在走');
  // 清理已删除在账号未知时必须显式确认全部账号。
  assert.match(injectSource, /allAccounts: allAccounts/, '清理请求要带显式全部账号标记');
  assert.match(injectSource, /本次会清理本机全部账号的已删除会话/, '账号未知时确认文案必须写明范围');
  // 极端视口不能让浮层越底；官方读数 0 不能覆盖已知回退值；顺序读取要清洗脏数据。
  assert.match(injectSource, /Math\.max\(0, Math\.floor\(window\.innerHeight - dragged\.top - 8\)\)/, '拖动时按剩余高度收缩');
  assert.match(injectSource, /Math\.max\(0, Math\.floor\(window\.innerHeight - startTop - 8\)\)/, '调宽时按剩余高度收缩');
  assert.match(injectSource, /if \(officialUsed > 0 \|\| !used\) used = officialUsed/, '官方 used 为 0 时保留回退值');
  assert.match(injectSource, /if \(typeof item !== 'string' \|\| !allowed\[item\] \|\| seen\[item\]\) continue/, '顺序读取要白名单加去重');
});

test('工具与子智能体调用可聚合', () => {
  const api = usageApi();
  const state = api.collectConversationUsage([
    { id: 'u1', messageType: 'user', createTime: 1 },
    { id: 'a1', messageType: 'assistant', complete: true, usage: { inputTokens: 10, outputTokens: 5 }, content: [
      { type: 'tool-call', tool: { name: 'mcp__github__search' } },
      { type: 'tool-call', tool: { name: 'mcp__github__search' } },
      { type: 'tool-call', tool: { name: 'Task' } },
      { type: 'tool-call', tool: { name: 'Read' } },
    ] },
  ]);
  assert.equal(state.toolSummary.calls, 4);
  assert.equal(state.toolSummary.subagents, 1, 'Task 计为一个子智能体');
  assert.equal(state.toolSummary.mcp[0].name, 'github');
  assert.equal(state.toolSummary.mcp[0].count, 2);
  assert.equal(state.toolSummary.mcpTools[0].name, 'search');
  assert.equal(state.toolSummary.mcpTools[0].count, 2);
});

test('上下文分母与宿主「上下文用量」同源（maxAllowedSize 优先）', () => {
  assert.match(injectSource, /limit: usageLengthValue\(cu\.maxAllowedSize\) \|\| selectedLength \|\| usageLengthValue\(cu\.contextWindow\)/,
    '官方面板的分母是 maxAllowedSize，小窗必须一致，不能因为滑条拨到 600K 就显示另一套百分比');
  assert.doesNotMatch(injectSource, /limit: selectedLength \|\| usageLengthValue\(cu\.maxAllowedSize\)/,
    '旧的「已选窗口优先」会让小窗和官方面板各算一套');
});

test('钉住与位置持久化，默认不钉住', () => {
  assert.match(injectSource, /pinned: \(function \(\) \{[\s\S]{0,120}wbs-usage-pinned/, '启动时读取钉住状态');
  assert.match(injectSource, /localStorage\.setItem\('wbs-usage-pinned', '1'\)/, '钉住落盘');
  assert.match(injectSource, /localStorage\.setItem\('wbs-usage-pinned', '0'\)/, '取消钉住落盘');
  assert.match(injectSource, /if \(!conversationUsage\.pinned\) \{\n\s*pinUsageDetail\(\);/, '图标在未钉住时点击即钉住');
  assert.match(injectSource, /localStorage\.getItem\(USAGE_POP_POS_KEY\)/, '位置读取');
  assert.match(injectSource, /if \(conversationUsage\.liveWidth\) return conversationUsage\.liveWidth;/, '调宽时用实时宽度');
  // 图钉不能靠旋转表示钉住：绕 14px 盒中心旋转会让重心偏低的图钉偏出按钮中心。
  assert.match(injectSource, /\.wbs-session-usage-pin\[aria-pressed="true"\] svg\{transform:none\}/, '钉住不旋转图钉，避免视觉偏移');
  assert.match(injectSource, /\.wbs-session-usage-pin\[aria-pressed="true"\]\{color:var\(--wbs-usage-accent/, '钉住只换颜色与底色');
  assert.match(injectSource, /launcher\.title = 'daddy小窗'/, '图标提示不再带会话用量');
  assert.match(injectSource, /--wbs-usage-accent': accent,[\s\S]{0,200}--wbs-usage-theme-rail': theme\.rail/, '样式要驱动整窗强调色');
  assert.match(injectSource, /\.wbs-session-usage-config\[aria-pressed="true"\]\{background:var\(--wbs-usage-accent-soft/, '齿轮激活跟随主色');
  assert.doesNotMatch(injectSource, /wbs-usage-config-help/, '设置条不再带「Esc / 点击外部退出」这类解释性小字');
  assert.doesNotMatch(injectSource, /wbs-usage-config-grip/, '设置条左边的圆点矩阵也去掉');
  assert.match(injectSource, /\.is-off-slider\{opacity:\.55;filter:grayscale\(\.35\)\}/, '隐藏态保留特效只降低存在感');
  assert.doesNotMatch(injectSource, /\.is-off-slider \.wbs-session-usage-slider-stars/, '隐藏态不再抹掉星尘');
  assert.match(injectSource, /'--wbs-usage-accent', '--wbs-usage-accent-soft'/, '面板同步强调色变量');
});

test('设置模式拖动用幽灵节点，滑条样式带完整预览', () => {
  assert.match(injectSource, /function usageDragGhost\(node, event\)/, '幽灵节点跟手');
  assert.match(injectSource, /className = 'wbs-usage-drag-ghost wbs-usage-module-ghost'/, '整组模块拖动');
  assert.match(injectSource, /\.wbs-usage-drag-ghost\{position:fixed/, '幽灵层固定定位');
  assert.match(injectSource, /\.wbs-usage-tile\.is-drop-target\{outline:2px dashed/, '目标位置明确高亮');
  assert.doesNotMatch(injectSource, /stats\.insertBefore\(tile, before \? nodes\[i\] : nodes\[i\]\.nextSibling\)/, '拖动中不再实时重排');
  assert.match(injectSource, /data-usage-slider-config-close/, '样式面板可关闭');
  assert.match(injectSource, /wbs-usage-slider-item-capsule/, '列表项即完整胶囊预览');
  assert.match(injectSource, /wbs-usage-slider-config-item\.is-gemini \.wbs-usage-slider-item-sheen\{animation/, 'Gemini 丝滑光带动效');
  assert.match(injectSource, /ctx\.classList\.toggle\('is-off-slider', ctxOff\)/, '隐藏的滑条在设置模式保留置灰');
  assert.match(injectSource, /ctx\.hidden = ctxOff && !configuring;/, '退出设置后隐藏继续生效，空档位表也照常显示');
  assert.match(injectSource, /\.is-configuring \.wbs-session-usage-slider-input\{pointer-events:none\}/, '设置模式禁止调整档位');
  assert.match(injectSource, /input\.disabled = locked \|\| !!conversationUsage\.configuring/, '设置模式禁用滑条键盘输入');
  assert.match(injectSource, /function usageDistributePercents\(values, percentage\)/, '分类占比按总占比等比拆分');
  assert.match(injectSource, /wbs-session-usage-legend-toggle/, '上下文明细整块可折叠');
  assert.match(injectSource, /legendCollapsed/, '折叠状态保存在内存里');
  assert.match(injectSource, /legendCollapsed: \(function \(\) \{[\s\S]{0,160}wbs-usage-legend-collapsed/, '启动时读取上次的折叠状态');
  assert.match(injectSource, /localStorage\.setItem\('wbs-usage-legend-collapsed'/, '折叠状态落盘，切会话与刷新后保持');
  assert.doesNotMatch(injectSource, /usageLegendDetailHtml|data-usage-legend-key|wbs-session-usage-legend-detail/, '不再展开单项明细');
  assert.doesNotMatch(injectSource, /data-usage-settings-jump/, '明细不再提供设置跳转');
});

test('显示内容改成「显示 | 隐藏」两个框，点一项就挪到对面', () => {
  const table = injectSource.slice(
    injectSource.indexOf('var WBS_USAGE_MODULES = ['),
    injectSource.indexOf('function usageModuleOn(key)'),
  );
  assert.match(table, /\{ key: 'context', label: '上下文占用'/, '上下文占用');
  // 缓存命中已彻底移除：宿主没有可信的命中率，设置里不能再出现一个永远空着的项。
  assert.doesNotMatch(table, /key: 'cache'|缓存命中/, '缓存命中不再进显示内容');
  const counted = table.match(/\{ key: '/g) || [];
  assert.equal(counted.length, 4, '模块表只剩上下文占用 / 模型选择 / 上下文窗口 / 思考强度');
  assert.match(table, /\{ key: 'models', label: '模型选择'/, '模型选择');
  assert.match(table, /\{ key: 'contextSlider', label: '上下文窗口'/, '上下文滑条改叫上下文窗口');
  assert.match(table, /\{ key: 'thinkingSlider', label: '思考强度'/, '思考强度滑条改叫思考强度');
  assert.doesNotMatch(table, /进行中提示/, '进行中已并进机器人图标，不再单列');
  assert.doesNotMatch(table, /本轮指标|会话指标|模型列表/, '消息卡三块不再单列，跟着会话指标开关走');
  assert.match(injectSource, /function renderUsageTransfer\(\)[\s\S]{0,520}usageTransferColumn\('on', onItems\)[\s\S]{0,140}usageTransferColumn\('off', offItems\)/,
    '左框是显示中的，右框是隐藏的');
  assert.match(injectSource, /kind === 'on' \? '显示' : '隐藏'/, '两个框头分别写显示与隐藏');
  assert.match(injectSource, /var key = item\.getAttribute\('data-usage-key'\);\s*setUsageModuleOn\(key, !usageModuleOn\(key\)\);/,
    '点左边收进右边、点右边装回左边');
  assert.doesNotMatch(injectSource, /data-usage-seg-value|usagePlacementRow|renderUsagePlacementZones/, '每行不再各挂一枚显示/隐藏');
});

test('打开方式复用悬浮机器人外观那套 chip 分段', () => {
  assert.match(injectSource, /wbs-theme-seg wbs-usage-mode-seg/, '与机器人外观同一个控件');
  assert.match(injectSource, /data-usage-open-mode="hover" title=[^>]*><input type="radio" name="wbs-usage-open-mode" value="hover"><span>悬浮<\/span>/,
    '悬浮是一项 radio，选中态由 active 类表达');
  assert.match(injectSource, /node\.classList\.toggle\('active', active\);/, '选中项浮起用的是外观控件那套 active 样式');
  assert.match(injectSource, /\.wbs-usage-mode-seg\{flex:0 0 auto;margin:0;padding:2px;gap:2px\}/, '贴到行尾，不额外占高度');
});

test('会话指标是一个拨动开关，消息卡整卡跟随它', () => {
  assert.match(injectSource, /<label class="wbs-ask-label" for="wbs-message-usage-enabled">会话指标<\/label>[\s\S]{0,200}<label class="wbs-switch"/,
    '用开关而不是分段按钮');
  assert.match(injectSource, /if \(!input \|\| input\.id !== 'wbs-message-usage-enabled'\) return;/, 'change 只认这一个开关');
  assert.match(injectSource, /setMessageUsageEnabled\(!!input\.checked\);/, '勾选直接落盘并重渲卡片');
  assert.match(injectSource, /if \(cardSwitch\) cardSwitch\.checked = !!messageUsageEnabled;/, '重开面板回填当前状态');
});

test('滑条填充：最低档为 0，满档铺满，中档停到手柄圆心', () => {
  // 真实故障一是 0 档留 12px 深色渐变；二是满档填充停在手柄左缘，
  // 圆角头与圆形手柄在上下各留一道月牙缝，看起来「没填满」。
  assert.match(injectSource, /function usageSliderFillWidth\(ratio\)[\s\S]{0,420}return '0px';[\s\S]{0,200}return '100%';[\s\S]{0,160}return usageSliderOffset\(value\);/,
    '0 档 0、满档 100%、其余与手柄圆心共用位移');
  assert.match(injectSource, /var fillWidth = usageSliderFillWidth\(ratio\);/,
    '填充层使用新公式');
  assert.match(injectSource, /fill\.style\.width = fillWidth;[\s\S]{0,700}knob\.style\.left = offset;/,
    '手柄仍用带半格偏移的旧公式，两者分工明确');
  assert.match(injectSource, /host\.classList\.toggle\('is-empty', ratio <= 0\)/,
    '最低档打上 is-empty');
  assert.match(injectSource, /\.wbs-session-usage-slider-fill\{position:absolute;left:0;top:0;bottom:0;width:0;/,
    '填充层默认宽度是 0');
  assert.match(injectSource, /\.wbs-session-usage-slider\.is-empty \.wbs-session-usage-slider-fill[\s\S]{0,120}background:none;box-shadow:none/,
    '空档把零宽元素的残留底色与辉光一起关掉');
  assert.doesNotMatch(injectSource, /width:calc\(12px \+ \(100% - 24px\) \* 0\)/, '旧兜底宽度已删除');
});

test('单档位锁定滑条置灰但保留满档动效，无数据占位保持静止', () => {
  // 只有一个档位时不可调，但仍应按满档播放星尘/粒子/辉光；
  // 只有连档位都没有的「—」占位才把能量归零。
  const start = injectSource.indexOf('var USAGE_SLIDER_KNOB = 24;');
  const end = injectSource.indexOf('function usageSliderKeySteps(');
  assert.ok(start > 0 && end > start, '滑条几何与渲染函数必须连续便于单测');
  const sandbox = {
    Math, Number, isFinite,
    wbsLiteModeActive() { return false; },
    ensureUsageSliderDecor() {},
    usageNumber(value) { const n = Number(value); return isFinite(n) ? n : 0; },
    el(tag, cls) { return { tag, className: cls, style: {}, children: [], appendChild(c) { this.children.push(c); } }; },
  };
  vm.createContext(sandbox);
  vm.runInContext(injectSource.slice(start, end) + [
    'this.__rail = syncUsageSliderRail;',
  ].join('\n'), sandbox, { filename: 'usage-slider-rail.extracted.js' });

  function makeHost(hasOptions) {
    const attrs = { 'data-has-options': hasOptions };
    const starDots = [];
    for (let i = 0; i < 22; i++) starDots.push({ style: {} });
    const stars = {
      style: {}, children: starDots,
      setAttribute(k, v) { attrs['stars-' + k] = v; },
      getAttribute(k) { return attrs['stars-' + k]; },
    };
    const ticks = {
      hidden: true, textContent: '', children: [],
      setAttribute(k, v) { attrs['ticks-' + k] = v; },
      getAttribute(k) { return attrs['ticks-' + k] === undefined ? null : attrs['ticks-' + k]; },
      removeAttribute(k) { delete attrs['ticks-' + k]; },
      appendChild(c) { this.children.push(c); },
    };
    const fill = { style: {} }, energy = { style: {} }, sparks = { style: {} }, knob = { style: {} };
    const nodes = {
      '.wbs-session-usage-slider-fill': fill,
      '.wbs-session-usage-slider-energy': energy,
      '.wbs-session-usage-slider-stars': stars,
      '.wbs-session-usage-slider-sparks': sparks,
      '.wbs-session-usage-slider-knob': knob,
      '.wbs-session-usage-slider-ticks': ticks,
    };
    const classes = {};
    return {
      attrs, classes, fill, energy, stars, sparks, knob, ticks,
      style: { setProperty(k, v) { attrs[k] = v; } },
      classList: { toggle(name, on) { classes[name] = !!on; } },
      getAttribute(k) { return attrs[k] === undefined ? null : attrs[k]; },
      setAttribute(k, v) { attrs[k] = v; },
      querySelector(sel) { return nodes[sel] || null; },
    };
  }

  // 单档位：置灰但满档动效。
  const locked = makeHost('1');
  sandbox.__rail(locked, {}, 1, 0, true, false);
  assert.equal(locked.classes['is-disabled'], true, '单档位仍然置灰表达不可调');
  assert.equal(locked.classes['is-max'], true, '单档位按满档拿粒子与辉光');
  assert.equal(locked.classes['is-charged'], true, '单档位保留能量辉光');
  assert.equal(locked.classes['is-empty'], false, '单档位不是空轨');
  assert.equal(locked.attrs['--wbs-slider-energy'], '1', '星尘能量拉满');
  assert.equal(locked.stars.getAttribute('data-count'), '22', '星尘全部点亮');
  assert.equal(locked.stars.style.opacity, '1', '星尘层完全可见');
  assert.ok(locked.stars.children.every((dot) => dot.style.display === ''), '每颗星都在播放');
  assert.equal(locked.ticks.hidden, true, '单档位不画多余刻度');

  // 「—」占位：没有档位就没有动效。
  const placeholder = makeHost('0');
  sandbox.__rail(placeholder, {}, 1, 0, true, false);
  assert.equal(placeholder.classes['is-max'], false, '占位不拿满档动效');
  assert.equal(placeholder.classes['is-charged'], false, '占位不发光');
  assert.equal(placeholder.attrs['--wbs-slider-energy'], '0', '占位星尘归零');
  assert.equal(placeholder.stars.style.opacity, '0', '占位星尘不可见');

  // 多档非满档仍按原口径：不到顶不抢满档动效。
  const mid = makeHost('1');
  sandbox.__rail(mid, {}, 4, 2, false, true);
  assert.equal(mid.classes['is-disabled'], false, '多档可调不置灰');
  assert.equal(mid.classes['is-max'], false, '非满档不显示粒子');
  assert.equal(mid.classes['is-charged'], true, '非满档仍有能量辉光');
});
