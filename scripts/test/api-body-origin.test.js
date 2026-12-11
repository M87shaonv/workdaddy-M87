'use strict';

// R6/R7 回归：请求体上限按实际累计字节生效（chunked 无 content-length 也要拦）、
// 只有会话/备份导入恢复允许 256MB、Origin 只放行当前产品官方来源与 loopback，
// 以及发布流水线里便携包冒烟 job 的静态存在性。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const root = path.join(__dirname, '..', '..');
const daemon = fs.readFileSync(path.join(root, 'scripts', 'daemon.js'), 'utf8')
  .replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const { VIDEO_MAX_BYTES } = require('../wallpaper-video.js');
const workflow = fs.readFileSync(path.join(root, '.github', 'workflows', 'release-windows.yml'), 'utf8')
  .replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const smokeScript = fs.readFileSync(path.join(root, 'scripts', 'smoke-portable.ps1'), 'utf8')
  .replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

function sourceBlock(startMarker, endMarker) {
  const start = daemon.indexOf(startMarker);
  assert.ok(start >= 0, `${startMarker} 必须存在`);
  const end = daemon.indexOf(endMarker, start);
  assert.ok(end > start, `${endMarker} 必须位于 ${startMarker} 之后`);
  return daemon.slice(start, end + endMarker.length);
}

function bodySandbox() {
  const start = daemon.indexOf('const MAX_READ_BODY_BYTES');
  const readStart = daemon.indexOf('function readBody(req)', start);
  const readEnd = daemon.indexOf('\n}', readStart) + 2;
  const jsonStart = daemon.indexOf('function json(res, code, obj) {');
  const jsonEnd = daemon.indexOf('\n}', jsonStart) + 2;
  assert.ok(start >= 0 && readStart > start && readEnd > readStart, 'readBody 实现必须可定位');
  assert.ok(jsonStart > 0 && jsonEnd > jsonStart, 'json 实现必须可定位');
  const sandbox = { Buffer, setImmediate };
  vm.createContext(sandbox);
  vm.runInContext(
    // bodyLimitForPath 直接复用上传处理器的 VIDEO_MAX_BYTES，单测沙箱需要同一常量。
    'const VIDEO_MAX_BYTES = ' + VIDEO_MAX_BYTES + ';\n' +
    daemon.slice(start, readEnd) + '\n' + daemon.slice(jsonStart, jsonEnd) +
      '\nthis.readBody = readBody; this.bodyLimitForPath = bodyLimitForPath;' +
      '\nthis.rejectOversizedBody = rejectOversizedBody;' +
      '\nthis.MAX_API_BODY_BYTES = MAX_API_BODY_BYTES; this.MAX_READ_BODY_BYTES = MAX_READ_BODY_BYTES;' +
      '\nthis.WALLPAPER_BODY_BYTES = WALLPAPER_BODY_BYTES;',
    sandbox
  );
  return sandbox;
}

// 把 handleApi 入口的 content-length 预检原样放进沙箱执行，验证真实路由分支，
// 而不是只断言源码出现顺序。
function runBodyPrecheck(sandbox, pathname, declaredBytes) {
  const start = daemon.indexOf("const declaredBodyBytes = Number(req.headers['content-length'] || 0);");
  const end = daemon.indexOf("\n  if (req.method === 'POST' && p === '/api/inject')", start);
  assert.ok(start > 0 && end > start, '入口 content-length 预检必须可定位');
  const precheck = daemon.slice(start, end);
  const res = fakeResponse();
  let destroyed = 0;
  const req = {
    headers: { 'content-length': String(declaredBytes) },
    __wbsRes: res,
    destroy() { destroyed++; },
  };
  sandbox.p = pathname;
  sandbox.req = req;
  sandbox.res = res;
  vm.runInContext('(function (p, req, res) {\n' + precheck + '\n})(p, req, res);', sandbox);
  // destroy 是异步的，返回 getter 才能读到最终计数。
  return {
    res,
    status: res.status,
    get destroyed() { return destroyed; },
  };
}

