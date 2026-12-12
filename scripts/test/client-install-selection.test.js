'use strict';

// 账号切换与重新登录都要先退出客户端，退出前必须确定「哪一次安装」。用户报告：
// 导入 WorkBuddy 国际版账号后点切换，失败后回退假退出，提示「检测到当前 profile
// 正从另一安装目录运行，登录信息未修改」。成因不是账号文件位置，而是 workbuddy-target.json
// 记录的客户端路径与实际运行的安装（客户端自更新换目录、换盘重装、旧版本遗留记录）
// 不再一致：官方安装包只把它当位置记录，却按数据边界失败关闭，把重新登录堵死。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const boundary = require('../windows-process-boundary.js');
const targetFile = require('../workbuddy-target.js');
const { PROFILES } = require('../profiles.js');

const STUB = 'E:\\WorkBuddy\\WorkBuddy.exe';
const APP = 'E:\\WorkBuddy\\versions\\5.13.0\\WorkBuddy-app.exe';
const OTHER = 'C:\\Program Files\\WorkBuddy\\WorkBuddy.exe';
const CUSTOM = 'C:\\Enterprise\\WorkBuddy\\WorkBuddy.exe';

test('官方安装包：记录路径过期时按实际运行的安装继续，不再失败关闭', () => {
  const selection = boundary.selectProfileBinary({
    runningBinary: APP,
    configuredBinary: OTHER,
    configuredClientType: 'official',
  });
  assert.equal(selection.binary, APP, '必须以运行中的安装为准');
  assert.equal(selection.stale, true, '过期记录要触发写回，避免下次启动再次误判');
});

test('官方安装包：启动桩与 versions 实体进程仍视为同一次安装', () => {
  const selection = boundary.selectProfileBinary({
    runningBinary: APP,
    configuredBinary: STUB,
    configuredClientType: 'official',
  });
  assert.equal(selection.binary, STUB, '同一次安装继续用记录值，重启与更新都靠启动桩');
  assert.equal(selection.stale, false);
});

test('企业版自定义目标跨目录仍失败关闭', () => {
  assert.throws(
    () => boundary.selectProfileBinary({
      runningBinary: APP,
      configuredBinary: CUSTOM,
      configuredClientType: 'enterprise',
    }),
    /另一安装目录/,
    '自定义目标带 dataRoot 与 authFile，认错目录会写坏另一套登录数据'
  );
});

test('记录路径已被删除：官方安装包按运行中的安装继续，自定义目标仍失败关闭', () => {
  // 客户端换盘重装后旧路径不存在是常态，位置记录不能因此堵死重新登录。
  const official = boundary.selectProfileBinary({
    runningBinary: APP,
    configuredBinary: '',
    configuredRecorded: true,
    configuredClientType: 'official',
  });
  assert.equal(official.binary, APP);
  assert.equal(official.stale, true);
  assert.throws(
    () => boundary.selectProfileBinary({
      runningBinary: APP,
      configuredBinary: '',
      configuredRecorded: true,
      configuredClientType: 'enterprise',
    }),
    /workbuddy-target\.json 指定的路径不是可验证的当前 profile 主程序/
  );
  // 没有运行中的客户端时仍然失败关闭，不能凭空的路径猜一次安装。
  assert.throws(
    () => boundary.selectProfileBinary({
      runningBinary: '',
      configuredBinary: '',
      configuredRecorded: true,
      configuredClientType: 'official',
    }),
    /workbuddy-target\.json/
  );
});

test('只有一侧可用时按可用的一侧解析', () => {
  assert.equal(boundary.selectProfileBinary({ runningBinary: APP }).binary, APP);
  assert.equal(boundary.selectProfileBinary({ configuredBinary: STUB, configuredClientType: 'official' }).binary, STUB);
  assert.equal(boundary.selectProfileBinary({}).binary, '');
});

test('重新拉起客户端优先使用安装根的启动桩', () => {
  const existing = new Set([STUB.toLowerCase(), APP.toLowerCase()]);
  const entry = boundary.officialInstallEntry(APP, ['WorkBuddy.exe', 'WorkBuddy-app.exe'],
    (candidate) => existing.has(String(candidate).toLowerCase()));
  assert.equal(entry, STUB, '版本目录里的实体进程不能当重启用入口，否则更新链路失配');
});

