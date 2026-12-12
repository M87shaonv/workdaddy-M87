'use strict';

// 空会话模型选择、换模型后的窗口/思考同步、入口主题色传播的回归测试。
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

function slice(from, to) {
  const start = injectSource.indexOf(from);
  const end = injectSource.indexOf(to, start);
  assert.ok(start > 0 && end > start, `无法提取 ${from}`);
  return injectSource.slice(start, end);
}

test('空会话只有 model provider 时也能读到模型选项', () => {
  const source = slice('function usageFiberOf(node) {', 'function usageOfficialContext() {');
  const modelFiber = {
    memoizedProps: {
      providers: {
        model: {
          selectedModel: { id: 'm-default', name: '默认模型', supportsReasoning: true },
          options: [
            { id: 'm-default', name: '默认模型', supportsReasoning: true, supportedEfforts: ['low', 'high'] },
            { id: 'm-fast', name: '快速模型', supportsReasoning: false },
          ],
          onChange() {},
        },
      },
    },
    return: null,
  };
  const toolbarNode = { __reactFiber$test: modelFiber };
  const sandbox = {
    document: {
      querySelectorAll(selector) {
        return selector === '[data-cr-input-toolbar]' ? [toolbarNode] : [];
      },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(source + '\nthis.__bridge = usageProviderBridge;', sandbox, { filename: 'usage-provider.extracted.js' });
  const providers = sandbox.__bridge();
  assert.ok(providers && providers.model, '只有 model provider 也必须返回');
  assert.equal(providers.model.options.length, 2, '模型列表完整');
  assert.equal(providers.contextUsage, undefined, '空态不伪造上下文 provider');
});

test('上下文 provider 缺位时仍优先返回带 contextUsage 的完整结果', () => {
  const source = slice('function usageFiberOf(node) {', 'function usageOfficialContext() {');
  const fullFiber = {
    memoizedProps: { providers: { contextUsage: { usageByCategory: {} }, model: { options: [] } } },
    return: null,
  };
  const node = { __reactFiber$test: fullFiber };
  const sandbox = { document: { querySelectorAll: () => [node] } };
  vm.createContext(sandbox);
  vm.runInContext(source + '\nthis.__bridge = usageProviderBridge;', sandbox, { filename: 'usage-provider.extracted.js' });
  const providers = sandbox.__bridge();
  assert.ok(providers.contextUsage, '完整 providers 直接命中');
});

test('空会话没有 contextUsage 时，档位表按模型声明的 supportedContextWindows 展开', () => {
  // 国际版 5.12.x 新建对话里宿主还没有 contextUsage provider，三档窗口只挂在
  // 模型目录的 supportedContextWindows 上。只认 contextWindowControl.lengths
  // 会让滑条退化成「只有一个档位」，空会话因此显示「上下文窗口未知」。
  const source = slice('function usageNumber(value) {', 'function usageEffortLevels(official) {');
  const fiber = {
    memoizedProps: {
      providers: {
        model: {
          options: [{
            id: 'm-flash',
            name: 'Flash',
            supportedContextWindows: [300000, 600000, 1000000],
            defaultContextLength: 300000,
            supportsReasoning: true,
          }],
          selectedModel: { id: 'm-flash', name: 'Flash', supportsReasoning: true, isThinking: true },
          onChange() {},
        },
      },
    },
    return: null,
  };
  const node = { __reactFiber$test: fiber };
  const sandbox = {
    document: {
      querySelectorAll(selector) {
        return selector === '[data-cr-input-toolbar]' ? [node] : [];
      },
    },
    conversationUsage: { domContextWindows: null, domContextWindowsAt: 0, lastEffort: '' },
  };
  vm.createContext(sandbox);
  vm.runInContext(source + '\nthis.__official = usageOfficialContext;', sandbox, { filename: 'usage-official.extracted.js' });
  const official = sandbox.__official();
  assert.ok(official, '空会话也必须给出官方读数，否则滑条只剩「—」占位');
  // 沙箱里造出来的数组属于另一个 realm，先拷回本域再比，避免原型不一致的误报。
  assert.deepEqual(Array.from(official.lengths), [300000, 600000, 1000000], '三档窗口都要进滑条，不能只留当前一档');
  assert.equal(official.selectedLength, 300000, '当前档位取模型默认窗口');
  assert.equal(official.limit, 300000, '上下文分母跟着当前窗口走，与官方面板一致');
});

test('换模型立即作废旧草稿并触发两次重绘', () => {
  assert.match(injectSource, /clearUsageSliderDraft\('context'\);\s*clearUsageSliderDraft\('thinking'\);\s*conversationUsage\.modelSwitchAt = Date\.now\(\);/, '换模型清除上下文档位与思考强度草稿');
  assert.match(injectSource, /conversationUsage\.lastSig = '';\s*var switched = usageSwitchModelTo\(nextModelId\);/, '换模型后强制下一拍重算签名');
  assert.match(injectSource, /syncUsageOfficialViews\(120\);\s*syncUsageOfficialViews\(420\);/, '按宿主回包节奏补两次重绘');
  // 两个渲染器都要忽略刚换模型时的旧草稿值。
  assert.match(injectSource, /Date\.now\(\) - usageNumber\(conversationUsage\.modelSwitchAt\) < 1200\) clearUsageSliderDraft\('context'\)/, '上下文渲染忽略旧模型草稿');
  assert.match(injectSource, /Date\.now\(\) - usageNumber\(conversationUsage\.modelSwitchAt\) < 1200\) clearUsageSliderDraft\('thinking'\)/, '思考强度渲染忽略旧模型草稿');
});

