'use strict';

// 自动更新纯函数模块：版本比较、Release 资产选择、SHA256SUMS 解析、
// 哈希校验与下载地址白名单。不依赖 daemon 状态，便于单元测试。
// 包名以 profiles.js 为唯一来源：新增或改名时只需要改一处，避免 daemon /
// 更新服务 / 构建脚本各自维护一份映射而漂移。

const fs = require('fs');
const crypto = require('crypto');
const { PACKAGE_NAMES, packageNameFor, assetPrefixFor } = require('./profiles.js');

// 发布资产前缀白名单（大小写不敏感、整段匹配）：
//   - 现行统一命名：assetPrefix（WorkDaddy-CN / WorkDaddy-AI / CodeDaddy-CN / CodeDaddy-AI）
//   - 5.2.0.16 之前的历史命名：旧资产前缀（WorkDaddy / WorkDaddy-AI / CodeDaddy-CN /
//     CodeDaddy）与 5.2.0.7–5.2.0.15 的小写包名（workdaddy / workdaddyai / codedaddycn /
//     codedaddy，含 WorkDaddyAI / CodeDaddyCN 大小写变体）。
// 新客户端因此既能更新到统一命名的新版本，也能选中历史 Release 里的旧名资产；
// 发布端只产出一套统一命名的文件，不再生成别名副本。
const HISTORICAL_RELEASE_PREFIXES = {
  'workbuddy-cn': ['WorkDaddy'],
  'workbuddy-ai': ['workdaddyai'],
  'codebuddy-cn': ['codedaddycn'],
  'codebuddy-intl': ['CodeDaddy'],
};

function releaseAssetPrefixesFor(profileId) {
  const id = String(profileId || '').trim();
  const assetPrefix = assetPrefixFor(id);
  if (!assetPrefix) return [];
  const prefixes = [];
  const push = (prefix) => {
    const value = String(prefix || '');
    if (value && !prefixes.some((item) => item.toLowerCase() === value.toLowerCase())) prefixes.push(value);
  };
  push(assetPrefix);
  for (const extra of HISTORICAL_RELEASE_PREFIXES[id] || []) push(extra);
  return prefixes;
}

// Linux 安装包命名与 Windows/macOS 不同：<资产前缀>_<版本>_<架构>.deb。
// 必须按产品精确匹配，避免 WorkDaddy-CN 抢到 WorkDaddy-AI 的包；历史 Release 的
// 旧前缀（WorkDaddy / WorkDaddyAI / CodeDaddyCN / CodeDaddy）继续识别。
const LINUX_DEB_PREFIXES = {
  'workbuddy-cn': ['WorkDaddy-CN', 'WorkDaddy'],
  'workbuddy-ai': ['WorkDaddy-AI', 'WorkDaddyAI'],
  'codebuddy-cn': ['CodeDaddy-CN', 'CodeDaddyCN'],
  'codebuddy-intl': ['CodeDaddy-AI', 'CodeDaddy'],
};

function linuxDebPrefixesFor(profileId) {
  return (LINUX_DEB_PREFIXES[String(profileId || '').trim()] || []).slice();
}

// Node 的 process.arch（x64/arm64）与 Debian 架构名（amd64/arm64）映射。
function linuxDebArch(arch) {
  const value = String(arch == null ? '' : arch).trim().toLowerCase();
  if (value === 'arm64' || value === 'aarch64') return 'arm64';
  if (value === 'x64' || value === 'amd64' || value === 'x86_64') return 'amd64';
  return '';
}

const ALLOWED_ASSET_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'gitee.com',
]);

function versionParts(version) {
  return String(version == null ? '' : version)
    .trim()
    .replace(/^v/i, '')
    .split(/[-+]/)[0]
    .split('.')
    .map((part) => {
      const value = parseInt(part, 10);
      return Number.isFinite(value) ? value : 0;
    });
}

