'use strict';

// 「daddy 小窗取代原版读数」契约：
//   1. 进新会话 / 切会话后小窗必须自己读取并显示，不能等用户点一下模型；
//   2. 官方读数（上下文、模型、档位）变了要立刻重画，不能沿用上一拍的缓存；
//   3. 打开小窗就要现读一次，不能先画上一拍（甚至上一个会话）的数值。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..', '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8')
  .replace(/^\uFEFF/, '')
  .replace(/\r\n/g, '\n');

const injectSource = read('scripts/inject.js');

function slice(startMarker, endMarker) {
  const start = injectSource.indexOf(startMarker);
  const end = injectSource.indexOf(endMarker, start);
  assert.ok(start > 0 && end > start, `${startMarker} 与 ${endMarker} 之间的实现必须保持独立边界`);
  return injectSource.slice(start, end);
}

test('官方读数可以按「同一拍快照」构建指标，避免每次重绘都沿 fiber 重找', () => {
  assert.match(injectSource, /function buildUsageMetrics\(state, officialSnapshot\) \{/,
    '指标构建接受官方读数快照');
  assert.match(injectSource, /var official = arguments\.length > 1 \? officialSnapshot : usageOfficialContext\(\);/,
    '传了快照就用快照，不传才现读');
  assert.match(injectSource, /var metrics = buildUsageMetrics\(state, usageOfficialContextCached\(\)\);/,
    '整窗重绘用 2 秒缓存的那一份，和签名比对同一口径');
});

test('小窗分区渲染按官方快照变化自动重建指标', () => {
  const body = slice('function renderUsageOverlaySections(state) {', 'function applyUsageOverlayBudget(state) {');
  assert.match(body, /var officialNow = usageOfficialContextCached\(\);/, '每拍取官方快照');
  assert.match(body, /metrics\.official !== officialNow/, '快照换了就重建');
  assert.match(body, /conversationUsage\.metricsDirty/, '外部要求现读时也能重建');
  assert.match(body, /metrics = buildUsageMetrics\(state, officialNow\);/, '用当前快照重建指标');
  assert.doesNotMatch(body, /var metrics = conversationUsage\.metrics \|\| buildUsageMetrics\(state\);/,
    '不再无条件复用上一拍缓存的指标');
});

test('打开小窗就现读：作废官方缓存、重取消息、整窗重画', () => {
  const open = slice('function setUsageDetailOpen(open, options) {', 'function applyUsagePinState(pinned) {');
  assert.match(open, /conversationUsage\.officialCacheAt = 0;/, '开窗必须作废官方读数缓存');
  assert.match(open, /conversationUsage\.metricsDirty = true;/, '开窗标记指标需要重建');
  assert.match(open, /refreshUsageMessagesFromStore\(\);/, '开窗直接从 store 取一次最新消息');
  assert.match(open, /renderConversationUsage\(conversationUsage\.state\);/, '开窗整窗重画，不只刷分区');
  assert.doesNotMatch(open, /renderUsageOverlaySections\(conversationUsage\.state\);/,
    '只刷分区会沿用旧 metrics，正是「点一下模型才更新」的根因');
});

test('切换会话立刻作废官方缓存，并在官方读数挂稳前多补几拍', () => {
  const sync = slice('function syncConversationUsage(force) {', 'function setConversationUsageEnabled(enabled) {');
  assert.match(sync, /conversationUsage\.officialCacheAt = 0;[\s\S]{0,160}conversationUsage\.metricsDirty = true;/,
    '切会话第一帧不能画上一个会话的窗口与模型');
  for (const delay of [180, 360, 700, 1200, 2000]) {
    assert.match(sync, new RegExp(`setBuildTimeout\\(function \\(\\) \\{ syncConversationUsage\\(true\\); \\}, ${delay}\\);`),
      `切会话后 ${delay}ms 补一拍，新会话输入区挂载慢也不会停在空态`);
  }
});

test('store 取消息有独立入口，开窗与订阅回调共用同一份来源', () => {
  const body = slice('function refreshUsageMessagesFromStore() {', 'function bindUsageController(controller) {');
  assert.match(body, /conversationUsage\.controller/, '读当前会话 controller');
  assert.match(body, /controller\.messageStore\.getState\(\)/, '从 messageStore 取快照');
  assert.match(body, /Array\.isArray\(snapshot\.messages\)/, '没有消息数组就不渲染');
  assert.match(body, /maybeRenderUsage\(snapshot\.messages\);/, '取到就交给统一渲染入口');
});
