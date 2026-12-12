'use strict';

// 模型列表的元信息契约：倍率只认官方、折扣按时间窗口算、次数只排序不上表。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const injectSource = fs.readFileSync(path.join(root, 'scripts', 'inject.js'), 'utf8')
  .replace(/^\uFEFF/, '')
  .replace(/\r\n/g, '\n');
const daddyUiCss = fs.readFileSync(path.join(root, 'scripts', 'daddy-ui.css'), 'utf8')
  .replace(/^\uFEFF/, '')
  .replace(/\r\n/g, '\n');

function loadMeta() {
  const start = injectSource.indexOf('function usageMessageModels(state) {');
  const end = injectSource.indexOf('function usageMessageModelCell(');
  assert.ok(start > 0 && end > start, '模型元信息段落必须保持独立边界');
  const sandbox = {
    conversationUsage: {},
    document: { querySelectorAll() { return []; } },
    window: { getComputedStyle() { return { backgroundColor: '#ffffff' }; } },
    usageNumber(value) {
      const num = Number(value);
      return Number.isFinite(num) ? num : 0;
    },
    el(tag, className, text) {
      return { tagName: tag, className: className || '', textContent: text || '', children: [], attributes: {},
        appendChild(child) { this.children.push(child); return child; },
        setAttribute(key, value) { this.attributes[key] = value; },
        classList: { add() {}, remove() {}, toggle() {} } };
    },
    formatUsageTokens(value) { return String(value); },
    formatUsageCredit(value) { return String(value); },
  };
  vm.createContext(sandbox);
  vm.runInContext(
    injectSource.slice(start, end) + '\nthis.__api = {' +
      'usageDiscountState, usageClockText, usageDiscountFlip, usageReferenceRate, usageModelRowInfo, usageMessageModels,' +
      'usageFiniteRate, usageRateFromObject, usageModelRateText, usageScanOfficialModelMeta, usageNormalizeModelName,' +
      'usageIconMarkup, usageIconFromOption, usageModelIconHtml, usageOptionIcon, usageOptionById};' +
      'this.__usage = conversationUsage;' +
      'this.__setNow = function (ms) { Date.now = function () { return ms; }; };',
    sandbox,
    { filename: 'usage-model-meta.extracted.js' },
  );
  sandbox.__api.setNow = sandbox.__setNow;
  sandbox.__api.ctx = sandbox.__usage;
  return sandbox.__api;
}

const api = loadMeta();
// vm 上下文有自己的 Date 内建，必须从沙箱内部改时间。
const setNow = (ms) => api.setNow(ms);
// 2026-12-10 是周四，用本地时间构造，避免依赖机器时区偏移。
const thursdayAt = (hour, minute) => new Date(2026, 11, 10, hour, minute || 0, 0).getTime();

test('倍率只当倍率用：0–100 之间才算，token 数与余额不会被误读', () => {
  assert.equal(api.usageFiniteRate('0.11'), 0.11);
  assert.equal(api.usageFiniteRate(0), 0);
  assert.equal(api.usageFiniteRate(128000), null, 'token 数不是倍率');
  assert.equal(api.usageFiniteRate(-1), null);
  assert.equal(api.usageFiniteRate('abc'), null);
  // 官方目录字段名不稳定：credits / multiplier / ratio 都要认，且能进一层容器找。
  assert.equal(api.usageRateFromObject({ credits: '0.79' }, 0), 0.79);
  assert.equal(api.usageRateFromObject({ multiplier: 1.62 }, 0), 1.62);
  assert.equal(api.usageRateFromObject({ pricing: { ratio: 0.25 } }, 0), 0.25);
  assert.equal(api.usageRateFromObject({ name: 'x', tokens: 999 }, 0), null);
});