// x.y.z / x.y.z.w 比较；忽略前导 v 与预发布后缀，返回 -1 / 0 / 1。
function compareVersions(a, b) {
  const left = versionParts(a);
  const right = versionParts(b);
  const length = Math.max(3, left.length, right.length);
  for (let i = 0; i < length; i++) {
    const x = left[i] || 0;
    const y = right[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function releaseVersion(release) {
  const raw = String((release && (release.tag_name || release.name)) || '').trim();
  const match = raw.match(/(\d+\.\d+\.\d+(?:\.\d+)?)/);
  return match ? match[1] : raw.replace(/^v/i, '');
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 按 profile 选择 Release 资产：
//   安装版 *-Setup-<version>.exe；便携版 *-Portable-<version>.zip。
function selectReleaseAsset(release, options) {
  const opts = options || {};
  const packageName = packageNameFor(opts.profileId);
  if (!packageName) return null;
  const version = releaseVersion(release);
  if (!version || !Array.isArray(release && release.assets)) return null;
  // 轻量运行时包只允许由 update-manifest.json 显式提供（带 SHA-256），不做文件名猜测。
  if (opts.runtime === true) return null;
  if (opts.deb === true) {
    const arch = linuxDebArch(opts.arch);
    if (!arch) return null;
    const prefixes = linuxDebPrefixesFor(opts.profileId);
    if (!prefixes.length) return null;
    const pattern = new RegExp(
      '^(?:' + prefixes.map(escapeRegExp).join('|') + ')_' +
      escapeRegExp(version) + '_' + escapeRegExp(arch) + '\\.deb$',
      'i'
    );
    return release.assets.find((asset) =>
      asset && typeof asset.name === 'string' &&
      typeof asset.browser_download_url === 'string' &&
      pattern.test(asset.name)
    ) || null;
  }
  const isDmg = opts.dmg === true;
  const suffix = isDmg ? '' : (opts.portable ? 'Portable' : 'Setup');
  const ext = isDmg ? 'dmg' : (opts.portable ? 'zip' : 'exe');
  const prefixes = releaseAssetPrefixesFor(opts.profileId);
  if (!prefixes.length) return null;
  const pattern = new RegExp(
    '^(?:' + prefixes.map(escapeRegExp).join('|') + ')-' +
    (isDmg ? '' : suffix + '-') + escapeRegExp(version) + '\\.' + ext + '$',
    'i'
  );
  return release.assets.find((asset) =>
    asset && typeof asset.name === 'string' &&
    typeof asset.browser_download_url === 'string' &&
    pattern.test(asset.name)
  ) || null;
}

// ---------------------------------------------------------------------------
// 发布清单（update-manifest.json）优先的资产解析
//
// 客户端不再只靠「按产品名写死的正则」找更新包：每个 Release 带一份固定文件名
// 的清单，按 profile / 平台 / 打包方式直接给出资产名与 SHA-256。产品改名或
// 调整资产命名规则时只需发布端更新清单，已支持清单的客户端无需改代码；历史
// Release 没有清单时回退到 selectReleaseAsset 的前缀白名单。
// ---------------------------------------------------------------------------
const UPDATE_MANIFEST_ASSET = 'update-manifest.json';
const UPDATE_MANIFEST_SCHEMA = 1;
const MANIFEST_PLATFORM_SLOTS = {
  windows: ['setup', 'portable', 'runtime'],
  linux: ['amd64', 'arm64'],
  macos: ['dmg'],
};

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// 解析并校验发布清单。任何字段不合法（资产名带路径、摘要不是 64 位十六进制、
// 版本号无效、schema 不认识）都按无清单处理，调用方回退旧的前缀匹配。
function parseUpdateManifest(input) {
  let raw = input;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch (_) { return null; }
  }
  if (!isPlainObject(raw)) return null;
  if (Number(raw.schema) !== UPDATE_MANIFEST_SCHEMA) return null;
  const version = String(raw.version == null ? '' : raw.version).trim();
  if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(version)) return null;
  if (!isPlainObject(raw.products)) return null;
  const products = {};
  for (const productId of Object.keys(raw.products)) {
    const platforms = raw.products[productId];
    if (!isPlainObject(platforms)) return null;
    const cleanPlatforms = {};
    for (const platform of Object.keys(MANIFEST_PLATFORM_SLOTS)) {
      if (platforms[platform] === undefined) continue;
      const slots = platforms[platform];
      if (!isPlainObject(slots)) return null;
      const cleanSlots = {};
      for (const slot of MANIFEST_PLATFORM_SLOTS[platform]) {
        if (slots[slot] === undefined) continue;
        const entry = slots[slot];
        if (!isPlainObject(entry)) return null;
        const asset = String(entry.asset == null ? '' : entry.asset).trim();
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(asset) || asset.includes('..') || asset === UPDATE_MANIFEST_ASSET) return null;
        const sha256 = normalizeExpectedHex(entry.sha256);
        if (!sha256) return null;
        const size = Number(entry.size);
        cleanSlots[slot] = { asset, size: Number.isFinite(size) && size >= 0 ? Math.floor(size) : 0, sha256 };
      }
      if (Object.keys(cleanSlots).length) cleanPlatforms[platform] = cleanSlots;
    }
    if (Object.keys(cleanPlatforms).length) products[productId] = cleanPlatforms;
  }
  if (!Object.keys(products).length) return null;
  return { schema: UPDATE_MANIFEST_SCHEMA, version, products };
}

// 按客户端自身 profile 与平台/打包方式从清单里取对应条目。
function selectManifestEntry(manifest, options) {
  if (!manifest || !isPlainObject(manifest.products)) return null;
  const opts = options || {};
  const profileId = String(opts.profileId || '').trim();
  if (!profileId) return null;
  const product = manifest.products[profileId];
  if (!isPlainObject(product)) return null;
  let platform;
  let slot;
  if (opts.runtime === true) {
    platform = 'windows';
    slot = 'runtime';
  } else if (opts.deb === true) {
    platform = 'linux';
    slot = linuxDebArch(opts.arch);
  } else if (opts.dmg === true) {
    platform = 'macos';
    slot = 'dmg';
  } else {
    platform = 'windows';
    slot = opts.portable ? 'portable' : 'setup';
  }
  if (!slot) return null;
  const entry = product[platform] && product[platform][slot];
  if (!isPlainObject(entry) || !entry.asset || !entry.sha256) return null;
  return { asset: entry.asset, size: Number(entry.size) || 0, sha256: entry.sha256 };
}

// 优先按发布清单解析安装包；清单缺失、版本不匹配或无效时回退旧的前缀白名单。
// 清单存在且版本匹配时以清单为准：清单里没有当前产品/平台条目，表示该源没有
// 提供对应安装包（例如 Gitee 镜像不含 Linux deb），不再按文件名猜测。
function resolveReleaseAsset(release, options) {
  const opts = options || {};
  const manifest = opts.manifest || null;
  if (manifest && manifest.version === releaseVersion(release)) {
    const entry = selectManifestEntry(manifest, opts);
    if (!entry) return null;
    const assets = Array.isArray(release && release.assets) ? release.assets : [];
    const asset = assets.find((item) =>
      item && item.name === entry.asset &&
      typeof item.browser_download_url === 'string'
    ) || null;
    if (!asset) return null;
    return {
      asset,
      size: entry.size || Number(asset.size) || 0,
      sha256: entry.sha256,
      fromManifest: true,
    };
  }
  const asset = selectReleaseAsset(release, opts);
  if (!asset) return null;
  return { asset, size: Number(asset.size) || 0, sha256: null, fromManifest: false };
}

// 解析 SHA256SUMS.txt（`<hash>  <filename>`，兼容 sha256sum 的 `*` 前缀与 CRLF）。
function parseChecksums(text) {
  const map = {};
  for (const line of String(text == null ? '' : text).split(/\r?\n/)) {
    const match = line.match(/^\s*([a-fA-F0-9]{64})\s+\*?(.+?)\s*$/);
    if (!match) continue;
    const name = match[2].trim();
    if (!name || name === '__proto__') continue;
    map[name] = match[1].toLowerCase();
  }
  return map;
}

function normalizeExpectedHex(expectedHex) {
  const text = String(expectedHex == null ? '' : expectedHex).trim().replace(/^sha256:/i, '');
  return /^[a-fA-F0-9]{64}$/.test(text) ? text.toLowerCase() : null;
}

// 校验 Buffer / Uint8Array / 文件路径的 SHA-256 是否与 expectedHex 一致。
// 文件路径走分块读取：安装包上限 500MB，整文件 readFileSync 会让常驻 daemon
// 在更新瞬间吃掉几百 MB 堆内存。
function verifySha256(bufferOrPath, expectedHex) {
  const expected = normalizeExpectedHex(expectedHex);
  if (!expected) return false;
  if (typeof bufferOrPath === 'string' && fs.existsSync(bufferOrPath)) {
    let fd;
    try {
      const hash = crypto.createHash('sha256');
      fd = fs.openSync(bufferOrPath, 'r');
      const buf = Buffer.allocUnsafe(1024 * 1024);
      let read = 0;
      while ((read = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
        hash.update(buf.subarray(0, read));
      }
      return hash.digest('hex') === expected;
    } catch (_) {
      return false;
    } finally {
      if (typeof fd === 'number') { try { fs.closeSync(fd); } catch (_) {} }
    }
  }
  let content;
  try {
    if (Buffer.isBuffer(bufferOrPath)) {
      content = bufferOrPath;
    } else if (bufferOrPath instanceof Uint8Array) {
      content = Buffer.from(bufferOrPath.buffer, bufferOrPath.byteOffset, bufferOrPath.byteLength);
    } else if (typeof bufferOrPath === 'string') {
      content = Buffer.from(bufferOrPath);
    } else {
      return false;
    }
  } catch (_) {
    return false;
  }
  const digest = crypto.createHash('sha256').update(content).digest('hex');
  return digest === expected;
}

// 仅允许 GitHub / Gitee 官方下载链路的 https 地址。
function validateAssetUrl(url) {
  try {
    const parsed = new URL(String(url == null ? '' : url));
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    const hostname = parsed.hostname.toLowerCase();
    // Release 资产会重定向到 GitHub/Gitee 控制的 CDN；只接受官方子域，
    // 避免放行任意第三方域名。
    return ALLOWED_ASSET_HOSTS.has(hostname) ||
      hostname.endsWith('.githubusercontent.com') ||
      hostname.endsWith('.gitee.com');
  } catch (_) {
    return false;
  }
}

// Windows 更新尝试的统一契约。daemon、面板与独立更新脚本都以此为准：
// 前端不再使用 180 秒、后台不再使用 240 秒，安装器也不再独立写死 600 秒。
const UPDATE_STAGES = Object.freeze({
  PRECHECK: 'precheck',
  STOP: 'stop',
  BACKUP: 'backup',
  INSTALL: 'install',
  EXTRACT: 'extract',
  COPY: 'copy',
  RESTART: 'restart',
  VERIFY: 'verify',
  ROLLBACK: 'rollback',
  DONE: 'done',
});

const UPDATE_STAGE_TIMEOUT_MS = Object.freeze({
  [UPDATE_STAGES.PRECHECK]: 30000,
  [UPDATE_STAGES.STOP]: 60000,
  [UPDATE_STAGES.BACKUP]: 300000,
  [UPDATE_STAGES.INSTALL]: 600000,
  [UPDATE_STAGES.EXTRACT]: 180000,
  [UPDATE_STAGES.COPY]: 300000,
  [UPDATE_STAGES.RESTART]: 60000,
  [UPDATE_STAGES.VERIFY]: 60000,
  [UPDATE_STAGES.ROLLBACK]: 180000,
  [UPDATE_STAGES.DONE]: 0,
});

// 总截止时间必须覆盖各阶段预算之和；阶段截止时间取“阶段预算”和“总截止时间”的较早者。
const UPDATE_ATTEMPT_TIMEOUT_MS = 30 * 60 * 1000;

// null 表示进度未知。安装/复制等耗时操作没有可信总量，不能伪造百分比。
const UPDATE_STAGE_PROGRESS = Object.freeze({
  [UPDATE_STAGES.PRECHECK]: null,
  [UPDATE_STAGES.STOP]: null,
  [UPDATE_STAGES.BACKUP]: null,
  [UPDATE_STAGES.INSTALL]: null,
  [UPDATE_STAGES.EXTRACT]: null,
  [UPDATE_STAGES.COPY]: null,
  [UPDATE_STAGES.RESTART]: null,
  [UPDATE_STAGES.VERIFY]: null,
  [UPDATE_STAGES.ROLLBACK]: null,
  [UPDATE_STAGES.DONE]: 100,
});

const UPDATE_FAILURE_POLICY = Object.freeze({
  'no-receipt': Object.freeze({ retryable: false, manualRequired: true }),
  timeout: Object.freeze({ retryable: true, manualRequired: false }),
  'directory-busy': Object.freeze({ retryable: true, manualRequired: false }),
  'spawn-error': Object.freeze({ retryable: true, manualRequired: false }),
  'install-failed': Object.freeze({ retryable: true, manualRequired: false }),
  'rollback-failed': Object.freeze({ retryable: false, manualRequired: true }),
  'permission-denied': Object.freeze({ retryable: false, manualRequired: true }),
  'integrity-error': Object.freeze({ retryable: false, manualRequired: true }),
  unknown: Object.freeze({ retryable: false, manualRequired: true }),
});

const UPDATE_ATTEMPT_RECEIPT_PREFIX = 'ATTEMPT ';

function updateTimestampMs(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) {
    const time = value.getTime();
    if (Number.isFinite(time)) return time;
  }
  if (typeof value === 'string' && value.trim()) {
    const time = Date.parse(value);
    if (Number.isFinite(time)) return time;
  }
  return fallback;
}

function updateIsoTimestamp(value) {
  return new Date(value).toISOString();
}

function createUpdateAttempt(options) {
  const opts = options || {};
  const now = updateTimestampMs(opts.now, Date.now());
  const timeoutMs = Math.max(0, updateTimestampMs(opts.timeoutMs, UPDATE_ATTEMPT_TIMEOUT_MS));
  const deadlineMs = updateTimestampMs(opts.deadlineAt, now + timeoutMs);
  return {
    attemptId: String(opts.attemptId || ''),
    status: 'installing',
    stage: UPDATE_STAGES.PRECHECK,
    stageStartedAt: updateIsoTimestamp(now),
    stageDeadlineAt: updateIsoTimestamp(Math.min(deadlineMs, now + UPDATE_STAGE_TIMEOUT_MS.precheck)),
    deadlineAt: updateIsoTimestamp(deadlineMs),
    pid: Number(opts.pid) || null,
    error: null,
    errorCode: null,
    retryable: true,
    manualRequired: false,
    progressKnown: false,
    progress: null,
  };
}

function transitionUpdateAttempt(attempt, stage, options) {
  const current = attempt || {};
  if (!Object.prototype.hasOwnProperty.call(UPDATE_STAGE_TIMEOUT_MS, stage)) {
    throw new Error('未知更新阶段: ' + stage);
  }
  const opts = options || {};
  const now = updateTimestampMs(opts.now, Date.now());
  const deadlineMs = updateTimestampMs(current.deadlineAt, now + UPDATE_ATTEMPT_TIMEOUT_MS);
  const configuredTimeout = updateTimestampMs(opts.timeoutMs, UPDATE_STAGE_TIMEOUT_MS[stage]);
  const timeoutMs = Math.max(0, configuredTimeout);
  // 回滚发生在正常截止时间之后也要执行；其它阶段仍受总截止时间约束。
  const stageDeadlineMs = stage === UPDATE_STAGES.ROLLBACK
    ? now + timeoutMs
    : Math.min(deadlineMs, now + timeoutMs);
  const progress = UPDATE_STAGE_PROGRESS[stage];
  return {
    ...current,
    status: stage === UPDATE_STAGES.DONE ? 'done' : 'installing',
    stage,
    stageStartedAt: updateIsoTimestamp(updateTimestampMs(opts.stageStartedAt, now)),
    stageDeadlineAt: updateIsoTimestamp(stageDeadlineMs),
    deadlineAt: updateIsoTimestamp(deadlineMs),
    error: null,
    errorCode: null,
    retryable: stage !== UPDATE_STAGES.DONE,
    manualRequired: false,
    progressKnown: typeof progress === 'number',
    progress,
  };
}

function classifyUpdateFailure(errorCode, options) {
  const opts = options || {};
  const code = String(errorCode || 'unknown');
  if (opts.rollbackSucceeded === false) return { ...UPDATE_FAILURE_POLICY['rollback-failed'] };
  return { ...(UPDATE_FAILURE_POLICY[code] || UPDATE_FAILURE_POLICY.unknown) };
}

function failUpdateAttempt(attempt, error, options) {
  const current = attempt || createUpdateAttempt();
  const opts = options || {};
  const now = updateTimestampMs(opts.now, Date.now());
  const errorCode = opts.rollbackSucceeded === false ? 'rollback-failed' : String(opts.errorCode || 'unknown');
  const policy = classifyUpdateFailure(errorCode, opts);
  return {
    ...current,
    status: 'error',
    stage: opts.stage || current.stage || UPDATE_STAGES.PRECHECK,
    stageStartedAt: current.stageStartedAt || updateIsoTimestamp(now),
    stageDeadlineAt: current.stageDeadlineAt || current.deadlineAt || updateIsoTimestamp(now),
    deadlineAt: current.deadlineAt || updateIsoTimestamp(now),
    finishedAt: updateIsoTimestamp(now),
    error: String((error && error.message) || error || '未知更新错误'),
    errorCode,
    retryable: policy.retryable,
    manualRequired: policy.manualRequired,
    progressKnown: false,
    progress: null,
  };
}

function getUpdateAttemptTiming(attempt, now) {
  const current = attempt || {};
  const nowMs = updateTimestampMs(now, Date.now());
  const startedMs = updateTimestampMs(current.stageStartedAt, nowMs);
  const deadlineMs = updateTimestampMs(current.deadlineAt, null);
  const stageDeadlineMs = updateTimestampMs(current.stageDeadlineAt, deadlineMs);
  return {
    waitedMs: Math.max(0, nowMs - startedMs),
    remainingMs: deadlineMs == null ? null : Math.max(0, deadlineMs - nowMs),
    expired: deadlineMs != null && nowMs >= deadlineMs,
    stageRemainingMs: stageDeadlineMs == null ? null : Math.max(0, stageDeadlineMs - nowMs),
    stageExpired: stageDeadlineMs != null && nowMs >= stageDeadlineMs,
  };
}

function getUpdateAttemptProgress(attempt) {
  const stage = attempt && attempt.stage;
  const percent = Object.prototype.hasOwnProperty.call(UPDATE_STAGE_PROGRESS, stage)
    ? UPDATE_STAGE_PROGRESS[stage]
    : null;
  return {
    percent,
    known: typeof percent === 'number',
    indeterminate: typeof percent !== 'number',
  };
}

function isUpdateAttemptActive(attempt, now) {
  if (!attempt || attempt.status !== 'installing') return false;
  const timing = getUpdateAttemptTiming(attempt, now);
  return attempt.stage === UPDATE_STAGES.ROLLBACK ? !timing.stageExpired : !timing.expired;
}

function parseUpdateAttemptReceipts(text, attemptId) {
  const expected = String(attemptId || '');
  let latest = null;
  for (const line of String(text == null ? '' : text).split(/\r?\n/)) {
    const index = line.indexOf(UPDATE_ATTEMPT_RECEIPT_PREFIX);
    if (index < 0) continue;
    try {
      const receipt = JSON.parse(line.slice(index + UPDATE_ATTEMPT_RECEIPT_PREFIX.length).trim());
      if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) continue;
      if (expected && receipt.attemptId !== expected) continue;
      latest = receipt;
    } catch (_) {}
  }
  return latest;
}

module.exports = {
  PACKAGE_NAMES,
  LINUX_DEB_PREFIXES,
  linuxDebPrefixesFor,
  releaseAssetPrefixesFor,
  linuxDebArch,
  UPDATE_STAGES,
  UPDATE_STAGE_TIMEOUT_MS,
  UPDATE_ATTEMPT_TIMEOUT_MS,
  UPDATE_STAGE_PROGRESS,
  UPDATE_FAILURE_POLICY,
  UPDATE_ATTEMPT_RECEIPT_PREFIX,
  compareVersions,
  releaseVersion,
  selectReleaseAsset,
  UPDATE_MANIFEST_ASSET,
  UPDATE_MANIFEST_SCHEMA,
  parseUpdateManifest,
  selectManifestEntry,
  resolveReleaseAsset,
  parseChecksums,
  verifySha256,
  validateAssetUrl,
  createUpdateAttempt,
  transitionUpdateAttempt,
  classifyUpdateFailure,
  failUpdateAttempt,
  getUpdateAttemptTiming,
  getUpdateAttemptProgress,
  isUpdateAttemptActive,
  parseUpdateAttemptReceipts,
};
