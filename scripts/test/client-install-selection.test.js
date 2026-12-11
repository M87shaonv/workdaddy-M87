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
