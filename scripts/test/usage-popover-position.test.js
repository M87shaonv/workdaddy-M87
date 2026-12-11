'use strict';
// 小窗落点与视口尺寸的关系：拖到某处后再缩小/放大窗口（或换屏导致 DPI 变化），
// 位置必须按比例跟随，不能夹紧后赖着不回，也不能把窗口尺寸记成落点的一部分。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const injectSource = fs.readFileSync(path.join(__dirname, '..', 'inject.js'), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

function pick(startMarker, endMarker) {
  const start = injectSource.indexOf(startMarker);
  const end = injectSource.indexOf(endMarker, start);
  assert.ok(start > 0 && end > start, '片段要能在 inject.js 里找到：' + startMarker);
  return injectSource.slice(start, end);
}

const mathSource = [
  pick('function usageNumber(value) {', 'function formatUsageTokens('),
  pick('function usageScalePopoverPos(', 'function scaledUsagePopoverPos('),
  pick('function clampUsagePopover(', 'function positionUsagePopover('),
].join('\n');

function sandbox(viewWidth, viewHeight) {
  const box = { window: { innerWidth: viewWidth, innerHeight: viewHeight } };
  vm.createContext(box);
  vm.runInContext(mathSource + '\nthis.scale = usageScalePopoverPos; this.clamp = clampUsagePopover;', box);
  return box;
}

test('落点按视口比例换算：窗口缩到 0.586 倍，left/top 同步缩', () => {
  const box = sandbox(1707, 912);
  const scaled = box.scale(1213, 166, 1707, 912, 1000, 640);
  assert.ok(Math.abs(scaled.left - 710.7) < 0.6, 'left 按宽度比例缩到约 711，实际 ' + scaled.left);
  assert.ok(Math.abs(scaled.top - 116.5) < 0.6, 'top 按高度比例缩到约 116，实际 ' + scaled.top);
});

test('换算后再夹紧：缩小后贴右边界但不越界，基准不被改写', () => {
  const box = sandbox(1000, 640);
  const scaled = box.scale(1213, 166, 1707, 912, 1000, 640);
  const placed = box.clamp(scaled.left, scaled.top, 240, 483);
  assert.deepStrictEqual({ left: placed.left, top: placed.top }, { left: 711, top: 116 });
  assert.ok(placed.left + 240 <= 1000 - 8, '右边留 8px 边距');
});

test('拖到右边界再缩小：夹到边界，放大回来仍回到用户松手的位置', () => {
  const base = { left: 1453, top: 166, vw: 1707, vh: 912 };
  const small = sandbox(1000, 640);
  const scaledSmall = small.scale(base.left, base.top, base.vw, base.vh, 1000, 640);
  const clampedSmall = small.clamp(scaledSmall.left, scaledSmall.top, 240, 483);
  assert.strictEqual(clampedSmall.left, 752, '缩小时贴到右边界');
  const big = sandbox(1707, 912);
  const scaledBack = big.scale(base.left, base.top, base.vw, base.vh, 1707, 912);
  const clampedBack = big.clamp(scaledBack.left, scaledBack.top, 240, 483);
  assert.deepStrictEqual({ left: clampedBack.left, top: clampedBack.top }, { left: base.left, top: base.top },
    '基准没被夹紧结果覆盖，放大回来必须回到原位');
});

test('换屏 DPI 变化（CSS 视口 1707→1138）也按比例跟随', () => {
  const box = sandbox(1138, 608);
  const scaled = box.scale(1213, 166, 1707, 912, 1138, 608);
  const placed = box.clamp(scaled.left, scaled.top, 240, 483);
  assert.ok(Math.abs(placed.left - 809) <= 1, '150%→100% 缩放后 left 约 809，实际 ' + placed.left);
  assert.ok(placed.left + 240 <= 1138 - 8, '换屏后仍在视口内');
});

