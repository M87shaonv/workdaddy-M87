'use strict';

// 账号池互通：四个产品各自在 <dataDir>/accounts/<uid>.info 保存登录备份，
// uid 是同一套官方账号标识。这里只做两件事：
//   1. 只读扫描其他产品的账号备份，返回 identity 字段（不含 token）；
//   2. 把某一份备份原子复制进本产品的账号池，后续切换仍走官方原生流程。
//
// 不复制、不解析、不记录 accessToken / refreshToken 明文：整份文件按字节复制，
// 解密只发生在调用方传入的 decrypt 里，用于读取昵称与到期时间。

const fs = require('node:fs');
const path = require('node:path');
const { accountIdentity } = require('./account-identity');

const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;

// 国内版（cn）与国际版（intl）是两套官方登录体系：token 签发域不同，
// 备份既不能在本产品刷新，也不能用于切换。账号池互通只允许同区域产品之间进行；
// regionOf 缺省时保持旧行为，便于只关心文件读写的调用方复用。
function profileRegion(regionOf, profileId) {
  if (typeof regionOf !== 'function') return '';
  try { return String(regionOf(profileId) || ''); } catch (_) { return ''; }
}

function isCrossRegion(regionOf, currentProfileId, otherProfileId) {
  const current = profileRegion(regionOf, currentProfileId);
  const other = profileRegion(regionOf, otherProfileId);
  return !!(current && other && current !== other);
}

function accountDir(dataDir) {
  return path.join(dataDir, 'accounts');
}

function readBridgeAccount(file, uid, sourceProfile, decrypt, text) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
  let session = raw;
  if (typeof decrypt === 'function') {
    try { session = decrypt(raw); } catch (_) { return null; }
  }
  const acct = session && session.account;
  // 备份文件名使用账号身份（企业号为 wdent_*），account.uid 是官方原始 uid；
  // 必须按身份比较，否则企业账号会被当成“标识不匹配”静默跳过。
  if (!acct || accountIdentity(acct) !== uid) return null;
  const auth = session.auth && typeof session.auth === 'object' ? session.auth : {};
  const expiresAt = Number(auth.expiresAt) || 0;
  const rawNickname = acct.nickname;
  const nickname = typeof text === 'function'
    ? (text(rawNickname) || '')
    : (typeof rawNickname === 'string' ? rawNickname : '');
  return {
    uid,
    sourceProfile,
    nickname,
    uinTail: String(acct.uin || '').slice(-4),
    expiresAt,
  };
}

/**
 * 列出其他产品里已登录过的账号。
 * options: { currentProfileId, profileIds, dataDirOf, decrypt, text, now }
 * 返回 { accounts, errors }；accounts 按 uid 去重，优先未过期且到期最晚的一份。
 */
function listBridgeAccounts(options = {}) {
  const { currentProfileId, profileIds, dataDirOf, decrypt, text } = options;
  const now = Number(options.now) || Date.now();
  if (!currentProfileId || !Array.isArray(profileIds) || typeof dataDirOf !== 'function') {
    throw new Error('账号互通扫描缺少必要参数');
  }
  const byUid = new Map();
  const errors = [];
  for (const profileId of profileIds) {
    if (!profileId || profileId === currentProfileId) continue;
    // 跨区账号不可用：不列出来，用户就不会导入一份永远登录不上的备份。
    if (isCrossRegion(options.regionOf, currentProfileId, profileId)) continue;
    const dir = accountDir(dataDirOf(profileId));
    let names;
    try { names = fs.readdirSync(dir); } catch (_) { continue; }
    for (const name of names) {
      if (!name.endsWith('.info')) continue;
      const uid = name.slice(0, -'.info'.length);
      if (!UID_RE.test(uid)) continue;
      let item;
      try { item = readBridgeAccount(path.join(dir, name), uid, profileId, decrypt, text); }
      catch (error) { errors.push({ profileId, uid, error: error.message }); continue; }
      if (!item) continue;
      item.expired = item.expiresAt > 0 ? item.expiresAt <= now : false;
      const previous = byUid.get(uid);
      const better = !previous
        || (previous.expired && !item.expired)
        || (previous.expired === item.expired && item.expiresAt > previous.expiresAt);
      if (better) byUid.set(uid, item);
    }
  }
  const accounts = [...byUid.values()].sort((a, b) => {
    if (a.expired !== b.expired) return a.expired ? 1 : -1;
    return b.expiresAt - a.expiresAt;
  });
  return { accounts, errors };
}

/**
 * 把另一产品的账号备份复制进本产品账号池。目标已存在时不覆盖：
 * 本产品可能已经有一份更新过的 token，覆盖会让登录态倒退。
 *
 * 复制完立刻刷新一次（options.refresh），目的只有两个：把可能临近过期的
 * access token 续期，以及当场验证这份凭据还活着（死凭据也能复制进来，但切过去会
 * 立刻掉登录，不如在导入时就告诉用户）。刷新完两份凭据各走各的轮换，互不影响；
 * 本机日志里一条 keepalive 就能把 10 份备份账号全部刷新而正在登录的会话不受影响，
 * 说明服务端允许多份凭据并存，不存在「谁先刷谁把对方踢下线」。
 * 刷新失败时保留已导入的文件并回报状态，由界面提示重新登录。
 *
 * 返回 { uid, imported, alreadyPresent, separated, separateError }。
 * separateError: '' | 'refresh-failed' | 'refresh-threw'
 */
