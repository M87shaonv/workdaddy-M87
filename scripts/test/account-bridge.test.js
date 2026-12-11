'use strict';

// 账号池互通的守卫：四个产品各自在 accounts/<uid>.info 保存登录备份。
// 这里只验证「发现 → 导入」这一段，且必须保证：
//   1. 只读扫描不会解密失败就崩、不会把别的产品的当前账号算进来；
//   2. 同一 uid 去重时优先未过期、到期更晚的一份；
//   3. 导入只复制字节、不覆盖本产品已有的更新备份、拒绝非法 uid 与标识不匹配。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const bridge = require('../account-bridge.js');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'wbs-bridge-'));
process.on('exit', () => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch (_) {} });

function dataDir(name) {
  const dir = path.join(ROOT, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeAccount(dir, uid, options = {}) {
  const file = path.join(dir, 'accounts', uid + '.info');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    account: { uid, nickname: options.nickname || uid.slice(0, 4), uin: options.uin || '330144645288' },
    auth: { accessToken: options.token || 'access-' + uid, expiresAt: options.expiresAt || 0 },
  }));
  return file;
}

const UID_A = 'aaaaaaaa-1111-2222-3333-444444444444';
const UID_B = 'bbbbbbbb-1111-2222-3333-444444444444';
const UID_C = 'cccccccc-1111-2222-3333-444444444444';

test('只扫描其他产品，同一 uid 取未过期且到期最晚的一份', () => {
  const current = dataDir('current');
  const cn = dataDir('cn');
  const intl = dataDir('intl');
  writeAccount(current, UID_A); // 当前产品自己的账号不应出现在「其他产品」列表
  writeAccount(cn, UID_A, { expiresAt: 1000 });
  writeAccount(intl, UID_A, { expiresAt: 9000, nickname: 'later' });
  writeAccount(cn, UID_B, { expiresAt: 5000 });
  writeAccount(intl, UID_C, { expiresAt: 1000, nickname: 'expired' });

  const result = bridge.listBridgeAccounts({
    currentProfileId: 'workbuddy-cn',
    profileIds: ['workbuddy-cn', 'codebuddy-cn', 'codebuddy-intl'],
    dataDirOf: (id) => ({ 'workbuddy-cn': current, 'codebuddy-cn': cn, 'codebuddy-intl': intl }[id]),
    now: 2000,
  });
  const byUid = Object.fromEntries(result.accounts.map((item) => [item.uid, item]));
  assert.equal(result.accounts.length, 3);
  assert.equal(byUid[UID_A].sourceProfile, 'codebuddy-intl', '同 uid 应取到期最晚的一份');
  assert.equal(byUid[UID_A].nickname, 'later');
  assert.equal(byUid[UID_B].expired, false);
  assert.equal(byUid[UID_C].expired, true, '到期时间早于 now 必须标记过期');
  assert.equal(result.accounts[result.accounts.length - 1].uid, UID_C, '过期账号排在最后');
  assert.equal(result.errors.length, 0);
});

test('坏文件与 uid 不匹配的备份只跳过，不影响其他账号', () => {
  const current = dataDir('current2');
  const other = dataDir('other2');
  writeAccount(other, UID_A, { expiresAt: 100 });
  fs.writeFileSync(path.join(other, 'accounts', 'broken.info'), '{not json');
  fs.mkdirSync(path.join(other, 'accounts'), { recursive: true });
  fs.writeFileSync(path.join(other, 'accounts', UID_B + '.info'), JSON.stringify({ account: { uid: 'different' }, auth: {} }));

  const result = bridge.listBridgeAccounts({
    currentProfileId: 'workbuddy-ai',
    profileIds: ['workbuddy-ai', 'codebuddy-cn'],
    dataDirOf: () => other,
    now: 1,
  });
  assert.deepEqual(result.accounts.map((item) => item.uid), [UID_A]);
  assert.equal(result.errors.length, 0, '解析失败按跳过处理，不产生噪音错误');
});

test('导入只复制字节，重复导入不覆盖本产品已有备份', async () => {
  const current = dataDir('current3');
  const other = dataDir('other3');
  const source = writeAccount(other, UID_A, { token: 'from-other', expiresAt: 7000 });

  const first = await bridge.importBridgeAccount({
    uid: UID_A,
    sourceProfile: 'codebuddy-cn',
    currentProfileId: 'workbuddy-cn',
    dataDirOf: (id) => (id === 'workbuddy-cn' ? current : other),
  });
  assert.equal(first.imported, true);
  const target = path.join(current, 'accounts', UID_A + '.info');
  assert.equal(fs.readFileSync(target, 'utf8'), fs.readFileSync(source, 'utf8'), '必须按字节复制，不重新序列化');

  // 本产品后来刷新出了更新的 token，重复导入不能把它盖回去。
  fs.writeFileSync(target, JSON.stringify({ account: { uid: UID_A }, auth: { accessToken: 'newer' } }));
  const second = await bridge.importBridgeAccount({
    uid: UID_A,
    sourceProfile: 'codebuddy-cn',
    currentProfileId: 'workbuddy-cn',
    dataDirOf: (id) => (id === 'workbuddy-cn' ? current : other),
  });
  assert.equal(second.alreadyPresent, true);
  assert.equal(second.imported, false);
  assert.match(fs.readFileSync(target, 'utf8'), /newer/);
});

