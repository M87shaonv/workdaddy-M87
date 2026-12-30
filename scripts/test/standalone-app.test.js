'use strict';

// 独立应用页面：直接复用注入到宿主里的同一份面板脚本，锁定页面壳 安全转义 引导逻辑与守护进程接线。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { renderStandaloneApp, inlineScriptSafe } = require('../standalone-app.js');

const ROOT = path.resolve(__dirname, '..');

function render(overrides) {
  return renderStandaloneApp(Object.assign({
    script: 'window.__panelMarker = 1;',
    appName: 'WorkDaddy',
    version: '5.2.0.21',
    profileName: 'WorkBuddy',
  }, overrides || {}));
}

test('inlineScriptSafe 转义脚本闭合标签且不影响普通代码', () => {
  const out = inlineScriptSafe('var s = "</script><script>alert(1)</script>";');
  assert.ok(!/<\/script/i.test(out));
  assert.ok(out.includes('<\\/script>'));
  assert.equal(inlineScriptSafe('var a = 1 < 2;'), 'var a = 1 < 2;');
});

test('独立应用页面原样内嵌面板脚本并带标题与品牌', () => {
  const html = render({ script: 'window.__panelMarker = 42;' });
  assert.ok(html.startsWith('<!doctype html>'));
  // 原生标题栏显示应用名与版本号
  assert.ok(html.includes('<title>WorkDaddy v5.2.0.21</title>'));
  assert.ok(!html.includes('<title>WorkDaddy</title>'));
  // 页面带产品图标 favicon 标题栏与任务栏显示 WorkDaddy 图标而不是默认地球图标
  assert.ok(html.includes('<link rel="icon" type="image/x-icon" href="/panel/icon.ico">'));
  assert.ok(html.includes('window.__panelMarker = 42;'));
  assert.ok(html.includes('data-wdd-standalone="1"'));
  assert.ok(html.includes('data-wdd-profile="WorkBuddy"'));
});

test('面板脚本里的闭合标签不会破坏页面结构', () => {
  const html = render({ script: 'var a = "</script><script>window.__pwned = 1</script>";' });
  assert.ok(!html.includes('</script><script>window.__pwned'));
  assert.ok(html.includes('<\\/script>'));
  assert.equal((html.match(/<\/script>/g) || []).length, 5, '页面只保留自身五个脚本闭合标签');
});

test('独立应用把已保存主题应用到页面自身 支持深色与免调试端口切换', () => {
  const html = render({ theme: { id: 'dark', resolved: 'dark', dark: true, colors: {} } });
  // 初始主题内联在页面里 首帧即按深色渲染 不再白底
  assert.ok(html.includes('"id":"dark"'));
  // 深浅色沿用宿主官方配色：深色是深灰 #1f1f1f 而不是纯黑 浅色是宿主白底黑字
  assert.ok(html.includes('--wb-bg-primary:#1f1f1f'));
  assert.ok(html.includes('--wb-bg-secondary:#292929'));
  assert.ok(html.includes('--wb-color-text-primary:#ffffff'));
  assert.ok(html.includes('--wb-bg-primary:#ffffff'));
  assert.ok(html.includes('--wb-color-text-primary:#000000'));
  assert.ok(!html.includes('--wb-bg-primary:#0a0a0c'), '深色模式不再使用纯黑底色');
  assert.ok(html.includes('applyWddTheme'));
  assert.ok(html.includes("setAttribute('data-wbs-theme-id'"));
  assert.ok(html.includes("setAttribute('data-theme'"));
  // 轮询主题变化
  assert.ok(html.includes("'/panel/theme'"));
  // 自定义主题色板会合并进令牌
  const custom = render({ theme: { id: 'oled-dark', resolved: 'oled-dark', dark: true, colors: { '--wb-bg-primary': '#010101' } } });
  assert.ok(custom.includes('--wb-bg-primary":"#010101') || custom.includes('"--wb-bg-primary":"#010101"'));
  // 面板铺满整窗时使用主题底色
  assert.ok(html.includes('background:var(--wb-bg-primary,#ffffff) !important'));
  // 毛玻璃主题作用到独立窗口：背景层(图片) + 蒙版层 + 半透明模糊面板 + 低负载模式关闭毛玻璃
  assert.ok(html.includes('html[data-wbs-theme-id="nebula"]'));
  assert.ok(html.includes('id="wdd-bg-layer"'));
  assert.ok(html.includes('id="wdd-mask-layer"'));
  assert.ok(html.includes('--wdd-bg-blur'));
  assert.ok(html.includes('--wdd-panel-alpha') && html.includes('--wdd-panel-blur'));
  assert.ok(html.includes('background:rgba(10,10,12,var(--wdd-panel-alpha,.16)) !important'));
  assert.ok(html.includes('backdrop-filter:blur(var(--wdd-panel-blur,0px)) saturate(1.25) !important'));
  assert.ok(html.includes("setProperty('--wdd-panel-alpha'") && html.includes("setProperty('--wdd-panel-blur'"));
  assert.ok(html.includes('html[data-wbs-lite="1"] #wdd-bg-layer'));
});

test('属性值转义 防止品牌名破坏页面', () => {
  const html = render({ profileName: 'x" onload="alert(1)', appName: '<b>W</b>' });
  assert.ok(!html.includes('onload="alert(1)'));
  assert.ok(html.includes('&quot; onload=&quot;alert(1)'));
  assert.ok(html.includes('&lt;b&gt;W&lt;/b&gt;'));
});