test('落点记忆存像素 + 视口尺寸，v2 只作兼容来源', () => {
  assert.match(injectSource, /var USAGE_POP_POS_KEY = 'wbs-usage-pop-pos-v3'/, '新键存四段：left,top,vw,vh');
  assert.match(injectSource, /pos\.left \+ ',' \+ pos\.top \+ ',' \+ pos\.vw \+ ',' \+ pos\.vh/, '落盘带视口尺寸');
  assert.match(injectSource, /localStorage\.removeItem\(USAGE_POP_POS_LEGACY_KEY\)/, '读到旧格式后迁移并清掉 v2');
  assert.match(injectSource, /if \(conversationUsage\.posLoaded\) return conversationUsage\.pos;/, '位置只从 localStorage 读一次');
});

test('夹紧只作用于渲染，不回写基准；内容上移也不落盘', () => {
  const position = pick('function positionUsagePopover() {', 'function keepUsagePopoverInView()');
  assert.match(position, /var base = scaledUsagePopoverPos\(\);/, '先算缩放后的基准');
  assert.match(position, /var dragged = clampUsagePopover\(base\.left, base\.top, width, height\);/, '夹紧只吃基准');
  assert.doesNotMatch(position, /conversationUsage\.pos\s*=/, '定位过程绝不能改写基准');
  assert.doesNotMatch(position, /localStorage\.setItem/, '重定位不写存储，避免把临时夹紧当真位置');
  assert.match(position, /popover\.style\.maxHeight = Math\.max\(0, Math\.floor\(window\.innerHeight - dragged\.top - 8\)\) \+ 'px';/,
    '高度每次按当前视口重算，缩小时不裁、放大后能长回来');

  const keep = pick('function keepUsagePopoverInView() {', 'function wireUsagePopoverDrag(');
  assert.doesNotMatch(keep, /localStorage\.setItem/, '内容变长引起的上移只是临时修正，写盘会让小窗越调越靠上');
  assert.match(keep, /if \(conversationUsage\.dragLeft !== null\) conversationUsage\.dragTop = top;/, '只改渲染缓存');
});

test('松手、调宽都记新落点，双击清空回到贴边', () => {
  assert.match(injectSource, /saveUsagePopoverPos\(conversationUsage\.dragLeft, conversationUsage\.dragTop\);\n\s*positionUsagePopover\(\);/,
    '拖动松手落盘再重定位');
  const resize = pick('function wireUsagePopoverResize(', '// 布局顺序：模块顺序与瓦片顺序各自落盘');
  assert.match(resize, /saveUsagePopoverPos\(conversationUsage\.dragLeft, conversationUsage\.dragTop\);/, '调宽后同样记落点');
  const drag = pick('function wireUsagePopoverDrag(', 'function wireUsagePopoverResize(');
  assert.match(drag, /clearUsagePopoverPos\(\);/, '双击清空落点');
  assert.doesNotMatch(drag, /localStorage\.removeItem\('wbs-usage-pop-pos-v2'\)/, '不再直接动旧键');
  assert.match(injectSource, /userPlaced: false,/, '「亲手摆过」只在本次会话有效，下次启动仍做压正文检查');
});

test('窗口尺寸变化会重新走一遍定位', () => {
  assert.match(injectSource, /listen\(window, 'resize', function \(\) \{ positionUsagePopover\(\); \}\);/, 'resize 触发重定位');
});