function originSandbox(profile) {
  const block = sourceBlock('const PRODUCT_ORIGIN_DOMAINS', 'function isAllowedApiOrigin(origin) {');
  const fnStart = daemon.indexOf('function isAllowedApiOrigin(origin) {');
  const fnEnd = daemon.indexOf('\n}', fnStart) + 2;
  const sandbox = { URL, PROFILE: profile };
  vm.createContext(sandbox);
  vm.runInContext(
    daemon.slice(daemon.indexOf('const PRODUCT_ORIGIN_DOMAINS'), fnEnd) +
      '\nthis.isAllowedApiOrigin = isAllowedApiOrigin;',
    sandbox
  );
  assert.ok(block.includes('PRODUCT_ORIGIN_DOMAINS'));
  return sandbox;
}

function fakeResponse() {
  return {
    writableEnded: false, destroyed: false, headersSent: false, status: 0, body: '',
    writeHead(code) { this.status = code; this.headersSent = true; },
    end(body) { this.body = String(body || ''); this.writableEnded = true; },
  };
}

test('chunked 请求没有 content-length：累计字节超限返回 413 并断开连接', async () => {
  const sandbox = bodySandbox();
  const res = fakeResponse();
  const req = new EventEmitter();
  req.__wbsRes = res;
  let destroyed = 0;
  req.destroy = () => { destroyed++; };
  req.__wbsBodyLimit = 1024;
  const pending = sandbox.readBody(req);
  pending.catch(() => {});
  req.emit('data', Buffer.alloc(700));
  req.emit('data', Buffer.alloc(700));
  await assert.rejects(pending, (error) => error.statusCode === 413);
  assert.equal(res.status, 413, '超限必须立即回 413，而不是按空 body 继续执行业务');
  assert.deepEqual(JSON.parse(res.body), { ok: false, error: '请求体过大' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(destroyed, 1, '超限后必须销毁连接停止收流');
});

test('上传路由各自的上限：会话导入 256MB、主题视频 128MB、自定义壁纸 16MB，其余 8MB', () => {
  const sandbox = bodySandbox();
  const MB = 1024 * 1024;
  assert.equal(sandbox.MAX_API_BODY_BYTES, 8 * MB);
  assert.equal(sandbox.MAX_READ_BODY_BYTES, 256 * MB);
  assert.equal(sandbox.bodyLimitForPath('/api/status'), 8 * MB);
  assert.equal(sandbox.bodyLimitForPath('/api/sessions/import'), 256 * MB);
  assert.equal(sandbox.bodyLimitForPath('/api/sessions/import/'), 8 * MB, '只认完整路径，不做前缀放大');
  assert.equal(sandbox.bodyLimitForPath('/api/theme-video/upload'), 128 * MB, '视频上传必须与处理器共用 128MB');
  assert.equal(sandbox.bodyLimitForPath('/api/theme-video/upload?x=1'), 8 * MB, 'query 由 URL 解析剥离，原始路径不放大');
  assert.equal(sandbox.bodyLimitForPath('/api/custom-wallpapers'), 16 * MB, '10MB 图片 base64 后仍要放行');
  assert.equal(sandbox.bodyLimitForPath('/api/custom-wallpapers/'), 8 * MB);
  // 不存在的备份路由不再占位。
  assert.equal(sandbox.bodyLimitForPath('/api/backup/import'), 8 * MB);
  assert.equal(sandbox.bodyLimitForPath('/api/backup/restore'), 8 * MB);
  // handleApi 必须把同一套上限写进 req，readBody 才能按路径生效。
  assert.match(daemon, /req\.__wbsBodyLimit = bodyLimitForPath\(p\);/);
  assert.match(daemon, /if \(declaredBodyBytes > bodyLimitForPath\(p\)\)/);
  assert.match(daemon, /function readBody\(req\) \{/);
});

test('入口 content-length 预检按真实路由放行大请求，普通 API 仍返回 413', async () => {
  const sandbox = bodySandbox();
  const MB = 1024 * 1024;

  const video = runBodyPrecheck(sandbox, '/api/theme-video/upload', 20 * MB);
  assert.equal(video.status, 0, '20MB 视频必须在入口放行，交给上传处理器');
  assert.equal(video.destroyed, 0, '放行时不能断开连接');

  const wallpaper = runBodyPrecheck(sandbox, '/api/custom-wallpapers', 10 * MB);
  assert.equal(wallpaper.status, 0, '10MB 自定义壁纸必须放行');

  const sessionImport = runBodyPrecheck(sandbox, '/api/sessions/import', 20 * MB);
  assert.equal(sessionImport.status, 0, '会话导入仍允许 256MB');

  const ordinary = runBodyPrecheck(sandbox, '/api/status', 9 * MB);
  assert.equal(ordinary.status, 413, '普通 API 超过 8MB 必须 413');
  assert.deepEqual(JSON.parse(ordinary.res.body), { ok: false, error: '请求体过大' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(ordinary.destroyed, 1, '413 写出后才断开连接');

  const nearPrefix = runBodyPrecheck(sandbox, '/api/sessions/imports', 9 * MB);
  assert.equal(nearPrefix.status, 413, '前缀相似路径不能借到大上限');

  const removedBackup = runBodyPrecheck(sandbox, '/api/backup/import', 9 * MB);
  assert.equal(removedBackup.status, 413, '不存在的备份路由必须按普通 API 限制');
});

test('413 先写完整响应再断开，避免客户端只看到 ECONNRESET', async () => {
  const sandbox = bodySandbox();
  const { EventEmitter } = require('node:events');
  const res = new EventEmitter();
  res.writableEnded = false;
  res.destroyed = false;
  res.headersSent = false;
  res.status = 0;
  res.body = '';
  res.writeHead = (code) => { res.status = code; res.headersSent = true; };
  res.end = (body) => { res.body = String(body || ''); res.writableEnded = true; };
  let destroyed = 0;
  const req = { destroy() { destroyed++; } };
  sandbox.rejectOversizedBody(req, res);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(res.status, 413);
  assert.equal(destroyed, 0, '响应还没 finish 时不能提前断连');
  res.emit('finish');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(destroyed, 1, 'finish 之后才销毁连接');
});

test('本产品官方 Origin 与 loopback 放行，跨产品来源拒绝', () => {
  const cn = originSandbox({ id: 'workbuddy-cn', customTarget: false, apiHost: 'https://www.codebuddy.cn' });
  assert.equal(cn.isAllowedApiOrigin('https://www.workbuddy.cn'), true);
  assert.equal(cn.isAllowedApiOrigin('https://accounts.workbuddy.cn'), true);
  assert.equal(cn.isAllowedApiOrigin('https://www.codebuddy.cn'), false, 'WorkBuddy CN 不应放行 CodeDaddy 的来源');
  assert.equal(cn.isAllowedApiOrigin('https://www.workbuddy.ai'), false, '国际版来源必须拒绝');
  assert.equal(cn.isAllowedApiOrigin('https://www.workbuddy.cn.evil.example'), false);
  assert.equal(cn.isAllowedApiOrigin('http://127.0.0.1:47821'), true);
  assert.equal(cn.isAllowedApiOrigin('http://localhost:47821'), true);
  assert.equal(cn.isAllowedApiOrigin('null'), true, 'CodeDaddy IDE 工作台请求没有 http Origin');
  assert.equal(cn.isAllowedApiOrigin(''), true, '本地 CLI/启动器没有 Origin');

  const ide = originSandbox({ id: 'codebuddy-cn', customTarget: false, apiHost: 'https://www.codebuddy.cn' });
  assert.equal(ide.isAllowedApiOrigin('https://www.codebuddy.cn'), true);
  assert.equal(ide.isAllowedApiOrigin('https://www.workbuddy.cn'), false);

  const intl = originSandbox({ id: 'codebuddy-intl', customTarget: false, apiHost: 'https://www.codebuddy.ai' });
  assert.equal(intl.isAllowedApiOrigin('https://www.codebuddy.ai'), true);
  assert.equal(intl.isAllowedApiOrigin('https://www.workbuddy.ai'), false);

  const custom = originSandbox({ id: 'workbuddy-cn', customTarget: true, apiHost: 'https://custom.example' });
  assert.equal(custom.isAllowedApiOrigin('https://custom.example'), true);
  assert.equal(custom.isAllowedApiOrigin('https://www.workbuddy.cn'), false);
});

test('发布流水线包含便携包冒烟 job，且不阻塞既有发布流程', () => {
  const start = workflow.indexOf('smoke-portable:');
  assert.ok(start > 0, 'release-windows.yml 必须包含 smoke-portable job');
  const job = workflow.slice(start);
  assert.match(job, /continue-on-error: true/, '冒烟失败不能阻塞发布');
  assert.match(job, /needs: release/);
  assert.match(job, /download-artifact@v4/);
  assert.match(job, /smoke-portable\.ps1/);

  // 冒烟脚本必须使用隔离数据目录、独立 UI/CDP 端口，并覆盖状态/面板/残留三项。
  assert.match(smokeScript, /WBSWITCH_DATA_DIR/);
  assert.match(smokeScript, /WBSWITCH_CDP_PORT/);
  assert.match(smokeScript, /WBSWITCH_PORT/);
  assert.match(smokeScript, /BUILD_PRODUCTS/);
  assert.match(smokeScript, /\/api\/status/);
  assert.match(smokeScript, /\/api\/inject/);
  assert.match(smokeScript, /wbs-root/);
  assert.match(smokeScript, /api\/shutdown/);

  // 既有的 12 资产 / 6 便携包流程原样保留。
  assert.match(workflow, /期望 12 个发布资产/);
  assert.match(workflow, /\$zips\.Count -ne 6/);
});
// 安全回归：模型探测的 SSRF 闸门、密钥默认脱敏与诊断 PII 脱敏必须留在服务端。
test('模型探测拦截内网目标，密钥默认脱敏，诊断不再落 accountSnapshot PII', () => {
  const lib = fs.readFileSync(path.join(root, 'scripts', 'lib.js'), 'utf8');
  assert.match(daemon, /function assertProbeTargetAllowed/, '模型探测必须先校验目标地址');
  assert.match(daemon, /function ipv6Groups/, 'IPv6 必须归一化成字节组后再分类');
  assert.match(daemon, /groups\[5\] === 0xffff/, 'IPv4 映射 IPv6 必须按内嵌地址重新分类');
  assert.match(daemon, /pinnedProbeLookup/, '校验后的地址必须固定给连接，防止 DNS 重绑定');
  assert.doesNotMatch(daemon, /fetch\(target, \{/, '探测请求不能再用 fetch 二次解析域名');
  assert.match(daemon, /WBSWITCH_MODEL_PROBE_ALLOW_PRIVATE/, '内网探测必须有显式开关');
  assert.match(daemon, /169\.254\.0\.0/, '链路本地/云元数据地址必须被拒绝');
  assert.match(daemon, /p === '\/api\/models\/reveal'/, '明文密钥只能走显式 reveal 接口');
  assert.doesNotMatch(daemon, /sanitizeModel\([^)]*revealKey: true/, '列表接口不能再直接返回明文');
  assert.doesNotMatch(lib, /revealKey: true/, 'lib 内不再有明文列表调用');
  assert.match(lib, /apiKey 不能保存脱敏值/, '脱敏值不能写回配置');
  assert.match(daemon, /accountSnapshot\|oneidAccountId\|enterpriseId/, '诊断脱敏必须覆盖 accountSnapshot 身份字段');
});

// 更新包解包前必须校验条目，杜绝 zip-slip。
test('apply-update.ps1 在 Expand-Archive 前校验 zip 条目', () => {
  const apply = fs.readFileSync(path.join(root, 'scripts', 'apply-update.ps1'), 'utf8');
  assert.match(apply, /ZipFile\]::OpenRead/, '必须先读取条目清单');
  assert.match(apply, /非法路径条目/, '绝对路径和 .. 条目必须拒绝');
  assert.ok(apply.indexOf('OpenRead') < apply.indexOf('Expand-Archive -LiteralPath'), '校验必须在解包之前');
});

