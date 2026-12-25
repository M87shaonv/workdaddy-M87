'use strict';

// Gitee 发行版同步：下载口径、资产筛选、配额、清理与只读判定。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  DEFAULT_REPO, CHECKSUM_ASSET, MIRROR_NOTICE, isManagedAssetName, parsePlatforms,
  giteeDownloadRoot, expectedAssetUrl, redact,
  uploadAttachment, checkSyncNeeded, selectAssets, assertBudget, planPrune,
  appendMirrorNotice, runSync, verifyAnonymous, parseArgs,
} = require('../gitee-release-sync.js');
const { validateAssetUrl, releaseVersion, compareVersions } = require('../update-service.js');

const root = path.join(__dirname, '..', '..');
const readSource = (...segments) => fs.readFileSync(path.join(root, ...segments), 'utf8')
  .replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const VERSION = '5.2.0.10';
const TAG = 'v' + VERSION;
const PRODUCTS = ['WorkDaddy-CN', 'WorkDaddy-AI', 'CodeDaddy-CN', 'CodeDaddy-AI'];
const ALL_ASSETS = [
  ...PRODUCTS.flatMap((p) => [`${p}-Setup-${VERSION}.exe`, `${p}-Portable-${VERSION}.zip`, `${p}-Runtime-${VERSION}.zip`]),
  ...PRODUCTS.flatMap((p) => ['amd64', 'arm64'].map((arch) => `${p}_${VERSION}_${arch}.deb`)),
  ...PRODUCTS.map((p) => `${p.toLowerCase()}-${VERSION}.dmg`),
  'update-manifest.json', CHECKSUM_ASSET,
];