test('默认停靠按正文右侧留白收口，不留白才落角落且只占最小宽度', () => {
  const dockSource = pick('function usageContentRightEdge(', 'function usageOverlayRect(');
  const make = (viewWidth, viewHeight, rects) => {
    const box = {
      window: { innerWidth: viewWidth, innerHeight: viewHeight },
      conversationUsage: { surface: { conversation: rects.conv ? { getBoundingClientRect: () => rects.conv } : null } },
      usageSummaryHost: () => (rects.input ? { getBoundingClientRect: () => rects.input } : null),
      USAGE_POPOVER_MIN_WIDTH: 140,
    };
    vm.createContext(box);
    vm.runInContext(dockSource + '\nthis.dock = usageDockRect; this.corner = usageCornerRect; this.covers = usagePopoverCoversContent;', box);
    return box;
  };
  // 实测布局：视口 1440、输入区 468..1252、正文 479..1231，右侧只剩 166px 空白。
  const real = {
    input: { left: 468, right: 1252, top: 692, bottom: 826, width: 784, height: 134 },
    conv: { left: 479, right: 1231, top: -1281, bottom: 692, width: 752, height: 1974 },
  };
  const box = make(1440, 860, real);
  const dock = box.dock(300);
  assert.ok(dock, '右侧留白够最小宽度时必须停靠，不能退回角落');
  assert.strictEqual(dock.width, 187, '宽度收进留白：正文列右缘 1231，留白 187 就停 187');
  assert.strictEqual(dock.left, 1241, '贴在正文列右缘之外，不压正文');
  assert.ok(dock.left >= real.conv.right, '落点必须在正文右缘右侧');
  // 窗口再窄一点，右侧留白 100px：放不下最小宽度，退回角落且只占 140。
  const tight = make(1200, 860, {
    input: { left: 300, right: 1100, top: 692, bottom: 826, width: 800, height: 134 },
    conv: { left: 300, right: 1100, top: -100, bottom: 692, width: 800, height: 792 },
  });
  assert.strictEqual(tight.dock(300), null, '留白不足最小宽度时不硬停');
  const corner = tight.corner(300);
  assert.strictEqual(corner.width, 140, '角落是最后手段，只占最小宽度');
  assert.strictEqual(corner.left, 1200 - 140 - 12, '贴右缘落角');
  // 记忆落点判定：压住正文才算，贴边 24px 容差内不算。
  assert.strictEqual(box.covers(1191, 19, 240, 486), true, '旧默认位置（压住正文 40px）要被识别');
  assert.strictEqual(box.covers(1241, 19, 187, 486), false, '新的停靠位不能算压住正文');
  assert.strictEqual(box.covers(20, 19, 240, 486), false, '侧栏上的位置不算压正文');
});

test('主题样式面板绝不压住小窗（否则标题栏被面板吃掉，小窗拖不动）', () => {
  const rectSource = pick('function usageSliderConfigRect(', 'function positionUsageSliderConfig(');
  const make = (viewWidth, viewHeight) => {
    const box = { window: { innerWidth: viewWidth, innerHeight: viewHeight }, Math, isFinite };
    vm.createContext(box);
    vm.runInContext('function usageNumber(value) { var n = parseFloat(value); return isFinite(n) ? n : 0; }\n' +
      rectSource + '\nthis.rect = usageSliderConfigRect;', box);
    return box;
  };
  // 面板只给出 left/top/width，高度按传入值算；比较前补成完整矩形。
  const box4 = (r, height) => ({ left: r.left, top: r.top, right: r.left + r.width, bottom: r.top + height });
  const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

  // 常规布局：窗口停右侧留白带，面板只能在左边或右边，不能骑在窗口上。
  const wide = make(1440, 900);
  const pop = { left: 900, right: 1200, top: 300, bottom: 700 };
  const left = wide.rect(pop, { width: 1440, height: 900 }, 300, 420);
  assert.ok(!overlaps(box4(left, 420), pop), '面板与小窗不能相交');
  assert.ok(left.left + left.width <= pop.left, '左侧放得下就贴在左边');
  assert.strictEqual(left.width, 300, '空间够时按期望宽度显示');

  // 窗口拖到左边：左边没地方，翻到右侧，仍不重叠。
  const leftPop = { left: 120, right: 420, top: 300, bottom: 700 };
  const right = wide.rect(leftPop, { width: 1440, height: 900 }, 300, 420);
  assert.ok(!overlaps(box4(right, 420), leftPop), '翻到右侧后同样不能相交');
  assert.ok(right.left >= leftPop.right, '贴在窗口右缘外侧');

  // 窄视口两侧都塞不下：改到窗口下方，纵向完全避开标题栏。
  const narrow = make(520, 720);
  const narrowPop = { left: 40, right: 480, top: 200, bottom: 520 };
  const below = narrow.rect(narrowPop, { width: 520, height: 720 }, 300, 300);
  assert.ok(!overlaps(box4(below, 300), narrowPop), '两侧都窄时必须整块避开窗口');
  assert.ok(below.top >= narrowPop.bottom, '放在窗口下方，不盖标题栏');
  assert.ok(below.left >= 8 && below.left + below.width <= 520 - 8, '仍然留在视口内');

  // 短视口 + 高面板：不能为了塞进屏幕把面板顶到窗口上方去盖标题栏。
  const short = make(1440, 600);
  const shortPop = { left: 500, right: 800, top: 420, bottom: 580 };
  const side = short.rect(shortPop, { width: 1440, height: 600 }, 300, 560);
  assert.ok(!overlaps(box4(side, 560), shortPop), '纵向被夹紧也不能变成压住窗口');
});