test('页面壳复用同一套面板 只补基础样式与自动展开', () => {
  const html = render();
  // 不重写一套简化面板：页面里没有自建的页签 DOM，只有引导与错误采集
  assert.ok(!html.includes('data-tab="account"'));
  assert.ok(!html.includes('class="tabs"'));
  // 独立应用是整窗面板 不显示悬浮机器人图标 也不存在收起成机器人的状态
  assert.ok(html.includes('html body[data-wdd-standalone="1"] .wbs-root .wbs-fab{display:none !important}'));
  const injectSrc = fs.readFileSync(path.join(ROOT, 'inject.js'), 'utf8');
  assert.ok(injectSrc.includes('if (!open && WDD_STANDALONE) return;'), '独立应用面板始终展开 不收起成悬浮机器人');
  assert.ok(!html.includes('data-wdd-dock-only'), '独立应用不再内置悬浮工具列');
  // 独立应用是整窗应用：面板铺满整个窗口 不再是右下角小面板
  assert.ok(html.includes('html body[data-wdd-standalone="1"] .wbs-root{'));
  assert.ok(html.includes('html body[data-wdd-standalone="1"] .wbs-root .wbs-panel{'));
  assert.ok(html.includes('width:100% !important;height:100% !important'));
  assert.ok(html.includes('border-radius:0 !important'));
  assert.ok(html.includes('workdaddy:panel-open'));
  assert.ok(html.includes('wbs-panel'));
  assert.ok(html.includes('wdd-boot-log'));
  assert.ok(html.includes('__wddStandaloneErrors'));
  // 引导脚本只负责打开面板与展示脚本错误，不调用原生弹窗
  assert.ok(!/\balert\s*\(|\bconfirm\s*\(|\bprompt\s*\(/.test(html));
});

test('守护进程用独立模式构建同一份注入脚本并提供 /panel', () => {
  const src = fs.readFileSync(path.join(ROOT, 'daemon.js'), 'utf8');
  assert.ok(src.includes("require('./standalone-app.js')"));
  const hostGuard = src.indexOf('isAllowedApiHost(req.headers.host)');
  const route = src.indexOf("req.url === '/panel'");
  assert.ok(hostGuard > 0, '缺少入口 Host 校验');
  assert.ok(route > hostGuard, '独立应用路由必须放在 Host 校验之后');
  assert.ok(src.includes('script: buildInjectScript(),'));
  assert.ok(src.includes('renderStandaloneApp({'));
  // 独立应用模式固定为整窗窗口 不再区分宿主注入与 API 传输分支
  assert.ok(src.includes('const STANDALONE_WINDOW = true;'));
  assert.ok(!src.includes("apiTransport: 'fetch'"));
  assert.ok(src.includes('injectScriptCaches'));
  // 面板内嵌 API token：/panel 只接受启动器带来的票据，状态页不再直接链接面板
  assert.ok(src.includes("const PANEL_TICKET_FILE = path.join(DATA_DIR, '.panel-ticket');"));
  assert.ok(src.includes('const PANEL_TICKET = loadPanelTicket();'));
  assert.ok(src.includes('if (!panelTicketMatches(supplied))'));
  assert.ok(!src.includes("req.url === '/panel/window'"), '未鉴权的悬浮窗入口必须删除');
  assert.ok(!src.includes("req.url === '/panel/usage'"), '未鉴权的会话指标入口必须删除');
  assert.ok(!src.includes("req.url === '/panel/messages'"), '未鉴权的消息索引入口必须删除');
  assert.ok(!src.includes("req.url === '/panel/daddy'"), '未鉴权的小窗入口必须删除');
  assert.ok(!src.includes('href="/panel"'), '状态页不能再直接暴露面板入口');
  // 图标路由：标题栏与任务栏图标使用产品 ico
  assert.ok(src.includes("req.url === '/panel/icon.ico'"));
  assert.ok(src.includes("path.join(__dirname, PROFILE.fileBase + '.ico')"));
  assert.ok(src.includes("'Content-Type': 'image/x-icon'"));
  // 独立应用主题：服务端给出保存主题 独立页面免调试端口直接应用
  assert.ok(src.includes('function standaloneThemePayload()'));
  // 内置深色 浅色主题在独立模式下返回宿主官方色板 页面与原生标题栏取同一套颜色
  assert.ok(src.includes('HOST_DARK_COLORS, HOST_LIGHT_COLORS'));
  assert.ok(src.includes("if (id === 'dark') return { id, resolved: 'dark', dark: true, colors: HOST_DARK_COLORS, background: '', mask, blur }"));
  assert.ok(src.includes("if (id === 'default') return { id, resolved: 'default', dark: false, colors: HOST_LIGHT_COLORS, background: '', mask, blur }"));
  assert.ok(src.includes("req.url === '/panel/theme'"));
  // 独立应用毛玻璃：主题接口返回背景图/蒙版/模糊设置 并由面板路由提供背景资源
  assert.ok(src.includes('function standaloneThemeBackground('));
  assert.ok(src.includes("'/panel/theme-background?v='"));
  assert.ok(src.includes('/^\\/panel\\/theme-background(\\?|$)/.test(req.url)'));
  assert.ok(src.includes('function standaloneMaskOpacity('));
  // 独立应用主题设置接口不依赖 CDP：蒙版 模糊 壁纸直接保存并返回已生效
  assert.ok(src.includes('// 独立应用直接由页面轮询 /panel/theme 应用蒙版 不需要 CDP'));
  assert.ok(src.includes('// 独立应用直接由页面轮询 /panel/theme 应用模糊强度 不需要 CDP'));
  assert.ok(src.includes('// 独立应用由页面轮询 /panel/theme 自动换成新背景图 不需要 CDP'));
  // 独立应用文件夹随机壁纸直接把轮换结果写入主题背景文件
  assert.ok(src.includes('// 独立应用没有渲染进程可注入：把轮换到的壁纸直接写进主题背景文件'));
  assert.ok(src.includes('isActive: () => !!(PROFILE.capabilities.theme && STANDALONE_WINDOW && readSavedThemeId() === \'nebula\')'));
  // 独立应用没有调试端口 休眠/切号判断走本机会话文件 并在切号后重启宿主
  assert.ok(src.includes('function workBuddyStandaloneSessionBusy('));
  assert.ok(src.includes('await quitWorkBuddy();') && src.includes('await relaunchWorkBuddy();'));
  // 依赖 DOM 注入的内置弹窗任务不再分发给独立应用
  assert.ok(src.includes("STANDALONE_WINDOW && file === 'close-buddy-popups.json'"));
  assert.ok(src.includes('theme: standaloneThemePayload()'));
  assert.ok(src.includes('function themeStatusSnapshot()'));
  assert.ok(src.includes("return json(res, 200, { ok: true, applied: true, standalone: true, id });"));
});

test('桌面悬浮窗模块 用应用窗口模式打开同一份面板并置顶', () => {
  const win = require('../standalone-window.js');
  assert.equal(win.standaloneWindowUrl(47832), 'http://127.0.0.1:47832/panel?window=1');
  assert.equal(win.standaloneWindowUrl(47832, 'a1b2'), 'http://127.0.0.1:47832/panel?window=1&ticket=a1b2');
  const args = win.buildBrowserArgs({ port: 47832, profileDir: 'C:\\tmp\\wdd-panel-window' });
  assert.ok(args.includes('--app=http://127.0.0.1:47832/panel?window=1'));
  const ticketArgs = win.buildBrowserArgs({ port: 47832, profileDir: 'C:\\tmp\\wdd-panel-window', ticket: 'a1b2' });
  assert.ok(ticketArgs.includes('--app=http://127.0.0.1:47832/panel?window=1&ticket=a1b2'), '启动器必须带上面板票据');
  const ticketDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdd-panel-ticket-'));
  fs.writeFileSync(path.join(ticketDir, '.panel-ticket'), 'c0ffee\n');
  assert.equal(win.readPanelTicket(ticketDir), 'c0ffee', '票据从数据目录读取');
  fs.rmSync(ticketDir, { recursive: true, force: true });
  assert.ok(args.includes('--user-data-dir=C:\\tmp\\wdd-panel-window'));
  assert.ok(args.includes('--window-size=760,700'), '独立应用窗口沿用原来的默认大小 760x700');
  assert.ok(!args.includes('--start-maximized'), '独立应用窗口不再强制最大化铺满整屏');
  // 浏览器查找只返回真实存在的候选
  const found = win.findBrowserExecutable([path.join(ROOT, 'not-exists.exe'), path.join(ROOT, 'profiles.js')]);
  assert.equal(found, path.join(ROOT, 'profiles.js'));
  assert.equal(win.findBrowserExecutable([path.join(ROOT, 'not-exists.exe')]), '');
  // 图标查找只返回真实存在的文件；干净 clone 没有内置图标时返回空串
  const iconDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wdd-icon-')); const iconFile = path.join(iconDir, 'WorkDaddy.ico'); fs.writeFileSync(iconFile, 'ico');
  assert.equal(win.resolveIconPath({ iconPath: iconFile }), iconFile);
  fs.rmSync(iconDir, { recursive: true, force: true });
  assert.equal(win.resolveIconPath({ iconPath: path.join(ROOT, 'not-exists.ico') }), win.resolveIconPath({}));
  const script = win.topmostScriptSource("C:\\tmp\\O'Brien\\WorkDaddy.ico", 47832);
  assert.ok(script.includes('SetWindowPos') && (script.includes('HWND_TOPMOST') || script.includes('[IntPtr](-1)')));
  // 按本次启动的应用地址匹配窗口 不会误改其它产品或测试实例的窗口
  assert.ok(script.includes('--app=http://127.0.0.1:47832/panel?window=1'));
  assert.ok(!script.includes(win.WINDOW_PROFILE_DIR_NAME));
  // 任务栏窗口图标替换为 WorkDaddy 自己的图标（WM_SETICON=0x0080 大小图标各一次）
  assert.ok(script.includes('SendMessage') && script.includes('0x0080') && script.includes("C:\\tmp\\O''Brien\\WorkDaddy.ico") && script.includes('IsWindow'));
  // 置顶脚本只恢复被最小化的窗口 不能把用户最大化的窗口还原成默认大小
  assert.ok(script.includes('IsIconic($win)') && script.includes('ShowWindow($win, 9)'));
  assert.ok(!script.includes('ShowWindow($win, 1)'));
  const encoded = win.encodePowerShellCommand(script);
  assert.equal(Buffer.from(encoded, 'base64').toString('utf16le'), script);
  // 缺少端口或数据目录时明确报错 不启动任何进程
  assert.equal(win.openStandaloneWindow({}).ok, false);
  assert.equal(win.openStandaloneWindow({ port: 47832 }).ok, false);
});

test('启动器在 WorkBuddy 产品走整窗独立应用 不再依赖调试端口注入', () => {
  const src = fs.readFileSync(path.join(ROOT, 'win-launcher.js'), 'utf8');
  assert.ok(src.includes("require('./standalone-window.js')"));
  assert.ok(!src.includes('STANDALONE_APP_MODE'), '四产品统一走独立应用 不再按产品判断');
  const calls = src.split('openStandaloneWindow({ port: UI_PORT, dataDir: DATA_DIR, iconPath:').length - 1;
  assert.ok(calls >= 2, '原生入口与脚本入口都应打开独立应用窗口');
  // 启动器先拉起后台宿主 再打开独立应用窗口 不再等待调试端口或注入
  const nativeBlock = src.slice(src.indexOf('async function nativeStartupMain'), src.indexOf('// ---------- legacy script entry ----------'));
  const openAt = nativeBlock.indexOf('openStandaloneWindow(');
  const hostAt = nativeBlock.indexOf('spawnHostClientInBackground()');
  assert.ok(openAt > 0 && hostAt > 0 && hostAt < openAt, '原生入口应先后台启动宿主再打开独立应用');
  assert.ok(!src.includes('waitForWorkBuddyCdpNative('), '启动器不再等待调试端口');
  assert.ok(!src.includes('injectNowOrPending()'), '启动器不再触发注入');
  const legacyBlock = src.slice(src.indexOf('} else if (require.main === module) (async () => {'));
  const legacyOpenAt = legacyBlock.indexOf('openStandaloneWindow(');
  const legacyHostAt = legacyBlock.indexOf('spawnHostClientInBackground()');
  assert.ok(legacyOpenAt > 0 && legacyHostAt > 0 && legacyHostAt < legacyOpenAt, '脚本入口应先后台启动宿主再打开独立应用');
});

test('原生启动器自己弹出独立应用窗口 不再是额外浏览器窗口', () => {
  const winLauncher = fs.readFileSync(path.join(ROOT, 'win-launcher.js'), 'utf8');
  const skips = winLauncher.split("process.env.WBSWITCH_NATIVE_WINDOW === '1'").length - 1;
  assert.ok(skips >= 2, '原生入口与脚本入口都应识别原生窗口标记并跳过浏览器窗口');
  const goMain = fs.readFileSync(path.join(ROOT, 'windows-native', 'main.go'), 'utf8');
  assert.ok(goMain.includes('"WBSWITCH_NATIVE_WINDOW=1"'), '原生启动器拉起守护进程时应告知跳过浏览器窗口');
  assert.ok(goMain.includes('runStandaloneAppWindow(appDir, profile)'), 'WorkDaddy 系产品由启动器自己弹出原生窗口');
  assert.ok(goMain.includes('activateExistingStandaloneWindow(profile)'), '重复点击启动器应把已有窗口拉到前台');
  const goWindow = fs.readFileSync(path.join(ROOT, 'windows-native', 'window.go'), 'utf8');
  assert.ok(goWindow.includes('webview2.NewWithOptions'), '窗口应由启动器内嵌 WebView2 创建');
  assert.ok(goWindow.includes('SetCurrentProcessExplicitAppUserModelID'), '任务栏按启动器自身身份显示');
  assert.ok(goWindow.includes('standaloneAppUserModelID'), '任务栏身份按产品区分');
  assert.ok(goWindow.includes('profileFromLauncherBaseName(filepath.Base(exe)) == profile'), '启动器文件名与产品一致时对齐固定快捷方式的路径身份');
  assert.ok(goWindow.includes('"WorkDaddy.Launcher." + profile'), '同一 exe 切换产品时按 profile 独立分组');
  assert.ok(goWindow.includes('ExtractIconExW') && goWindow.includes('wmSetIcon'), '窗口图标取启动器自身图标');
  assert.ok(goWindow.includes('isStandaloneAppProfile'));
  // 面板宽度默认 720 最小可缩到 520 高度默认 600 最小 460 超出工作区时收窄 宽高都会记住
  assert.ok(/standaloneWindowWidth\s+= 720/.test(goWindow) && /standaloneWindowHeight\s+= 600/.test(goWindow) && /standaloneMinWidth\s+= 520/.test(goWindow) && /standaloneMinHeight\s+= 460/.test(goWindow) && goWindow.includes('workW > 0 && width > workW') && goWindow.includes('workH > 0 && height > workH'), '超出工作区时收窄');
  assert.ok(goWindow.includes('window-size.json') && goWindow.includes('savedStandaloneWindowSize') && goWindow.includes('saveStandaloneWindowSize') && goWindow.includes('saveStandalonePanelPosition') && goWindow.includes('func standalonePanelSize(profile string, dpi int32, work windowRect)') && goWindow.includes('standalonePanelSize(standaloneWindowProfile, dpi, work)') && goWindow.includes('standalonePanelMinTrackSize'), '面板宽度高度与位置按产品保存与读取 由系统拖拽调整并限制最小尺寸');
  assert.ok(goWindow.includes('json:"panelPlaced"') && goWindow.includes('json:"robotPlaced"') && goWindow.includes('loadStandaloneWindowPrefs') && !goWindow.includes('maximize-toggle') && !goWindow.includes('swMaximize'), '不再提供最大化 记住面板位置与机器人位置');
  const closeBlock = goWindow.slice(goWindow.indexOf('func standaloneBeginClose('), goWindow.indexOf('// standaloneRequestQuit'));
  const startupBlock = goWindow.slice(goWindow.indexOf('func runStandaloneAppWindow('));
  assert.ok(goWindow.includes('case wmClose:') && closeBlock.includes('saveStandaloneWindowSize') && closeBlock.includes('saveStandalonePanelPosition') && closeBlock.includes('procKillTimer') && closeBlock.includes('procUnhookWinEvent') && closeBlock.includes('standaloneRemoveTrayIcon'), '关闭时保存高度与位置 停止前台轮询并移除托盘图标');
  assert.ok(startupBlock.includes('standaloneWindowMode = standaloneModeRobot') && startupBlock.includes('standalonePlaceRobot()') && startupBlock.includes('standaloneSyncRobotWindowGeometry()'), '默认以悬浮机器人形态启动并按记住的锚点摆放');
  assert.ok(startupBlock.includes('standaloneAddTrayIcon(robotHandle)') && startupBlock.includes('standalonePresenceTimerID') && startupBlock.includes('standaloneApplyPresence()'), '启动时注册托盘图标并开始轮询宿主前台状态');
  assert.ok(!goWindow.includes('standaloneWindowPinned') && !goWindow.includes('pin-toggle'), '图钉手动静止置顶已由宿主前台自动置顶取代');
  assert.ok(goWindow.includes('scheduleStandaloneWindowSizeSave') && !goWindow.includes('__wddSetWindowMaximized'), '面板尺寸由系统缩放后防抖保存 不再同步最大化状态');
  // 双窗口原生模型：面板窗口真实可缩放 机器人透明小窗只画机器人 不再用固定大窗加窗口区域模拟尺寸
  assert.ok(/standaloneTitlebarButtonCount\s+= 2/.test(goWindow) && /standaloneMinHeight\s+= 460/.test(goWindow) && goWindow.includes('Width:  uint(panelWidth)') && goWindow.includes('Height: uint(panelHeight)') && goWindow.includes('Center: false'));
  assert.ok(goWindow.includes('installStandaloneWindowHook'), '需要接管窗口过程处理拖动缩放 托盘 最小化与关闭');
  assert.ok(!goWindow.includes('procSetWindowRgn') && !goWindow.includes('standaloneEnsureSurface') && !goWindow.includes('applyStandaloneWindowRegion') && goWindow.includes('func standalonePanelRectForRobot(') && goWindow.includes('func standalonePanelMinTrackSize('), '窗口尺寸由系统原生拖拽改变 展开位置按机器人位置计算');
  // 悬浮机器人 宿主前台自动置顶与系统托盘的详细行为见 standalone-robot-tray.test.js 这里锁定启动器接线
  assert.ok(goWindow.includes('standaloneRobotWindowSize  = 57') && goWindow.includes('procDwmEnableBlurBehindWindow') && goWindow.includes('wsExToolWindow') && goWindow.includes('setStandaloneToolWindow'));
  assert.ok(goWindow.includes('case "expand":') && goWindow.includes('case "minimize", "collapse":') && goWindow.includes('wmSysCommand') && goWindow.includes('scMinimize'), '最小化与收起为悬浮机器人走同一路径');
  assert.ok(goWindow.includes('func standaloneHostForeground(') && goWindow.includes('procSetTimer.Call') && goWindow.includes('wmTimer') && goWindow.includes('standaloneApplyPresence()'));
  assert.ok(goWindow.includes('type notifyIconData struct') && goWindow.includes('procShellNotifyIconW.Call(nimAdd') && goWindow.includes('registerStandaloneTaskbarCreatedMessage') && goWindow.includes('TaskbarCreated'));
  // 自绘标题栏：最小化即收起为悬浮机器人 与关闭两个按钮 标题栏与边缘由启动器按系统命中处理
  assert.ok(goWindow.includes('wmNcCalcSize') && goWindow.includes('wmNcHitTest'), '接管非客户区实现自绘标题栏');
  assert.ok(goWindow.includes('standaloneTitlebarHeight') && goWindow.includes('standaloneTitlebarButtonWidth'));
  assert.ok(goWindow.includes('func standalonePanelHitTest(') && goWindow.includes('return htCaption') && !goWindow.includes('standaloneHitTest('), '标题栏与四边四角缩放由启动器按坐标返回系统命中码');
  assert.ok(goWindow.includes('standaloneWindowAction') && goWindow.includes('wddWindowAction'), '页面标题栏按钮调用窗口操作');
  assert.ok(goWindow.includes('func startNativeWindowLoop(') && goWindow.includes('standaloneRobotPointerDown()') && goWindow.includes('standaloneRobotCaptionClick('), '页面按下后交给系统原生拖动循环 松手位移过小算单击');
  assert.ok(goWindow.includes('style &^= wsMaximizeBox') && goWindow.includes('if command == scMaximize {'), '去掉最大化按钮 不响应最大化');
  // 面板窗口真实可缩放：最小尺寸由 WM_GETMINMAXINFO 限制 缩放结束保存尺寸与位置
  assert.ok(goWindow.includes('case wmGetMinMaxInfo:') && goWindow.includes('info.MinTrackSize.X = minW') && goWindow.includes('case wmExitSizeMove:') && goWindow.includes('saveStandaloneWindowSize(standaloneWindowProfile)'), '系统拖拽缩放限制最小尺寸 结束时保存宽高与位置');
  assert.ok(goWindow.includes('standaloneUIDispatch = panelWV.Dispatch'), '页面脚本执行派发回 UI 线程');
  assert.ok(goWindow.includes('enablePerMonitorDPI') && goWindow.includes('SetProcessDpiAwarenessContext'), '进程需按显示器 DPI 感知 自适应缩放');
  assert.ok(goWindow.includes('standalonePanelSize') && goWindow.includes('standalonePanelRectForRobot') && goWindow.includes('scaledStandaloneDimension') && goWindow.includes('primaryWorkArea'), '面板宽度高度按记住的值换算 以机器人位置为基准展开');
  assert.ok(goWindow.includes('standalonePanelRectForRobot(standaloneRobotRect, width, height, dpi, work, standaloneRobotDockSide())') && goWindow.includes('saveStandalonePanelPosition(standaloneWindowProfile, standalonePanelRect)'), '展开时机器人位置不变并记住面板位置');
  assert.ok(goWindow.includes('if !ok || !prefs.RobotAutoDockSet {') && goWindow.includes('prefs.RobotAutoDockSet = true'), '自动贴边默认关闭 用户手动切换后记住');
  assert.ok(goWindow.includes('wmDpiChanged'), '跨屏 DPI 变化时重算固定宽度与高度');
  // 窗口顶部标题栏跟随面板主题：深色主题不再保留浅色标题栏
  assert.ok(goWindow.includes('DwmSetWindowAttribute') && goWindow.includes('applyTitleBarTheme'), '原生窗口需按主题设置标题栏深浅色');
  assert.ok(goWindow.includes('dwmwaUseImmersiveDarkMode') && goWindow.includes('dwmwaCaptionColor'), '深色主题设置深色标题栏并染成主题色');
  assert.ok(goWindow.includes('hostDarkCaptionColor') && goWindow.includes('#1f1f1f'), '标题栏兜底颜色与宿主深色一致 不用纯黑');
  assert.ok(goWindow.includes('systemUsesDarkApps') && goWindow.includes('/panel/theme') && goWindow.includes('watchWindowTheme'), '跟随系统主题 轮询主题接口 面板切换主题后标题栏同步变化');
  assert.ok(goWindow.includes('applyTitleBarTheme(panelHandle, initialTheme)'), '创建窗口时先应用当前主题再显示');
  assert.ok(goWindow.includes('procIsIconic') && goWindow.includes('procShowWindow.Call(hwnd, swRestore)'), '重复点击启动器只在窗口最小化时恢复 不改变最大化或调整过的窗口');
  assert.ok(!goWindow.includes('--start-maximized') && goWindow.includes('standaloneWindowWidth)+","+strconv.Itoa(standaloneWindowHeight)'), '回退浏览器窗口沿用同一默认尺寸 不强制最大化');
  // 依赖已 vendor 离线可构建 构建脚本使用模块模式与 vendor
  assert.ok(fs.existsSync(path.join(ROOT, 'windows-native', 'go.mod')) && fs.existsSync(path.join(ROOT, 'windows-native', 'vendor')));
  assert.ok(fs.readFileSync(path.join(ROOT, 'build-windows-native.ps1'), 'utf8').includes('-mod=vendor') && fs.readFileSync(path.join(ROOT, 'build-win-zip.sh'), 'utf8').includes('-mod=vendor'));
  assert.ok(fs.existsSync(path.join(ROOT, 'windows-native', 'go.mod')) && fs.existsSync(path.join(ROOT, 'windows-native', 'vendor')));
});

test('启动器带动宿主客户端启动 且不阻塞独立应用窗口', () => {
  const src = fs.readFileSync(path.join(ROOT, 'win-launcher.js'), 'utf8');
  // 独立应用分支会派发后台宿主启动任务 原生入口与脚本入口都要调用
  assert.ok(src.includes('function spawnHostClientInBackground()'));
  const dispatches = src.split('spawnHostClientInBackground();').length - 1;
  assert.ok(dispatches >= 2, '原生入口与脚本入口都应派发后台宿主启动任务');
  assert.ok(src.includes("'--standalone-host-only'"), '后台宿主启动入口');
  assert.ok(src.includes('function ensureHostClientForStandalone()'));
  assert.ok(src.includes('function launchWorkBuddyHost('));
  // 独立应用模式正常启动宿主 不带调试端口参数
  const hostBlock = src.slice(src.indexOf('function launchWorkBuddyHost('), src.indexOf('async function ensureHostClientForStandalone()'));
  assert.ok(hostBlock.includes('getClientLaunchArgs'));
  assert.ok(hostBlock.includes('getWorkBuddyLaunchEnv'));
  assert.ok(!hostBlock.includes('remote-debugging-port'), '独立应用模式不需要给宿主加远程调试端口');
  assert.ok(hostBlock.includes("args.push('--inspect=127.0.0.1:' + PROFILE.nativeDebugPort)"), 'CodeDaddy 主进程需带原生认证端口 WorkBuddy 不带');
  assert.ok(src.includes('nativeWorkBuddyRunning()'), '宿主已在运行时不重复启动');
});

test('构建清单登记独立应用与悬浮窗模块', () => {
  const profiles = fs.readFileSync(path.join(ROOT, 'profiles.js'), 'utf8');
  const block = /const BUILD_RUNTIME_FILES = \[([\s\S]*?)\];/.exec(profiles);
  assert.ok(block, '未找到 BUILD_RUNTIME_FILES');
  assert.ok(["'standalone-app.js'", "'standalone-window.js'"].every((name) => block[1].includes(name)), 'BUILD_RUNTIME_FILES 缺少独立应用模块');
  assert.ok(["'usage-analytics.js'", "'usage-collector-ca.pem'"].every((name) => block[1].includes(name)), 'BUILD_RUNTIME_FILES 缺少统计模块与固定 CA');
  assert.ok(!block[1].includes("'standalone-usage.js'"), '已删除的用量模块不应再进入构建清单');
  assert.ok(!block[1].includes("'standalone-panel.js'"), '不应残留旧独立面板模块');
  // 分发打包校验覆盖独立应用与统计固定 CA
  const winZip = fs.readFileSync(path.join(ROOT, 'build-win-zip.sh'), 'utf8');
  assert.ok(winZip.includes('standalone-app.js standalone-window.js') && winZip.includes('usage-collector-ca.pem'), 'Windows 便携包校验缺少独立应用或固定 CA');
  const linuxDeb = fs.readFileSync(path.join(ROOT, 'build-linux-deb.sh'), 'utf8');
  assert.ok(linuxDeb.includes('cp scripts/*.pem "$COMMON_SCRIPTS/"') && linuxDeb.includes('usage-collector-ca.pem$'), 'Linux deb 未收集或校验统计固定 CA');
  const workflow = fs.readFileSync(path.join(ROOT, '..', '.github', 'workflows', 'release-windows.yml'), 'utf8');
  assert.ok(workflow.includes("'scripts/standalone-app.js'") && workflow.includes("'scripts/usage-collector-ca.pem'"), '发布工作流未校验独立应用与固定 CA');
});

test('独立应用已删除悬浮工具列 版本号显示在原生标题栏', () => {
  const html = render();
  // 独立应用不再内置悬浮工作列与 daddy/指标浮层
  assert.ok(!html.includes('id="wdd-dock"') && !html.includes('id="wdd-usage-pop"') && !html.includes('id="wdd-messages-pop"') && !html.includes('wddDockResize'));
  assert.ok(!html.includes("fetch('/panel/usage'") && !html.includes("fetch('/panel/messages'"));
  // 顶部双栏合并：原生标题栏已显示应用名 独立面板去掉重复的品牌头
  assert.ok(html.includes('html body[data-wdd-standalone="1"] .wbs-root .wbs-panel .wbs-head{display:none !important}'));
  // 版本号放在原生标题栏 不在页签栏额外绘制
  assert.ok(!html.includes('.wbs-tabs::after'));
  const inject = fs.readFileSync(path.join(ROOT, 'inject.js'), 'utf8');
  // 独立应用无法注入宿主：移除增强页签与依赖宿主页面的主题设置卡 灵感/快捷短语按钮
  assert.ok(inject.includes('CAPS.enhance === false || WDD_STANDALONE'));
  assert.ok(inject.includes("themePane.querySelectorAll('#wbs-text-shadow-card, .wbs-usage-card, .wbs-message-usage-card')") && !inject.includes("'.wbs-fab-settings, #wbs-text-shadow-card"), '独立应用保留悬浮机器人外观设置卡');
  assert.ok(!inject.includes("'.wbs-fab-settings, .wbs-wallpaper-card,"), '独立应用毛玻璃需要恢复壁纸与设置卡');
  assert.ok(inject.includes('var wallpaperCard ='));
  // 独立应用登录统一走宿主登录页：单按钮 + 二次确认说明登录流程与效果
  assert.ok(inject.includes('// 独立应用无法注入宿主 登录统一走宿主登录页 只保留一个登录方式 用二次确认说明流程与效果'));
  assert.ok(inject.includes('wbs-login-standalone-desc'));
  assert.ok(inject.includes('新账号会自动加入账号列表并成为当前账号') && inject.includes('原账号仍保留在列表中 可随时在账号卡片上点切换切回'));
  assert.ok(inject.includes('stashBtn.remove();') && inject.includes('exploreBtn.remove();'));
  // 独立应用没有宿主输入框 暂存提示词卡片同样隐藏
  assert.ok(inject.includes('if (WDD_STANDALONE) { if (card) card.hidden = true; return Promise.resolve(); }'));
  // 独立应用主题页签不再提供接管主题与跟随系统 主题始终由独立窗口自己接管
  assert.ok(inject.includes('var ALLOWED_THEMES = (function () {') && inject.includes("if (WDD_STANDALONE) return ['default', 'dark', 'nebula'].concat(lightDark);"));
  assert.ok(inject.includes('themeTakeover: true,') && inject.includes('sessState.themeTakeover = true;'));
  assert.ok(!inject.includes('CAPS.panelAppearance'));
  // 依赖注入的拾取元素 元素检查 让宿主创建任务与安全评估入口在独立应用移除
  assert.ok(inject.includes("automationPane.querySelectorAll('#wbs-auto-pick, #wbs-auto-create')"));
  assert.ok(inject.includes('var autoPickBtn = automationPane.querySelector'));
  assert.ok(inject.includes("WDD_STANDALONE ? '' : '<button type=\"button\" class=\"wbs-auto-review\""));
  assert.ok(inject.includes('if (WDD_STANDALONE && piPickBtn) { piPickBtn.remove(); piPickBtn = null; }'));
  assert.ok(inject.includes('if (!WDD_STANDALONE && piPickBtn) {'));
  // 关于页说明改为统一功能清单并移除加粗徽标 依赖宿主监听的日志卡保持移除
  assert.ok(inject.includes('多账号备份 自动化任务 会话同步 存储占用 资源分配同步 账号与配置存储本机 不上传任何账号数据'));
  assert.ok(!inject.includes('wbs-about-badge'));
  assert.ok(inject.includes("if (!WDD_STANDALONE) acRenderMonitorLogModal();"));
  const daemon = fs.readFileSync(path.join(ROOT, 'daemon.js'), 'utf8');
  assert.ok(daemon.includes("req.url === '/panel/version'"), '独立应用原生标题栏读取版本号');
  assert.ok(!daemon.includes("req.url === '/dock'"));
  assert.ok(!daemon.includes('dockOnly: true'));
  // 启动器不再创建独立悬浮工作列窗口
  const goWindow = fs.readFileSync(path.join(ROOT, 'windows-native', 'window.go'), 'utf8');
  assert.ok(!goWindow.includes('runFloatingDockWindow') && !goWindow.includes('spawnFloatingDock'));
  assert.ok(!goWindow.includes('wddDockResize') && !goWindow.includes('dockCmd'));
  assert.ok(goWindow.includes('func fetchWindowVersion(') && goWindow.includes('/panel/version'), '原生标题栏显示版本号');
  assert.ok(goWindow.includes('windowTitle += " v" + version'));
  // 窗口置顶跟随宿主前台状态自动切换 重复点击启动器按标题前缀找回已有窗口
  assert.ok(goWindow.includes('hwndNoTopmost') && goWindow.includes('hwndTopmost') && goWindow.includes('standaloneHostForeground'), '宿主前台时置顶 切走后取消置顶');
  assert.ok(goWindow.includes('func findStandaloneWindow(') && goWindow.includes('strings.HasPrefix(title, prefix+" v")'));
  // 页面自绘标题栏：最小化即收起为悬浮机器人 与关闭两个按钮 不再有最大化按钮
  const titleHtml = render();
  assert.ok(titleHtml.includes('id="wdd-titlebar"'));
  assert.ok(titleHtml.includes('id="wdd-tb-min"') && titleHtml.includes('id="wdd-tb-close"') && !titleHtml.includes('wdd-tb-collapse'));
  assert.ok(!titleHtml.includes('wdd-tb-max') && !titleHtml.includes('maximize-toggle'), '标题栏不再提供最大化按钮');
  assert.ok(!titleHtml.includes('wdd-tb-pin') && !titleHtml.includes('pin-toggle'), '图钉手动静止置顶已被宿主前台自动置顶取代');
  assert.ok(titleHtml.includes('title="最小化"') && titleHtml.includes('title="关闭"') && titleHtml.includes("call('minimize')") && !titleHtml.includes("call('hide-to-tray')"), '标题栏最小化按钮收起为悬浮机器人');
  assert.ok(titleHtml.includes('html.wdd-native-titlebar body[data-wdd-standalone="1"] .wbs-root{top:36px !important;height:calc(100vh - 36px) !important}'), '面板内容铺满窗口 扣除 36px 自绘标题栏');
  // 面板窗口是系统原生可缩放窗口：标题栏与边缘命中交由启动器处理 页面不再绘制缩放把手或用固定大窗模拟几何
  assert.ok(titleHtml.includes('wddWindowAction') && titleHtml.includes('wdd-native-titlebar') && !titleHtml.includes('id="wdd-robot"') && !titleHtml.includes('wdd-resize-handles'), '面板页不再包含机器人小窗内容与页面缩放把手');
  // 窗口操作只传一个参数：5.2.0.23 启动器只接受 1 个参数 运行时更新后仍沿用旧启动器 多传会被拒绝为 function arguments mismatch
  assert.ok(titleHtml.includes('try { return action(name); }') && !titleHtml.includes("action(name, '')"), '标题栏窗口操作单参数调用 兼容旧版启动器');
  assert.ok(!titleHtml.includes('panel-drag-start') && !titleHtml.includes('panel-resize-start') && !titleHtml.includes('__wddSetGeometry') && !titleHtml.includes('wddGeometry'), '页面不再承担拖动缩放与几何计算');
  // 背景蒙版 / 背景毛玻璃设置行样式：标题说明与百分比一行 滑杆独占下一行 带填充进度
  const injectSrcForSlider = fs.readFileSync(path.join(ROOT, 'inject.js'), 'utf8');
  assert.ok(injectSrcForSlider.includes('wbs-mask-head') && injectSrcForSlider.includes('--wbs-slider-pct') && injectSrcForSlider.includes('::-webkit-slider-thumb') && injectSrcForSlider.includes('-webkit-appearance:none'));
  assert.ok(titleHtml.includes('<title>WorkDaddy v5.2.0.21</title>'));
  const goMain = fs.readFileSync(path.join(ROOT, 'windows-native', 'main.go'), 'utf8');
  assert.ok(!goMain.includes('--wdd-dock') && !goMain.includes('runFloatingDockWindow'));
});
