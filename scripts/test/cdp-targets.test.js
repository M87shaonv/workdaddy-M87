'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { classifyTarget, isTargetForProfile, selectPageTarget, looksLikeWbFamilyTarget } =
  require('../cdp-targets.js');

// Windows 官方客户端自更新后把安装内容放进 versions/<版本>/，页面地址因此多一层。
// 版本号随每次更新变化（四个产品的节奏还各不相同），归属判定只允许「多一层
// versions/<任意段>」，绝不能写死某个版本号。
const AI = { id: 'workbuddy-ai', kind: 'workbuddy', appPath: 'C:\\Users\\me\\AppData\\Local\\Programs\\WorkBuddyAI\\WorkBuddyAI.exe' };
const CN = { id: 'workbuddy-cn', kind: 'workbuddy', appPath: 'C:\\Users\\me\\AppData\\Local\\Programs\\WorkBuddy\\WorkBuddy.exe' };
const IDE = { id: 'codebuddy-cn', kind: 'codebuddy', appPath: 'C:\\Program Files\\CodeBuddy CN\\CodeBuddy CN.exe' };
const IDE_INTL = { id: 'codebuddy-intl', kind: 'codebuddy', appPath: 'C:\\Program Files\\CodeBuddy\\CodeBuddy.exe' };

function page(url, title = '') {
  return { type: 'page', url, title };
}

// 四个产品共用同一套归属判定，安装目录名各自唯一；版本层（versions/<版本>）
// 只能通配，四个产品的更新节奏不同，任何一个写死版本号都会在其更新后掉线。
const INSTALL_MATRIX = [
  ['workbuddy-cn', CN, 'C:/Users/me/AppData/Local/Programs/WorkBuddy', 'resources/app.asar/agentManager.html'],
  ['workbuddy-ai', AI, 'C:/Users/me/AppData/Local/Programs/WorkBuddyAI', 'resources/app.asar/agentManager.html'],
  ['codebuddy-cn', IDE, 'C:/Program Files/CodeBuddy CN', 'resources/app/out/vs/code/electron-sandbox/workbench/workbench.html'],
  ['codebuddy-intl', IDE_INTL, 'C:/Program Files/CodeBuddy', 'resources/app/out/vs/code/electron-sandbox/workbench/workbench.html'],
];

test('四个产品在版本化安装下都仍可归属，且互不认领', () => {
  for (const [id, owner, base, tail] of INSTALL_MATRIX) {
    const versioned = `file:///${base}/versions/9.9.9/${tail}`;
    const flat = `file:///${base}/${tail}`;
    assert.equal(isTargetForProfile(page(versioned), owner), true, `${id} 版本化安装应当可归属`);
    assert.equal(isTargetForProfile(page(flat), owner), true, `${id} 未分层安装应当可归属`);
    for (const [otherId, other] of INSTALL_MATRIX) {
      if (otherId === id) continue;
      assert.equal(isTargetForProfile(page(versioned), other), false, `${id} 的版本化页面不应被 ${otherId} 认领`);
    }
  }
});

test('versioned install keeps the WorkBuddy AI page attributable', () => {
  const url = 'file:///C:/Users/me/AppData/Local/Programs/WorkBuddyAI/versions/5.12.3/resources/app.asar/agentManager.html';
  assert.equal(classifyTarget(url, 'WorkBuddy AI'), 'workbuddy-ai');
  assert.equal(isTargetForProfile(page(url), AI), true);
  assert.equal(isTargetForProfile(page(url), CN), false);
  assert.equal(looksLikeWbFamilyTarget(page(url)), true);
});

test('任何版本号都能命中，不依赖具体版本', () => {
  for (const version of ['5.12.3', '12.0.1', '5.12.3-beta.2', '99.999.999']) {
    const url = `file:///C:/Program%20Files/WorkBuddyAI/versions/${version}/resources/app.asar/agentManager.html`;
    assert.equal(classifyTarget(url, ''), 'workbuddy-ai', version);
  }
});

test('未加版本层的旧安装结构仍然可用', () => {
  const compact = 'file:///C:/Program%20Files/WorkBuddyAI/resources/app.asar/agentManager.html';
  const spaced = 'file:///C:/Program%20Files/WorkBuddy%20AI/resources/app.asar/agentManager.html';
  assert.equal(classifyTarget(compact, ''), 'workbuddy-ai');
  assert.equal(classifyTarget(spaced, ''), 'workbuddy-ai');
  assert.equal(isTargetForProfile(page(compact), AI), true);
});

test('版本层只在 resources/app.asar 之前生效，不放大信任范围', () => {
  const rejected = [
    // 伪装成兄弟目录：WorkBuddyAI 后面必须紧跟 versions/<x> 或 resources
    'file:///C:/Program%20Files/WorkBuddyAI-evil/resources/app.asar/agentManager.html',
    'file:///C:/Program%20Files/WorkBuddyAIX/versions/5.12.3/resources/app.asar/agentManager.html',
    // 版本层必须恰好是 versions/<一段>
    'file:///C:/Program%20Files/WorkBuddyAI/versions/5.12.3/extra/resources/app.asar/agentManager.html',
    // 只认真正的 app.asar 页面，不接受前缀相同的其它文件
    'file:///C:/Program%20Files/WorkBuddyAI/versions/5.12.3/resources/app.asar.evil/agentManager.html',
    'file:///C:/Program%20Files/WorkBuddyAI/versions/5.12.3/resources/app/agentManager.html',
  ];
  for (const url of rejected) {
    assert.equal(classifyTarget(url, ''), null, url);
    assert.equal(isTargetForProfile(page(url), AI), false, url);
  }
});