test('DeepSeek 夜间折扣：工作日高峰原价，其余 5 折并给出翻转时刻', () => {
  const peak = api.usageDiscountState('deepseek-v4-flash', 'DeepSeek-V4.1-Flash', thursdayAt(10, 0));
  assert.equal(peak.active, false, '工作日 10:00 是原价时段');
  assert.equal(peak.ratio, 0.5, '非高峰按 5 折');
  assert.equal(new Date(peak.until).getHours(), 12, '12:00 进入折扣期');

  const lunch = api.usageDiscountState('deepseek-v4-flash', 'DeepSeek-V4.1-Flash', thursdayAt(13, 0));
  assert.equal(lunch.active, true, '午休属于折扣期');
  assert.equal(new Date(lunch.until).getHours(), 14, '14:00 退出折扣期');

  const night = api.usageDiscountState('deepseek-v4-flash', 'DeepSeek-V4.1-Flash', thursdayAt(22, 30));
  assert.equal(night.active, true, '夜间在折扣期内');
  assert.ok(night.until - thursdayAt(22, 30) > 10 * 3600000, '要一直折扣到下一个工作日 09:00');
});

test('周末的翻面点在周一 09:00：不能编一个「现在 + 24 小时」', () => {
  // 真实故障：周六 09:02 卡片写着「还有 23 小时 59 分 结束」，而且一分钟都不减。
  // 根因是旧探测只往前看 25 小时，探不到周一 09:00（差 47 小时 58 分）就退回
  // 「现在 + 24 小时」，而这个假时刻每分钟重算一次，倒计时于是永远停在 23:59。
  const saturday = new Date(2026, 11, 12, 9, 2, 0).getTime();
  const state = api.usageDiscountState('deepseek-v4.1-flash', 'DeepSeek-V4.1-Flash', saturday);
  assert.equal(state.active, true, '官方口径：周末全天按 5 折扣费');
  const until = new Date(state.until);
  assert.equal(until.getDay(), 1, '翻面点是周一');
  assert.equal(until.getHours(), 9, '09:00 进入原价');
  assert.equal(until.getMinutes(), 0);
  const hours = (state.until - saturday) / 3600000;
  assert.ok(hours > 47 && hours < 49, `跨周末要算到 47 小时 58 分，实际 ${hours.toFixed(2)} 小时`);
  assert.equal(api.usageClockText(state.until, saturday), '后天 09:00', '界面直接写钟点（周六看周一是后天）');
});

test('起止时刻写成钟点：今天 / 明天 / 后天 / 周X', () => {
  const base = new Date(2026, 11, 12, 9, 2, 0).getTime(); // 周六
  assert.equal(api.usageClockText(new Date(2026, 11, 12, 12, 0).getTime(), base), '今天 12:00');
  assert.equal(api.usageClockText(new Date(2026, 11, 13, 8, 0).getTime(), base), '明天 08:00');
  assert.equal(api.usageClockText(new Date(2026, 11, 14, 9, 0).getTime(), base), '后天 09:00');
  assert.equal(api.usageClockText(new Date(2026, 11, 15, 9, 0).getTime(), base), '周二 09:00');
  assert.equal(api.usageClockText(new Date(2026, 11, 15, 9, 5).getTime(), base), '周二 09:05', '分钟补零');
});

test('GLM 夜间折扣：23:00–08:00，比例未知时绝不编造折后倍率', () => {
  const late = api.usageDiscountState('glm-5.2', 'GLM-5.2', thursdayAt(23, 30));
  assert.equal(late.active, true, '23:00 之后进入夜间折扣');
  assert.equal(late.ratio, null, '官方没给比例就不猜');
  assert.equal(new Date(late.until).getHours(), 8, '08:00 结束');

  const noon = api.usageDiscountState('glm-5.2', 'GLM-5.2', thursdayAt(12, 0));
  assert.equal(noon.active, false);
  assert.equal(new Date(noon.until).getHours(), 23, '23:00 开始折扣');
});

