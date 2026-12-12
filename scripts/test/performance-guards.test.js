'use strict';

// 性能守卫：WorkDaddy 常驻在 WorkBuddy/CodeBuddy 的渲染进程与后台进程里，
// 任何「每 30 秒全量重排」「页面隐藏仍轮询」「重复扫描 SQLite」都会直接
// 体现为宿主卡顿。这些断言锁住已经做过的节流点，避免被后续改动悄悄还原。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
function read(file) {
  return fs.readFileSync(path.join(root, file), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

const daemon = read('daemon.js');
const inject = read('inject.js');

function between(source, startNeedle, endNeedle) {
  const start = source.indexOf(startNeedle);
  assert.notEqual(start, -1, `找不到 ${startNeedle}`);
  const end = source.indexOf(endNeedle, start);
  assert.notEqual(end, -1, `找不到 ${endNeedle}`);
  return source.slice(start, end);
}

test('侧边栏映射接口必须短时缓存并在会话写入后失效', () => {
  assert.match(daemon, /const SIDEBAR_MAPS_CACHE_MS = 15 \* 1000/, '缓存窗口必须显式声明');
  assert.match(daemon, /function invalidateSidebarMapsCache\(\)/, '必须提供失效入口');
  const runBody = between(daemon, 'function sqliteRun(', 'function sqliteTransaction(');
  assert.match(runBody, /invalidateSidebarMapsCache\(\)/, '会话写入必须立刻失效映射缓存');
  const transactionBody = between(daemon, 'function sqliteTransaction(', 'function sqlParamAt(');
  assert.match(transactionBody, /invalidateSidebarMapsCache\(\)/, '事务写入同样要失效缓存');
  const route = between(daemon, "p === '/api/sidebar-groups/maps'", "p === '/api/sessions/workspaces'");
  assert.match(route, /Date\.now\(\) - cached\.at < SIDEBAR_MAPS_CACHE_MS/, '命中缓存时不再查询 SQLite');
  assert.match(route, /const uid = String\(\(currentAccount\(\) \|\| \{\}\)\.uid \|\| ''\)\.trim\(\)/, '账号只解析一次');
});

test('页面轮询在数据未变化时不能重建侧边栏', () => {
  assert.match(inject, /function mapsSignature\(data\)/, '必须有便宜的变化指纹');
  assert.match(inject, /signature === lastMapsSignature && barEl && barEl\.isConnected/, '数据未变且节点仍在时必须早退');
  assert.match(inject, /lastMapsSignature = signature;/, '变化后要记录新指纹');
});

test('页面隐藏时暂停 5 秒级轮询', () => {
  // 可见性判断与真正的读取之间现在还有一层低负载降频，所以不能按「紧邻两行」匹配，
  // 但要保证「先判可见性、再决定跳过、最后才读取」这个顺序没被改掉。
  assert.match(inject, /document\.visibilityState === 'hidden'\) return;[\s\S]{0,240}?refresh\(\);/, '模型状态轮询要尊重可见性');
  assert.match(inject, /document\.visibilityState !== 'visible'\) return;[\s\S]{0,240}?pollSessionDirtySidebar\(\);/, '侧边栏脏标记轮询要尊重可见性');
});

test('毛玻璃内联补丁只在需要时扫描 DOM', () => {
  assert.match(inject, /if \(!glass && !glassComposerPatched\) return;/, '非 nebula 且无历史补丁时必须早退');
  assert.match(inject, /glassComposerPatched = glass && patched > 0;/, '没有命中节点时不能留下 true');
});

test('CodeDaddy 认证备份定时器不能阻止进程退出', () => {
  assert.match(daemon, /nativeAuthBackupTimer\.unref && nativeAuthBackupTimer\.unref\(\)/, '15 秒轮询必须 unref');
});

test('分组隐藏写入必须幂等，避免每次 DOM 变化重写整列属性', () => {
  const block = between(inject, 'function setHidden(', 'function clearHidden(');
  assert.match(block, /getAttribute\('data-wbs-sg-hidden'\) !== '1'/, '已标记过的行不再重复写属性');
  assert.match(block, /el\.style\.display !== 'none'/, '行内样式同样只在变化时写');
});