test('CodeBuddy IDE 与 WorkBuddy 家族互不认领', () => {
  const aiPage = 'file:///C:/Program%20Files/WorkBuddyAI/versions/5.12.3/resources/app.asar/agentManager.html';
  assert.equal(isTargetForProfile(page(aiPage), IDE), false);
  const idePage = 'vscode-file://vscode-app/c:/CodeBuddy%20CN/resources/app/out/vs/code/electron-sandbox/workbench/workbench.html';
  assert.equal(isTargetForProfile(page(idePage, 'CodeBuddy CN'), IDE), true);
  assert.equal(isTargetForProfile(page(idePage, 'CodeBuddy CN'), AI), false);
});

test('设置工具窗让位给会话主页面', () => {
  const main = 'file:///C:/Program%20Files/WorkBuddyAI/versions/5.12.3/resources/app.asar/agentManager.html';
  const settings = main + '?windowAppId=settings';
  const picked = selectPageTarget([page(settings, 'WorkBuddy AI'), page(main, 'WorkBuddy AI')], AI);
  assert.equal(picked.url, main);
});

test('归属判定源码不写死任何版本号', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'cdp-targets.js'), 'utf8');
  // 只允许出现「versions/<任意段>」这种通配；安装路径相关行里一旦出现 x.y.z
  // 形式的字面版本号，就说明又把某一版客户端的目录写死了。
  const installPathLines = source
    .split('\n')
    .filter((line) => /versions|app\.asar|resources/.test(line));
  assert.ok(installPathLines.length > 0);
  for (const line of installPathLines) {
    assert.equal(/\d+\.\d+\.\d+/.test(line), false, line.trim());
  }
  assert.match(source, /versions\\\/\[\^\/\]\+/);
});

// 真机形态回归：CN 客户端装在非默认盘、目录名小写（E:/workbuddy/versions/<ver>），
// 页面标题是 "WorkBuddy"。旧兜底 /^WorkBuddy(?:\s|$)/ 会连 "WorkBuddy AI" 一起吞，
// 于是 AI profile 认领 CN 页面：CN 占着 9222 时国际版启动器直接绑到别人的客户端、
// 还把它写进自己的 cdp-port.json，注入层随后以「不属于可信注入目标」拒绝，国际版起不来。
test('CN 的 Windows 版本化页面只归 CN，AI 不得认领（真机标题形态）', () => {
  const cnUrl = 'file:///E:/workbuddy/versions/5.13.1/resources/app.asar/renderer/index.html?locale=zh-CN';
  const cnPage = page(cnUrl, 'WorkBuddy');
  assert.equal(classifyTarget(cnUrl, 'WorkBuddy'), null, 'CN 的 Windows 路径不是 classify 的强信号，走标题兜底');
  assert.equal(isTargetForProfile(cnPage, CN), true, 'CN 必须认领自己的页面');
  assert.equal(isTargetForProfile(cnPage, AI), false, 'AI 不得认领 CN 的页面');

  const previous = process.env.WBSWITCH_PROFILE;
  process.env.WBSWITCH_PROFILE = 'workbuddy-ai';
  try {
    assert.equal(isTargetForProfile(cnPage, AI), false, '已绑定 AI profile 时也不得靠裸标题认领 CN 页面');
    assert.equal(isTargetForProfile(page(cnUrl, 'WorkBuddy AI'), CN), true, 'CN 目录仍是 CN 的强信号，标题不改变归属');
  } finally {
    if (previous === undefined) delete process.env.WBSWITCH_PROFILE;
    else process.env.WBSWITCH_PROFILE = previous;
  }
});

test('AI 页面在标题兜底下只归 AI，CN 不认领', () => {
  const aiUrl = 'file:///E:/WorkBuddyAI/versions/5.12.4/resources/app.asar/renderer/index.html?locale=zh-CN';
  const aiPage = page(aiUrl, 'WorkBuddy AI');
  assert.equal(isTargetForProfile(aiPage, AI), true);
  assert.equal(isTargetForProfile(aiPage, CN), false);
  assert.equal(isTargetForProfile(page('file:///C:/x/index.html', 'WorkBuddy AI'), CN), false, 'CN 不得认领标题带 AI 的页面');
});

test('AI 预览版落在通用 WorkBuddy 目录时，标题可自证归属', () => {
  // 历史布局：AI 预览版装进 CN 的通用目录，路径无法区分，只能靠标题自证。
  // 这种布局下 CN 也会按目录认领（既有取舍），实际由启动器绑定的 profile 端口消歧。
  const preview = page('file:///C:/Users/me/AppData/Local/Programs/WorkBuddy/versions/9.9.9/resources/app.asar/renderer/index.html', 'WorkBuddy AI');
  const previous = process.env.WBSWITCH_PROFILE;
  process.env.WBSWITCH_PROFILE = 'workbuddy-ai';
  try {
    assert.equal(isTargetForProfile(preview, AI), true, 'AI 预览版仍要能被 AI 认领');
  } finally {
    if (previous === undefined) delete process.env.WBSWITCH_PROFILE;
    else process.env.WBSWITCH_PROFILE = previous;
  }
});