async function importBridgeAccount(options = {}) {
  const { uid, sourceProfile, currentProfileId, dataDirOf } = options;
  const id = String(uid || '');
  if (!UID_RE.test(id)) throw new Error('账号标识无效');
  if (!sourceProfile || !currentProfileId || sourceProfile === currentProfileId) throw new Error('源产品无效');
  // 直接调用导入接口时也要拦一次：跨区备份写进本产品账号池只会多一个切不过去的账号。
  if (isCrossRegion(options.regionOf, currentProfileId, sourceProfile)) {
    throw new Error('仅支持同区域账号互通：国内版与国际版的登录互不通用');
  }
  if (typeof dataDirOf !== 'function') throw new Error('账号互通导入缺少数据目录解析');
  const sourceFile = path.join(accountDir(dataDirOf(sourceProfile)), id + '.info');
  let content;
  try { content = fs.readFileSync(sourceFile); } catch (_) { throw new Error('源账号备份不存在'); }
  let parsed;
  try { parsed = JSON.parse(content.toString('utf8')); } catch (_) { throw new Error('源账号备份不是有效 JSON'); }
  const account = parsed && (parsed.account || parsed);
  if (!account || accountIdentity(account) !== id) throw new Error('源账号备份标识不匹配');
  const targetDir = accountDir(dataDirOf(currentProfileId));
  const targetFile = path.join(targetDir, id + '.info');
  fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });
  if (fs.existsSync(targetFile)) {
    return { uid: id, imported: false, alreadyPresent: true, separated: false, separateError: '' };
  }
  const temp = targetFile + '.tmp';
  fs.writeFileSync(temp, content, { mode: 0o600 });
  fs.renameSync(temp, targetFile);
  try { fs.chmodSync(targetFile, 0o600); } catch (_) {}
  let separated = false;
  let separateError = '';
  if (typeof options.refresh === 'function') {
    try {
      separated = (await options.refresh(id)) === true;
    } catch (_) {
      separateError = 'refresh-threw';
    }
    if (!separated && !separateError) separateError = 'refresh-failed';
  }
  return { uid: id, imported: true, alreadyPresent: false, separated, separateError };
}

/** 本产品账号池里已有的 uid 集合，用于给面板标注「已在本产品」。 */
function listLocalAccountIds(dataDir) {
  let names;
  try { names = fs.readdirSync(accountDir(dataDir)); } catch (_) { return []; }
  return names
    .filter((name) => name.endsWith('.info'))
    .map((name) => name.slice(0, -'.info'.length))
    .filter((uid) => UID_RE.test(uid));
}

/**
 * 一键导入：把其他产品里本产品还没有的账号依次复制进来。
 *
 * 与单个导入完全相同的安全边界：已存在不覆盖、按字节复制、只用官方刷新续期。
 * 顺序执行而不是并发，避免同时向官方刷新接口发起多次请求；单个账号失败
 * （备份损坏、续期失败）只记录在该项结果里，不影响后续账号。
 * pending 超过 limit（默认 50）时直接拒绝，避免一次点击把几百个备份全灌进来。
 *
 * 返回 { results, total, skipped }：
 * - results[i] = { uid, nickname, sourceProfile, imported, separated, separateError, error }
 * - skipped：其他产品里已有但本产品已存在的账号数
 */
async function importAllBridgeAccounts(options = {}) {
  const { currentProfileId, dataDirOf } = options;
  if (!currentProfileId || typeof dataDirOf !== 'function') throw new Error('账号互通批量导入缺少必要参数');
  const limit = Number(options.limit) > 0 ? Math.floor(Number(options.limit)) : 50;
  const listed = listBridgeAccounts(options);
  const local = new Set(listLocalAccountIds(dataDirOf(currentProfileId)));
  const pending = listed.accounts.filter((item) => !local.has(item.uid));
  if (pending.length > limit) {
    throw new Error(`待导入账号过多（${pending.length} 个，上限 ${limit}），请先分批处理`);
  }
  const results = [];
  for (const item of pending) {
    let result;
    try {
      result = await importBridgeAccount({
        uid: item.uid,
        sourceProfile: item.sourceProfile,
        currentProfileId,
        dataDirOf,
        regionOf: options.regionOf,
        refresh: options.refresh,
      });
    } catch (error) {
      result = {
        uid: item.uid,
        imported: false,
        alreadyPresent: false,
        separated: false,
        separateError: '',
        error: error.message,
      };
    }
    results.push({
      uid: item.uid,
      nickname: item.nickname,
      sourceProfile: item.sourceProfile,
      imported: !!result.imported,
      alreadyPresent: !!result.alreadyPresent,
      separated: !!result.separated,
      separateError: result.separateError || '',
      error: result.error || '',
    });
  }
  return { results, total: pending.length, skipped: listed.accounts.length - pending.length };
}

module.exports = { UID_RE, accountDir, listBridgeAccounts, importBridgeAccount, importAllBridgeAccounts, listLocalAccountIds };