test('资产筛选按平台与版本，只取受管文件', () => {
  const win = selectAssets(ALL_ASSETS, { version: VERSION, platforms: 'windows' });
  assert.equal(win.uploads.length, 14);
  const windows = win.uploads.filter((name) => name !== CHECKSUM_ASSET && name !== 'update-manifest.json');
  assert.equal(windows.length, 12);
  windows.forEach((name) => assert.match(name, /-(?:Setup|Portable|Runtime)-5\.2\.0\.10\.(?:exe|zip)$/i));
  assert.ok(win.uploads.includes('update-manifest.json'));
  assert.ok(!win.uploads.some((name) => /\.(?:deb|dmg)$/.test(name)));
  const count = (platforms, ext) => selectAssets(ALL_ASSETS, { version: VERSION, platforms })
    .uploads.filter((name) => name.endsWith(ext)).length;
  assert.equal(count('linux', '.deb'), 8);
  assert.equal(count('macos', '.dmg'), 4);
  assert.equal(selectAssets(ALL_ASSETS, { version: VERSION, platforms: 'windows,linux,macos' }).uploads.length, 26);
  const extra = ALL_ASSETS.concat(['workdaddy-Setup-5.2.0.9.exe', 'build-win.log', 'M87shaonv-workdaddy-M87-v5.2.0.10.zip']);
  const filtered = selectAssets(extra, { version: VERSION, platforms: 'windows' });
  assert.ok(!filtered.uploads.includes('workdaddy-Setup-5.2.0.9.exe') && !filtered.uploads.includes('build-win.log'));
  assert.ok(filtered.ignored.includes('M87shaonv-workdaddy-M87-v5.2.0.10.zip'));
});
test('配额守卫按实际体积拦截超额上传', () => {
  const files = ALL_ASSETS.map((name) => ({
    name,
    size: name.endsWith('.dmg') ? 79 * 1024 * 1024 : name.endsWith('.deb') ? 35 * 1024 * 1024
      : name.includes('-Setup-') ? 29 * 1024 * 1024 : name.includes('-Portable-') ? 41 * 1024 * 1024
        : name.includes('-Runtime-') ? 2 * 1024 * 1024 : 4096,
  }));
  assert.throws(() => assertBudget(files, 600 * 1024 * 1024), (e) => e.quota === true && /附件预算/.test(e.message));
  const windows = files.filter((f) => isManagedAssetName(f.name, VERSION) &&
    (f.name === CHECKSUM_ASSET || (!f.name.endsWith('.deb') && !f.name.endsWith('.dmg'))));
  assert.ok(assertBudget(windows) < 300 * 1024 * 1024);
  const mirrored = assertBudget(files.filter((f) => isManagedAssetName(f.name, VERSION) && !f.name.endsWith('.deb')));
  assert.ok(mirrored > 550 * 1024 * 1024 && mirrored < 650 * 1024 * 1024);
  assert.throws(() => assertBudget([{ name: 'workdaddy-Portable-5.2.0.10.zip', size: 120 * 1024 * 1024 }]), (e) => e.quota === true && /100MB/.test(e.message));
});
test('清理旧版本整条发行版，保留当前版本与源码包', () => {
  const downloadRoot = giteeDownloadRoot(DEFAULT_REPO, TAG);
  const releases = [
    { id: 10, tag_name: 'v5.2.0.10', assets: [{ id: 1, name: 'workdaddy-Setup-5.2.0.10.exe', browser_download_url: downloadRoot + '/workdaddy-Setup-5.2.0.10.exe' }] },
    { id: 9, tag_name: 'v5.2.0.9', assets: [{ id: 2, name: 'workdaddy-Setup-5.2.0.9.exe' }, { id: 3, name: 'SHA256SUMS.txt' }, { id: 4, name: 'M87monster-workdaddy-M87-v5.2.0.9.zip' }] },
    { id: 8, tag_name: 'v5.2.0.8', assets: [{ id: 5, name: 'workdaddy-Portable-5.2.0.8.zip' }] },
  ];
  const opts = { keep: 1, currentReleaseId: 10, versionOf: releaseVersion, compareVersions };
  const deletions = planPrune(releases, opts);
  assert.deepEqual(deletions.map((item) => item.tag), ['v5.2.0.9', 'v5.2.0.8']);
  assert.deepEqual(deletions[0].assets.map((asset) => asset.name), ['workdaddy-Setup-5.2.0.9.exe', 'SHA256SUMS.txt']);
  assert.deepEqual(planPrune(releases, { ...opts, keep: 2 }).map((item) => item.tag), ['v5.2.0.8']);
});
test('说明、参数与脱敏', () => {
  const daemon = readSource('scripts/daemon.js');
  assert.ok(daemon.includes(`const UPDATE_GITEE_REPO = process.env.WBSWITCH_GITEE_REPO || '${DEFAULT_REPO}'`));
  assert.ok(daemon.includes('downloadRoot: `https://gitee.com/${UPDATE_GITEE_REPO}/releases/download`'));
  assert.equal(validateAssetUrl(expectedAssetUrl(DEFAULT_REPO, TAG, 'x.zip')), true);
  const once = appendMirrorNotice('修复', ['windows']);
  assert.ok(once.includes(MIRROR_NOTICE));
  assert.equal(appendMirrorNotice(once, ['windows']), once); assert.equal(appendMirrorNotice('', ['windows']), MIRROR_NOTICE);
  assert.equal(redact('token=abcdef1234567890', 'abcdef1234567890'), 'token=***'); assert.throws(() => parsePlatforms('windows,ios'), /未知平台/);
  assert.equal(parseArgs([]).platforms, 'windows,macos');
});
function temporaryDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workdaddy-gitee-sync-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function writeAssets(dir, names, size) {
  return names.map((name) => {
    const filePath = path.join(dir, name);
    fs.writeFileSync(filePath, Buffer.alloc(size || 8));
    return { name, path: filePath, size: size || 8 };
  });
}
function syncOptions(files, fetchImpl, extra) {
  return {
    repo: DEFAULT_REPO, tag: TAG, version: VERSION, token: 'test-token', files,
    platforms: 'windows', keep: 1, body: '说明', target: 'abc1234', fetchImpl, log: () => {}, ...extra,
  };
}
function fakeFetch(state) {
  const calls = [];
  const respond = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
  const fetchImpl = async (url, init) => {
    const method = (init && init.method) || 'GET';
    const apiPath = (url instanceof URL ? url : new URL(String(url))).pathname.replace('/api/v5/repos/' + state.repo, '');
    calls.push({ method, path: apiPath });
    const assets = state.release && state.release.assets;
    if (method === 'GET' && apiPath === '/releases/tags/' + encodeURIComponent(state.tag)) return state.release ? respond(200, state.release) : respond(404, { message: 'Not Found' });
    if (method === 'GET' && apiPath === '/releases') return respond(200, state.releases || []);
    if (method === 'GET' && apiPath === '/releases/100/attach_files') return respond(200, (assets || []).slice());
    if (method === 'POST' && apiPath === '/releases') { state.release = { id: 100, tag_name: state.tag, assets: [] }; state.releases = [state.release].concat(state.releases || []); return respond(201, state.release); }
    if (method === 'POST' && apiPath === '/releases/100/attach_files') {
      const file = init && init.body && typeof init.body.get === 'function' ? init.body.get('file') : null;
      const name = file && file.name ? file.name : 'uploaded';
      assets.push({ id: 200 + assets.length, name, browser_download_url: expectedAssetUrl(state.repo, state.tag, name) });
      return respond(201, assets[assets.length - 1]);
    }
    if (method === 'DELETE' && /^\/releases\/\d+\/attach_files\/\d+$/.test(apiPath)) { (state.deleted = state.deleted || []).push(Number(apiPath.split('/').pop())); return respond(204); }
    if (method === 'DELETE' && /^\/releases\/\d+$/.test(apiPath)) {
      if (state.deleteReleaseFails) return respond(405, { message: 'not allowed' });
      const id = Number(apiPath.split('/').pop()); (state.deletedReleases = state.deletedReleases || []).push(id);
      state.releases = (state.releases || []).filter((item) => item.id !== id); return respond(204);
    }
    if (method === 'PATCH') return respond(200, state.release);
    return respond(404, { message: 'unexpected ' + method + ' ' + apiPath });
  };
  return { fetchImpl, calls };
}