test('导入后立刻换发本产品凭据，不与源产品共用 refresh token', async () => {
  const current = dataDir('current6');
  const other = dataDir('other6');
  writeAccount(other, UID_A);
  const refreshed = [];
  const result = await bridge.importBridgeAccount({
    uid: UID_A,
    sourceProfile: 'codebuddy-cn',
    currentProfileId: 'workbuddy-cn',
    dataDirOf: (id) => (id === 'workbuddy-cn' ? current : other),
    refresh: async (uid) => { refreshed.push(uid); return true; },
  });
  assert.equal(result.imported, true);
  assert.equal(result.separated, true);
  assert.equal(result.separateError, '');
  assert.deepEqual(refreshed, [UID_A], '导入后必须用本产品身份刷新一次');
});

test('换发失败时保留已导入文件并回报状态，由界面提示重新登录', async () => {
  const current = dataDir('current7');
  const other = dataDir('other7');
  writeAccount(other, UID_A);
  writeAccount(other, UID_B);

  const failed = await bridge.importBridgeAccount({
    uid: UID_A,
    sourceProfile: 'codebuddy-cn',
    currentProfileId: 'workbuddy-cn',
    dataDirOf: (id) => (id === 'workbuddy-cn' ? current : other),
    refresh: async () => false,
  });
  assert.equal(failed.imported, true);
  assert.equal(failed.separated, false);
  assert.equal(failed.separateError, 'refresh-failed');
  assert.ok(fs.existsSync(path.join(current, 'accounts', UID_A + '.info')), '换发失败不能回滚导入，否则用户白点一次');

  const thrown = await bridge.importBridgeAccount({
    uid: UID_B,
    sourceProfile: 'codebuddy-cn',
    currentProfileId: 'workbuddy-cn',
    dataDirOf: (id) => (id === 'workbuddy-cn' ? current : other),
    refresh: async () => { throw new Error('network down'); },
  });
  assert.equal(thrown.separateError, 'refresh-threw');
});

test('本产品已有该账号时不重复换发凭据', async () => {
  const current = dataDir('current8');
  const other = dataDir('other8');
  writeAccount(other, UID_A);
  writeAccount(current, UID_A);
  let called = 0;
  const result = await bridge.importBridgeAccount({
    uid: UID_A,
    sourceProfile: 'codebuddy-cn',
    currentProfileId: 'workbuddy-cn',
    dataDirOf: (id) => (id === 'workbuddy-cn' ? current : other),
    refresh: async () => { called += 1; return true; },
  });
  assert.equal(result.alreadyPresent, true);
  assert.equal(called, 0, '已存在的账号不能再消耗一次 refresh token');
});

test('拒绝非法 uid、同产品导入与标识不匹配的备份', async () => {
  const current = dataDir('current4');
  const other = dataDir('other4');
  writeAccount(other, UID_A);
  const dataDirOf = (id) => (id === 'workbuddy-cn' ? current : other);

  await assert.rejects(bridge.importBridgeAccount({
    uid: '../escape', sourceProfile: 'codebuddy-cn', currentProfileId: 'workbuddy-cn', dataDirOf,
  }), /账号标识无效/);
  await assert.rejects(bridge.importBridgeAccount({
    uid: UID_A, sourceProfile: 'workbuddy-cn', currentProfileId: 'workbuddy-cn', dataDirOf,
  }), /源产品无效/);

  fs.writeFileSync(path.join(other, 'accounts', UID_B + '.info'), JSON.stringify({ account: { uid: 'not-b' } }));
  await assert.rejects(bridge.importBridgeAccount({
    uid: UID_B, sourceProfile: 'codebuddy-cn', currentProfileId: 'workbuddy-cn', dataDirOf,
  }), /标识不匹配/);
});

test('本产品账号池 uid 列表只认合法文件名', () => {
  const dir = dataDir('local5');
  writeAccount(dir, UID_A);
  writeAccount(dir, UID_B);
  fs.writeFileSync(path.join(dir, 'accounts', 'notes.txt'), 'x');
  fs.writeFileSync(path.join(dir, 'accounts', 'bad name.info'), 'x');
  assert.deepEqual(bridge.listLocalAccountIds(dir).sort(), [UID_A, UID_B].sort());
});

