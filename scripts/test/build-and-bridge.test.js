'use strict';

// 四产品同源的一致性问题：构建清单、包名映射、依赖锁定、桥接边界、版本解析。
// 这些都不是单产品可见功能，漏掉时只在某个平台或某次升级才暴露，因此用静态
// 断言 + 纯函数测试锁住。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
function readSource(...segments) {
  return fs.readFileSync(path.join(root, ...segments), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

const daemonSource = readSource('daemon.js');
const injectSource = readSource('inject.js');
const bridgeSource = readSource('renderer-api-bridge.js');
const accountBridgeSource = readSource('account-bridge.js');
const updateServiceSource = readSource('update-service.js');
const zipScript = readSource('build-win-zip.sh');
const nativeScript = readSource('build-windows-native.ps1');
const profiles = require('../profiles.js');
const { releaseVersion, compareVersions } = require('../update-service.js');

test('构建清单覆盖 daemon 加载的全部运行时模块', () => {
  const required = new Set(
    [...daemonSource.matchAll(/require\('\.\/([^']+)'\)/g)].map((match) => match[1].replace(/^\.\//, ''))
  );
  const missing = [...required].filter((name) => fs.existsSync(path.join(root, name)) && !profiles.BUILD_RUNTIME_FILES.includes(name));
  assert.deepEqual(missing, [], 'daemon 顶层 require 的模块必须全部进入 BUILD_RUNTIME_FILES');
  // macOS 只按清单复制运行时；漏一个模块就是启动即 MODULE_NOT_FOUND。
  assert.ok(profiles.BUILD_RUNTIME_FILES.includes('rotation-plan.js'), 'rotation-plan.js 必须进入构建清单');
});

test('包名映射只有一个来源', () => {
  assert.equal(profiles.packageNameFor('workbuddy-cn'), 'workdaddy');
  assert.equal(profiles.packageNameFor('workbuddy-ai'), 'workdaddyai');
  assert.equal(profiles.packageNameFor('codebuddy-cn'), 'codedaddycn');
  assert.equal(profiles.packageNameFor('codebuddy-intl'), 'codedaddy');
  assert.equal(profiles.packageNameFor('unknown-profile'), '', '未知 profile 返回空串，由调用方决定拒绝');
  // update-service 不能再维护一份自己的映射表。
  assert.match(updateServiceSource, /const \{ PACKAGE_NAMES, packageNameFor \} = require\('\.\/profiles\.js'\);/);
  assert.doesNotMatch(updateServiceSource, /'workbuddy-cn': 'workdaddy'/, '更新服务不得复制包名表');
  // daemon 的三处下载/回退前缀必须统一取 packageNameFor。
  assert.doesNotMatch(daemonSource, /PROFILE\.id === 'workbuddy-ai' \? 'workdaddyai' : 'workdaddy'/, '禁止恢复不完整的包名回退');
  const prefixes = daemonSource.match(/const updatePrefix = \(packageNameFor\(PROFILE\.id\)\) \+ '-';/g) || [];
  assert.equal(prefixes.length, 3, '三处 updatePrefix 都必须使用 packageNameFor');
});

test('ws 依赖锁定版本，且与仓库内 vendored 版本一致', () => {
  const pinned = zipScript.match(/^WS_VERSION="([^"]+)"$/m);
  assert.ok(pinned, '构建脚本必须声明固定的 ws 版本');
  assert.match(zipScript, /npm install "ws@\$\{WS_VERSION\}"/, '补装 ws 必须带版本号');
  assert.doesNotMatch(zipScript, /npm install ws --no-audit/, '禁止无版本安装');
  const vendored = JSON.parse(readSource('node_modules', 'ws', 'package.json')).version;
  assert.equal(vendored, pinned[1], '固定版本必须与 scripts/node_modules/ws 实际版本一致，否则构建会直接失败');
});

test('CodeDaddy 桥接与服务端使用同一请求体上限', () => {
  const bridge = Number((bridgeSource.match(/const MAX_BYTES = (\d+) \* 1024 \* 1024;/) || [])[1]);
  const daemon = Number((daemonSource.match(/const MAX_READ_BODY_BYTES = (\d+) \* 1024 \* 1024;/) || [])[1]);
  assert.ok(bridge > 0 && daemon > 0, '两侧都必须声明上限');
  assert.equal(bridge, daemon, '桥接层不能比 daemon 更早拒绝同一份请求体');
  // 页面取消必须传到 daemon，否则切页后服务端还在读大文件。
  assert.match(bridgeSource, /if \(request\.kind === 'cancel'\) \{/, '桥接层必须处理取消消息');
  assert.match(bridgeSource, /inflight\.delete\(key\); req\.destroy\(new Error\('请求已取消'\)\)/, '取消必须真正中止上游请求');
  assert.match(bridgeSource, /signal\.addEventListener\('abort', abort, \{once:true\}\)/, '页面 AbortSignal 必须转发');
  assert.match(bridgeSource, /kind:'cancel',targetId:id/, '取消消息必须带目标请求 id');
});

test('版本解析复用同一套实现，带产品前缀的 tag 也能解析', () => {
  assert.equal(releaseVersion({ tag_name: 'WorkDaddy-v5.2.0.8' }), '5.2.0.8');
  assert.equal(releaseVersion({ tag_name: 'CodeDaddy-CN-5.2.0.8' }), '5.2.0.8');
  assert.equal(compareVersions('5.2.0.8', 'v5.2.0.7'), 1);
  assert.match(daemonSource, /const latest = releaseVersion\(rel\);/, '更新候选必须使用统一版本解析');
  assert.match(daemonSource, /function semverCompare\(a, b\) \{\s*return compareVersions\(a, b\);/, 'semverCompare 必须委托给 update-service');
  assert.doesNotMatch(daemonSource, /String\(rel\.tag_name \|\| ''\)\.replace\(\/\^v\/i, ''\)/, '禁止保留第二套 tag 解析');
});

test('共享池 reclaim 的 409 结构化信息会被面板消费', () => {
  const start = injectSource.indexOf('function reclaimSharedPoolOwnership()');
  const end = injectSource.indexOf('function renderSessions()');
  assert.ok(start > 0 && end > start, '找不到 reclaimSharedPoolOwnership');
  const body = injectSource.slice(start, end);
  assert.match(body, /payload\.needsClientReconnect === true/, '必须区分「需要重启客户端」');
  assert.match(body, /payload\.recoveryRequired === true/, '必须区分「需要先恢复备份」');
  assert.match(body, /wbs-sess-reclaim-relaunch/, '重启客户端必须是可点击操作');
  assert.match(body, /wbs-sess-reclaim-restore/, '恢复备份必须是可点击操作');
  assert.match(body, /#wbs-sess-restore-backup/, '恢复按钮应复用工具栏已有的恢复备份入口');
});

test('账号互通支持一键全量导入，且单个失败不中断', () => {
  // 批量导入必须是「顺序复制 + 顺序刷新」：并发刷新会给官方接口制造瞬时压力，
  // 而单个备份损坏/过期不应该让整次点击失败。
  assert.match(accountBridgeSource, /async function importAllBridgeAccounts\(/);
  assert.match(accountBridgeSource, /for \(const item of pending\) \{[\s\S]{0,400}await importBridgeAccount\(/);
  assert.match(accountBridgeSource, /if \(pending\.length > limit\)/, '批量导入必须有数量上限');
  assert.match(accountBridgeSource, /importAllBridgeAccounts/, '必须导出批量导入');
  assert.match(daemonSource, /p === '\/api\/accounts\/bridge\/import-all'/, 'daemon 必须提供批量导入接口');
  assert.match(daemonSource, /accountBridge\.importAllBridgeAccounts\(\{/, '接口必须走 account-bridge，不能另写扫描');
  assert.match(injectSource, /data-bridge-all/, '面板必须有「全部导入」按钮');
  assert.match(injectSource, /\/api\/accounts\/bridge\/import-all/, '按钮必须调用批量导入接口');
  assert.match(injectSource, /需重新登录/, '批量结果必须逐类标注，不能只报成功数');
});

test('新功能界面文案不带解释句、括号与句末标点', () => {
  // 低负载卡片与账号导入弹窗是本轮新增的界面：只写是什么、值多少、下一步做什么。
  // 机制解释、引号包裹的分类名、括号补充、省略号、句末句号都不进界面。
  const start = injectSource.indexOf('function openAccountBridgeModal()');
  const end = injectSource.indexOf('function openAccountOrderModal()');
  assert.ok(start > 0 && end > start, '找不到 openAccountBridgeModal');
  const body = injectSource
    .slice(start, end)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(body, /[。！？]/, '界面文案不带句末标点');
  assert.doesNotMatch(body, /[「」“”‘’]/, '界面文案不用引号');
  assert.doesNotMatch(body, /：/, '界面文案不用解释性冒号');
  assert.doesNotMatch(body, /…/, '界面文案不用省略号');
  assert.doesNotMatch(body, /（[^）]*）/, '界面文案不用括号补充');
  assert.doesNotMatch(injectSource, /全部导入（/, '按钮不带括号计数，数量放状态行');
  assert.match(
    injectSource,
    /id="wbs-lite-help">关闭毛玻璃，动画与视频壁纸，后台轮询降低频率</,
    '低负载说明只保留一句'
  );
  assert.match(
    injectSource,
    /'关闭毛玻璃，动画与视频壁纸，后台轮询降低频率': 'Turns off[^']*frequency',/,
    '英文说明同样不带句末句号'
  );
});

test('原生启动器用目录模式编译并带图标资源，便携版 EXE 不能是白纸图标', () => {
  // 传 main.go 走「文件列表」模式：Go 会静默忽略同目录的 rsrc.syso，
  // 编出来的 EXE 没有 RT_GROUP_ICON，解压后只看得到系统默认图标。
  assert.match(zipScript, /GO111MODULE=off/, '启动器必须在 GOPATH 模式下按包目录编译');
  assert.match(zipScript, /-o "\$NATIVE_LAUNCHER" \.\/scripts\/windows-native(?!\/)/, '必须编译包目录而不是 main.go');
  assert.doesNotMatch(zipScript, /-o "\$NATIVE_LAUNCHER" \.\/scripts\/windows-native\/main\.go/, '不能再用文件列表模式编译');
  // 开发脚本也是入口：按 main.go 编译同样会丢掉 rsrc.syso，本地双击的 EXE 会变白纸。
  assert.match(nativeScript, /GO111MODULE = 'off'/, 'build-windows-native.ps1 必须用目录模式编译');
  assert.match(nativeScript, /'\.\/scripts\/windows-native'/, 'build-windows-native.ps1 必须编译包目录而不是 main.go');
  assert.doesNotMatch(nativeScript, /-o \$OutputPath \$source/, 'build-windows-native.ps1 不能再用文件列表模式编译');

  const sysoPath = path.join(root, 'windows-native', 'rsrc.syso');
  assert.ok(fs.existsSync(sysoPath), '缺少 windows-native/rsrc.syso，EXE 会没有图标');
  const syso = fs.readFileSync(sysoPath);
  assert.ok(syso.includes(Buffer.from('.rsrc')), 'rsrc.syso 必须包含 .rsrc 段');

  // 图标换过但 syso 忘了重新生成时，EXE 会显示旧图标：用最大一帧做指纹比对。
  // scripts/WorkDaddy.ico 是构建产物（.gitignore 已排除），干净 clone / CI 只有
  // 仓库内置的版本图标，必须按 build-win-zip.sh 的顺序回退，否则 CI 直接 ENOENT。
  const iconCandidates = [
    path.join(root, '..', 'release', 'WorkDaddy.ico'),
    path.join(root, 'WorkDaddy.ico'),
    path.join(root, 'WorkDaddy-1.2.23.ico'),
  ];
  const iconPath = iconCandidates.find((file) => fs.existsSync(file));
  assert.ok(iconPath, '找不到图标源：release/WorkDaddy.ico、scripts/WorkDaddy.ico、scripts/WorkDaddy-1.2.23.ico 均不存在');
  const iconLabel = path.relative(path.join(root, '..'), iconPath).split(path.sep).join('/');
  const ico = fs.readFileSync(iconPath);
  const frames = ico.readUInt16LE(4);
  let best = null;
  for (let i = 0; i < frames; i += 1) {
    const at = 6 + i * 16;
    const size = ico.readUInt32LE(at + 8);
    const offset = ico.readUInt32LE(at + 12);
    if (!best || size > best.size) best = { size, offset };
  }
  assert.ok(best && best.size > 0, iconLabel + ' 里没有可用帧');
  assert.ok(
    syso.includes(ico.subarray(best.offset, best.offset + best.size)),
    'rsrc.syso 与 ' + iconLabel + ' 不一致：换图标后要重新生成（rsrc -ico <icon> -o windows-native/rsrc.syso）'
  );
});

test('发布脚本给内部函数传参必须与函数声明一致', () => {
  // 曾经给 Invoke-WindowsInstallerBuild 多传了 -Bash，PowerShell 绑定参数时直接抛
  // 「A parameter cannot be found that matches parameter name 'Bash'」，而该错误
  // 只在 CI 出安装包那一步暴露，本地跑便携包完全看不到。
  const source = readSource('build-win-release.ps1').replace(/`\n/g, ' ');

  const declared = new Map();
  for (const match of source.matchAll(/function\s+([A-Za-z][\w-]*)\s*\{\s*param\s*\(/g)) {
    const open = source.indexOf('(', match.index + match[0].length - 1);
    let depth = 0;
    let close = -1;
    for (let i = open; i < source.length; i += 1) {
      if (source[i] === '(') depth += 1;
      else if (source[i] === ')') {
        depth -= 1;
        if (depth === 0) { close = i; break; }
      }
    }
    assert.ok(close > open, '无法解析 ' + match[1] + ' 的参数块');
    const block = source.slice(open + 1, close);
    declared.set(match[1], new Set([...block.matchAll(/\$([A-Za-z_]\w*)/g)].map((m) => m[1].toLowerCase())));
  }
  assert.ok(declared.size >= 2, '没有解析到 build-win-release.ps1 的内部函数');

  const problems = [];
  for (const line of source.split('\n')) {
    const call = line.match(/\b(Invoke-[A-Za-z][\w-]*)\s+(-\S.*)$/);
    if (!call) continue;
    const names = declared.get(call[1]);
    if (!names) continue;
    for (const arg of call[2].matchAll(/(?:^|\s)-([A-Za-z]\w*)/g)) {
      if (!names.has(arg[1].toLowerCase())) {
        problems.push(call[1] + ' 没有参数 -' + arg[1] + '：' + line.trim().slice(0, 90));
      }
    }
  }
  assert.deepEqual(problems, [], '传了未声明的参数，PowerShell 会在运行到那一步时直接失败');
});
// 发布包只带运行期文件：测试、Inno 脚本、Go 源码与构建脚本不能随包分发。
test('build-win-zip.sh 剔除开发资产且保留运行期入口', () => {
  assert.match(zipScript, /for dev_dir in test win windows-native macos-app-shell/);
  assert.match(zipScript, /rm -rf "\$STAGE\/scripts\/\$dev_dir"/);
  assert.match(zipScript, /\/build-\*/);
  assert.match(zipScript, /apply-update\.vbs windows-process-boundary\.ps1 launcher\.cmd/, '运行期入口必须硬校验存在');
});