test('折扣窗口最多看 8 天，探不到边界就不给时刻（绝不编 24 小时）', () => {
  const always = { key: 'always', test: /always/, ratio: 0.5, window() { return { active: true, ratio: 0.5 }; } };
  assert.equal(api.usageDiscountFlip(always, new Date(2026, 11, 12, 9, 2, 0)), 0,
    '永远在折扣里的规则没有翻转点，返回 0 让界面直说「折扣中」');
  const deepseek = { key: 'deepseek', test: /deepseek/, ratio: 0.5, window(date) {
    const day = date.getDay();
    const hour = date.getHours() + date.getMinutes() / 60;
    const peak = day >= 1 && day <= 5 && ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18));
    return { active: !peak, ratio: 0.5 };
  } };
  const saturday = new Date(2026, 11, 12, 9, 2, 0);
  assert.equal(api.usageDiscountFlip(deepseek, saturday), new Date(2026, 11, 14, 9, 0, 0).getTime(),
    '周六的下一处翻转点是周一 09:00，必须逐分钟收敛到确切那一分钟');
});

test('折扣期倍率按折后价显示，非折扣期保持原价并标注进入时刻', () => {
  {
    setNow(thursdayAt(13, 0));
    const active = api.usageModelRowInfo({ modelId: 'deepseek-v4-flash', modelName: 'DeepSeek-V4.1-Flash' });
    assert.equal(active.originalRate, 0.06, '原价来自参考表（读不到官方字段时）');
    assert.equal(active.rate, 0.03, '折扣期按 5 折算');
    assert.equal(active.tag, '夜间折扣');
    assert.equal(active.note, '已按 50% 计价，今天 14:00 结束', '结束时刻是钟点，不是倒计时');

    setNow(thursdayAt(10, 0));
    const idle = api.usageModelRowInfo({ modelId: 'deepseek-v4-flash', modelName: 'DeepSeek-V4.1-Flash' });
    assert.equal(idle.rate, 0.06, '原价时段不折叠');
    assert.equal(idle.note, '预计 今天 12:00 起 50% 折扣', '进入时刻同样写钟点');
  }
});

test('模型表按真实对话次数排序，调用次数挂在模型名下方一行', () => {
  const models = api.usageMessageModels({
    models: [
      { modelId: 'a', modelName: 'A', calls: 2, tokens: 900 },
      { modelId: 'b', modelName: 'B', calls: 18, tokens: 400 },
      { modelId: 'c', modelName: 'C', calls: 9, tokens: 1200 },
    ],
  });
  assert.deepEqual(models.map((item) => item.modelId), ['b', 'c', 'a'], '用得最多的排最前');
  assert.doesNotMatch(injectSource.slice(injectSource.indexOf('function usageMessageModelTable('),
    injectSource.indexOf('function buildUsageMessageCard(')), /'次数'/, '表头不再单占一列次数');
  assert.match(injectSource, /var callsCount = usageNumber\(item\.calls\);[\s\S]{0,1400}usageModelCallsText\(callsCount\)/,
    '数据行调用次数走统一的文案函数');
  assert.match(injectSource, /wbs-message-usage-model-calls/, '调用次数有自己的徽标样式');
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-model-calls\s*\{[\s\S]{0,240}border-radius:\s*999px;/,
    '调用次数是浅色小徽标，不和倍率列混在一起');
});

test('模型名完整显示，表头与数据行共用固定列宽', () => {
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-model-row\s*\{[\s\S]{0,400}grid-template-columns:\s*18px minmax\(0, 1fr\) 50px 64px 54px;/,
    '图标 / 名称 / 倍率 / Token / 积分五列定宽');
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-model-title\s*\{[\s\S]{0,200}overflow-wrap:\s*break-word/,
    '长模型名按词折行显示，不省略也不逐字拆开');
  assert.match(injectSource, /usageModelIconHtml\(option \? usageOptionIcon\(option\) : null, modelName, modelId\)/,
    '每行都带图标，图标来自模型目录（option.icon）');
  assert.match(injectSource, /function usageIconMarkup\(node, depth\)/, 'React 图标元素能序列化成静态 SVG');
});