test('便携布局没有启动桩时退回运行中的实体进程', () => {
  const portableApp = 'D:\\WorkBuddy\\WorkBuddy-app.exe';
  const entry = boundary.officialInstallEntry(portableApp, ['WorkBuddy.exe', 'WorkBuddy-app.exe'],
    (candidate) => String(candidate).toLowerCase() === portableApp.toLowerCase());
  assert.equal(entry, portableApp);
  // 安装根与版本目录都不存在任何候选时，原样返回运行路径，不能返回空串。
  assert.equal(boundary.officialInstallEntry(APP, ['WorkBuddy.exe'], () => false), APP);
  assert.equal(boundary.officialInstallEntry('', ['WorkBuddy.exe']), '');
});

test('写回的官方目标能被读取并保留 cdp 端口', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workdaddy-target-'));
  try {
    const healed = targetFile.buildOfficialTargetFromBinary({
      binary: STUB, profileId: 'workbuddy-cn', version: '', platform: 'win32',
    });
    healed.cdp = { mode: 'argument', port: 9260 };
    targetFile.writeWorkBuddyTarget({ dataDir, profileId: 'workbuddy-cn', target: healed, platform: 'win32' });
    const read = targetFile.readWorkBuddyTarget({ dataDir, profileId: 'workbuddy-cn', platform: 'win32' });
    assert.equal(read.configured, true);
    assert.equal(read.clientType, 'official');
    assert.equal(read.binary, STUB);
    assert.deepEqual(read.cdp, { mode: 'argument', port: 9260 });
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('daemon 的解析路径接入自愈，环境变量显式覆盖仍然失败关闭', () => {
  const daemon = fs.readFileSync(path.join(__dirname, '..', 'daemon.js'), 'utf8')
    .replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  assert.ok(daemon.includes('selectProfileBinary({'), '解析客户端路径必须走统一的安装选择');
  assert.ok(daemon.includes('configuredRecorded: true'), '记录存在但路径失效也要交给同一条选择逻辑');
  assert.ok(daemon.includes('healWorkBuddyTarget(entry, configuredTarget)'), '过期记录必须写回可用路径');
  assert.ok(daemon.includes('PROFILE.appPath = entry'), '注入安装根要跟随实际安装，否则面板不再注入');
  assert.ok(daemon.includes('officialInstallEntry(selection.binary, PROFILE.binaryNames)'),
    '重启入口要落在安装根的启动桩上');
  // 显式指定的二进制是管理员的明确意图，不能静默改写。
  assert.ok(daemon.includes('if (runningBin && !sameWindowsInstall(runningBin, envBin))'));
  assert.ok(daemon.includes('WBSWITCH_WORKBUDDY_BIN 不是可验证的当前 profile 主程序；登录信息未修改'));
});

// 同一台机器可能同时装国内版与国际版。国际版预览包复用 WorkBuddy-app.exe 进程名，
// 只按名字枚举会把国际版实体进程认成本产品的运行安装：随后路径自愈会把本产品的
// workbuddy-target.json 改写成国际版目录，退出客户端还会回「没有进程属于已验证
// 安装目录」。判据只用「安装根里有没有对方独占的启动桩」这一条确凿证据。
// CI 的 %TEMP% 是 8.3 短名（C:\Users\RUNNER~1\...），而 realpathSync.native 会把
// 同一次安装展开成长名（C:\Users\runneradmin\...）。拿 os.tmpdir() 的原始字符串去
// 和产品解析出来的路径比，必然不等——这是断言写错，不是产品选错目录。
// 临时根统一先归一，两侧都按 realpath 形态比较。
function tempDir(prefix) {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function buildInstallLayout() {
  const tmp = tempDir('workdaddy-owner-');
  const cnRoot = path.join(tmp, 'WorkBuddy');
  const aiRoot = path.join(tmp, 'WorkBuddyAI');
  const versionDir = (root) => path.join(root, 'versions', '5.13.0');
  for (const root of [cnRoot, aiRoot]) fs.mkdirSync(versionDir(root), { recursive: true });
  // 官方安装版的启动桩只在安装根，实体进程在 versions/<版本>/ 下。
  fs.writeFileSync(path.join(cnRoot, 'WorkBuddy.exe'), '');
  fs.writeFileSync(path.join(aiRoot, 'WorkBuddyAI.exe'), '');
  const cnApp = path.join(versionDir(cnRoot), 'WorkBuddy-app.exe');
  const aiApp = path.join(versionDir(aiRoot), 'WorkBuddy-app.exe');
  for (const file of [cnApp, aiApp]) fs.writeFileSync(file, '');
  return {
    tmp,
    cnRoot,
    aiRoot,
    cnStub: path.join(cnRoot, 'WorkBuddy.exe'),
    cnApp,
    aiApp,
    cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }),
  };
}

test('国际版目录里的同名实体进程按安装归属排除', () => {
  const layout = buildInstallLayout();
  try {
    const owner = (profileId) => (binary) => boundary.isForeignProductInstall(binary, { profileId, profiles: PROFILES });
    assert.equal(owner('workbuddy-cn')(layout.cnApp), false, '国内版自己的版本目录不能判成外来');
    assert.equal(owner('workbuddy-cn')(layout.aiApp), true, '国际版安装根只有 WorkBuddyAI.exe，是国内版的外来安装');
    assert.equal(owner('workbuddy-ai')(layout.aiApp), false, '国际版自己的版本目录不能判成外来');
    assert.equal(owner('workbuddy-ai')(layout.cnApp), true, '国内版安装根只有 WorkBuddy.exe，是国际版的外来安装');
    // 独占名必须由 profiles 推导：WorkBuddy-app.exe 两边都有，不能当判据。
    assert.equal(boundary.profileExclusiveBinaryNames('workbuddy-cn', PROFILES).includes('WorkBuddy-app.exe'), false);
    assert.deepEqual(boundary.profileExclusiveBinaryNames('workbuddy-cn', PROFILES), ['WorkBuddy.exe']);
  } finally {
    layout.cleanup();
  }
});

test('便携布局没有启动桩时不能因缺少自身证据被误杀', () => {
  const tmp = tempDir('workdaddy-portable-');
  try {
    const portable = path.join(tmp, 'Portable', 'WorkBuddy-app.exe');
    fs.mkdirSync(path.dirname(portable), { recursive: true });
    fs.writeFileSync(portable, '');
    assert.equal(boundary.isForeignProductInstall(portable, { profileId: 'workbuddy-cn', profiles: PROFILES }), false,
      '没有对方启动桩就是没有证据，必须继续当成本产品的运行安装');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('两个产品同时在跑时只保留本产品的运行安装', () => {
  const layout = buildInstallLayout();
  try {
    const names = new Set(['workbuddy.exe', 'workbuddy-app.exe']);
    const processes = [
      { ProcessId: 11, Name: 'WorkBuddy.exe', ExecutablePath: layout.cnStub },
      { ProcessId: 12, Name: 'WorkBuddy-app.exe', ExecutablePath: layout.cnApp },
      { ProcessId: 13, Name: 'WorkBuddy-app.exe', ExecutablePath: layout.aiApp },
    ];
    // 不过滤时国际版目录会被算成第二台安装，整条退出与切号链路失败关闭。
    assert.throws(
      () => boundary.selectRunningProfileBinary(names, processes, fs.realpathSync.native),
      /多个安装目录/,
      '同名进程不按归属区分就会把单产品运行误判成两台安装'
    );
    const running = boundary.selectRunningProfileBinary(names, processes, {
      acceptBinary: (binary) => !boundary.isForeignProductInstall(binary, { profileId: 'workbuddy-cn', profiles: PROFILES }),
    });
    assert.equal(running, layout.cnStub, '排除外来进程后应选安装根的启动桩');
  } finally {
    layout.cleanup();
  }
});

test('daemon 的进程枚举与路径记录都按安装归属收口', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
    .replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const daemon = read('daemon.js');
  const start = daemon.indexOf('function enumerateWindowsWorkBuddyProcesses');
  assert.ok(start > 0, '必须存在进程枚举函数');
  assert.ok(daemon.slice(start, start + 2200).includes('isForeignProductInstall'),
    '枚举源头必须过滤另一产品的同名进程，否则判活、退出、重启都会看错安装');
  assert.ok(daemon.includes('filterProcessEnumeration(parsed'), '过滤后要保留枚举完整性元信息');
  const resolveAt = daemon.indexOf('function resolveWorkBuddyBinary');
  const resolveBody = daemon.slice(resolveAt, resolveAt + 6000);
  assert.ok(resolveBody.includes('const recordIsForeign'), '被旧版本写坏的路径记录必须识别出来');
  assert.ok(resolveBody.includes('healForeignRecord'), '选到本产品安装后要把记录改回本产品');
  assert.ok(resolveBody.includes('configuredTarget.configured && !recordIsForeign'),
    '外来记录不能进入自定义目标的选择分支');
  assert.ok(resolveBody.includes('envCandidate && !foreignInstall(envCandidate)'),
    '显式指定的二进制指向另一产品时必须失败关闭');
  const launcher = read('win-launcher.js');
  assert.ok(launcher.includes('acceptBinary: (binary) => !isForeignProductInstall'), '启动器的运行进程选择也要收口');
  assert.ok(launcher.includes('envCandidate && !isForeignProductInstall'), '启动器的显式指定也要收口');
});

// 真机现象（CodeDaddy 国际版 2026-12-12）：冷启动时客户端在原生初始化阶段
// 以 0x80000003（STATUS_BREAKPOINT）秒退，同 profile 无残留进程，启动器直接
// 弹「启动进程异常退出」；用户手动再点一次就正常。这类偶发不能当成产品损坏。
test('客户端异常秒退且无残留进程时自动重试一次', () => {
  const launcher = fs.readFileSync(path.join(__dirname, '..', 'win-launcher.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(launcher.includes('retriedAfterAbnormalExit'), '异常退出重试要有独立开关');
  const retryAt = launcher.indexOf('retriedAfterAbnormalExit = true');
  assert.ok(retryAt > 0, '重试前必须先置位，避免无限重试');
  const branch = launcher.slice(retryAt, retryAt + 800);
  assert.ok(branch.includes('await sleep(1500)'), '重试前要留出上一次进程退出/释放实例锁的窗口');
  assert.ok(branch.includes('start();'), '必须重新派发启动请求');
  assert.ok(branch.includes('continue;'), '重试后回到等待循环，不能落到抛错分支');
  assert.equal((launcher.match(/retriedAfterAbnormalExit = true/g) || []).length, 1, '只允许重试一次');
});

// 真机现象（CodeDaddy 国际版 2026-12-12 12:38）：上一轮「运行中但没有 CDP」的实例还占着
// 固定端口 9225，而端口探测必须早于结束旧实例（否则无法幂等识别已有 CDP），于是整轮退到
// 系统动态端口 49712，cdp-port.json 被写成随机值，日志只剩「固定 CDP 端口均不可用」。
// 旧实例退出后固定端口会立刻空出来，拉起新实例前必须回探回收，不能整轮用随机端口。
test('旧实例退出后回收被占用的固定 CDP 端口', () => {
  const launcher = fs.readFileSync(path.join(__dirname, '..', 'win-launcher.js'), 'utf8').replace(/\r\n/g, '\n');
  const def = launcher.indexOf('async function reclaimFixedCdpPort(');
  assert.ok(def > 0, '回收固定端口要有独立函数');
  const body = launcher.slice(def, def + 1400);
  assert.ok(body.includes('if (!CDP_PORT_DYNAMIC) return false;'), '只在已经退到动态端口时才回收');
  assert.ok(body.includes('port !== dynamicPort'), '动态端口不能作为回收候选，否则又会选回随机端口');
  assert.ok(body.includes('CDP_PORT_DYNAMIC = false;'), '回收成功必须清掉动态端口标记');
  assert.ok(body.includes('writeCdpPortFile(port);'), '回收后要把固定端口写回 cdp-port.json');
  assert.equal((launcher.match(/async function reclaimFixedCdpPort\(/g) || []).length, 1, '回收逻辑只允许一份');

  const stopped = launcher.indexOf('WorkBuddy 已运行但没有 CDP');
  assert.ok(stopped > 0, '必须保留「运行但没有 CDP」的精确重启分支');
  const branch = launcher.slice(stopped, stopped + 900);
  assert.ok(branch.includes('await stopNativeWorkBuddy();'), '分支内要先结束旧实例');
  assert.ok(branch.includes('await reclaimFixedCdpPort();'), '结束旧实例后必须回探固定端口');
  assert.ok(branch.indexOf('await stopNativeWorkBuddy();') < branch.indexOf('await reclaimFixedCdpPort();'),
    '回收只能发生在旧实例退出之后，不能提前判端口可用');
  const reclaimInBranch = branch.indexOf('await reclaimFixedCdpPort();');
  assert.ok(stopped + reclaimInBranch < launcher.indexOf('const ok = await waitForWorkBuddyCdpNative(wb)'),
    '回收必须发生在拉起新实例之前');

  const reclaimNative = launcher.indexOf('await reclaimFixedCdpPort();');
  assert.ok(reclaimNative < launcher.indexOf('const ok = await waitForWorkBuddyCdpNative(wb)'),
    '原生路径：先回收端口再等待新实例的调试端口');
  const quitAt = launcher.indexOf('await quitWorkBuddy(wb);');
  const reclaimLegacy = launcher.lastIndexOf('await reclaimFixedCdpPort();');
  const waitLegacy = launcher.indexOf('const ok = await waitForWorkBuddyCdp(wb);');
  assert.ok(reclaimLegacy > quitAt, 'legacy 路径同样要在结束客户端之后回收');
  assert.ok(reclaimLegacy < waitLegacy, 'legacy 路径：轮询端口前必须先回收固定端口');
  assert.ok((launcher.match(/await reclaimFixedCdpPort\(\);/g) || []).length >= 2, '原生与 legacy 两条启动路径都要接上回收');
});