// 「主题样式」面板的收放时机：挑的时候常驻，停下来才收，收哪一层看小窗当前状态。
// 这段是纯判定，用例直接跑函数，不依赖 DOM。
function settleSandbox() {
  const lifecycle = pick('var STYLE_PANEL_IDLE_MS', 'function clearStylePanelIdle(');
  const box = {};
  vm.createContext(box);
  vm.runInContext(
    'function usageNumber(value) { var n = Number(value); return Number.isFinite(n) ? n : 0; }\n' +
    lifecycle + '\nthis.decide = stylePanelSettleDecision; this.idleMs = STYLE_PANEL_IDLE_MS; this.leaveMs = STYLE_PANEL_LEAVE_MS;',
    box,
  );
  return box;
}

test('样式面板闲置判定：宽限期内与指针仍在面板上都不收', () => {
  const box = settleSandbox();
  assert.strictEqual(box.idleMs, 2800, '停止操作的判定阈值集中在一处');
  assert.strictEqual(box.leaveMs, 1200, '指针离开面板的收尾宽限期');
  assert.strictEqual(box.decide({ sinceTouch: 0, idleMs: box.idleMs }), 'wait', '刚点完样式不能收');
  assert.strictEqual(box.decide({ sinceTouch: 1200, idleMs: box.idleMs, hovered: true }), 'wait',
    '面板内的重绘会让 hover 闪断，宽限期内依旧不动');
  assert.strictEqual(box.decide({ sinceTouch: 9000, idleMs: box.idleMs, hovered: true }), 'wait',
    '指针还停在面板上只是没动，不算选完');
  assert.strictEqual(box.decide({ sinceTouch: 9000, idleMs: box.idleMs, focused: true }), 'wait',
    '焦点还在面板里（键盘操作）同样不收');
  assert.strictEqual(box.decide({ sinceTouch: 600, sinceLeave: 300, idleMs: box.idleMs, leaveMs: box.leaveMs }), 'wait',
    '刚离开面板还在宽限内，可能只是挪去点小窗');
  assert.strictEqual(box.decide({ sinceTouch: 600, sinceLeave: 1600, idleMs: box.idleMs, leaveMs: box.leaveMs }), 'hide-panel-and-window',
    '挑完把手挪走，离开满宽限期就算停止操作，不必再等一轮完整闲置');
});

test('样式面板闲置判定：停下来后按小窗状态决定只收面板还是连窗一起收', () => {
  const box = settleSandbox();
  const idle = { sinceTouch: 9000, idleMs: box.idleMs };
  assert.strictEqual(box.decide(Object.assign({ pinned: true }, idle)), 'hide-panel',
    '小窗钉住时只收面板，窗口留着');
  assert.strictEqual(box.decide(Object.assign({ popoverHovered: true }, idle)), 'hide-panel',
    '指针回到小窗上，只收面板');
  assert.strictEqual(box.decide(idle), 'hide-panel-and-window',
    '未钉住且指针不在小窗上，连小窗一起收（与闲置收起同一语义）');
});

