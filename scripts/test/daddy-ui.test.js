'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const scriptsDir = path.join(root, 'scripts');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8')
  .replace(/^\uFEFF/, '')
  .replace(/\r\n/g, '\n');

const injectSource = read('scripts/inject.js');
const daemonSource = read('scripts/daemon.js');
const daddyUiCss = read('scripts/daddy-ui.css');
const notice = read('NOTICE');

function createInjectBuilder() {
  const start = daemonSource.indexOf('const INJECT_SOURCE_FILES = [');
  const end = daemonSource.indexOf('function injectWidgetManual()', start);
  assert.ok(start > 0 && end > start, '注入组装器必须保持独立边界');
  const cssPath = path.join(scriptsDir, 'daddy-ui.css');
  const reads = [];
  let cssStatOffset = 0;
  const instrumentedFs = {
    ...fs,
    readFileSync(file, encoding) {
      reads.push(path.resolve(String(file)));
      return fs.readFileSync(file, encoding);
    },
    statSync(file) {
      const stat = fs.statSync(file);
      if (path.resolve(String(file)) === cssPath) {
        return { mtimeMs: stat.mtimeMs + cssStatOffset, size: stat.size };
      }
      return stat;
    },
  };
  const sandbox = {
    fs: instrumentedFs,
    path,
    __dirname: scriptsDir,
    ACTUAL_PORT: 19456,
    API_TOKEN: 'test-token',
    DAEMON_VERSION: '0.0.0-test',
    PROFILE: {
      id: 'workbuddy-cn',
      kind: 'workbuddy',
      appName: 'WorkDaddy',
      capabilities: {},
    },
    diagnosticsEnabled: () => false,
    process: { platform: 'win32' },
    HOST: '127.0.0.1',
    rendererBridgeSource: () => '',
    injectionTargetConfig: () => ({ profile: 'workbuddy-cn' }),
    // 安装根解析属于 Windows 运行时发现（见 injection-target.test.js），这里固定返回，
    // 只关心 CSS 的内嵌与缓存签名。
    injectionTrustProfile: () => ({
      id: 'workbuddy-cn',
      kind: 'workbuddy',
      appName: 'WorkDaddy',
      capabilities: {},
    }),
    injectionInstallationRoot: () => '/Applications/WorkBuddy.app',
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(daemonSource.slice(start, end) + [
    'this.__build = buildInjectScript;',
    'this.__files = INJECT_SOURCE_FILES;',
  ].join('\n'), sandbox, { filename: 'daemon-inject.extracted.js' });
  return {
    build: sandbox.__build,
    files: sandbox.__files,
    reads,
    cssPath,
    setCssStatOffset(value) { cssStatOffset = value; },
  };
}

test('daddy UI CSS 自包含，不加载 CDN、字体或远程资源', () => {
  const cssWithoutComments = daddyUiCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(cssWithoutComments, /@import\b/i, '禁止外部样式表');
  assert.doesNotMatch(cssWithoutComments, /url\s*\(/i, '禁止远程或本地 url 资源');
  assert.doesNotMatch(cssWithoutComments, /https?:\/\//i, '运行时不能依赖网络');
  assert.match(daddyUiCss, /--wbs-ui-bg:/, '表面色使用语义令牌');
  assert.match(daddyUiCss, /--wbs-ui-accent:/, '强调色使用语义令牌');
  assert.match(daddyUiCss, /prefers-reduced-motion: reduce/, '尊重减少动态效果偏好');
  assert.match(daddyUiCss, /html\[data-theme="dark"\]/, '覆盖 WorkBuddy 深色主题');
  assert.match(daddyUiCss, /html\.cb-dark/, '覆盖 CodeDaddy 深色主题');
});

test('五套主题只有一份配色来源，正式胶囊与预览共享几何和动效', () => {
  // 配色表在 inject.js 的 USAGE_SLIDER_THEMES 里，applyUsageSliderStyle 把它内联
  // 写到浮层根节点。CSS 里再写一份逐主题规则就会出现「预览翡翠绿、真胶囊紫色」。
  for (const key of ['codex', 'gemini', 'claude', 'deepseek', 'kimi']) {
    assert.match(injectSource, new RegExp(`key:\\s*'${key}'`), `${key} 主题已登记`);
  }
  assert.match(injectSource, /'--wbs-slider-fill':\s*[^,]*theme\.fill/, '填充渐变来自主题表（浅色用同表的 fillLight 变体）');
  assert.match(injectSource, /'--wbs-slider-energy-bg':\s*[^,]*theme\.energy/, '能量层渐变来自主题表');
  assert.match(injectSource, /'--wbs-usage-theme-rail':\s*theme\.rail/, '顶部光束来自主题表');
  assert.doesNotMatch(daddyUiCss, /\[data-usage-slider-style="[a-z]+"\]\s*\{[\s\S]{0,200}--wbs-usage-accent/, 'CSS 不再写第二份主题强调色');
  assert.doesNotMatch(injectSource, /\[data-usage-slider-style="[a-z]+"\] \.wbs-session-usage-(ctx|effort)\{--wbs-slider-fill/, 'CSS 不再写第二份胶囊填充');
  assert.match(daddyUiCss, /height:\s*24px;/, '轨道高度统一为 24px');
  assert.match(daddyUiCss, /width:\s*24px;\s*height:\s*24px;/, '手柄直径等于 24px 轨道高度');
  assert.match(daddyUiCss, /@keyframes wbs-ui-capsule-drift/, '流动交给填充渐变的缓慢漂移');
  assert.doesNotMatch(daddyUiCss, /@keyframes wbs-ui-capsule-sheen/, '胶囊中间不再叠一道亮线');
  assert.doesNotMatch(daddyUiCss, /@keyframes wbs-ui-capsule-flow/, '横向亮带关键帧已删除');
  assert.match(daddyUiCss, /\.wbs-session-usage-slider-sweep[\s\S]{0,60}display:\s*none/, '旧扫光层被强制隐藏');
  // 主题只换颜色：几何、星尘、极光与粒子五套共用，不再按主题删层或改手柄形状。
  assert.match(daddyUiCss, /\.wbs-session-usage-slider-stars\s*\{[\s\S]{0,200}display:\s*block/, '星尘层五套主题共用');
  assert.match(daddyUiCss, /\.wbs-session-usage-slider-stars\s*\{[\s\S]{0,260}overflow:\s*hidden/, '星点不会飘出胶囊圆角');
  assert.match(daddyUiCss, /@keyframes wbs-ui-star-twinkle/, '星尘呼吸动效共用');
  assert.match(daddyUiCss, /\.wbs-session-usage-slider-fill[\s\S]{0,420}animation:\s*wbs-ui-capsule-drift/, '填充自身缓慢漂移');
  assert.doesNotMatch(daddyUiCss, /wbs-session-usage-slider-(?:stars|sparks|ticks)[\s\S]{0,120}display:\s*none !important/, '不再整层隐藏粒子');
  assert.match(daddyUiCss, /\.wbs-message-usage\.wbs-message-usage\s*\{[\s\S]*?font-size:\s*11\.5px;/, '消息指标卡字号随分辨率收放');
  assert.match(daddyUiCss, /\.wbs-message-usage-stat-value\s*\{[\s\S]*?font-size:\s*13px;/, '消息指标数值保持可读');
  assert.match(daddyUiCss, /\.wbs-message-usage\.wbs-message-usage\s*\{[\s\S]*?max-width:\s*min\(100%, clamp\(380px, 34vw, 470px\)\);/, '消息卡宽度收窄并随视口自适应');
  assert.match(daddyUiCss, /\.wbs-message-usage\.wbs-message-usage\s*\{[\s\S]*?padding:\s*9px clamp\(/, '消息卡留白随视口自适应');
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-line\s*\{[\s\S]{0,300}display:\s*grid;[\s\S]{0,300}grid-template-columns:\s*repeat\(4, minmax\(0, 1fr\)\);/, '本轮/会话指标共用四列 1fr 网格，列列对齐且撑满卡片');
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-message-usage-pop\s*\{[\s\S]{0,220}right:\s*0;/, '悬浮层左右贴齐卡片，会话列与本轮列对齐');
  // 数值刷新只上下滚字，不放大：行高与列宽都不动，五列数字始终对齐。
  assert.match(daddyUiCss, /@keyframes wbs-stat-roll-in\s*\{[\s\S]{0,120}translateY\(100%\)/, '新数从下面滚进');
  assert.match(daddyUiCss, /@keyframes wbs-stat-roll-out\s*\{[\s\S]{0,140}translateY\(-100%\)/, '旧数往上滚出');
  assert.doesNotMatch(daddyUiCss, /@keyframes wbs-stat-roll-(in|out)-(up|down)/, '不再按增减分两套方向：统一朝一个方向翻');
  assert.doesNotMatch(daddyUiCss, /\.wbs-stat-cell\.is-down/, '反向滚动的样式与类一并删除');
  assert.doesNotMatch(daddyUiCss, /@keyframes wbs-stat-pop/, '放大脉冲已移除');
  assert.doesNotMatch(daddyUiCss, /\.wbs-stat-pulse/, '放大脉冲的类名与熔断规则一并删除');
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-stat-roll\s*\{[\s\S]{0,240}clip-path:\s*inset\(0\)/, '滚字用 clip-path 裁切，基线不动');
  assert.match(daddyUiCss, /\.wbs-message-usage \.wbs-stat-roll\s*\{[\s\S]{0,240}display:\s*inline-block/, '滚字容器留在行内流里，宽度由新数决定');
  assert.match(daddyUiCss, /\.wbs-stat-roll-from\s*\{[\s\S]{0,160}position:\s*absolute/, '旧数是叠上去的一层，不参与布局');
  assert.match(daddyUiCss, /\.wbs-message-usage-stat-value\s*\{[\s\S]*?font-variant-numeric:\s*tabular-nums/, '数值等宽，滚字时列不抖');
});

test('daemon 把 daddy-ui.css 内嵌一次并纳入缓存签名', () => {
  const builder = createInjectBuilder();
  assert.ok(builder.files.includes('daddy-ui.css'), 'CSS 必须进入注入缓存签名');
  const first = builder.build();
  assert.doesNotMatch(first, /__WBS_DADDY_UI_CSS__/, '占位符必须全部替换');
  assert.equal(first.split('daddy UI surface layer').length - 1, 1, 'CSS 只能进入注入脚本一次');
  assert.match(first, /\.wbs-session-usage-popover\.wbs-session-usage-popover\s*\{/, '正式浮层样式已进入注入脚本');
  assert.doesNotThrow(() => new vm.Script(first), '拼接后的注入脚本必须通过语法解析');
  assert.equal(builder.reads.filter((file) => file === builder.cssPath).length, 1, '首次构建读取一次 CSS');

  builder.setCssStatOffset(1);
  const second = builder.build();
  assert.equal(builder.reads.filter((file) => file === builder.cssPath).length, 2, 'CSS 签名变化后必须重建缓存');
  assert.equal(second, first, '相同内容的重复构建保持输出稳定');
});

test('daddy-ui.css 进入四产品共享运行时清单', () => {
  const profiles = require('../profiles.js');
  assert.ok(profiles.BUILD_RUNTIME_FILES.includes('daddy-ui.css'), '构建清单必须携带独立 UI 层');
  assert.deepEqual(Object.keys(profiles.BUILD_PRODUCTS).sort(), [
    'codebuddy-cn',
    'codebuddy-intl',
    'workbuddy-ai',
    'workbuddy-cn',
  ], '四产品构建矩阵保持完整');
  for (const profileId of Object.keys(profiles.BUILD_PRODUCTS)) {
    assert.ok(profiles.BUILD_RUNTIME_FILES.includes('daddy-ui.css'), `${profileId} 共用同一份 CSS`);
  }
});

test('NOTICE 保留 shadcn、Element Plus 与 Lucide 的完整许可', () => {
  for (const text of [
    'shadcn/ui, MIT License',
    'Copyright (c) 2023 shadcn',
    'Element Plus 2.14.9, MIT License',
    'Copyright (c) 2020-PRESENT Element Plus',
    'Lucide 0.544.0, ISC License',
    'Cole Bemis 2013-2023',
    'Permission to use, copy, modify, and/or distribute this software for any',
  ]) {
    assert.ok(notice.includes(text), `NOTICE 缺少 ${text}`);
  }
  assert.match(notice, /Lucide\s+Contributors 2025/, 'NOTICE 保留 Lucide 贡献者版权行');
  assert.ok(injectSource.includes('var USAGE_ICONS = {'), 'Lucide 图标路径内联在注入脚本中');
  assert.ok(injectSource.includes('var USAGE_ROBOT_SVG = usageIcon(\'bot\');'), '机器人入口使用内联 SVG');
});

test('主题强调色挂到根节点，浮层外的 UI 也跟着主题走', () => {
  assert.match(injectSource, /rootEl\.style\.setProperty\('--wbs-theme-accent', vars\['--wbs-usage-accent'\]\);/,
    '主题强调色写到根节点，暂存/快捷短语不退回默认蓝');
  assert.match(injectSource, /rootEl\.setAttribute\('data-wbs-theme-accent', theme\.key\)/, '根节点同时记下当前主题');
  assert.match(injectSource, /listen\(window, 'wbs-usage-prefs', onUsagePrefsChanged\);[\s\S]{0,260}applyUsageSliderStyle\(\);[\s\S]{0,120}setBuildInterval\(syncConversationUsage, 800\);/,
    '启动即应用一次，关掉小窗也有主题色');
  assert.match(injectSource, /function setWbsUsagePref\(key, value\)[\s\S]{0,400}wbs-usage-prefs/, '换主题会广播，浮层外节点同步变色');
});

test('显示内容与打开方式在深浅色下都适配，不出现白色亮片', () => {
  assert.match(injectSource, /\.wbs-usage-transfer-item\{[^']*background:var\(--wb-bg-popover,#fff\)/, '浅色是白卡片');
  assert.match(injectSource, /\.wbs-usage-transfer-col\{[^']*background:var\(--wb-bg-secondary/, '浅色框底用次级面');
  assert.match(injectSource, /\[data-usage-transfer="off"\] \.wbs-usage-transfer-item\{background:transparent;color:var\(--wb-icon-tertiary/,
    '隐藏框里的条目退成描边 + 灰字');
  assert.match(daddyUiCss, /\.wbs-usage-transfer-col \{[\s\S]{0,160}rgba\(255, 255, 255, \.035\)/, '深色框底换成白薄底，不是一块白底');
  assert.match(daddyUiCss, /\.wbs-usage-transfer-item \{[\s\S]{0,160}rgba\(255, 255, 255, \.07\)/, '深色条目压成半透明');
  assert.match(daddyUiCss, /\.wbs-usage-mode-seg \{[\s\S]{0,120}rgba\(255, 255, 255, \.05\)/, '深色分段轨道不能是白底');
});

test('暂存提示词与快捷短语跟机器人同一种语言', () => {
  assert.match(injectSource, /\.wbs-stash-inline\{[^']*background:transparent;cursor:pointer[^']*color:color-mix\(in srgb,var\(--wbs-theme-accent/,
    '暂存按钮不再是一块主色实心圆，改成透明底 + 主题强调色');
  assert.doesNotMatch(injectSource, /\.wbs-stash-inline\{[^']*background:var\(--wb-button-primary-bg\)/, '不再压主色底盘');
  assert.match(injectSource, /\.wbs-stash-inline:hover\{background:color-mix\(in srgb,var\(--wbs-theme-accent,#4d6bfe\) 11%,transparent\)/,
    'hover 才浮出淡强调色底与内描边');
  assert.match(injectSource, /\.wbs-explore-card\{[^']*border-radius:12px;background:color-mix\(in srgb,var\(--wbs-theme-accent/,
    '快捷短语弹窗与小窗同一套表面语言');
  assert.match(injectSource, /\.wbs-explore-item:hover\{background:color-mix\(in srgb,var\(--wbs-theme-accent/,
    '选项 hover 用主题色而不是灰色块');
  assert.match(injectSource, /\.wbs-explore-insert\{[^']*color:var\(--wbs-theme-accent/, '插入按钮用主题色');
  assert.match(injectSource, /html\.cb-dark \.wbs-explore-card[\s\S]{0,240}rgba\(32,33,38,\.96\)/,
    '深色下整块压暗，只留主题色点缀');
  assert.match(injectSource, /\.wbs-qp-insert-tooltip\{[^']*border-color:color-mix\(in srgb,var\(--wbs-theme-accent/, '插入提示气泡也跟着主题');
});

test('暂存提示词与快捷短语按钮完全跟随主题，不再是一块白胶囊', () => {
  // 真实故障：applyThemeButtonColors() 把发送按钮的 --wb-button-primary-bg 内联到
  // 两枚插件按钮上；WorkBuddy 深色主题里这个变量是白色，于是「暂存提示词 / 快捷短语」
  // 变成两块白胶囊压在深色输入栏上，而且内联样式赢过 .wbs-stash-inline 的透明底。
  const fn = injectSource.slice(
    injectSource.indexOf('function applyThemeButtonColors()'),
    injectSource.indexOf('function positionStash()'),
  );
  assert.ok(fn.length > 0, '配色函数必须还在（供初始化与同步调用）');
  assert.doesNotMatch(fn, /--wb-button-primary-bg|--cb-button-primary/,
    '不能再把宿主主按钮色写进插件按钮');
  assert.doesNotMatch(fn, /\.style\.background\s*=\s*bg|\.style\.color\s*=\s*fg/,
    '不再内联 background/color');
  assert.match(fn, /stashBtn\.style\.background = ''[\s\S]{0,120}exploreBtn\.style\.color = ''/,
    '调用点仍要清掉历史内联样式，旧版本注入过的值才不会残留');
  // 透明底 + 主题强调色图标由 CSS 负责（深浅色都成立）。
  assert.match(injectSource, /\.wbs-stash-inline\{[^']*background:transparent/,
    '两枚按钮的底是透明的，跟随背后输入栏');
  assert.match(injectSource, /\.wbs-stash-inline\{[^']*color:color-mix\(in srgb,var\(--wbs-theme-accent/,
    '图标颜色来自当前主题强调色');
});

test('隐藏「模型选择」真的收起整行，全部隐藏时小窗自动收起', () => {
  // 真实故障：渲染侧确实写了 section.hidden，但 CSS 里 .wbs-session-usage-model 是
  // display:flex，压过 UA 的 [hidden]{display:none}，于是关掉模型选择后整行照旧在。
  assert.match(injectSource, /\.wbs-session-usage-popover \.wbs-session-usage-model\[hidden\]\{display:none\}/,
    '模型选择关掉后整行必须真的消失');
  assert.match(injectSource, /var off = wbsUsagePlacement\('models'\) === 'off';[\s\S]{0,120}section\.hidden = off \|\| !official;/,
    '渲染侧仍按「显示内容」收起模型行');
  // 全部隐藏：窗口里没有任何读数，自动收起，不再留一只空盒子挡会话。
  assert.match(injectSource, /var WBS_USAGE_WINDOW_MODULES = \['context', 'models', 'contextSlider', 'thinkingSlider'\];/,
    '小窗可见模块清单与「显示内容」四项一致');
  assert.match(injectSource, /function closeUsageIfEmpty\(\)[\s\S]{0,420}setUsageDetailOpen\(false\);[\s\S]{0,40}return true;/,
    '空窗收口：没有任何可见模块时真正关闭小窗');
  assert.match(injectSource, /if \(conversationUsage\.configuring \|\| conversationUsage\.closingDetail\) return false;/,
    '设置模式与收起过程中不重复触发');
  assert.match(injectSource, /syncUsageAppearanceControls\(\);[\s\S]{0,220}closeUsageIfEmpty\(\);/,
    '在侧边栏改「显示内容」后立刻判定是否该收起');
  assert.match(injectSource, /if \(!on\) closeUsageIfEmpty\(\);/, '退出设置模式时补一次空窗收口');
  assert.match(injectSource, /var emptyState = el\('div', 'wbs-usage-empty'\);[\s\S]{0,340}显示内容已全部隐藏/,
    '主动点开图标时仍给出可操作说明，而不是留一只空盒子');
  const setModule = injectSource.slice(
    injectSource.indexOf('function setUsageModuleOn('),
    injectSource.indexOf('function usageTransferItem('),
  );
  assert.ok(setModule.length > 0, '显隐开关必须还在');
  assert.doesNotMatch(setModule, /setUsageDetailOpen/, '显隐开关只改偏好，关闭统一走空窗收口');
  // 侧边栏那张「daddy小窗」卡片算小窗的操作面：点它、停它都不收起。
  assert.match(injectSource, /target\.closest\('\.wbs-usage-model-menu'\) \|\| target\.closest\('\.wbs-usage-card'\)/,
    '点侧边栏卡片不算点外部，窗口不跟着关');
  assert.match(injectSource, /var settingsCard = document\.querySelector\('\.wbs-usage-card'\);[\s\S]{0,220}settingsCard\.matches\(':hover'\)/,
    '指针停在卡片上时不自动收起');
});

test('小窗能缩到很小，窄窗内容按容器宽度收口', () => {
  assert.match(injectSource, /USAGE_POPOVER_MIN_WIDTH = 140/, '最小宽度 140px');
  assert.match(injectSource, /USAGE_POPOVER_MAX_WIDTH = 520/, '最大宽度 520px');
  assert.match(injectSource, /container-type:inline-size;container-name:wbs-usage/, '浮层自己就是容器查询的容器');
  assert.match(injectSource, /@container wbs-usage \(max-width:268px\)/, '窄窗一级让位');
  assert.match(injectSource, /@container wbs-usage \(max-width:196px\)/, '极窄窗二级让位');
  assert.match(injectSource, /@container wbs-usage \(max-width:152px\)[\s\S]{0,160}\.wbs-session-usage-copy\{display:none\}/,
    '最窄一档让出复制按钮，标题不被挤成省略号');
  assert.match(injectSource, /\.wbs-usage-empty\[hidden\]\{display:none\}/, '空态也能被 hidden 收起');
  // 高度不再保底 240：小视口里把窗口撑出屏幕，就是「盖住会话」的另一种形态。
  assert.doesNotMatch(injectSource, /maxHeight: Math\.max\(240,/, '高度不再保底 240');
  assert.match(injectSource, /maxHeight: Math\.max\(140,/, '高度下限收到 140');
});

// issue #44 的反馈称「inject.js 漏掉 LOGOUT_SVG，导致注入脚本整体抛错、机器人点不了」。
// 打包期品牌化只替换文案、不会删常量；这里锁住「先声明后引用」，
// 避免以后重构账号页时把唯一一处图标定义丢掉，整段注入在 build 阶段直接抛错。
test('账号页「登录新账号」图标的常量必须先声明再引用', () => {
  const declaration = injectSource.indexOf('var LOGOUT_SVG =');
  const usage = injectSource.indexOf("+ LOGOUT_SVG + '<span>登录新账号</span>");
  assert.ok(declaration > 0, 'LOGOUT_SVG 必须在 inject.js 内声明');
  assert.ok(usage > declaration, 'LOGOUT_SVG 必须先声明、后引用，不能依赖运行期提升');
});
