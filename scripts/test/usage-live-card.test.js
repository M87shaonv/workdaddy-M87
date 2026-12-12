'use strict';

// 「进行中」双位置同源开关、消息卡默认只显示本轮、悬浮层不顶布局、滚动不插节点的回归测试。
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

// 真实执行注入层的滚字实现：只给一个最小 DOM 替身，不复制被测逻辑。
function createRollSandbox() {
  // 文本节点替身：逐位滚会往容器里混排「静态字符 + 滚动位」，
  // 沙箱必须能造文本节点、能按 firstChild / removeChild 清空容器。
  function makeText(value) {
    const text = {
      nodeType: 3,
      _text: String(value),
      parentNode: null,
      get textContent() { return text._text; },
      set textContent(next) { text._text = String(next); },
      remove() {
        const parent = text.parentNode;
        if (!parent) return;
        const index = parent.children.indexOf(text);
        if (index >= 0) parent.children.splice(index, 1);
        text.parentNode = null;
      },
    };
    return text;
  }
  function makeNode(tag) {
    const node = {
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      className: '',
      children: [],
      parentNode: null,
      offsetWidth: 0,
      attrs: Object.create(null),
      listeners: Object.create(null),
      get firstElementChild() {
        return node.children.filter((child) => child.nodeType === 1)[0] || null;
      },
      get firstChild() { return node.children[0] || null; },
      get textContent() {
        if (node.children.length) return node.children.map((child) => child.textContent).join('');
        return node._text || '';
      },
      set textContent(value) {
        node.children.length = 0;
        node._text = value === null || value === undefined ? '' : String(value);
      },
      appendChild(child) {
        if (child.parentNode) child.remove();
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      removeChild(child) {
        const index = node.children.indexOf(child);
        if (index >= 0) node.children.splice(index, 1);
        child.parentNode = null;
        return child;
      },
      insertBefore(child, before) {
        if (child.parentNode) child.remove();
        child.parentNode = node;
        const index = before ? node.children.indexOf(before) : -1;
        if (index < 0) node.children.push(child);
        else node.children.splice(index, 0, child);
        return child;
      },
      remove() {
        const parent = node.parentNode;
        if (!parent) return;
        const index = parent.children.indexOf(node);
        if (index >= 0) parent.children.splice(index, 1);
        node.parentNode = null;
      },
      setAttribute(name, value) { node.attrs[name] = String(value); },
      getAttribute(name) { return name in node.attrs ? node.attrs[name] : null; },
      addEventListener(type, handler) {
        node.listeners[type] = node.listeners[type] || [];
        node.listeners[type].push(handler);
      },
      removeEventListener(type, handler) {
        node.listeners[type] = (node.listeners[type] || []).filter((item) => item !== handler);
      },
      dispatch(type, event) {
        (node.listeners[type] || []).forEach((handler) => handler(event));
      },
      querySelector(selector) { return node.querySelectorAll(selector)[0] || null; },
      querySelectorAll(selector) {
        const cls = String(selector).replace(/^\./, '');
        const found = [];
        (function walk(parent) {
          parent.children.forEach((child) => {
            if (child.nodeType !== 1) return;
            if (child.classList.contains(cls)) found.push(child);
            walk(child);
          });
        })(node);
        return found;
      },
      classList: {
        contains: (name) => node.className.split(/\s+/).filter(Boolean).indexOf(name) >= 0,
        add: (name) => {
          if (node.classList.contains(name)) return;
          node.className = (node.className + ' ' + name).trim();
        },
        remove: function () {
          const names = Array.from(arguments);
          node.className = node.className.split(/\s+/)
            .filter((item) => item && names.indexOf(item) < 0).join(' ');
        },
        toggle: () => {},
      },
    };
    return node;
  }
  const documentElement = makeNode('html');
  const document = {
    documentElement,
    createElement: (tag) => makeNode(tag),
    createTextNode: (value) => makeText(value),
  };
  const window = { matchMedia: () => ({ matches: false }) };
  const start = injectSource.indexOf('function usageMessageSetText(node, value) {');
  const end = injectSource.indexOf('function patchUsageMessageCard(', start);
  assert.ok(start > 0 && end > start, '滚字实现必须保持独立边界');
  const sandbox = {
    document,
    window,
    isFinite,
    String,
    Number,
    el(tag, cls, text) {
      const created = document.createElement(tag);
      if (cls) created.className = cls;
      if (text !== undefined) created.textContent = String(text);
      return created;
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(
    injectSource.slice(start, end) +
      '\nthis.__rollApi = { usageAnimateStatNumber: usageAnimateStatNumber, usagePatchStat: usagePatchStat };',
    sandbox,
  );
  return {
    document,
    usageAnimateStatNumber: sandbox.__rollApi.usageAnimateStatNumber,
    usagePatchStat: sandbox.__rollApi.usagePatchStat,
    setMotionOff() { documentElement.setAttribute('data-wbs-usage-motion', 'off'); },
    fireAnimationEnd(wrap) {
      // 逐位滚时容器里可能有多个滚动位，逐个把动画收尾。
      wrap.querySelectorAll('.wbs-stat-cell').forEach((cell) => {
        wrap.dispatch('animationend', { target: cell.querySelector('.wbs-stat-roll-to') });
      });
    },
  };
}

test('消息完成后立即刷新当前账号积分与限流徽标', () => {
  assert.match(injectSource, /if \(controllerCompleted\) \{\n          \/\/ 本轮消耗已结算[\s\S]{0,220}dispatchEvent\(new Event\('workdaddy:accounts-updated'\)\)/,
    '消息完成必须唤醒账号面板，不能等重新打开');
  assert.match(injectSource, /function refreshCurrentAccountCredits\(\)[\s\S]{0,1200}api\('\/api\/credits',/,
    '账号面板必须补一次官方积分查询，不能只读旧缓存');
  assert.match(injectSource, /function refreshCurrentAccountCredits\(\)[\s\S]{0,2200}updateCreditSummaryFromAccounts\(\)[\s\S]{0,120}syncSmartRotationSuppression\(\)/,
    '刷新单账号积分后必须同步顶部汇总与轮换判断');
  assert.match(injectSource, /updateCheckinCells\(data\.accounts \|\| \[\]\);\n          return refreshCurrentAccountCredits\(\);/,
    '账号更新事件先刷新限流徽标，再刷新当前账号积分');
});

test('进行中只落在机器人那一整块上，小窗里不再重复一条提示', () => {
  assert.doesNotMatch(injectSource, /wbs-session-usage-live-line/,
    '小窗里那条「进行中 12s」已去掉：图标 + 呼吸环 + 计时已经把状态说清楚了');
  assert.doesNotMatch(injectSource, /USAGE_LIVE_ENABLED_KEY|setUsageLiveEnabled/,
    '提示条去了，它自己的开关也一并去掉，不留一个没有载体的开关');
  assert.match(injectSource, /function usageLiveHidden\(live\) \{\n      return !live;/,
    '显隐只看有没有进行中的回合');
  // 图标右侧的秒表已去掉：本轮耗时在小窗里本来就有一份读数，工具条上再挂一遍
  // 既重复，又让这块每秒变宽、工具条跟着抖。
  assert.doesNotMatch(injectSource, /conversationUsage\.liveTimer/,
    '计时节点的引用一并删除，不再在重绘时找它');
  assert.doesNotMatch(daddyUiCss, /wbs-usage-launcher-timer/,
    '计时块的两条样式也删掉，不留一段没有载体的 CSS');
  // 唯一还提到计时块的地方是这条清理语句：新脚本不再创建它，
  // 但旧版本注入过的节点会一直挂在图标右侧，必须顺手摘掉。
  assert.match(injectSource, /document\.querySelectorAll\('\.wbs-usage-launcher-timer'\)/,
    '旧脚本注入过的计时节点仍要清掉');
  assert.doesNotMatch(injectSource, /unit\.appendChild\(timer\)/,
    '不再把计时块挂回容器');
  assert.match(injectSource, /ensureUsageLauncherLiveState\(\);/,
    '工具条重建后呼吸环会被重新挂回机器人图标');
  assert.match(daddyUiCss, /html \.wbs-usage-unit\.wbs-usage-unit \{[\s\S]{0,200}display: inline-flex/,
    '图标外面是一层 inline-flex 容器，呼吸环绕的就是这一整块');
  assert.match(injectSource, /launcher\.innerHTML = USAGE_ROBOT_SVG;/, '图标本体不再挂环，环属于整体容器');
  assert.match(injectSource, /var ring = el\('i', 'wbs-usage-unit-ring'\)/, '呼吸环挂在容器上，环绕的是图标+计时这一整块');
  assert.match(daddyUiCss, /\.wbs-usage-unit\.is-live \.wbs-usage-unit-ring\s*\{[\s\S]{0,140}wbs-usage-launcher-orbit/,
    '进行中时整个容器外圈起呼吸环');
  assert.match(daddyUiCss, /@keyframes wbs-usage-launcher-orbit\s*\{\s*from\s*\{\s*--wbs-usage-ring-angle:\s*0deg/,
    '环绕环只插值渐变角度：旋转圆角矩形元素会让四个角扫到矩形外面，环看起来歪着');
  assert.match(daddyUiCss, /@property --wbs-usage-ring-angle\s*\{[\s\S]{0,120}syntax:\s*'<angle>'/,
    '渐变角度用 @property 注册成可插值的 <angle>');
  assert.doesNotMatch(daddyUiCss, /@keyframes wbs-usage-launcher-orbit\s*\{\s*to\s*\{\s*transform:\s*rotate/,
    '不再整体 rotate 元素，避免环与容器对不齐');
  assert.doesNotMatch(daddyUiCss, /html \.wbs-usage-unit\.is-live \.wbs-usage-launcher \{[\s\S]{0,120}width: 22px;/,
    '进行中不再把图标收窄到 22px：那是给计时块腾位置的旧几何');
  assert.match(daddyUiCss, /html \.wbs-usage-unit\.is-live \{[\s\S]{0,200}padding: 0;[\s\S]{0,200}border-radius: 9px;[\s\S]{0,260}var\(--wbs-usage-accent/,
    '进行中时整块是一枚主题色圆角矩形，且不带给文字留的内边距');
  assert.match(daddyUiCss, /html \.wbs-usage-unit\.is-live \.wbs-usage-launcher \{[\s\S]{0,120}margin: 0;/,
    '图标按钮仍维持 30px 见方，开关生成时工具条不抽动');
  assert.doesNotMatch(injectSource, /wbs-usage-launcher-dot/,
    '图标角落的小圆点已并入呼吸环，不再叠第三种活动指示');
  assert.doesNotMatch(injectSource, /data-usage-live-dismiss|wbs-session-usage-live-close|wbs-usage-live-badge-close/,
    '不再用 ✕ 关闭，也不再有单独的提示条可关');
  assert.match(injectSource, /unit\.classList\.toggle\('is-live', !hidden\)/,
    '进行中的状态由整块容器承接');
  assert.doesNotMatch(injectSource, /usageLiveCompactLabel/,
    '「2:05」这种角标格式化也一起删除，不留死代码');
});

test('消息卡默认只显示本轮，会话指标与模型表只在展开层里', () => {
  const card = injectSource.slice(
    injectSource.indexOf('function buildUsageMessageCard('),
    injectSource.indexOf('function usageMessageCardStructure('),
  );
  assert.match(card, /card\.appendChild\(usageMessageStatLine\(turn, metrics, last, 'turn'\)\);/,
    '默认布局只有本轮四项');
  assert.match(card, /var pop = el\('div', 'wbs-message-usage-pop'\);[\s\S]{0,2400}card\.appendChild\(pop\);/,
    '会话指标与模型表放展开层');
  assert.doesNotMatch(card, /card\.appendChild\(session\);/, '会话区不再直接进卡片流');
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-pop\s*\{[\s\S]{0,200}position:\s*absolute;/,
    '展开层脱离文档流，出现/消失不改变卡片高度');
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-pop\s*\{[\s\S]{0,260}bottom:\s*calc\(100% \+ 8px\);[\s\S]{0,80}top:\s*auto;/,
    '悬浮层出现在卡片上方，不再盖住下面的正文');
  assert.doesNotMatch(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-pop\s*\{[\s\S]{0,200}top:\s*calc\(100% \+ 7px\);/,
    '旧的「浮在卡片下方」定位已移除，悬浮改到上方');
  assert.match(daddyUiCss, /\.wbs-message-usage\.is-open \.wbs-message-usage-pop\s*\{[\s\S]{0,200}position:\s*static;/,
    '钉住（固定）才落到卡片下方的文档流里');
  assert.match(daddyUiCss, /\.wbs-message-usage:hover \.wbs-message-usage-pop,[\s\S]{0,160}opacity:\s*1;/,
    '悬浮（含键盘 focus）才显形');
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-pop\s*\{[\s\S]{0,900}pointer-events:\s*none;/,
    '只读浮层不吃鼠标，不会互相抢悬浮');
  assert.match(daddyUiCss, /\.wbs-message-usage\.wbs-message-usage\s*\{[\s\S]{0,120}position:\s*relative;/,
    '卡片本身提供定位上下文');
});

test('悬浮在上、固定在下，会话行与本轮行对齐并撑满卡片', () => {
  // 1) 悬浮层出现在卡片上方（bottom 定位），固定态才回到下方文档流。
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-pop\s*\{[\s\S]{0,260}bottom:\s*calc\(100% \+ 8px\);[\s\S]{0,80}top:\s*auto;/,
    '悬浮层默认定位在卡片上方');
  assert.match(daddyUiCss, /\.wbs-message-usage\.is-open \.wbs-message-usage-pop\s*\{[\s\S]{0,260}position:\s*static;/,
    '固定态脱离绝对定位，回到卡片下方');
  // 2) 本轮 / 会话两行共用四列 1fr：轮数不再占列，行尾不留空格子。
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-line\s*\{[\s\S]{0,200}grid-template-columns:\s*repeat\(4, minmax\(0, 1fr\)\);/,
    '指标行四列平分宽度，填满卡片');
  // 3) 固定态水平内边距为 0：浮层回到卡片内容盒（卡片已带内边距），
  //    再加一层会让会话行相对本轮行多缩进，列就对不齐了。
  assert.match(daddyUiCss, /\.wbs-message-usage\.is-open \.wbs-message-usage-pop\s*\{[\s\S]{0,400}padding:\s*10px 0 0;/,
    '固定态不加水平内边距，会话行与本轮行左右对齐');
});

test('会话一开就出卡：流式轮次有指标、标题叫本轮指标、会话指标可展开', () => {
  // 流式中的这一轮不在 records 里（半截用量不能累计），要单列一份给卡片用。
  assert.match(injectSource, /var liveTurn = null;[\s\S]{0,900}liveTurn = \{[\s\S]{0,600}streaming: true/,
    '流式中单独造一份 liveTurn，不进 records');
  assert.match(injectSource, /liveTurn: liveTurn,/, 'liveTurn 随状态一起返回');
  assert.match(injectSource, /var liveTurn = state\.liveTurn \|\| null;/, '流式轮次直接进卡片同步');
  assert.match(injectSource, /liveTurn\.lastAssistantId \? byId\[liveTurn\.lastAssistantId\] : null/,
    '流式消息有 id 时按 id 对齐，没有 id 时按位置对齐，所以回答一开始就有卡片');
  // 进行中直接看消息本身：不必等上一拍先把 live 识别出来，流式刚开始的那一秒就进签名。
  assert.match(injectSource, /var liveActive = !!\(conversationUsage\.state && conversationUsage\.state\.live\) \|\|[\s\S]{0,160}lastRole === 'user'[\s\S]{0,160}lastRole === 'assistant' && last\.complete !== true/,
    '末条是用户消息或回答还没终态时都算进行中');
  assert.match(injectSource, /var liveTick = liveActive[\s\S]{0,120}Math\.floor\(Date\.now\(\) \/ 1000\)/,
    '流式期间把「第几秒」打进签名，耗时与速度每秒都真的在涨');
  // 小窗的「本轮」四块瓦片与消息卡同源：有进行中的轮次时就读它，不再停在上一条回答。
  assert.match(injectSource, /function latestUsageTurn\(state\) \{\s*if \(state && state\.liveTurn\) return state\.liveTurn;/,
    '小窗「本轮」瓦片读进行中的轮次');
  assert.match(injectSource, /if \(speed === null && last && metrics && !turn\.streaming\) speed = metrics\.lastTps;/,
    '流式开头还没算出速度时留空，不借上一条回答的读数');
  const speed = injectSource.slice(injectSource.indexOf('function usageTurnSpeedValue('),
    injectSource.indexOf('function latestUsageTurn('));
  assert.match(speed, /turn\.streaming \? Date\.now\(\) : 0/, '流式速度用「现在」当终点，不返回空');
  const duration = injectSource.slice(injectSource.indexOf('function usageMessageDuration('),
    injectSource.indexOf('function usageMessageStat('));
  assert.match(duration, /turn\.streaming \? Date\.now\(\) : 0/, '流式耗时是已经跑了多久');
  assert.match(injectSource, /'本轮指标'/, '标题是「本轮指标」');
  assert.match(injectSource, /'会话指标'/, '总计区标题是「会话指标」');
  // 会话指标不再只能靠悬浮：给一枚常驻图钉，点一下固定在卡片下方。
  assert.match(injectSource, /function buildUsageMessageMore\(pinned\)[\s\S]{0,520}aria-pressed', pinned \? 'true' : 'false'\)/,
    '卡片右上角有会话指标图钉，初始状态跟着持久化选择走');
  assert.match(injectSource, /more\.innerHTML = usageIcon\('pin'\);/, '右上角使用图钉图标');
  assert.match(injectSource, /card\.classList\.toggle\('is-open', next\);/, '点一下在固定与收起之间切换');
  assert.match(daddyUiCss, /\.wbs-message-usage\.is-open \.wbs-message-usage-pop\s*\{[\s\S]{0,120}opacity:\s*1;/,
    '展开状态常显，不再依赖指针悬停');
  assert.match(daddyUiCss, /\.wbs-message-usage\.is-streaming \.wbs-message-usage-dot\s*\{[\s\S]{0,120}animation:/,
    '生成中小圆点呼吸，说明数字仍在变');
});

test('图钉固定状态跨会话持久化：切换会话重建卡片后仍展开', () => {
  assert.match(injectSource, /var MESSAGE_USAGE_PINNED_KEY = 'workdaddy\.messageUsagePinned';/, '固定状态有独立存储键');
  assert.match(injectSource, /localStorage\.getItem\(MESSAGE_USAGE_PINNED_KEY\) === '1'/, '启动时读上次的固定状态');
  assert.match(injectSource, /function setMessageUsagePinned\(pinned\)[\s\S]{0,220}localStorage\.setItem\(MESSAGE_USAGE_PINNED_KEY/, '切换时写回存储');
  assert.match(injectSource, /setMessageUsagePinned\(next\);/, '点图钉后立即持久化');
  assert.match(injectSource, /buildUsageMessageMore\(messageUsagePinned\)/, '重建卡片时把持久化状态交给图钉');
  assert.match(injectSource, /if \(messageUsagePinned\) card\.classList\.add\('is-open'\);/, '重建卡片时直接展开，不再等悬浮');

  // 真实执行图钉构建与点击：只给最小 DOM 替身和内存 localStorage。
  const makeClassList = (node) => ({
    contains: (name) => node.className.split(/\s+/).filter(Boolean).indexOf(name) >= 0,
    add: (name) => {
      if (node.classList.contains(name)) return;
      node.className = (node.className + ' ' + name).trim();
    },
    remove: (name) => {
      node.className = node.className.split(/\s+/).filter((item) => item && item !== name).join(' ');
    },
    toggle(name, force) {
      const on = force === undefined ? !node.classList.contains(name) : !!force;
      if (on) node.classList.add(name); else node.classList.remove(name);
      return on;
    },
  });
  const buildApi = (store) => {
    const card = { className: '', attrs: {} };
    card.classList = makeClassList(card);
    card.querySelector = (sel) => (sel === '.wbs-message-usage-more' && card.moreNode ? card.moreNode : null);
    const makeNode = (tag) => {
      const node = { tagName: tag, className: '', attrs: {}, listeners: {} };
      node.classList = makeClassList(node);
      node.setAttribute = (key, value) => { node.attrs[key] = String(value); };
      node.getAttribute = (key) => (Object.prototype.hasOwnProperty.call(node.attrs, key) ? node.attrs[key] : null);
      node.closest = () => card;
      node.appendChild = () => {};
      return node;
    };
    const start = injectSource.indexOf('var MESSAGE_USAGE_PINNED_KEY');
    const end = injectSource.indexOf('function setMessageUsageEnabled', start);
    const builderStart = injectSource.indexOf('function buildUsageMessageMore(');
    const builderEnd = injectSource.indexOf('function buildUsageMessageCard(', builderStart);
    assert.ok(start > 0 && end > start && builderStart > 0 && builderEnd > builderStart, '图钉实现必须保持独立边界');
    const sandbox = {
      localStorage: {
        getItem: (key) => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null),
        setItem: (key, value) => { store[key] = String(value); },
      },
      el: (tag, cls) => {
        const node = makeNode(tag);
        node.className = cls || '';
        return node;
      },
      listen: (node, type, handler) => { node.listeners[type] = handler; },
      usageIcon: () => '<svg></svg>',
      String,
    };
    vm.createContext(sandbox);
    vm.runInContext(
      injectSource.slice(start, end) + '\n' + injectSource.slice(builderStart, builderEnd) +
        '\nthis.__pinApi = { buildUsageMessageMore, syncUsageMessagePin, getPinned: () => messageUsagePinned };',
      sandbox,
    );
    return { card, api: sandbox.__pinApi };
  };

  const store = Object.create(null);
  const first = buildApi(store);
  const more = first.api.buildUsageMessageMore(false);
  first.card.moreNode = more;
  assert.equal(more.attrs['aria-pressed'], 'false', '默认不固定');
  assert.equal(more.attrs['aria-label'], '固定会话指标', '默认提示固定');
  more.listeners.click({ preventDefault() {}, stopPropagation() {} });
  assert.equal(store['workdaddy.messageUsagePinned'], '1', '点一下写入固定');
  assert.ok(first.card.classList.contains('is-open'), '当前卡片立即展开');
  assert.equal(more.attrs['aria-pressed'], 'true', '图钉切换为按下');
  assert.equal(first.api.getPinned(), true, '内存状态同步');

  // 复用节点被挪给别的会话时可能带着旧类：同步函数要按持久化状态纠正。
  first.card.classList.remove('is-open');
  first.api.syncUsageMessagePin(first.card);
  assert.ok(first.card.classList.contains('is-open'), '复用节点会补回展开态');

  // 模拟切到另一个会话：用同一份存储重建，初始就应是展开的。
  const second = buildApi(store);
  assert.equal(second.api.getPinned(), true, '新会话读到固定状态');
  const rebuilt = second.api.buildUsageMessageMore(true);
  assert.equal(rebuilt.attrs['aria-pressed'], 'true', '重建的图钉是按下态');
  assert.equal(rebuilt.title, '取消固定', '重建后点一下是取消固定');

  more.listeners.click({ preventDefault() {}, stopPropagation() {} });
  assert.equal(store['workdaddy.messageUsagePinned'], '0', '再点一下取消固定');
  assert.equal(more.attrs['aria-pressed'], 'false', '图钉回到未按下');
  first.card.classList.add('is-open');
  first.api.syncUsageMessagePin(first.card);
  assert.equal(first.card.classList.contains('is-open'), false, '取消固定后复用节点不会残留展开态');
  assert.match(injectSource, /if \(last\) syncUsageMessagePin\(card\);/, '每轮同步都会对齐复用卡片的固定状态');
});

test('消息卡与「会话指标」的积分跟宿主实时值同步', () => {
  // 宿主在生成过程中就写 usage.credit（客户端自己也是这么实时走的），
  // 我们的累计口径不能等这一轮结束才动，否则「会话指标」永远落后客户端一截。
  const live = injectSource.slice(injectSource.indexOf("var liveRecorded = byRequest[keyFor(liveMessage, lastAssistantIndex)]"),
    injectSource.indexOf("if (live && !live.startedAt)"));
  assert.match(live, /finite\(liveUsage\.credit\)/, '实时积分直接读宿主的 usage.credit');
  assert.match(live, /addToTotal: !liveRecorded/,
    '这一轮还没进 records 才加到会话累计上');
  assert.match(injectSource, /credit: live\.credit,\s*\n\s*creditKnown: live\.creditKnown === true,/,
    '本轮积分也走实时值，不再固定显示「—」');
  assert.match(injectSource, /function usageLiveCredit\(state\) \{[\s\S]{0,320}live\.addToTotal === false[\s\S]{0,120}return 0;/,
    '已经记过终态的请求不能再加一次实时值');
  assert.match(injectSource, /cumulativeCredit: state \? usageNumber\(state\.credit\) \+ usageLiveCredit\(state\) : 0/,
    '会话累计积分要含进行中那一轮');
  assert.match(injectSource, /cumulativeTokens: state \? usageNumber\(state\.tokens\) \+ usageLiveTokens\(state\) : 0/,
    '会话总 Token 也要含进行中那一轮，不能等这一轮结束才更新');
  assert.match(injectSource, /cumulativeDurationMs: state \? usageNumber\(state\.durationMs\) \+ usageLiveDurationMs\(state\) : 0/,
    '会话总耗时要含进行中那一轮已跑的时间');
  assert.match(injectSource, /if \(live && live\.addToTotal && live\.modelId\) \{[\s\S]{0,900}liveModel\.credit \+= live\.credit;/,
    '模型明细也要带上实时值，展开后各行加起来才对得上会话那一行');
  assert.match(injectSource, /if \(liveSession\) \{[\s\S]{0,240}liveModel\.tokens \+= liveSession\.tokens;/,
    '模型行的 Token 与缓存同样跟着实时值走');
});

test('小窗标题栏只留标题与操作，不再摆装饰', () => {
  const head = injectSource.slice(injectSource.indexOf("var detailTitleRow = el('div', 'wbs-session-usage-detail-title-row');"),
    injectSource.indexOf('popover.appendChild(detailTitleRow);'));
  assert.doesNotMatch(head, /wbs-session-usage-grip/, '左边的圆点矩阵已去掉');
  assert.doesNotMatch(head, /wbs-session-usage-theme-name/, '标题后面那枚空主题名胶囊已去掉');
  assert.match(head, /var detailTitle = el\('div', 'wbs-session-usage-detail-title', 'daddy小窗'\);/, '标题只留文字');
  assert.doesNotMatch(injectSource, /'\.wbs-session-usage-grip\{/, '圆点矩阵的样式一起删掉');
  assert.doesNotMatch(injectSource, /'\.wbs-session-usage-theme-name\{/, '空胶囊的样式一起删掉');
  assert.match(injectSource, /var dock = usageDockRect\(width\) \|\| usageCornerRect\(width\);/, '默认先停靠会话列右侧，避开正文');
  assert.match(injectSource, /box\.left = 12;/, '两侧都没空间时才退回视口最左边');
  assert.ok(injectSource.indexOf("var USAGE_POP_POS_KEY = 'wbs-usage-pop-pos-v3'") > 0, '落点记忆升到 v3（像素 + 视口尺寸）');
  assert.match(injectSource, /localStorage\.getItem\(USAGE_POP_POS_LEGACY_KEY\)/, 'v2 只作兼容读取来源');
});

test('每秒刷新只改文本，不换节点，也不在滚动中插卡', () => {
  const sync = injectSource.slice(
    injectSource.indexOf('function syncMessageUsageCards('),
    injectSource.indexOf('// 单条滑条骨架'),
  );
  assert.match(sync, /if \(!card \|\| card\.getAttribute\('data-wbs-card-sig'\) !== structure\)[\s\S]{0,620}\} else \{[\s\S]{0,200}patchUsageMessageCard\(card, turn, state, metrics, last\);/,
    '结构不变时原地改文本');
  assert.match(sync, /if \(Date\.now\(\) < usageScrollBusyUntil\) \{[\s\S]{0,120}scheduleUsageCardSync\(\);/,
    '滚动期间不插入卡片，停稳后再补');
  assert.match(injectSource, /listen\(document, 'scroll', function \(event\) \{[\s\S]{0,420}usageScrollBusyUntil = Date\.now\(\) \+ 220;/,
    '滚动监听只做标记，不在滚动回调里跑渲染');
  assert.match(injectSource, /function patchUsageMessageCard\(card, turn, state, metrics, last\)/,
    '数值更新走补丁函数');
  assert.match(injectSource, /function usageMessageSetText\(node, value\)[\s\S]{0,180}if \(node\.textContent !== next\) node\.textContent = next;/,
    '文本没变就不写 DOM');
});

test('模型表列宽固定且数字右对齐，表头与数据行严格对齐', () => {
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-model-row\s*\{[\s\S]{0,400}grid-template-columns:\s*18px minmax\(0, 1fr\) 50px 64px 54px;/,
    '固定五列（图标 / 名称 / 倍率 / Token / 积分），避免每行各算各的');
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-model-row\s*\{[\s\S]{0,400}padding:\s*6px 10px 7px;/,
    '行内上下留白，两行文字不再贴在分隔线上');
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-model-meta\s*\{[\s\S]{0,120}grid-column:\s*2 \/ -1;/,
    '调用次数、折扣角标与倒计时单独一行，横跨名称到积分列');
  assert.match(injectSource, /var meta = el\('div', 'wbs-message-usage-model-meta'\);[\s\S]{0,900}row\.appendChild\(meta\);/,
    '角标与倒计时一起落在 model-meta 里，不再挤进名字格子');
  assert.doesNotMatch(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-model-row\s*\{[\s\S]{0,200}minmax\(48px, auto\)/,
    '旧的 auto 列会造成行间错位');
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-model-num\s*\{[\s\S]{0,160}text-align:\s*right;[\s\S]{0,120}tabular-nums/,
    '数字列右对齐并使用等宽数字');
  // 名字必须完整显示：省略号会把 DeepSeek-V4.1-Flash-1017 截成「DeepSeek-…」。
  assert.doesNotMatch(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-model-name\s*\{[\s\S]{0,240}text-overflow:\s*ellipsis/,
    '模型名不再省略');
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-model-title\s*\{[\s\S]{0,200}overflow-wrap:\s*break-word/,
    '超长模型名只在词边界折行，认得出来是哪个模型，也不会被拆成几个字母段');
  assert.doesNotMatch(injectSource, /head\.appendChild\(el\('span', 'wbs-message-usage-model-cell wbs-message-usage-model-num', '次数'\)\);/,
    '表头不再单占一列次数');
  // 轮数在会话小节标题，单模型次数在模型名下方那一行：两处都是「几次」，不占数字列。
  assert.match(injectSource, /el\('span', 'wbs-message-usage-subhead', '会话指标'\)/, '会话小节标题保留');
  assert.match(injectSource, /data-wbs-session-rounds/, '会话轮数有小节徽标');
  assert.match(injectSource, /usageSessionRoundsText\(metrics \? metrics\.cumulativeCalls : 0\)/,
    '会话轮数来自本会话对话次数');
  assert.match(injectSource, /usageModelCallsText\(callsCount\)/, '模型行的调用次数挂在名称下方一行');
});

test('数值刷新改成上下滚字，不放大，且尊重所有动效开关', () => {
  assert.match(injectSource, /function usageAnimateStatNumber\(node, raw, formatter\)/, '数字刷新助手存在');
  assert.match(injectSource, /function usageStatRollText\(node, previous, next\)/, '滚字助手存在');
  assert.match(injectSource, /function usagePatchStat\(node, raw, formatter, known\)/, '数值格统一入口存在');
  // 三条熔断：全局动效开关 / 低负载 / 系统减弱动态效果，任一命中都直接落最终值。
  assert.match(injectSource, /data-wbs-usage-motion'\) === 'off'/, '尊重全局动效开关');
  assert.match(injectSource, /data-wbs-lite'\) === '1'/, '低负载时跳过滚字');
  assert.match(injectSource, /prefers-reduced-motion: reduce/, '尊重系统减弱动态效果');
  // 放大脉冲必须彻底消失：类名、关键帧、补间用的 raf 都不再残留。
  assert.doesNotMatch(injectSource, /usageStatPulse|_wbsStatRaf|_wbsPulseBound/, '不再有放大脉冲与补间残留');
  assert.doesNotMatch(daddyUiCss, /wbs-stat-pop|wbs-stat-pulse/, 'CSS 里的放大脉冲也一并删除');
  assert.match(injectSource, /prevText === undefined[\s\S]{0,120}usageMessageSetText\(node, finalText\)/, '首次出现直接落最终值，不滚');
  assert.match(injectSource, /known === false[\s\S]{0,220}node\._wbsStatText = undefined/, '未知值清掉上一帧读数，不沿旧值乱滚');
  assert.match(injectSource, /if \(prevText === finalText\) return;/, '文字没变就不写 DOM');
  assert.match(injectSource, /prevText === '—' \|\| prevText === ''[\s\S]{0,120}usageMessageSetText\(node, finalText\)/, '从空态进入数字不滚破折号');
  assert.match(daddyUiCss, /\.wbs-stat-roll-from\s*\{[\s\S]{0,240}opacity:\s*0/, '旧数默认透明，动画没跑时不会停在旧数上');
  // 逐位：动画挂在「位」上而不是整个容器上，否则整串数字会一起滚。
  assert.match(injectSource, /function usageStatRollCell\(previous, next\)/, '单字滚动位存在');
  assert.match(injectSource, /function usageStatRollTokens\(text\)/, '文本按数字段 / 非数字段切分');
  assert.match(injectSource, /usageStatRollNumber\(wrap, before, after\)/, '数字段逐位比较');
  assert.match(daddyUiCss, /\.wbs-stat-cell\.is-up > \.wbs-stat-roll-to/, '滚动动画只作用在变化的位');
  assert.doesNotMatch(daddyUiCss, /\.wbs-stat-roll\.is-up/, '容器不再整体加方向类');
  // 方向统一：只留一套向上滚的关键帧，不再按增减分两套。
  assert.doesNotMatch(injectSource, /is-down/, '代码里不再有反方向分支');
  assert.doesNotMatch(daddyUiCss, /is-down/, 'CSS 里也不再有反方向规则');
  assert.match(injectSource, /var cell = el\('span', 'wbs-stat-cell is-up'\)/, '滚动位一律向上');
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-stat-cell\s*\{[\s\S]{0,120}position:\s*relative/, '每位自成一个定位上下文，旧数叠在它上面');
});

test('指标行只留四列：轮数与调用次数改成标题徽标，行尾不留空格子', () => {
  assert.match(injectSource, /function usageSessionRoundsText\(count\)/, '会话轮数有统一文案函数');
  assert.match(injectSource, /wbsTranslateString\('共 ' \+ n \+ ' 轮', WBS_LANGUAGE\)/, '轮数写成本会话共几轮');
  assert.match(injectSource, /function usageModelCallsText\(count\)/, '单模型调用次数有统一文案函数');
  assert.match(injectSource, /wbsTranslateString\('调用 ' \+ n \+ ' 次', WBS_LANGUAGE\)/, '调用次数写成调用几次');
  assert.match(injectSource, /wbs-message-usage-session-head/, '会话小节有独立标题行');
  assert.match(injectSource, /data-wbs-session-rounds/, '轮数徽标常驻小节标题右侧');
  assert.doesNotMatch(injectSource, /usageMessageStat\('次数'/, '指标行不再渲染次数列');
  assert.doesNotMatch(injectSource, /wbs-message-usage-line-session[\s\S]{0,320}session-calls/, '会话行不再有第五格');
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-stat \+ \.wbs-message-usage-stat::before\s*\{/, '四列之间用细竖线分组');
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-rounds\s*\{[\s\S]{0,260}border-radius:\s*999px;/, '轮数徽标是轻量胶囊');
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-model-calls\s*\{[\s\S]{0,280}border-radius:\s*999px;/, '单模型次数是浅色小徽标');
});

test('悬浮与钉住：指针桥接、浮层内滚动、非对称时长与状态抬升', () => {
  // 卡片与浮层之间 8px 空隙由伪元素接住指针，移向浮层时不会闪断。
  assert.match(daddyUiCss, /\.wbs-message-usage\.wbs-message-usage::after\s*\{[\s\S]{0,180}bottom:\s*100%;[\s\S]{0,60}height:\s*8px;/, '悬浮层与卡片之间有指针桥');
  // 模型多时浮层内部滚动，不把一屏占满。
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-pop\s*\{[\s\S]{0,420}max-height:\s*min\(58vh, 430px\);[\s\S]{0,100}overflow:\s*auto;/, '悬浮层限高并内部滚动');
  // 入场 160ms 带 50ms 延迟、出场 120ms：扫过列表不连环弹，离开也不拖尾。
  assert.match(daddyUiCss, /transition:\s*opacity \.12s ease, transform \.12s cubic-bezier\(\.4, 0, 1, 1\), visibility 0s linear \.12s;/, '出场更快');
  assert.match(daddyUiCss, /transition:\s*opacity \.16s cubic-bezier\(\.16, 1, \.3, 1\) \.05s, transform \.16s cubic-bezier\(\.16, 1, \.3, 1\) \.05s/, '入场稍慢半拍');
  assert.match(daddyUiCss, /@keyframes wbs-usage-pin-in/, '钉住展开有落地动画');
  assert.match(daddyUiCss, /\.wbs-message-usage\.wbs-message-usage:hover\s*\{[\s\S]{0,320}box-shadow:/, '悬浮时卡片边框与落影抬一档');
  assert.match(daddyUiCss, /\.wbs-message-usage\.wbs-message-usage\.is-open\s*\{[\s\S]{0,320}border-color:/, '钉住态边框比悬浮更实');
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-more:active svg\s*\{[\s\S]{0,80}scale\(\.82\)/, '按图钉有按压反馈');
  assert.match(daddyUiCss, /@container \(max-width: 324px\)[\s\S]{0,320}grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/, '最窄时降成两列两行');
});

test('滚字动效真的执行：只滚变了的那一位，单位与未变的位不动', () => {
  const roll = createRollSandbox();
  const node = roll.document.createElement('strong');
  node.className = 'wbs-message-usage-stat-value';
  const fmt = (value) => String(Math.round(value));
  const cells = () => node.querySelectorAll('.wbs-stat-cell');

  // 首次出现：直接落值，不生成滚层。
  roll.usageAnimateStatNumber(node, 1200, fmt);
  assert.equal(node.textContent, '1200');
  assert.equal(node.querySelector('.wbs-stat-roll'), null, '首次出现不滚');

  // 数值变大，且只有百位的 2 → 3 变了：只该有 1 位在滚，方向 is-up。
  roll.usageAnimateStatNumber(node, 1300, fmt);
  const wrap = node.querySelector('.wbs-stat-roll');
  assert.ok(wrap, '第二次变化生成滚字容器');
  assert.equal(cells().length, 1, '1200 → 1300 只滚变了的百位，其余三位不动');
  const only = cells()[0];
  assert.ok(only.classList.contains('is-up'), '数值变大向上滚');
  assert.equal(only.querySelector('.wbs-stat-roll-to').textContent, '3');
  assert.equal(only.querySelector('.wbs-stat-roll-from').textContent, '2');

  // 位数变化（4 位 → 3 位）没法逐位对齐：整串滚一次，方向仍然向上。
  roll.usageAnimateStatNumber(node, 900, fmt);
  assert.equal(cells().length, 1, '位数变化时整串作为一个滚动位');
  assert.ok(cells()[0].classList.contains('is-up'), '数值回落也朝同一个方向（向上）滚，不来回换向');
  assert.equal(node.querySelectorAll('.wbs-stat-roll-from').length, 1, '连续变化只保留最近一次滚层');
  assert.equal(cells()[0].querySelector('.wbs-stat-roll-to').textContent, '900');

  // 动画结束：位还在（承载新数），但旧数层与滚动状态类都要摘掉。
  roll.fireAnimationEnd(wrap);
  assert.equal(cells()[0].classList.contains('is-up'), false, '动画结束撤掉滚动状态类');
  assert.equal(node.querySelector('.wbs-stat-roll-from'), null, '动画结束摘掉旧数层');
  assert.equal(node.textContent, '900');

  // 文字没变：不重建滚层。
  const before = node.querySelector('.wbs-stat-roll');
  roll.usageAnimateStatNumber(node, 900, fmt);
  assert.equal(node.querySelector('.wbs-stat-roll'), before, '同值刷新不动 DOM');

  // 熔断：关掉动效后直接落值，滚层被移除。
  roll.setMotionOff();
  roll.usageAnimateStatNumber(node, 1000, fmt);
  assert.equal(node.querySelector('.wbs-stat-roll'), null, '动效关闭时不留滚字容器');
  assert.equal(node.textContent, '1000');
});

test('小数位刷新只滚最后一位，K 与小数点原地不动', () => {
  const roll = createRollSandbox();
  const node = roll.document.createElement('strong');
  node.className = 'wbs-message-usage-stat-value';
  const kfmt = (value) => (value / 1000).toFixed(1) + 'K';

  roll.usageAnimateStatNumber(node, 240800, kfmt);
  assert.equal(node.textContent, '240.8K');
  roll.usageAnimateStatNumber(node, 240900, kfmt);

  const cells = node.querySelectorAll('.wbs-stat-cell');
  assert.equal(cells.length, 1, '240.8K → 240.9K 只有小数最后一位在滚');
  assert.equal(cells[0].querySelector('.wbs-stat-roll-to').textContent, '9');
  assert.equal(cells[0].querySelector('.wbs-stat-roll-from').textContent, '8');
  roll.fireAnimationEnd(node.querySelector('.wbs-stat-roll'));
  assert.equal(node.textContent, '240.9K', '单位 K 与小数点始终在文档流里，不参与滚动');
});

test('带单位的数值：只滚数字段，单位与分隔符保持静态文本', () => {
  const roll = createRollSandbox();
  const node = roll.document.createElement('strong');
  node.className = 'wbs-message-usage-stat-value';
  const fmt = (value) => value + ' 分';

  roll.usageAnimateStatNumber(node, 1, fmt);
  roll.usageAnimateStatNumber(node, 2, fmt);
  const wrap = node.querySelector('.wbs-stat-roll');
  const cells = node.querySelectorAll('.wbs-stat-cell');
  assert.equal(cells.length, 1, '1 分 → 2 分 只有数字位在滚');
  assert.equal(cells[0].querySelector('.wbs-stat-roll-to').textContent, '2');
  assert.equal(cells[0].querySelector('.wbs-stat-roll-from').textContent, '1');
  // 单位是容器里的静态文本节点，不参与滚动、也不会被复制进滚动位。
  const statics = wrap.children.filter((child) => child.nodeType === 3).map((child) => child.textContent).join('');
  assert.equal(statics, ' 分', '单位「 分」原样留在文档流里');
  roll.fireAnimationEnd(wrap);
  assert.equal(node.textContent, '2 分');
});

test('滚字容器只用纵向位移，样式里没有放大', () => {
  // 关键帧只允许 translateY 与 opacity：出现 scale 就等于又变回「放大」。
  const rollIn = daddyUiCss.match(/@keyframes wbs-stat-roll-in \{([\s\S]*?)\n\}/);
  const rollOut = daddyUiCss.match(/@keyframes wbs-stat-roll-out \{([\s\S]*?)\n\}/);
  for (const block of [rollIn, rollOut]) {
    assert.ok(block, '滚字关键帧存在');
    assert.match(block[1], /translateY\(/, '滚字靠纵向位移');
    assert.doesNotMatch(block[1], /scale\(/, '滚字不带放大');
  }
  // 位移走整行：半截位移会让旧数在裁切边界上留一条边。
  assert.match(rollIn[1], /translateY\(100%\)/, '新数从下方整整一行处滚进');
  assert.match(rollOut[1], /translateY\(-100%\)/, '旧数滚出一整行后消失');
});

test('小窗中间不再有黑色调宽块，设置模式不再渲染模块抓手', () => {
  assert.match(injectSource, /\.wbs-session-usage-resize::after\{[^']*opacity:0;transition:opacity \.15s ease\}/,
    '调宽手柄平时完全隐形');
  assert.match(injectSource, /\.wbs-session-usage-resize:hover::after\{opacity:\.8\}/,
    '只有指针贴到左边缘才亮起细线');
  assert.doesNotMatch(injectSource, /wbs-usage-module-grip/, '不再注入模块抓手元素与样式');
  assert.doesNotMatch(injectSource, /\.is-configuring \[data-usage-module\]\{position:relative;padding-left:18px;/,
    '模块不再为抓手预留 18px 左槽，标题不被内缩');
  assert.match(injectSource, /var module = event\.target\.closest\('\[data-usage-module\]'\);/,
    '设置模式下按下模块任意位置即可开始拖拽排序');
  assert.match(injectSource, /event\.target\.closest\('button,input,select,textarea,\[role="button"\]'\)/,
    '可点控件不抢拖拽，保留原本点击行为');
  assert.match(injectSource, /\.is-configuring \[data-usage-module\]\{[^}]*cursor:grab/,
    '设置模式下整块模块显示可抓取光标');
  assert.doesNotMatch(injectSource, /\.is-configuring \.wbs-session-usage-hero,\.is-configuring \.wbs-session-usage-model/,
    '旧的 24px 内缩补丁已删除');
});

test('整块「图标 + 时间」都能点击，再点固定，固定后再点关闭', () => {
  // 交互从 22px 的小按钮移到整体容器：点时间等于点图标。
  assert.match(injectSource, /function bindUsageUnitInteractions\(unit\)/, '整体容器有自己的交互绑定');
  assert.match(injectSource, /listen\(unit, 'click', function \(event\) \{/, '点击落在整块上');
  assert.match(injectSource, /if \(!conversationUsage\.popover \|\| conversationUsage\.popover\.hidden\) \{\s*setUsageDetailOpen\(true\);/,
    '第一次点击展开');
  assert.match(injectSource, /if \(!conversationUsage\.pinned\) \{\s*pinUsageDetail\(\);/,
    '第二次点击固定');
  assert.match(injectSource, /bindUsageUnitInteractions\(unit\);\s*unit\.setAttribute\('aria-expanded'/,
    '每次重建容器都会补回交互与展开状态');
  assert.match(injectSource, /unit\.setAttribute\('role', 'button'\)/, '容器对读屏也是一个按钮');
  assert.doesNotMatch(injectSource, /listen\(launcher, 'click', function \(event\) \{/, '不再只给小按钮绑点击');
  assert.match(daddyUiCss, /html \.wbs-usage-unit\.wbs-usage-unit \{[\s\S]{0,400}cursor: pointer/,
    '容器显示可点光标，时间块不再像纯文字');
  assert.match(daddyUiCss, /html \.wbs-usage-unit\.wbs-usage-unit:focus-visible/, '键盘焦点环画在整块上');
});

test('消息卡整块只跟「会话指标」一个开关走，三块不再各自可关', () => {
  assert.doesNotMatch(injectSource, /CARD_MODULE_KEYS|cardModuleEnabled/,
    '本轮/会话/模型三块不再各有开关：拆开会出现「本轮关了、会话还能开」这种自相矛盾的组合');
  assert.match(injectSource, /if \(last\) \{[\s\S]{0,160}buildUsageMessageMore\(messageUsagePinned\)/,
    '最后一轮带展开键，并按持久化状态初始化');
  assert.match(injectSource, /card\.appendChild\(usageMessageStatLine\(turn, metrics, last, 'turn'\)\);/,
    '本轮指标无条件渲染（整卡由会话指标开关控制）');
  assert.match(injectSource, /var models = usageMessageModels\(state\);\n        if \(models\.length\) session\.appendChild\(usageMessageModelTable\(models\)\);/,
    '模型列表随会话指标一起出现');
  assert.match(injectSource, /function setMessageUsageEnabled\(enabled\)[\s\S]{0,180}if \(!messageUsageEnabled\) removeUsageMessageCards\(\)/,
    '关掉会话指标时整张卡撤掉，不留只有标题的空壳');
});

test('本会话没有消息 id 时也能挂上指标卡', () => {
  const sync = injectSource.slice(
    injectSource.indexOf('function syncMessageUsageCards('),
    injectSource.indexOf('// 单条滑条骨架'),
  );
  assert.match(sync, /if \(!agents\.length\) \{\s*agents = Array\.prototype\.slice\.call\(document\.querySelectorAll\('\.cr-agent,\.cb-assistant-message'\)\);\s*\}/,
    '没有 data-message-id 时退回全部回答节点');
  assert.match(sync, /if \(!assignments\.length && turns\.length && agents\.length\) \{[\s\S]{0,320}agents\[agents\.length - 1 - pi\],\s*turn: turns\[turns\.length - 1 - pi\]/,
    '一条 id 都对不上时按「最新对最新」配对');
  assert.match(sync, /var freeAgents = agents\.filter\(function \(node\) \{ return assignedAgents\.indexOf\(node\) < 0; \}\);/,
    '流式轮次优先占用还没被占的回答节点');
  assert.match(sync, /liveAgent = freeAgents\.length \? freeAgents\[freeAgents\.length - 1\] : \(agents\.length \? agents\[agents\.length - 1\] : null\);/,
    '没有空闲节点时落到最后一条回答，本会话不会一张卡都没有');
  assert.match(sync, /assignments = assignments\.filter\(function \(entry\) \{ return entry\.agent !== liveAgent; \}\);/,
    '同一节点只留一张卡，不会出现两张都带会话指标');
  assert.match(injectSource, /card\.setAttribute\('data-wbs-message-usage', turn\.lastAssistantId \|\| '__live__'\);/,
    '没有 id 的流式卡用稳定标记');
  assert.match(injectSource, /var liveTurnIndex = live\.phase === 'streaming' && lastAssistantIndex >= 0/,
    '等待回答的间隙也出卡（数字从 0 开始走）');
});

test('固定的样式画在「图标 + 计时」整块上，不是只框住机器人', () => {
  // 钉住态以前挂在 22px 的图标按钮上：钉住 + 生成中时机器人被单独框住、
  // 时间留在框外，读起来像「图标被选中」而不是「这一整块已固定」。
  assert.match(daddyUiCss, /html \.wbs-usage-unit\.is-pinned \{[\s\S]{0,200}border-radius: 9px;[\s\S]{0,240}var\(--wbs-usage-accent/,
    '钉住的底与描边画在整块容器上，和进行中同一套几何');
  assert.doesNotMatch(daddyUiCss, /html \.wbs-usage-launcher\.wbs-usage-launcher\.is-pinned \{[\s\S]{0,200}background: color-mix/,
    '图标按钮自己不再画一层底，否则整块里又套一个方块');
  assert.match(daddyUiCss, /html \.wbs-usage-unit\.is-pinned \.wbs-usage-launcher,[\s\S]{0,320}background: transparent/,
    '整块已有底色时，内部图标按钮透明');
  assert.doesNotMatch(daddyUiCss, /html \.wbs-usage-unit\.is-live \.wbs-usage-launcher:hover[\s\S]{0,120}background: color-mix/,
    '进行中悬浮只让整块变实，不在图标上多出一块');
  assert.doesNotMatch(injectSource, /\.wbs-usage-launcher\.is-pinned\{color:/,
    'inject.js 里那条写死颜色的图标级钉住规则已删除');
  assert.match(injectSource, /conversationUsage\.launcherUnit\.classList\.toggle\('is-pinned', !!conversationUsage\.pinned\);/,
    '重绘时整块容器也要跟着切钉住态');
});