test('daddy 小窗与消息指标卡的空闲轮询按需降频', () => {
  const pollGap = between(inject, 'function usagePollGap()', 'function syncConversationUsage(');
  assert.match(pollGap, /return wbsLiteModeActive\(\) \? 4000 : 1600/, '空闲实际扫描降到 1.6s，低负载 4s');
  const sync = between(inject, 'function syncConversationUsage(force)', 'function setConversationUsageEnabled(');
  assert.match(sync, /document\.visibilityState === 'hidden'\) \{[\s\S]{0,160}return;/, '页面隐藏时整链路停摆');
  assert.match(sync, /conversationUsage\.mountedOnce/, '后台注入的首拍仍要完成一次挂载');
  assert.match(sync, /conversationUsage\.lastSyncAt = syncNow/, '心跳只负责唤醒，时间戳决定真实节奏');
  assert.match(sync, /ensureUsageNodes\(\);[\s\S]{0,80}usageSurface\(\);/, '原有挂载与探测顺序不能变');
  assert.match(sync, /syncMessageUsageCards\(conversationUsage\.state\);/, '真实扫描才补卡片');
  const cards = between(inject, 'function syncMessageUsageCards(state)', '// 单条滑条骨架');
  assert.match(cards, /document\.visibilityState === 'hidden' && conversationUsage\.cardsMounted[\s\S]{0,120}return;/, '隐藏时不修卡片（首次挂载除外）');
  assert.match(cards, /var modelSig = lastAgent \? usageMessageModelSig\(state\) : '';/, '模型结构每拍只算一次');
  assert.match(cards, /usageMessageCardStructure\(turn, last, modelSig\)/, '历史卡不再重复算模型结构');
  assert.match(cards, /var accent = usageCardAccent\(\);/, '强调色必须走缓存');
  assert.doesNotMatch(cards, /getComputedStyle\(conversationUsage\.popover\)/, '补卡循环里不允许每拍读计算样式');
});

test('小窗滑条与主题变量在无变化时不重复写 DOM', () => {
  const rail = between(inject, 'function syncUsageSliderRail(', 'function usageSliderKeySteps(');
  assert.match(rail, /data-rail-key/, '档位/锁定/比例不变时要早退');
  assert.match(rail, /if \(host\.getAttribute\('data-rail-key'\) === railKey\) return;/, '早退必须发生在所有样式写入之前');
  const stars = between(inject, 'function syncUsageSliderStars(', 'function syncUsageSliderTicks(');
  assert.match(stars, /if \(wbsLiteModeActive\(\)\) return;/, '低负载不逐颗写星空');
  const style = between(inject, 'function applyUsageSliderStyle()', 'function ensureUsageNodes(');
  assert.match(style, /conversationUsage\.styleSig === styleSig/, '主题变量必须有签名');
  assert.match(style, /conversationUsage\.cardAccent = null;/, '主题变化要清卡片强调色缓存');
  const theme = between(inject, 'function usageThemeVars(theme, dark)', 'function applyUsageSliderStyle()');
  assert.match(theme, /typeof dark === 'boolean' \? dark : usageThemeDark\(\)/, '深浅色只判定一次并复用');
});

test('折扣窗口按分钟缓存，探测范围与步长都有明确上限', () => {
  const body = between(inject, 'function usageDiscountState(', 'function usageModelRowInfo(');
  assert.match(body, /Math\.floor\(at \/ 60000\)/, '缓存键按分钟，跨分钟自动失效');
  assert.match(body, /var cached = cache\[cacheKey\];\s*\n\s*if \(cached\) return cached;/, '命中缓存直接返回');
  assert.match(body, /if \(keys\.length > 120\)/, '缓存必须有上限');
  assert.match(body, /var until = usageDiscountFlip\(rule, date\);/, '翻转点交给探测函数，状态函数不再自己编 24 小时');
});

test('折扣探测先 5 分钟粗探再逐分钟收敛，最多看 8 天', () => {
  const probe = between(inject, 'function usageDiscountFlip(', 'function usageDiscountState(');
  assert.match(inject, /var WBS_DISCOUNT_PROBE_STEP_MIN = 5;/, '粗探步长 5 分钟');
  assert.match(inject, /WBS_DISCOUNT_PROBE_LIMIT_MIN = 8 \* 24 \* 60/, '横跨两个周末的 8 天上限');
  assert.match(probe, /for \(var fine = step - stepMin \+ 1; fine <= step; fine\+\+\)/, '命中区间后逐分钟回退到确切那一分钟');
  assert.match(probe, /return 0;/, '探不到边界就返回 0，绝不编一个假时刻');
});

test('流式计时扫描在空闲时降为 15 秒一次', () => {
  const body = between(inject, 'function maybeRenderUsage(messages)', 'function bindUsageController(');
  assert.match(body, /now - conversationUsage\.timingAt >= 15000/, '空闲不做 O(消息数) 全量扫描');
  assert.match(body, /if \(!changed && !timingDue\) return;/, '无变化且未到校正窗口直接早退');
});

test('模块销毁时清理卡片定时器、拖拽监听与 body 级浮层', () => {
  const block = between(inject, 'registerDisposer(function () {\n      if (conversationUsage.unsubscribe)', 'var toastRuntime');
  assert.match(block, /clearTimeout\(conversationUsage\.cardSyncTimer\)/, '补卡定时器必须清');
  assert.match(block, /conversationUsage\.dragCleanup/, '拖拽监听必须解绑');
  assert.match(block, /conversationUsage\.resizeCleanup/, '调宽监听必须解绑');
  assert.match(block, /conversationUsage\.modelMenu\.remove\(\)/, '模型菜单必须摘除');
  assert.match(block, /conversationUsage\.sliderConfig\.remove\(\)/, '滑条样式面板必须摘除');
  assert.doesNotMatch(block, /removeUsageMessageCards\(\);/, '重注入时消息卡要留给下一代接管，不能先清空');
});
