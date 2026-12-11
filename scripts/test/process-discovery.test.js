'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

// Windows 客户端的安装目录可以带中文（本机实测 D:\工具\WorkBuddy\...）。进程发现脚本的
// 输出必须是 UTF-8，否则 Node 侧解码成替换字符、realpath 失败，整条解析链会误判为
// 「没有客户端在运行」，注入安装根退回不存在的默认路径并拒绝注入。
function readSource(name) {
  return fs.readFileSync(path.join(__dirname, '..', name), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

test('原生进程查询强制 UTF-8 输出，中文安装目录不会被解码成替换字符', () => {
  const boundary = require('../windows-process-boundary.js');
  const helper = path.win32.join('D:\\工具\\WorkDaddy\\scripts', 'windows-process-boundary.ps1');
  const command = boundary.buildNativeProcessQuery(helper, 'Get-CimInstance Win32_Process');
  assert.match(command, /^\[Console\]::OutputEncoding=\[System\.Text\.Encoding\]::UTF8; /, '首句必须先切 UTF-8 输出编码');
  assert.ok(command.includes("D:\\工具\\WorkDaddy\\scripts\\windows-process-boundary.ps1"), '辅助脚本路径必须原样带入');
  assert.ok(command.trimEnd().endsWith('ConvertTo-Json -Compress -Depth 4'), '仍需输出单行 JSON');
  assert.doesNotMatch(command, /[\r\n]/, '单条 -Command 不能换行，否则 PowerShell 解析失败');
});

test('daemon 的注册表发现是机会性的：查询失败不得中断客户端路径解析', () => {
  const daemon = readSource('daemon.js');
  const resolver = daemon.match(/function resolveWorkBuddyBinary\(\)[\s\S]*?\n}\n/);
  assert.ok(resolver, 'resolveWorkBuddyBinary 必须存在');
  // 本机 HKCU/HKLM 的 App Paths 未注册时 PowerShell 以 exit=1 结束：这类失败只能当
  // 「没发现」，不能抛错，否则便携安装 / 自定义盘符的机器上注入与账号操作一起失效。
  assert.match(resolver[0], /const psCmd = \(cmd\) => \{\s*\/\/[\s\S]*?try \{\s*return execFileSync\('powershell'/,
    '注册表查询必须包在 try/catch 内并返回空串');
  assert.match(resolver[0], /catch \(_\) \{\s*return '';\s*\}/, '查询失败要降级为空结果');
});

test('注入安装根按实际运行的客户端目录解析，显式配置的 target 不受影响', () => {
  const daemon = readSource('daemon.js');
  const fn = daemon.match(/function injectionTrustProfile\(\)[\s\S]*?\n}\n/);
  assert.ok(fn, 'injectionTrustProfile 必须存在');
  assert.match(fn[0], /PROFILE\.customTarget \|\| PROFILE\.configuredTarget/, '显式 target 必须直接沿用配置');
  assert.match(fn[0], /resolveWorkBuddyBinary\(\)/, '安装根必须来自已校验的运行主程序');
  assert.match(fn[0], /installRoot: root/, '解析结果要以 installRoot 覆盖缺省 appPath');
  // 两端（daemon 校验 + 页面内守卫配置）必须用同一份派生 profile，否则页面守卫会
  // 拿旧安装根否掉自己的面板接口。
  assert.match(daemon, /isTrustedInjectionUrl\(current\.url, injectionTrustProfile\(\)\)/);
  assert.match(daemon, /JSON\.stringify\(injectionTargetConfig\(trustProfile\)\)/);
  assert.match(daemon, /injectionInstallationRoot\(trustProfile\)/, '安装根必须参与注入脚本缓存键');
});

// profiles.js 的 binaryNames 是「实体进程名」的唯一来源：Electron 真正的进程是同目录的
// WorkBuddy-app.exe，WorkBuddy.exe 只是不响应 CDP 的启动桩。安全边界里的
// ALLOWED_WORKBUDDY_PROCESS_NAMES 决定哪些可执行文件允许进入退出/重启/切号等破坏性路径；
// 两者一旦不同步，filterVerifiedWindowsProcesses 会把合法实体进程判成非家族二进制，
// safeClientRunning() 又把它吞成 null，「一键恢复」只能回 409「无法确认客户端进程状态」。
test('安全边界的进程家族名单覆盖 profiles.js 的全部实体进程名', () => {
  const boundary = require('../windows-process-boundary.js');
  const { PROFILES } = require('../profiles.js');
  const allowed = boundary.ALLOWED_WORKBUDDY_PROCESS_NAMES;
  assert.ok(allowed instanceof Set, 'ALLOWED_WORKBUDDY_PROCESS_NAMES 必须导出为 Set');
  for (const profile of Object.values(PROFILES)) {
    for (const name of profile.binaryNames || []) {
      assert.ok(allowed.has(String(name).toLowerCase()),
        `profile ${profile.id} 的实体进程 ${name} 必须在 ALLOWED_WORKBUDDY_PROCESS_NAMES 内`);
    }
  }
});

// 官方安装版（非便携版）把 WorkBuddy.exe 启动桩放在安装根，真正持有窗口与 CDP 的
// WorkBuddy-app.exe 放在 <安装根>\versions\<版本>\ 下。它们属于同一次安装，
// 用目录等值比较会把“客户端正在运行”判成另一安装目录，恢复备份等破坏性路径
// 只能回 409「无法确认 WorkBuddy 是否在运行」。
test('启动桩与 versions 子目录实体进程判定为同一次安装', () => {
  const boundary = require('../windows-process-boundary.js');
  const stub = 'D:\\HRSoftstore\\Install\\WorkBuddy\\WorkBuddy.exe';
  const app = 'D:\\HRSoftstore\\Install\\WorkBuddy\\versions\\5.12.3\\WorkBuddy-app.exe';
  assert.equal(boundary.sameWindowsInstall(stub, app), true, '父子目录必须视为同一次安装');
  assert.equal(boundary.sameWindowsInstallPath(
    'D:\\HRSoftstore\\Install\\WorkBuddy',
    'D:\\HRSoftstore\\Install\\WorkBuddy\\versions\\5.12.3'
  ), true);
  assert.equal(boundary.sameWindowsInstall(stub, 'D:\\Other\\WorkBuddy\\WorkBuddy.exe'), false, '不同安装根必须拒绝');
  assert.equal(boundary.sameWindowsInstall(stub, 'D:\\HRSoftstore\\Install\\WorkBuddyX\\WorkBuddy.exe'), false,
    '同名前缀（WorkBuddy 与 WorkBuddyX）不是同一次安装');
  assert.equal(boundary.sameWindowsInstall(stub.toUpperCase(), stub), true, '大小写不敏感');
  assert.equal(boundary.sameWindowsInstallPath('D:\\a\\b\\', 'D:\\A\\B'), true, '尾部分隔符不影响比较');
});

// 用真实临时目录构造「启动桩 + versions/<v>/ 主程序」，验证进程归属过滤：
// 同安装通过、异目录与同名前缀目录拒绝、同安装多实体不误判为多个安装。
test('进程归属过滤接受同一次安装的版本化实体进程', { skip: process.platform !== 'win32' }, () => {
  const boundary = require('../windows-process-boundary.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workdaddy-install-'));
  try {
    const installRoot = path.join(tmp, 'WorkBuddy');
    const versionDir = path.join(installRoot, 'versions', '5.12.3');
    const otherRoot = path.join(tmp, 'Other', 'WorkBuddy');
    const prefixRoot = path.join(tmp, 'WorkBuddyX');
    for (const dir of [versionDir, otherRoot, prefixRoot]) fs.mkdirSync(dir, { recursive: true });
    const stub = path.join(installRoot, 'WorkBuddy.exe');
    const app = path.join(versionDir, 'WorkBuddy-app.exe');
    const foreignApp = path.join(otherRoot, 'WorkBuddy-app.exe');
    const prefixApp = path.join(prefixRoot, 'WorkBuddy-app.exe');
    for (const file of [stub, app, foreignApp, prefixApp]) fs.writeFileSync(file, '');
    const processes = [
      { ProcessId: 11, Name: 'WorkBuddy.exe', ExecutablePath: stub },
      { ProcessId: 12, Name: 'WorkBuddy-app.exe', ExecutablePath: app },
      { ProcessId: 13, Name: 'WorkBuddy-app.exe', ExecutablePath: app },
      { ProcessId: 14, Name: 'WorkBuddy-app.exe', ExecutablePath: foreignApp },
      { ProcessId: 15, Name: 'WorkBuddy-app.exe', ExecutablePath: prefixApp },
    ];
    // 与 daemon / 启动器一致：PROFILE_BINARY_NAMES 是全部小写的进程名集合。
    const names = new Set(['workbuddy.exe', 'workbuddy-app.exe']);
    const verified = boundary.filterVerifiedWindowsProcesses(stub, processes, fs.realpathSync.native, names);
    assert.deepEqual(verified.map((item) => item.ProcessId), [11, 12, 13],
      '只接受同一次安装的启动桩与版本目录实体进程');
    const running = boundary.selectRunningProfileBinary(names, processes.slice(0, 3), fs.realpathSync.native);
    assert.equal(path.win32.basename(running), 'WorkBuddy.exe', '同安装多实体时选安装根的启动桩');
    assert.throws(
      () => boundary.selectRunningProfileBinary(names, [processes[0], processes[3]], fs.realpathSync.native),
      /多个安装目录/,
      '真正的第二个安装目录仍必须失败关闭'
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 修复点必须在 daemon / 启动器的真实代码里，而不是只存在于边界模块：
// 任何一处漏掉都会让那条路径继续回「无法确认 / 另一安装目录」。
test('同安装判定与进程名白名单接入 daemon 与启动器的校验路径', () => {
  const daemon = readSource('daemon.js');
  // 记录路径与运行安装的比较已收敛到 selectProfileBinary：官方安装包按运行安装继续，
  // 企业版自定义目标仍失败关闭，两条语义都必须来自同一个边界函数。
  assert.ok(daemon.includes('selectProfileBinary({'),
    'daemon 的记录路径必须按同一次安装比较');
  assert.ok(daemon.includes("configuredTarget.clientType === 'official' || !recordsOwnData"),
    '没有自有数据根的旧 target 只能当位置记录，不能按数据边界失败关闭');
  assert.ok(daemon.includes('runningBin && !sameWindowsInstall(runningBin, envBin)'),
    'daemon 环境变量路径必须按同一次安装比较');
  assert.ok(!daemon.includes('PROFILE.customTarget ? PROFILE_BINARY_NAMES : null'),
    '官方 profile 也必须传进程名白名单');
  assert.ok(daemon.includes('binary, enumeration.processes, fs.realpathSync.native, PROFILE_BINARY_NAMES'),
    'daemon 验证进程时必须传入完整进程名白名单');
  assert.ok(daemon.includes('[running] 无法确认客户端运行状态'),
    'safeClientRunning 必须留下探测失败原因');
  const launcher = readSource('win-launcher.js');
  assert.ok(launcher.includes('runningBin && !sameWindowsInstall(runningBin, envBin)'),
    '启动器环境变量路径必须按同一次安装比较');
  assert.ok(!launcher.includes('PROFILE.customTarget ? PROFILE_BINARY_NAMES : null'),
    '启动器同样必须始终传进程名白名单');
  assert.ok(launcher.includes('binary, enumeration.processes, fs.realpathSync.native, PROFILE_BINARY_NAMES'),
    '启动器验证进程时必须传入完整进程名白名单');
  assert.ok(launcher.includes('!sameWindowsInstallPath(path.win32.dirname(item.path), path.win32.dirname(PROFILE.appPath))'),
    '启动器安装目录过滤必须接受 versions 子目录');
});