test('模型下拉行：完整名称 + 倍率 + 折扣倒计时，与消息卡同一口径', () => {
  const row = injectSource.slice(
    injectSource.indexOf('function usageModelMenuRow('),
    injectSource.indexOf('function renderUsageModelMenu('),
  );
  assert.match(row, /var body = el\('span', 'wbs-usage-model-pick-body'\);/, '名称与倒计时叠成一列');
  assert.match(row, /nameNode\.title = name;/, '完整名称同时放进 title');
  assert.match(row, /if \(info\.note\) \{[\s\S]{0,200}wbs-usage-model-pick-note/, '折扣倒计时跟着这一行');
  assert.match(row, /usageModelRateText\(info\.meta, \{ rate: info\.rate \}\)/, '倍率与卡片共用同一个格式化函数');
  assert.match(row, /if \(info\.discount && info\.discount\.active\) rateChip\.classList\.add\('is-discount'\)/, '折扣期倍率加高亮');
  assert.match(injectSource, /\.wbs-usage-model-pick-name\{[^']*white-space:normal/, '长模型名折行显示，不省略');
  assert.match(injectSource, /\.wbs-usage-model-pick-note\{/, '倒计时那一行有自己的样式');
});

test('模型列表可选：官方通道缺失时回落到宿主 model.onChange', () => {
  assert.match(injectSource, /function usageSwitchModelTo\(nextId\) \{/, '切模型有统一入口');
  assert.match(injectSource, /if \(official && typeof official\.onModelChange === 'function'\) \{[\s\S]{0,120}official\.onModelChange\(nextId\);/,
    '优先走官方包装好的通道');
  assert.match(injectSource, /var bridge = usageProviderBridge\(\);/, '官方通道缺失时读宿主 provider');
  assert.match(injectSource, /model\.onChange\(\{ id: String\(nextId\), isThinking: isThinking, reasoningEffort: effort \}\);/, '回落通道也带思考档位');
  assert.match(injectSource, /var switched = usageSwitchModelTo\(nextModelId\);/, '点击行就用统一入口切换');
  assert.match(injectSource, /if \(switched\) \{[\s\S]{0,120}syncUsageOfficialViews\(120\)/, '切换成功才补重绘');
});

test('模型列表去重，同一次使用次数保持官方顺序', () => {
  const choices = injectSource.slice(
    injectSource.indexOf('function usageModelChoices('),
    injectSource.indexOf('function usageSwitchModelTo('),
  );
  assert.match(choices, /var seen = Object\.create\(null\);/, '按 id 去重，重复项不再出现');
  assert.match(choices, /if \(seen\[idText\]\) continue;/, '同一模型只保留一条');
  assert.match(choices, /visible\.sort\(function \(a, b\) \{ return \(b\.count - a\.count\) \|\| \(a\.index - b\.index\); \}\);/, '次数降序，同次数按官方顺序');
});

test('没有倍率的模型不会把下拉菜单渲染带崩', () => {
  // 真实故障：宿主只认「免费/无倍率」的模型，info.rate 是 null，
  // 旧实现在 usageModelRateText 里直接 null.toFixed(3) 抛 TypeError；
  // 整张菜单的行渲染中断，只剩一个没定位的 div 挂在 body 末尾（跑到视口外），
  // 表现就是「点模型选择毫无反应」。倍率缺失时必须只返回空串。
  assert.equal(api.usageModelRateText(null, { rate: null }), '', 'null 倍率不出文案');
  assert.equal(api.usageModelRateText(null, { rate: undefined }), '', 'undefined 倍率不出文案');
  assert.equal(api.usageModelRateText(null, { rate: '' }), '', '空串倍率不出文案');
  assert.equal(api.usageModelRateText(null, { rate: 'abc' }), '', '非数字倍率不出文案');
  assert.equal(api.usageModelRateText(null, { rate: 0 }), '免费', '真正的 0 才写免费');
  assert.equal(api.usageModelRateText(null, { rate: 0.06 }), '×0.06', '小数倍率照常显示');
  assert.equal(api.usageModelRateText(null, { rate: 2 }), '×2', '整数倍率不带小数点');
  // 菜单定位放在 finally 里：任何一行出错都不该让菜单停在「已展开但没坐标」的状态。
  assert.match(injectSource, /try \{[\s\S]{0,900}usageModelMenuRow\(entry, entry\.item\.id === activeId, true\)[\s\S]{0,200}finally \{\s*positionUsageModelMenu\(\);/,
    '行渲染异常也要定位菜单');
});

test('下拉菜单要有可读宽度：长模型名按词折行，不逐字拆开', () => {
  // 真实故障：菜单宽度跟着 162px 的触发条走（Math.max(200, rect.width)），
  // 名称样式又是 overflow-wrap:anywhere，DeepSeek-V4.1-Flash 被拆成
  // 「DeepSe/ek-/V4.1-/Flash」四行、单行高 119px，21 个模型几乎没法选。
  assert.match(injectSource, /var width = Math\.min\(Math\.max\(300, Math\.round\(rect\.width\) \+ 120\), 360,/,
    '菜单最小 300px，且比触发条宽，不被 200px 上限压扁');
  assert.doesNotMatch(injectSource, /\.wbs-usage-model-pick-(?:name|note)\{[^}]*overflow-wrap:anywhere/,
    'anywhere 会把英文型号逐字拆开，模型名与倒计时必须只在词边界折行');
  assert.match(injectSource, /\.wbs-usage-model-pick-name\{[^}]*overflow-wrap:break-word/,
    '名称按词折行');
  assert.match(injectSource, /\.wbs-usage-model-pick-note\{[^}]*white-space:nowrap/,
    '折扣倒计时只留一行（完整文案在 title 里）');
  assert.match(injectSource, /\.wbs-usage-model-pick-note\{[^}]*text-overflow:ellipsis/,
    '倒计时过长时省略而不是把行撑成三行');
  // 贴右边界时右对齐触发条，菜单不会被推到视口外或整块盖住小窗。
  assert.match(injectSource, /if \(left \+ width > window\.innerWidth - 8\) left = Math\.round\(rect\.right\) - width;/,
    '右侧溢出时右边界对齐触发条');
});

test('模型图标取自宿主目录的 icon 字段，不再等官方下拉展开后去抓 DOM', () => {
  // 真实故障：图标来源是「官方下拉里第一个 svg」。那一行里通常还有选中对勾
  // （lucide-check 24×24），于是 Hy4 / Kimi 这些行的图标变成一枚大对勾，
  // 而官方下拉压根没展开过的模型（MiniMax、GLM…）只能退回首字母牌。
  // 现在改为读宿主 provider 里每个模型自带的 icon（React 元素），自己序列化。
  const scan = injectSource.slice(
    injectSource.indexOf('function usageScanOfficialModelMeta('),
    injectSource.indexOf('function usageModelMeta('),
  );
  assert.doesNotMatch(scan, /querySelector\('svg'\)/, '下拉里抓到的 svg 往往是对勾，不再采信');
  assert.doesNotMatch(scan, /meta\.icon/, 'DOM 扫描只负责倍率与折扣标签');

  const svg = { type: 'svg', props: {
    width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none',
    children: { type: 'path', props: { d: 'M0 0h16v16H0z', fillRule: 'evenodd', fillOpacity: 0.9 } },
  } };
  const markup = api.usageIconMarkup(svg, 0);
  assert.match(markup, /^<svg width="16" height="16" viewBox="0 0 16 16"/, 'viewBox 原样保留，不能写成 view-box');
  assert.match(markup, /<path d="M0 0h16v16H0z" fill-rule="evenodd" fill-opacity="0.9">/, 'camelCase 属性转成 SVG 连字符写法');

  // 品牌图标组件都是普通函数组件；memo / forwardRef / class 三种包装也都要能拆开。
  function DeepSeekIcon() { return svg; }
  assert.match(api.usageIconMarkup({ type: DeepSeekIcon, props: {} }, 0), /^<svg/,
    '函数组件直接调用后序列化');
  assert.match(api.usageIconMarkup({ type: { type: DeepSeekIcon }, props: {} }, 0), /^<svg/,
    'memo 包一层要往里拆');
  assert.match(api.usageIconMarkup({ type: { render(props, ref) { return svg; } }, props: {} }, 0), /^<svg/,
    'forwardRef 走 render(props, ref)');
  function Cls(props) { this.props = props; }
  Cls.prototype.isReactComponent = true;
  Cls.prototype.render = function () { return svg; };
  assert.match(api.usageIconMarkup({ type: Cls, props: {} }, 0), /^<svg/, 'class 组件 new 出来再取 render()');

  // 只放行 SVG 那一小撮标签与属性：别把宿主任意字符串原样 innerHTML 进页面。
  assert.equal(api.usageIconMarkup({ type: 'script', props: { children: 'alert(1)' } }, 0), '',
    '未知标签一律丢弃');
  assert.doesNotMatch(api.usageIconMarkup({ type: 'path', props: { d: 'M0 0', onclick: 'alert(1)' } }, 0), /onclick/,
    '事件处理属性不进 SVG');
});

test('图标三种来源：官方 CDN 图片、file:// 安装目录图片、内联 SVG；都没有才退首字母', () => {
  const fromUrl = api.usageIconFromOption({ id: 'fast-model', icon: { type: {}, props: { url: 'https://download.codebuddy.cn/model-icon/wb-fast.svg' } } });
  assert.equal(fromUrl && fromUrl.type, 'img', 'ModelIcon 带 url 时直接用图片，不必序列化');
  assert.equal(fromUrl && fromUrl.src, 'https://download.codebuddy.cn/model-icon/wb-fast.svg');

  // Kimi 的图标组件渲染出来是一个 <img src="file://…/assets/kimi-*.svg">，
  // 只认 https 会把这条路径丢掉，于是 Kimi 又变成一个 K。
  const fromFile = api.usageIconFromOption({ id: 'kimi-k3.1-pro', icon: { type: function KimiIcon() {
    return { type: 'img', props: { src: 'file:///E:/WorkBuddy/versions/5.13.0/resources/app.asar/renderer/assets/kimi-DiLyRSiJ.svg', alt: 'Kimi', width: 16 } };
  }, props: {} } });
  assert.equal(fromFile && fromFile.type, 'img');
  assert.ok(fromFile.src.startsWith('file:///') && /kimi-[A-Za-z0-9]+\.svg$/.test(fromFile.src),
    '安装目录里的图标也要能显示');

  assert.equal(api.usageIconFromOption({ id: 'evil', icon: { type: {}, props: { url: 'javascript:alert(1)' } } }), null,
    '非图片协议不当图标用');

  assert.match(api.usageModelIconHtml({ type: 'svg', markup: '<svg viewBox="0 0 16 16"></svg>' }, 'GLM-5.4', 'glm-5.4'),
    /^<i class="wbs-message-usage-model-icon is-svg"><svg /, 'SVG 图标包一层 is-svg');
  assert.equal(api.usageModelIconHtml({ type: 'img', src: 'file:///a.svg' }, 'X', 'x'),
    '<img class="wbs-message-usage-model-icon" src="file:///a.svg" alt="" loading="lazy">',
    '图片图标直接出 img');
  // wb-fast / wb-balanced / wb-primary 是 currentColor 单色 SVG：当 <img> 加载时 SVG 是
  // 独立文档，currentColor 解析成黑色，深色主题下就是一排黑图标。必须改走 mask 才能
  // 跟随所在行的文字色。
  const masked = api.usageModelIconHtml({ type: 'img', src: 'https://download.codebuddy.cn/model-icon/wb-fast.svg' }, '快速', 'wb-fast');
  assert.match(masked, /class="wbs-message-usage-model-icon is-mask"/, '单色档位图标走遮罩');
  assert.match(masked, /--wbs-icon-mask:url\(&quot;https:\/\/download\.codebuddy\.cn\/model-icon\/wb-fast\.svg&quot;\)/,
    '遮罩地址写成自定义属性');
  assert.doesNotMatch(masked, /<img/, '不要再出 img，否则 currentColor 还是黑的');
  // Step 的 favicon 是 #fff 加多色方块的品牌图，遮罩会把它压成单色，必须仍走 img。
  assert.match(api.usageModelIconHtml({ type: 'img', src: 'https://download.codebuddy.cn/codebuddy/ide/model-icons/stepfun-favicon.svg' }, 'Step-5', 'step-5'),
    /^<img /, '彩色品牌图标仍走图片');
  // 遮罩规则本身：颜色必须取 currentColor，不然深色主题还是黑的。
  assert.match(injectSource, /\.wbs-message-usage-model-icon\.is-mask\{[^}]*background-color:currentColor/,
    '遮罩图标用 currentColor 上色');
  assert.match(injectSource, /\.wbs-message-usage-model-icon\.is-mask\{[^}]*mask-image:var\(--wbs-icon-mask\)/,
    '遮罩图标把 SVG 当地遮罩');
  assert.match(api.usageModelIconHtml(null, 'Space-Bunny', 'space-bunny'), />S<\/i>$/,
    '目录里没有图标才退回首字母牌');
});

test('自建模型借用同名标准模型的品牌标，不会一个鲸鱼一个方块', () => {
  // 用户自建的第三方模型（custom-local:kimi-k3.1-pro）宿主只给通用方块图标；
  // 同名的标准模型就在同一个列表里，两行并排时图标不一致很难看。
  const kimi = { type: function KimiIcon() {
    return { type: 'img', props: { src: 'file:///assets/kimi.svg' } };
  }, props: {} };
  const cube = function DefaultCustomIcon() {
    return { type: 'svg', props: { viewBox: '0 0 16 16', children: { type: 'path', props: { d: 'M0 0h4v4H0z' } } } };
  };
  api.ctx.rawModelOptions = [
    { id: 'kimi-k3.1-pro', name: 'Kimi-K3.1-Pro', icon: kimi },
    { id: 'custom-local:kimi-k3.1-pro', name: 'Kimi · kimi-k3.1-pro', icon: { type: cube, props: {} } },
    { id: 'custom-local:no-such-model', name: '未知模型', icon: { type: cube, props: {} } },
  ];
  const borrowed = api.usageOptionIcon(api.ctx.rawModelOptions[1]);
  assert.equal(borrowed && borrowed.type, 'img', '同名的标准模型有品牌标就借过来');
  assert.equal(borrowed && borrowed.src, 'file:///assets/kimi.svg');
  const lonely = api.usageOptionIcon(api.ctx.rawModelOptions[2]);
  assert.equal(lonely && lonely.type, 'svg', '找不到同名标准模型时保留宿主给的通用图标');
  api.ctx.rawModelOptions = [];
});

test('模型目录的 credits 就是官方倍率，写成 x0.35 也要认', () => {
  assert.equal(api.usageFiniteRate('x0.35'), 0.35);
  assert.equal(api.usageFiniteRate('×1.62'), 1.62, '全角乘号同样认');
  assert.equal(api.usageFiniteRate(' x 0.06 '), 0.06);
  assert.equal(api.usageFiniteRate('xabc'), null, '带字母的仍不是倍率');
  assert.equal(api.usageFiniteRate('x128000'), null, 'token 数不会因为带 x 就被当成倍率');

  api.ctx.rawModelOptions = [{ id: 'minimax-m4-catalog', name: 'MiniMax-M4', credits: 'x0.35', icon: null }];
  const info = api.usageModelRowInfo({ modelId: 'minimax-m4-catalog', modelName: 'MiniMax-M4' });
  assert.equal(info.rate, 0.35, '读不到官方下拉时用目录里的 credits');
  assert.equal(info.rateSource, 'official', '目录字段仍是官方口径，不标「参考」');
  assert.equal(api.usageOptionById('minimax-m4-catalog').name, 'MiniMax-M4', '按 id 能回查目录对象');
  api.ctx.rawModelOptions = [];
});