// issue #37：国际版与国内版是两套官方登录体系（.ai / .cn 签发域不同），
// 跨区备份既刷新不了也不能用于切换，所以「互通」只能发生在同区域产品之间。
test('账号互通只列同区域账号，跨区备份不出现', () => {
  const current = dataDir('current9');
  const sameRegion = dataDir('same9');
  const otherRegion = dataDir('intl9');
  writeAccount(sameRegion, UID_A);
  writeAccount(otherRegion, UID_B);
  const result = bridge.listBridgeAccounts({
    currentProfileId: 'workbuddy-cn',
    profileIds: ['workbuddy-cn', 'codebuddy-cn', 'workbuddy-ai', 'codebuddy-intl'],
    dataDirOf: (id) => ({
      'workbuddy-cn': current, 'codebuddy-cn': sameRegion,
      'workbuddy-ai': otherRegion, 'codebuddy-intl': otherRegion,
    }[id]),
    regionOf: (id) => ({
      'workbuddy-cn': 'cn', 'codebuddy-cn': 'cn',
      'workbuddy-ai': 'intl', 'codebuddy-intl': 'intl',
    }[id]),
  });
  assert.deepEqual(result.accounts.map((item) => item.uid), [UID_A], '只保留同区域账号');
  assert.equal(result.accounts[0].sourceProfile, 'codebuddy-cn');
});

test('跨区导入必须直接拒绝，不能把用不了的凭据写进账号池', async () => {
  const current = dataDir('current11');
  const other = dataDir('other11');
  writeAccount(other, UID_A);
  const regionOf = (id) => ({ 'workbuddy-cn': 'cn', 'workbuddy-ai': 'intl' }[id]);
  await assert.rejects(bridge.importBridgeAccount({
    uid: UID_A,
    sourceProfile: 'workbuddy-ai',
    currentProfileId: 'workbuddy-cn',
    dataDirOf: (id) => (id === 'workbuddy-cn' ? current : other),
    regionOf,
  }), /仅支持同区域账号互通/);
  assert.ok(!fs.existsSync(path.join(current, 'accounts', UID_A + '.info')), '拒绝后不能留下任何副本');
  // 同区域仍然放行，避免把正常的 CN↔CN 也一起挡掉。
  const imported = await bridge.importBridgeAccount({
    uid: UID_A,
    sourceProfile: 'codebuddy-cn',
    currentProfileId: 'workbuddy-cn',
    dataDirOf: (id) => (id === 'workbuddy-cn' ? current : other),
    regionOf: (id) => ({ 'workbuddy-cn': 'cn', 'codebuddy-cn': 'cn' }[id]),
  });
  assert.equal(imported.imported, true);
});

test('一键导入只处理本产品没有的账号，逐个刷新，单个续期失败不影响后续', async () => {
  const current = dataDir('current9');
  const other = dataDir('other9');
  writeAccount(current, UID_A); // 本产品已有，不能重复导入
  writeAccount(other, UID_A);
  writeAccount(other, UID_B);
  writeAccount(other, UID_C);

  const refreshed = [];
  const result = await bridge.importAllBridgeAccounts({
    currentProfileId: 'workbuddy-cn',
    profileIds: ['workbuddy-cn', 'codebuddy-cn'],
    dataDirOf: (id) => (id === 'workbuddy-cn' ? current : other),
    refresh: async (uid) => { refreshed.push(uid); return uid !== UID_C; },
  });

  assert.equal(result.total, 2, '已有账号必须跳过');
  assert.equal(result.skipped, 1);
  assert.equal(result.results.length, 2);
  assert.deepEqual(refreshed.sort(), [UID_B, UID_C].sort(), '每个新账号各刷新一次');
  const byUid = Object.fromEntries(result.results.map((item) => [item.uid, item]));
  assert.equal(byUid[UID_B].imported, true);
  assert.equal(byUid[UID_B].separated, true);
  assert.equal(byUid[UID_C].imported, true, '续期失败也要保留已导入的文件');
  assert.equal(byUid[UID_C].separated, false);
  assert.equal(byUid[UID_C].separateError, 'refresh-failed');
  assert.ok(fs.existsSync(path.join(current, 'accounts', UID_A + '.info')));
});

test('一键导入设置上限，超过时整体拒绝，不先导入一半', async () => {
  const current = dataDir('current10');
  const other = dataDir('other10');
  writeAccount(other, UID_A);
  writeAccount(other, UID_B);
  await assert.rejects(bridge.importAllBridgeAccounts({
    currentProfileId: 'workbuddy-cn',
    profileIds: ['workbuddy-cn', 'codebuddy-cn'],
    dataDirOf: (id) => (id === 'workbuddy-cn' ? current : other),
    limit: 1,
  }), /待导入账号过多/);
  assert.deepEqual(bridge.listLocalAccountIds(current), [], '拒绝时不能留下半套导入结果');
});