test('样式面板生命周期接线：切换不收起、闲置才收、收起统一清计时器', () => {
  const open = pick('var STYLE_PANEL_IDLE_MS', 'function usageSettingsContains(');
  assert.match(open, /touchStylePanel\(\);/, '打开面板即开始计时，不会永远挂着');
  assert.match(open, /function settleUsageSliderConfig\(\)[\s\S]{0,1600}var untilIdle = Math\.max\(400, STYLE_PANEL_IDLE_MS - sinceTouch\);[\s\S]{0,200}scheduleStylePanelIdle\(Math\.min\(untilIdle, untilLeave\)\)/, 'hover 未散时只延后，不做“按一下就消失”');
  assert.match(open, /decision === 'hide-panel-and-window'[\s\S]{0,160}setUsageDetailOpen\(false, \{ preservePinned: true \}\)/, '整窗收起时保留钉住选择');
  assert.match(open, /if \(conversationUsage\.setConfigMode\) conversationUsage\.setConfigMode\(false\)/, '只收面板时顺手退出设置模式');
  const hide = pick('function hideUsageSliderConfig() {', 'function settleUsageSliderConfig() {');
  assert.match(hide, /clearStylePanelIdle\(\);/, '统一出口先清计时器，避免残留计时收掉下一次打开的面板');
  const wire = pick('function wireUsageConfigMode(', '拖拽统一用 fixed 幽灵节点');
  assert.match(wire, /\['pointerdown', 'pointermove', 'click', 'wheel', 'keydown'\]\.forEach/, '面板内任何操作都算“还在挑”');
  assert.match(wire, /stylePanelMarkAt = Date\.now\(\);\s*touchStylePanel\(\);[\s\S]{0,120}setWbsUsagePref\('sliderStyle'/, '切换样式把倒计时推后，连续比样式不会被收');
  assert.match(wire, /listen\(sliderConfig, 'pointerleave', function \(\) \{[\s\S]{0,180}conversationUsage\.stylePanelHovered = false;[\s\S]{0,120}conversationUsage\.stylePanelLeftAt = Date\.now\(\);[\s\S]{0,120}scheduleStylePanelIdle\(STYLE_PANEL_LEAVE_MS\);/, '离开面板才进入收尾倒计时');
  assert.match(open, /hovered: !!conversationUsage\.stylePanelHovered,/, '用自己维护的指针标记判定，不用会被重绘搞掉的 :hover');
  assert.match(wire, /conversationUsage\.stylePanelHovered = true;/, '面板内任何操作都算指针还在面板上');
  assert.match(wire, /sliderConfig\.contains\(event\.target\)\) return;[\s\S]{0,400}hideUsageSliderConfig\(\);/, '点页面空白处仍照旧收起，不影响页面本身操作');
  assert.match(wire, /conversationUsage\.configuring && event\.target && event\.target\.closest &&[\s\S]{0,120}\.closest\('\.wbs-session-usage-controls'\)\) return;/, '设置模式下点滑条只切作用对象，不在按下时就收起面板');
  // “取消隐藏”的三条回路：隐藏项可再点（开关）、选样式即恢复、面板作用对象不会偷偷漂移。
  assert.match(wire, /var hidden = wbsUsagePlacement\(kind\) === 'off';[\s\S]{0,240}setWbsUsagePlacement\(kind, hidden \? 'pop' : 'off'\);/, '隐藏项是开关，再点一次即取消隐藏');
  assert.match(wire, /setWbsUsagePref\('sliderStyle'[\s\S]{0,400}setWbsUsagePlacement\(kind, 'pop'\);[\s\S]{0,200}applyUsageLayout\(\);[\s\S]{0,120}syncUsageSliderConfig\(\);/, '选样式同时把滑条放回小窗并重绘面板');
  assert.match(open, /conversationUsage\.sliderConfigKind = nextKind;/, '记住面板对哪条滑条生效');
  assert.match(open, /var remembered = conversationUsage\.sliderConfigKind;[\s\S]{0,400}if \(ctxOff !== thinkOff\) return ctxOff \? 'context' : 'thinking';/, '没有记忆时优先挑被隐藏的那条');
});