test('换模型按宿主当前思考开关续用，不拿旧快照覆盖', () => {
  assert.match(injectSource, /var liveProviders = usageProviderBridge\(\);/, '换模型时重新读宿主 provider');
  assert.match(injectSource, /var baseThinking = liveSame && liveSelected\.isThinking === false \? false : currentThinking;/, '优先宿主当前思考开关');
  assert.match(injectSource, /var nextOptions = liveModel && Array\.isArray\(liveOptions\) && liveOptions\.length/, '优先宿主当前模型列表');
});

test('宿主侧换模型也会进签名并触发重绘', () => {
  assert.match(injectSource, /official\.modelId \+ ':' \+ \(official\.modelOptions \|\| \[\]\)\.length/, '模型 id 与选项数量进签名');
  assert.match(injectSource, /\(official\.lengths \|\| \[\]\)\.join\(','\)/, '上下文档位表进签名');
  assert.match(injectSource, /\(official\.efforts \|\| \[\]\)\.join\(','\)/, '思考档位表进签名');
  assert.match(injectSource, /\(official\.supportsThinking \? 1 : 0\)/, '思考可用性进签名');
});

test('主题卡片用自身强调色，深色下名称不发黑', () => {
  assert.match(injectSource, /--wbs-usage-accent:' \+ theme\.accent \+ ';--wbs-ui-accent:' \+ theme\.accent/, '每张卡片带自己的强调色变量');
  // 面板挂在 body 上拿不到浮层文字色，必须显式给前景色。
  assert.match(daddyUiCss, /\.wbs-usage-slider-config \.wbs-usage-slider-item-name \{\s*color: var\(--wbs-ui-fg\);/, '主题名使用语义前景色');
});

test('新建对话没有档位表时，上下文窗口也照常显示（锁住的一档）', () => {
  assert.match(injectSource, /host\.setAttribute\('data-has-options', lengths\.length \? '1' : '0'\)/, '上下文滑条标记是否有档位');
  assert.match(injectSource, /section\.setAttribute\('data-has-options', hidden \? '0' : '1'\)/, '思考滑条标记是否可用');
  assert.match(injectSource, /var fallbackLength = usageNumber\(official && \(official\.selectedLength \|\| official\.limit\)\);/,
    '档位表为空时退回当前窗口长度，新对话也能显示上下文窗口');
  assert.match(injectSource, /if \(fallbackLength > 0\) lengths = \[fallbackLength\];/, '补一档，滑条锁在这一档上');
  assert.match(injectSource, /host\.hidden = sliderOff && !conversationUsage\.configuring;/, '只有用户关掉这项才隐藏');
  assert.match(injectSource, /ctx\.hidden = ctxOff && !configuring;/, '可见性不再按档位表是否为空来判');
  assert.doesNotMatch(injectSource, /ctxEmpty/, '空档位表隐藏的死滑条规则已删除');
  assert.match(injectSource, /valueNode\.textContent = '—';/, '连窗口长度都拿不到时留一行只读占位');
  assert.match(injectSource, /think\.getAttribute\('data-has-options'\) === '0' && !configuring/, '思考滑条仍按模型是否支持思考来隐藏');
});

test('宿主数据源缺失时思考强度仍显示只读档位', () => {
  assert.match(
    injectSource,
    /var hidden = \(!!official && !official\.supportsThinking\) \|\| wbsUsagePlacement\('thinkingSlider'\) === 'off';/,
    '拿不到官方数据时不能整块隐藏思考强度'
  );
  assert.match(
    injectSource,
    /stops\.push\(\{ value: 'on', label: '高' \}\);/,
    '没有档位表时补一档「高」，只读满档显示'
  );
});

test('CodeBuddy CN 新版输入区兼容直挂 props 与旧 inputProps 两种形状', () => {
  assert.match(injectSource, /function usageAdaptCodebuddyProviders\(source\)/,
    '新增 CN 输入区适配器');
  assert.match(injectSource, /source\.modelSelector \|\| \(source\.inputProps && source\.inputProps\.modelSelector\)/,
    '同时识别直挂 props 与旧 inputProps');
  assert.match(injectSource, /props\.modelSelector \? props : \(props\.inputProps && props\.inputProps\.modelSelector \? props\.inputProps : null\)/,
    '沿 fiber 链识别两种宿主形状');
  assert.match(injectSource, /selector\.selectedReasoningEffort/,
    '读取 CN 的当前思考强度');
  assert.match(injectSource, /selector\.onEffortPreferenceChange/,
    '思考强度写回走宿主回调');
  assert.match(injectSource, /selector\.onThinkingPreferenceChange/,
    '思考开关写回走宿主回调');
  assert.match(injectSource, /selector\.onContextLengthChange/,
    '上下文窗口写回走宿主回调');
  assert.match(injectSource, /'contextLengths', 'supportedContextWindows'/,
    '上下文档位表同时识别 CN contextLengths 与国际版 supportedContextWindows');
  assert.match(injectSource, /\[data-cb-composer-main\]/,
    'provider 种子加入 CN 输入区锚点');
});

test('CN 模型选择器把 960K 窗口与对象档位翻译成数字 token', () => {
  const source = slice('function usageLengthValue(value) {', 'function usageProvidersFromNode(node) {');
  const sandbox = {
    usageNumber(value) {
      const number = Number(value);
      return isFinite(number) && number >= 0 ? number : 0;
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(source + '\nthis.__adapt = usageAdaptCodebuddyProviders;', sandbox, { filename: 'usage-cn-selector.extracted.js' });
  const calls = [];
  const ctxCalls = [];
  const selector = {
    selectedId: 'hy4flash-free',
    selectedIsThinking: true,
    selectedReasoningEffort: 'high',
    selectedContextLength: '960K',
    selectedModel: {
      id: 'hy4flash-free', name: 'Hy4 flash', supportsReasoning: true,
      isThinking: true, defaultEffort: 'high', supportedEfforts: ['high'],
      maxInputTokens: 960000, maxAllowedSize: 1000000,
    },
    options: [
      { id: 'hy4std', label: 'Hy4', supportsReasoning: true, defaultEffort: 'high', supportedEfforts: ['high'], contextLengths: [{ label: '300K', tokens: 300000 }] },
      {
        id: 'hy4flash-free', label: 'Hy4 flash', supportsReasoning: true, defaultEffort: 'high',
        supportedEfforts: ['high'], defaultContextLength: '300K',
        contextLengths: [{ label: '300K', tokens: 300000 }, { label: '600K', tokens: 600000 }, { label: '960K', tokens: 960000 }],
      },
    ],
    onChange(modelId) { calls.push(modelId); },
    onThinkingPreferenceChange() {},
    onEffortPreferenceChange() {},
    onContextLengthChange(modelId, length) { ctxCalls.push([modelId, length]); },
  };
  const providers = sandbox.__adapt({
    modelSelector: selector,
    contextUsage: { lastTokens: 55058, maxInputTokens: 960000, usageByCategory: { systemPrompt: 969, tools: 9659, conversation: 39132 } },
  });
  assert.ok(providers && providers.model, '直挂 props 也必须返回模型 provider');
  assert.equal(providers.model.selectedModel.id, 'hy4flash-free');
  assert.deepEqual(
    Array.from(providers.contextUsage.contextWindowControl.props.lengths),
    [300000, 600000, 960000],
    '档位表对象转成数字 token'
  );
  assert.equal(providers.contextUsage.contextWindowControl.props.selectedLength, 960000, '960K 解析为 960000');
  assert.equal(providers.contextUsage.maxAllowedSize, 960000, '上限跟当前窗口一致，不取模型硬上限 1M');
  providers.model.onChange({ id: 'hy4std' });
  assert.deepEqual(calls[0], 'hy4std', '换模型只传 modelId，与官方模型行一致');
  providers.model.onContextWindowChange('hy4flash-free', 600000);
  assert.deepEqual(ctxCalls[0], ['hy4flash-free', '600K'],
    'CN 上下文切换传档位标签而不是数字 token（数字会触发模型切换失败）');
});

test('CodeDaddy CN 回答节点参与会话指标卡挂载，并回退读取 fiber 消息', () => {
  assert.match(injectSource, /\.cr-agent\[data-message-id\],\.cb-assistant-message\[data-discussion-message-id\]/,
    '消息卡识别 CN 回答节点');
  assert.match(injectSource, /agents\[ai\]\.getAttribute\('data-message-id'\) \|\|\s*agents\[ai\]\.getAttribute\('data-discussion-message-id'\)/,
    'CN 消息 id 取 data-discussion-message-id');
  assert.match(injectSource, /\[class\*="assistantMessageContent"\]/, '卡片挂在回答正文之后');
  assert.match(injectSource, /\[class\*="chatMessageBottomToolbarWrapper"\]/, '卡片插在操作栏之前');
  assert.match(injectSource, /function usageFiberMessages\(\)/, '新增 fiber 消息读取回退');
  assert.match(injectSource, /var hostElapsedMs = finite\(usage\.elapsedMs\)/, 'CN 缺失 finishedAt 时用 usage.elapsedMs 回退耗时');
  assert.match(injectSource, /finishedAt = startedAt \+ hostElapsedMs/, '用 createTime + elapsedMs 补出完成时间');
  assert.match(injectSource, /hostElapsedMs: finite\(liveUsage\.elapsedMs\) \|\| 0/, '流式速度使用宿主统计耗时');
  assert.match(injectSource, /durationMs: finite\(live\.hostElapsedMs\) \|\| 0/, '流式回合带上宿主耗时避免假高速');
  assert.match(injectSource, /if \(!conversationUsage\.controller && !switchPending\) \{\s*var hostMessages = usageFiberMessages\(\);/, '没有 controller 时每拍直读官方消息');
  assert.match(injectSource, /var surfaceChanged = nextSurfaceId !== prevSurfaceId;/, '会话 id 变化要触发立即刷新');
  assert.match(injectSource, /pendingSwitchAt = Date\.now\(\);/, '切会话时作废旧读数与签名');
  assert.match(injectSource, /querySelector\('\[data-cb-chat-root\]'\) \|\| document\.querySelector\('\.agents-chat-surface'\)/, 'CN 聊天根节点作为 usage 会话兜底');
  assert.match(injectSource, /\.agents-conversation-row\.is-selected\[data-conversation-id\]/, 'CN 选中会话行提供会话 id');
});

test('兼容层识别 CodeBuddy CN 的 is-selected 会话行', () => {
  const compatSource = read('scripts/workbuddy-compat.js');
  assert.match(compatSource, /\.agents-conversation-row\[data-conversation-id\]/, '选中会话查询覆盖 CN 会话行');
  assert.match(compatSource, /\/\(\^\|\\s\)is-selected\(\\s\|\$\)\//, '选中态识别 is-selected');
  assert.match(compatSource, /\[data-conversation-id\]\.is-selected,/, 'legacy 选中查询覆盖 is-selected');
});

test('CodeBuddy CN 的 React Compiler 图标组件在定时器外也能还原为 SVG', () => {
  assert.match(injectSource, /function usageIconCompilerMarkup\(type, props\)/, '新增编译器图标还原');
  assert.match(injectSource, /react\.memo_cache_sentinel/, '按编译器缓存哨兵识别图标组件');
  assert.match(injectSource, /new Function\('W', 'c', 'return \(' \+ source \+ '\)'\)/, '用假编译器运行时重新求值组件');
  assert.match(injectSource, /jsxDEV: function \(tag, attrs\)/, '同时兼容 jsx/jsxs/jsxDEV');
  assert.match(injectSource, /linearGradient: 1, radialGradient: 1, stop: 1/, 'SVG 允许渐变标签');
  assert.match(injectSource, /key === 'gradientUnits' \|\| key === 'gradientTransform'/, 'SVG camelCase 属性不被转成短横线');
  assert.match(injectSource, /var candidates = \[option\.icon, option\.colorIcon\]/, '主图标拿不到时回退 colorIcon');
});

test('CN 生成中锁住上下文窗口，模型切换只传 modelId', () => {
  assert.match(injectSource, /function usageHostStreaming\(\)/, '新增 CN 生成态检测');
  assert.match(injectSource, /props\.isStreaming === 'boolean'/, '从输入组件 props 读 isStreaming');
  assert.match(injectSource, /input\.disabled = locked \|\| !!conversationUsage\.configuring \|\| hostStreaming;/, '生成中禁用上下文滑条');
  assert.match(injectSource, /selector\.onChange\(nextId\);/, '换模型只传 modelId');
  assert.ok(!/selector\.onChange\(nextId, nextThink, nextEffort\)/.test(injectSource), '不再多传思考/强度参数');
});

test('主题强调色铺到机器人入口、模型菜单与样式面板', () => {
  const source = slice('function usageAccentSoft(hex, alpha) {', 'function collapseUsageDetailIfIdle() {');
  const written = [];
  const makeNode = () => ({
    style: { setProperty(name, value) { written.push([this.owner, name, value]); } },
    setAttribute() {},
    querySelector() { return { setAttribute() {} }; },
  });
  const popover = makeNode();
  popover.style.owner = 'popover';
  const launcher = makeNode();
  launcher.style.owner = 'launcher';
  const menu = makeNode();
  menu.style.owner = 'menu';
  const config = makeNode();
  config.style.owner = 'config';
  const conversationUsage = { popover, launcher, modelMenu: menu, sliderConfig: config };
  const sandbox = {
    conversationUsage,
    USAGE_SLIDER_THEMES: [
      { key: 'codex', name: 'Codex', accent: '#10a37f', star: '#d1fae5', fill: 'linear-gradient(90deg,#0f766e,#10a37f)', energy: 'linear-gradient(90deg,#0f766e,#10a37f)', rail: 'linear-gradient(90deg,#064e3b,#10a37f)' },
      { key: 'claude', name: 'Claude', accent: '#d97757', star: '#ffedd5', fill: 'linear-gradient(90deg,#b45309,#d97757)', energy: 'linear-gradient(90deg,#b45309,#d97757)', rail: 'linear-gradient(90deg,#7c2d12,#d97757)' },
    ],
    wbsUsagePref() { return 'claude'; },
    document: {
      documentElement: { getAttribute() { return ''; }, className: '' },
      body: null,
      querySelectorAll() { return []; },
    },
    window: { getComputedStyle() { return { backgroundColor: '' }; } },
  };
  vm.createContext(sandbox);
  vm.runInContext(source + '\nthis.__apply = applyUsageSliderStyle;', sandbox, { filename: 'usage-theme.extracted.js' });
  sandbox.__apply();
  const find = (owner, name) => written.find((item) => item[0] === owner && item[1] === name);
  for (const owner of ['launcher', 'menu', 'config']) {
    assert.equal(find(owner, '--wbs-usage-accent')?.[2], '#d97757', `${owner} 使用当前主题强调色`);
    assert.equal(find(owner, '--wbs-slider-star')?.[2], '#ffedd5', `${owner} 使用当前主题星色`);
    assert.ok(find(owner, '--wbs-usage-accent-soft')?.[2].startsWith('rgba(217,119,87,'), `${owner} 拿到半透明强调色`);
  }
  // 浮层是唯一写全套变量的节点：胶囊填充、能量层、星色、光束、光晕都从这张表派生。
  assert.equal(find('popover', '--wbs-slider-star')?.[2], '#ffedd5', '浮层写入星色');
  assert.equal(find('popover', '--wbs-usage-accent')?.[2], '#d97757', '浮层自己拿强调色，不再由 CSS 按主题给');
  assert.match(find('popover', '--wbs-slider-fill')?.[2] || '', /#b45309/, '胶囊填充与主题表一致');
  assert.match(find('popover', '--wbs-slider-energy-bg')?.[2] || '', /#b45309/, '能量层与主题表一致');
  assert.match(find('popover', '--wbs-usage-theme-rail')?.[2] || '', /linear-gradient/, '顶部光束与主题表一致');
});

test('机器人入口的默认色跟随主题而非固定紫', () => {
  assert.match(daddyUiCss, /html \.wbs-usage-launcher\.wbs-usage-launcher \{[\s\S]{0,420}var\(--wbs-usage-accent/, '入口消费主题变量');
  assert.match(daddyUiCss, /html \.wbs-usage-unit\.is-live \{[\s\S]{0,260}var\(--wbs-usage-accent/, '进行中整块跟随主题');
  assert.doesNotMatch(daddyUiCss, /\.wbs-usage-launcher\.wbs-usage-launcher \{[^}]*#6b7280/, '入口不再写死中性灰');
});

test('标题栏三个图标同尺寸对齐，图钉不靠旋转', () => {
  const block = daddyUiCss.slice(
    daddyUiCss.indexOf('设置 / 图钉 / 复制共用一个 26px 方形图标盒'),
    daddyUiCss.indexOf('/* Robot entry'),
  );
  assert.ok(block.includes('flex: 0 0 26px'), '三个按钮同宽');
  assert.ok(block.includes('height: 26px'), '三个按钮同高');
  assert.ok(block.includes('align-items: center'), '按钮内部图标垂直居中');
  assert.ok(block.includes('line-height: 0'), '去掉行高带来的基线偏移');
  assert.ok(block.includes('grid-area: 1 / 1'), '复制图标两层叠在同一格');
  assert.match(daddyUiCss, /\.wbs-session-usage-title-actions \{[\s\S]{0,160}height: 26px/, '容器高度与按钮一致');
  assert.doesNotMatch(injectSource, /wbs-session-usage-pin\[aria-pressed="true"\] svg\{transform:rotate/, '图钉不再旋转');
});
test('CodeDaddy 主题切换写官方 agents.settings，不再靠 daemon 改 class 冒充', () => {
  assert.match(injectSource, /function wbsApplyOfficialTheme\(id\)/, '新增官方主题桥');
  assert.match(injectSource, /host\.setWidgetState\('agents\.settings', next\)/, '主题写入官方 agents.settings');
  assert.match(injectSource, /if \(id === 'default' \|\| id === 'light'\) return 'light';/, '面板浅色 default 映射官方 light');
  assert.match(injectSource, /return 'follow-ide';/, '跟随系统映射官方 follow-ide');
  assert.match(injectSource, /host\.getWidgetState\('agents\.settings'\)/, '切换前读取官方完整状态再合并');
  const select = slice('function selectTheme(id) {', 'function applyTheme(id) {');
  assert.match(select, /wbsApplyOfficialTheme\(id\)\.then/, '官方桥可用时先走官方切换');
  assert.match(select, /drainThemeApplies\(\);/, '官方桥不可用才退回 daemon');
  const load = slice('function loadOfficialTheme() {', 'function refreshThemeStatus() {');
  assert.match(load, /wbsThemeIdFromOfficial\(info\.state\.theme\)/, '启动时以官方主题为准');
  assert.match(injectSource, /window\.addEventListener\('wbs-host-theme-changed'/, '主题页监听宿主外观变化');
  assert.match(injectSource, /window\.dispatchEvent\(new Event\('wbs-host-theme-changed'\)\)/, '外观镜像广播变化给主题页');
});

test('官方深色标记优先于本地镜像，切回浅色时 body 同步摘掉深色', () => {
  const detect = injectSource.match(/function wbsDetectHostDark\(\) \{[\s\S]*?\n  \}/);
  assert.ok(detect, 'wbsDetectHostDark 必须存在');
  assert.match(detect[0], /data-vscode-theme-kind[\s\S]{0,120}if \(\/dark\/i\.test\(kind\)\) return true;/,
    '先读官方 body 标记，避免镜像的 dark 覆盖官方浅色');
  const sync = injectSource.match(/function wbsSyncHostAppearance\(\) \{[\s\S]*?\n  \}/);
  assert.ok(sync, 'wbsSyncHostAppearance 必须存在');
  assert.match(sync[0], /body\.classList\.toggle\('cb-dark', dark\)/, 'body 深色标记跟随官方');
  const observe = injectSource.match(/function wbsObserveHostAppearance\(\) \{[\s\S]*?\n  \}/);
  assert.ok(observe, 'wbsObserveHostAppearance 必须存在');
  assert.match(observe[0], /wbsHostMirror\.bodyObserver/, '监听官方 body 主题标记变化');
  assert.match(observe[0], /attributes: true, attributeFilter: \['class', 'data-vscode-theme-kind', 'data-vscode-theme-name'\]/, 'body MutationObserver 已挂载');
});

test('CodeDaddy 重连不再由 daemon 强制外观，系统轮询不覆盖官方主题', () => {
  const daemon = read('scripts/daemon.js');
  const restore = daemon.match(/async function restoreSavedTheme\(\) \{[\s\S]*?\n\}/);
  assert.ok(restore, 'restoreSavedTheme 必须存在');
  assert.match(restore[0], /nativeComposer\) \{[\s\S]{0,160}return;/, '重连时官方主题直接生效');
  assert.doesNotMatch(restore[0], /applyThemeByCdp\('system'/, '不再重放 daemon 系统主题');
  assert.match(daemon, /function startSystemThemePolling\(\) \{\s*if \(PROFILE\.capabilities\.nativeComposer\) return;/,
    'CodeDaddy 不做 daemon 系统主题轮询');
});

function adaptSelector(selector) {
  const source = slice('function usageNumber(value) {', 'function usageProvidersFromNode(node) {');
  const sandbox = { document: { querySelectorAll: () => [] } };
  vm.createContext(sandbox);
  vm.runInContext(source + '\nthis.__adapt = usageAdaptCodebuddyProviders;', sandbox, { filename: 'usage-adapt.extracted.js' });
  return sandbox.__adapt({ modelSelector: selector });
}

test('国际版 CodeDaddy 的 supportedContextWindows 展开为多档，回传数字 token', () => {
  const ctxCalls = [];
  const providers = adaptSelector({
    selectedId: 'claude-sonnet-4',
    selectedModel: { id: 'claude-sonnet-4', name: 'Claude Sonnet 4', selectedContextWindow: 300000 },
    options: [{
      id: 'claude-sonnet-4',
      label: 'Claude Sonnet 4',
      supportedContextWindows: [200000, 300000, 1000000],
      selectedContextWindow: 300000,
    }],
    onChange() {},
    onThinkingPreferenceChange() {},
    onEffortPreferenceChange() {},
    onContextLengthChange(modelId, value) { ctxCalls.push([modelId, value]); },
  });
  const control = providers.contextUsage.contextWindowControl;
  assert.deepEqual(Array.from(control.props.lengths), [200000, 300000, 1000000],
    '三档窗口必须全部展开，不能退化成只有当前一档');
  assert.equal(control.props.selectedLength, 300000, '当前档位取宿主的 selectedContextWindow');
  providers.model.onContextWindowChange('claude-sonnet-4', 1000000);
  assert.deepEqual(ctxCalls[0], ['claude-sonnet-4', 1000000], '数字档位回传数字，不能把数字当标签字符串');
});

test('CN contextLengths 与国际版 supportedContextWindows 合并去重，标签仍按 CN 回传', () => {
  const ctxCalls = [];
  const providers = adaptSelector({
    selectedId: 'model-cn',
    selectedModel: { id: 'model-cn', name: 'CN 模型' },
    options: [{
      id: 'model-cn',
      label: 'CN 模型',
      contextLengths: [{ label: '300K', tokens: 300000 }],
      supportedContextWindows: [300000, 1000000],
    }],
    onChange() {},
    onThinkingPreferenceChange() {},
    onEffortPreferenceChange() {},
    onContextLengthChange(modelId, value) { ctxCalls.push([modelId, value]); },
  });
  assert.deepEqual(Array.from(providers.contextUsage.contextWindowControl.props.lengths), [300000, 1000000],
    '两套档位表合并后去重排序');
  providers.model.onContextWindowChange('model-cn', 300000);
  assert.deepEqual(ctxCalls[0], ['model-cn', '300K'], 'CN 档位仍回传标签');
});

test('国际版模型选择器档位从 DOM fiber 补读，并有 1.5 秒缓存', () => {
  const source = slice('function usageNumber(value) {', 'function usageProviderBridge() {');
  const providerProps = {
    provider: {
      selectedModel: { id: 'm-intl' },
      supportedContextWindows: [200000, 1000000],
      selectedContextWindow: 200000,
    },
  };
  const node = { __reactFiber$test: { memoizedProps: providerProps, return: null } };
  const sandbox = {
    conversationUsage: {},
    document: {
      querySelectorAll: (selector) => (String(selector).indexOf('model-selector') >= 0 ? [node] : []),
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(source + '\nthis.__windows = usageDomContextWindows;', sandbox,
    { filename: 'usage-dom-windows.extracted.js' });
  assert.deepEqual(Array.from(sandbox.__windows()), [200000, 1000000], '选择器 fiber 上的多档窗口必须被读到');
  providerProps.provider.supportedContextWindows = [500000];
  assert.deepEqual(Array.from(sandbox.__windows()), [200000, 1000000], '1.5 秒内走缓存，避免每帧回溯 fiber');
});

test('WorkDaddy 的字符串档位表归一成数字，写回仍用宿主原始标签', () => {
  const source = slice('function usageNumber(value) {', 'function usageEffortLevels(official) {');
  const controlCalls = [];
  const provider = {
    contextUsage: {
      contextWindowControl: {
        props: {
          lengths: ['300K', '600K', '1M'],
          selectedLength: '600K',
          onChange(value) { controlCalls.push(value); },
        },
      },
      usageByCategory: {},
      maxAllowedSize: '300K',
    },
    model: {
      selectedModel: { id: 'm1', name: '模型一' },
      options: [{ id: 'm1', name: '模型一' }],
    },
  };
  const node = { __reactFiber$test: { memoizedProps: { providers: provider }, return: null } };
  const sandbox = {
    conversationUsage: {},
    USAGE_PROVIDER_SEEDS: ['[data-cr-input-toolbar]'],
    document: {
      querySelectorAll: (selector) => (selector === '[data-cr-input-toolbar]' ? [node] : []),
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(source + '\nthis.__official = usageOfficialContext;', sandbox,
    { filename: 'usage-official.extracted.js' });
  const official = sandbox.__official();
  assert.deepEqual(Array.from(official.lengths), [300000, 600000, 1000000],
    '字符串档位必须归一成数字，否则显示 0K 且无法提交');
  assert.equal(official.selectedLength, 600000, '选中值也要从字符串解析');
  assert.equal(official.limit, 300000, '官方分母 maxAllowedSize 同样要按 K/M 解析');
  official.onContextWindow(600000);
  assert.deepEqual(controlCalls, ['600K'], '写回控件时用宿主原始标签，不塞数字');
});

test('模型选择器的字符串窗口值也能解析成 token 上限', () => {
  const compat = require('../workbuddy-compat.js');
  const element = {
    __reactFiber$test: {
      memoizedProps: {
        provider: {
          selectedModel: { id: 'm-str', name: '字符串窗口模型' },
          selectedContextWindow: '600K',
          supportedContextWindows: ['300K', '600K'],
        },
      },
      return: null,
    },
  };
  const doc = {
    querySelector: (selector) => (String(selector).indexOf('cr-model-selector') >= 0 ? element : null),
  };
  const state = compat.findModelSelectorState(doc);
  assert.ok(state, '必须读到模型选择器状态');
  assert.equal(state.contextLimit, 600000, '600K 必须解析成 600000，不能是 0');
  assert.deepEqual(Array.from(state.supportedContextWindows), ['300K', '600K'], '窗口档位原样带回');
});

// ── 按模型持久化上下文窗口与思考强度 ──
// 宿主偏好是会话级的：新建会话、切回旧会话都会回到默认（强度默认「高」）。
// 用户给某个模型拨过的档位必须记住，并在切模型/进会话时自动写回。
test('按模型记住窗口与强度：落盘结构、字段清理与档位匹配', () => {
  const source = slice('var USAGE_MODEL_PREFS_KEY', '// 可见列表 = 官方选项去掉用户删除的');
  const store = new Map();
  const sandbox = {
    usageNumber(value) {
      const n = Number(value);
      return isFinite(n) && n > 0 ? n : 0;
    },
    localStorage: {
      getItem(key) { return store.has(key) ? store.get(key) : null; },
      setItem(key, value) { store.set(key, String(value)); },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(
    source + '\nthis.api = { read: readUsageModelPrefs, pref: usageModelPref, remember: rememberUsageModelPref, length: usageModelPrefLength, thinkIndex: usageModelPrefThinkIndex };',
    sandbox,
  );
  const api = sandbox.api;
  api.remember('m-a', { contextLength: 600000, effort: 'max', thinking: true });
  api.remember('m-b', { thinking: false });
  assert.deepEqual(JSON.parse(store.get('wbs-usage-model-prefs-v1')).models['m-a'],
    { contextLength: 600000, effort: 'max', thinking: true }, '窗口、强度、开关都按模型落盘');
  assert.equal(api.length('m-a'), 600000, '窗口按模型读取');
  assert.equal(api.thinkIndex('m-a', [{ value: 'high', label: '高' }, { value: 'max', label: '极致' }]), 1,
    '记住的档位能在当前模型档位表里定位');
  assert.equal(api.thinkIndex('m-a', [{ value: 'high', label: '高' }]), -1,
    '模型不再支持该档位时不硬塞');
  assert.equal(api.thinkIndex('m-b', [{ value: 'off', label: '无' }, { value: 'high', label: '高' }]), 0,
    '关掉思考的偏好映射到「无」');
  api.remember('m-a', { effort: '' });
  assert.equal(api.pref('m-a').effort, undefined, '空串清掉强度');
  assert.equal(api.length('m-a'), 600000, '清强度不影响窗口');
  api.remember('m-a', { contextLength: 0 });
  assert.equal(api.pref('m-a').contextLength, undefined, '0 清掉窗口');
});

function alignSandbox(pref, live, prefModelId = 'm-a') {
  const source = slice('function usageModelPrefAlign(official) {', '// 变更签名：流式期间');
  const calls = [];
  const drafts = [];
  const conversationUsage = { surfaceId: 's1', configuring: false, draggingSlider: '', modelSwitchAt: 0 };
  const sandbox = {
    conversationUsage,
    usageNumber(value) {
      const n = Number(value);
      return isFinite(n) && n >= 0 ? n : 0;
    },
    usageHostStreaming() { return false; },
    usageModelPref(id) { return String(id) === String(prefModelId) ? pref : null; },
    usageThinkStops() {
      if (pref && pref.thinking === false) {
        return { stops: [{ value: 'off', label: '无' }, { value: 'high', label: '高' }], locked: false };
      }
      return { stops: [{ value: 'high', label: '高' }, { value: 'max', label: '极致' }], locked: false };
    },
    usageThinkIndex(official, stops) {
      for (let i = 0; i < stops.length; i++) if (stops[i].value === official.effort) return i;
      return stops.length - 1;
    },
    usageModelPrefThinkIndex(modelId, stops) {
      if (!pref) return -1;
      if (pref.thinking === false) {
        for (let i = 0; i < stops.length; i++) if (stops[i].value === 'off') return i;
        return -1;
      }
      const effort = String(pref.effort || '');
      if (!effort) return -1;
      for (let i = 0; i < stops.length; i++) if (stops[i].value === effort) return i;
      return -1;
    },
    setUsageSliderDraft(kind, value) { drafts.push([kind, value]); },
    usageWindowLabel(value) { return Math.round(value / 1000) + 'K'; },
    usageOfficialContext() { return live; },
    syncUsageOfficialViews(delay) { calls.push(['sync', delay]); },
  };
  vm.createContext(sandbox);
  vm.runInContext(source + '\nthis.align = usageModelPrefAlign;', sandbox);
  return { align: sandbox.align, calls, drafts, conversationUsage };
}

function prefsLive(overrides = {}) {
  const calls = [];
  const live = Object.assign({
    modelId: 'm-a',
    lengths: [300000, 600000],
    selectedLength: 300000,
    efforts: ['high', 'max'],
    isThinking: true,
    effort: 'high',
    canDisableThinking: true,
    onContextWindow(length) { calls.push(['context', length]); },
    onEffort(level) { calls.push(['effort', level]); },
    onThinking(on) { calls.push(['thinking', on]); },
  }, overrides);
  live.calls = calls;
  return live;
}

test('会话或模型变化后按模型自动对齐窗口与强度，同一会话只写一次', () => {
  const live = prefsLive();
  const box = alignSandbox({ contextLength: 600000, effort: 'max', thinking: true }, live);
  box.align(live);
  assert.deepEqual(live.calls, [['context', 600000], ['effort', 'max']],
    '窗口与强度各补写一次，顺序与滑条一致');
  assert.deepEqual(box.drafts, [['context', 600000], ['thinking', 'max']],
    '写回前先落本地草稿，宿主回包期间滑条不回跳');
  assert.deepEqual(box.calls.filter((c) => c[0] === 'sync'), [['sync', 300], ['sync', 900]],
    '补两拍重绘，宿主异步落盘后能刷新');
  assert.equal(box.conversationUsage.officialCacheAt, 0, '作废官方读数缓存');
  live.calls.length = 0;
  box.align(live);
  assert.deepEqual(live.calls, [], '同一会话不重复写宿主');
  box.conversationUsage.surfaceId = 's2';
  box.align(live);
  assert.deepEqual(live.calls, [['context', 600000], ['effort', 'max']],
    '新会话重新对齐，用户不用每开一个会话重拨');
});

test('按模型对齐只写模型支持的档位，关掉思考的偏好也能恢复', () => {
  const unsupported = prefsLive({ lengths: [300000], selectedLength: 300000 });
  const boxA = alignSandbox({ contextLength: 960000, effort: 'max', thinking: true }, unsupported);
  boxA.align(unsupported);
  assert.deepEqual(unsupported.calls.filter((c) => c[0] === 'context'), [],
    '档位表里没有 960K 时不硬写');
  const offLive = prefsLive();
  const boxB = alignSandbox({ thinking: false }, offLive);
  boxB.align(offLive);
  assert.deepEqual(offLive.calls, [['thinking', false]], '记住「关掉思考」时按开关写回');
  const other = prefsLive({ modelId: 'm-other' });
  const boxC = alignSandbox({ contextLength: 600000 }, other);
  boxC.align(other);
  assert.deepEqual(other.calls, [], '别的模型没有记忆就不写');
});

test('换模型时带上该模型记住的思考强度', () => {
  const source = slice('function usageSwitchModelTo(nextId) {', '// 同一会话内观察到的模型变化记一次使用');
  const changes = [];
  const sandbox = {
    conversationUsage: { modelOfficial: null },
    usageProviderBridge() {
      return {
        model: {
          selectedModel: { id: 'm-old', reasoningEffort: 'high', isThinking: true },
          options: [
            { id: 'm-old', supportsReasoning: true },
            { id: 'm-new', supportsReasoning: true, supportedEfforts: ['low', 'max'], canDisableThinking: true },
          ],
          onChange(next) { changes.push(next); },
        },
      };
    },
    usageModelPref(id) { return id === 'm-new' ? { effort: 'max', thinking: true } : null; },
  };
  vm.createContext(sandbox);
  vm.runInContext(source + '\nthis.switchTo = usageSwitchModelTo;', sandbox);
  assert.equal(sandbox.switchTo('m-new'), true);
  assert.deepEqual(JSON.parse(JSON.stringify(changes[0])),
    { id: 'm-new', isThinking: true, reasoningEffort: 'max' },
    '切到新模型时直接用记住的最高档，不落到宿主默认');
});

test('窗口与强度的按模型持久化接入提交、渲染与对齐', () => {
  assert.match(injectSource, /var USAGE_MODEL_PREFS_KEY = 'wbs-usage-model-prefs-v1';/, '按模型持久化使用独立存储键');
  assert.match(injectSource, /rememberUsageModelPref\(official\.modelId, \{ contextLength: length \}\);/, '拖动上下文后按模型落盘');
  assert.match(injectSource, /rememberUsageModelPref\(official\.modelId, \{ thinking: true, effort: stop\.value \}\);/, '拖动思考强度后按模型落盘');
  assert.match(injectSource, /var prefIndex = lengths\.indexOf\(usageModelPrefLength\(official && official\.modelId\)\);/, '宿主值未知时显示记住的窗口');
  assert.match(injectSource, /var prefStop = usageModelPrefThinkIndex\(official\.modelId, stops\);/, '宿主值未知时显示记住的强度');
  assert.match(injectSource, /usageModelPrefAlign\(metrics\.official\);[\s\S]{0,160}renderUsageOverlaySections\(state\);/, '分区渲染前先按模型对齐宿主');
  assert.match(injectSource, /var savedPref = usageModelPref\(nextIdText\);/, '换模型时读取目标模型的记忆');
  assert.match(injectSource, /ledger\.scope !== scope/, '对齐按会话与模型分别记账，切会话会重新对齐');
});