test('首次同步创建发行版，重跑跳过已有附件', async (t) => {
  const dir = temporaryDir(t);
  const files = writeAssets(dir, ['workdaddy-Setup-5.2.0.10.exe', 'workdaddy-Portable-5.2.0.10.zip', CHECKSUM_ASSET]);
  const state = { repo: DEFAULT_REPO, tag: TAG, release: null, releases: [] };
  const { fetchImpl, calls } = fakeFetch(state);
  const summary = await runSync(syncOptions(files, fetchImpl));
  assert.equal(summary.created, true);
  assert.equal(summary.uploaded.length, 3);
  assert.equal(summary.releaseId, 100);
  assert.ok(calls.some((c) => c.method === 'POST' && c.path === '/releases'));
  const second = await runSync(syncOptions(files, fetchImpl));
  assert.equal(second.created, false);
  assert.equal(second.uploaded.length, 0);
  assert.equal(second.skipped.length, 3);
});
test('旧版本整条清理，删除不可用时降级删附件', async (t) => {
  const dir = temporaryDir(t);
  const files = writeAssets(dir, ['workdaddy-Setup-5.2.0.10.exe', CHECKSUM_ASSET]);
  const current = { id: 100, tag_name: TAG, assets: [{ id: 1, name: 'workdaddy-Setup-5.2.0.10.exe' }] };
  const older = [
    { id: 99, tag_name: 'v5.2.0.9', assets: [{ id: 77, name: 'workdaddy-Setup-5.2.0.9.exe' }] },
    { id: 98, tag_name: 'v5.2.0.8', assets: [{ id: 5, name: 'workdaddy-Portable-5.2.0.8.zip' }] },
  ];
  const state = { repo: DEFAULT_REPO, tag: TAG, release: current, releases: [current, ...older] };
  const summary = await runSync(syncOptions(files, fakeFetch(state).fetchImpl));
  assert.deepEqual(state.deletedReleases, [99, 98]);
  assert.deepEqual(summary.pruned, ['v5.2.0.9', 'v5.2.0.8']);
  assert.equal(state.deleted, undefined);
  const fallback = { repo: DEFAULT_REPO, tag: TAG, release: { id: 100, tag_name: TAG, assets: [{ id: 1, name: 'workdaddy-Setup-5.2.0.10.exe' }] }, deleteReleaseFails: true };
  fallback.releases = [fallback.release, ...older];
  const second = await runSync(syncOptions(files, fakeFetch(fallback).fetchImpl));
  assert.deepEqual(fallback.deleted, [77, 5]);
  assert.deepEqual(second.pruned, ['v5.2.0.9/workdaddy-Setup-5.2.0.9.exe', 'v5.2.0.8/workdaddy-Portable-5.2.0.8.zip']);
});
test('同名附件体积变化删了重传，缺失附件补传', async (t) => {
  const dir = temporaryDir(t);
  const files = writeAssets(dir, ['workdaddy-Setup-5.2.0.10.exe', CHECKSUM_ASSET], 16);
  const current = { id: 100, tag_name: TAG, assets: [{ id: 11, name: 'workdaddy-Setup-5.2.0.10.exe', size: 8 }, { id: 12, name: CHECKSUM_ASSET, size: 16 }] };
  const state = { repo: DEFAULT_REPO, tag: TAG, release: current, releases: [current] };
  const { fetchImpl } = fakeFetch(state);
  const summary = await runSync(syncOptions(files, fetchImpl));
  assert.deepEqual(summary.replaced, ['workdaddy-Setup-5.2.0.10.exe']);
  assert.deepEqual(summary.uploaded, ['workdaddy-Setup-5.2.0.10.exe']);
  assert.deepEqual(summary.skipped, [CHECKSUM_ASSET]);
  assert.deepEqual(state.deleted, [11]);
  const dmg = writeAssets(dir, ['workdaddy-5.2.0.10.dmg'], 24).concat(writeAssets(dir, [CHECKSUM_ASSET], 16));
  const addOn = await runSync(syncOptions(dmg, fetchImpl, { platforms: 'windows,macos' }));
  assert.deepEqual(addOn.uploaded, ['workdaddy-5.2.0.10.dmg']);
});
test('缺少校验文件时拒绝同步', async (t) => {
  const dir = temporaryDir(t);
  const files = writeAssets(dir, ['workdaddy-Setup-5.2.0.10.exe']);
  await assert.rejects(runSync(syncOptions(files, fakeFetch({ repo: DEFAULT_REPO, tag: TAG, release: null, releases: [] }).fetchImpl)), /SHA256SUMS\.txt/);
});
test('匿名校验要求资产公开可读且下载地址逐字一致', async () => {
  const asset = (name, browser_download_url) => ({ name, browser_download_url });
  const good = {
    tag_name: TAG,
    assets: [
      asset('workdaddy-Setup-5.2.0.10.exe', expectedAssetUrl(DEFAULT_REPO, TAG, 'workdaddy-Setup-5.2.0.10.exe')),
      asset('M87monster-workdaddy-M87-v5.2.0.10.zip', 'https://gitee.com/M87monster/workdaddy-M87/archive/refs/tags/v5.2.0.10.zip'),
    ],
  };
  const run = (release) => verifyAnonymous({
    repo: DEFAULT_REPO, tag: TAG, expected: ['workdaddy-Setup-5.2.0.10.exe'],
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify(release) }),
  });
  assert.equal((await run(good)).root, giteeDownloadRoot(DEFAULT_REPO, TAG));
  await assert.rejects(run({ tag_name: TAG, assets: [] }), /匿名读取缺少/);
  await assert.rejects(run({ tag_name: TAG, assets: [asset('workdaddy-Setup-5.2.0.10.exe', 'https://example.com/x.exe')] }), /下载地址与更新口径不一致/);
});
test('真实上传走流式 multipart', async (t) => {
  const dir = temporaryDir(t);
  const name = 'workdaddy-Portable-5.2.0.10.zip';
  const filePath = path.join(dir, name);
  const payload = Buffer.alloc(128 * 1024, 7);
  fs.writeFileSync(filePath, payload);
  let received = null;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      received = { headers: req.headers, body: Buffer.concat(chunks) };
      res.writeHead(201);
      res.end(JSON.stringify({ browser_download_url: expectedAssetUrl(DEFAULT_REPO, TAG, name) }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const result = await uploadAttachment({ api: `http://127.0.0.1:${server.address().port}/api/v5`, repo: DEFAULT_REPO, releaseId: 100, token: 'test-token', name, filePath });
  assert.equal(result.browser_download_url, expectedAssetUrl(DEFAULT_REPO, TAG, name));
  assert.match(received.headers['content-type'], /^multipart\/form-data; boundary=/);
  const text = received.body.toString('latin1');
  assert.match(text, /name="access_token"\r\n\r\ntest-token/);
  assert.match(text, /name="file"; filename="workdaddy-Portable-5\.2\.0\.10\.zip"/); assert.ok(received.body.includes(payload));
});
function expectedFile(t, assets) {
  const dir = temporaryDir(t);
  const file = path.join(dir, 'github-release.json');
  fs.writeFileSync(file, JSON.stringify({ assets }));
  return file;
}

test('只读判定：缺附件、体积变化、齐全、无发行版与强制模式', async (t) => {
  const base = { repo: DEFAULT_REPO, tag: TAG, version: VERSION, platforms: 'windows' };
  const expected = [{ name: 'workdaddy-Setup-5.2.0.10.exe', size: 100 }, { name: 'workdaddy-Portable-5.2.0.10.zip', size: 50 }, { name: 'WorkDaddy_5.2.0.10_amd64.deb', size: 999 }, { name: CHECKSUM_ASSET, size: 10 }];
  const file = expectedFile(t, expected);
  const remote = (assets) => fakeFetch({ repo: DEFAULT_REPO, tag: TAG, release: assets ? { id: 1, tag_name: TAG, assets } : null }).fetchImpl;
  const missing = await checkSyncNeeded({ ...base, expectedFile: file, fetchImpl: remote([{ name: CHECKSUM_ASSET, size: 10 }]) });
  assert.equal(missing.needed, true);
  assert.deepEqual(missing.missing.sort(), ['workdaddy-Portable-5.2.0.10.zip', 'workdaddy-Setup-5.2.0.10.exe']);
  assert.equal(missing.expected, 3);
  const complete = expected.slice(0, 1).concat(expected[3]);
  const completeFile = expectedFile(t, complete);
  const ok = await checkSyncNeeded({ ...base, expectedFile: completeFile, fetchImpl: remote(complete) });
  assert.equal(ok.reason, 'complete'); assert.equal(ok.needed, false);
  const absent = await checkSyncNeeded({ ...base, expectedFile: completeFile, fetchImpl: remote(null) });
  assert.equal(absent.reason, 'gitee-release-missing');
  const forced = await checkSyncNeeded({ ...base, expectedFile: completeFile, replaceExisting: true, fetchImpl: async () => { throw new Error('不应请求'); } });
  assert.equal(forced.reason, 'force');
  const stale = await checkSyncNeeded({ ...base, expectedFile: completeFile, fetchImpl: remote([{ name: 'workdaddy-Setup-5.2.0.10.exe', size: 90 }, expected[3]]) });
  assert.equal(stale.reason, 'assets-missing-or-stale'); assert.equal(stale.needed, true);
});
