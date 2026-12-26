'use strict';

// 本地发布入口：参数解析、Git Bash 定位、构建后发布编排与发布说明校验。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseArgs, findGitBash, isWslBash, buildWindowsCommand, publishArgs, main } = require('../release-local.js');
const { resolveReleaseNotes, validateReleaseNotes } = require('../release-notes.js');

const ROOT = path.resolve(__dirname, '..', '..');
const VALID = '# v5.2.0.12\n\n## 更新\n\n- 新增能力\n\n## 修复\n\n- 修复问题\n';

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workdaddy-release-notes-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeNotes(root, version, content) {
  const dir = path.join(root, 'docs', 'releases');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `v${version}.md`), content);
}

test('parseArgs 解析构建与发布选项并拒绝未知参数与缺值', () => {
  const options = parseArgs([
    '--version', '5.2.0.14', '--dry-run', '--replace-existing', '--skip-refs', '--no-verify',
    '--keep', '2', '--repo', 'owner/repo', '--git-bash', 'C:\\Git\\bin\\bash.exe',
  ], {});
  assert.deepEqual(
    [options.version, options.dryRun, options.replaceExisting, options.skipRefs, options.noVerify, options.keep, options.repo, options.gitBashPath, options.skipBuild],
    ['5.2.0.14', true, true, true, true, '2', 'owner/repo', 'C:\\Git\\bin\\bash.exe', false]
  );
  assert.throws(() => parseArgs(['--bogus'], {}), /未知参数/);
  assert.throws(() => parseArgs(['--version'], {}), /缺少取值/);
});

test('findGitBash 优先显式路径、安装目录与 git 推导，并排除 WSL', () => {
  const env = {
    GIT_BASH_PATH: 'E:\\PortableGit\\bin\\bash.exe', ProgramFiles: 'C:\\Program Files',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)', PATH: 'C:\\Windows\\System32;C:\\Windows',
  };
  const portable = 'E:\\PortableGit\\bin\\bash.exe';
  assert.equal(findGitBash({ env, exists: (p) => p.toLowerCase() === portable.toLowerCase(), whereGit: () => [] }), path.resolve(portable));
  const common = 'C:\\Program Files\\Git\\bin\\bash.exe';
  assert.equal(findGitBash({ env: { ProgramFiles: 'C:\\Program Files' }, exists: (p) => p.toLowerCase() === common.toLowerCase(), whereGit: () => [] }), path.resolve(common));
  const fromGit = 'D:\\Tools\\Git\\bin\\bash.exe';
  assert.equal(findGitBash({ env: { PATH: 'C:\\Windows\\System32' }, exists: (p) => p.toLowerCase() === path.resolve(fromGit).toLowerCase(), whereGit: () => ['D:\\Tools\\Git\\cmd\\git.exe'] }), path.resolve(fromGit));
  assert.equal(findGitBash({ env: { PATH: 'C:\\Windows\\System32' }, exists: () => true, whereGit: () => ['C:\\Windows\\System32\\bash.exe'] }), '', '不能选到 WSL bash');
  assert.ok(isWslBash('C:\\Windows\\System32\\bash.exe') && !isWslBash('C:\\Program Files\\Git\\bin\\bash.exe'));
  const gitExe = path.resolve('fake-git-root', 'cmd', 'git.exe');
  const bashExe = path.resolve('fake-git-root', 'bin', 'bash.exe');
  const exists = (candidate) => [gitExe, bashExe].includes(path.resolve(candidate));
  assert.equal(findGitBash({ env: { PATH: path.dirname(gitExe) }, exists, whereGit: () => [] }), bashExe);
});

test('buildWindowsCommand 与 publishArgs 透传版本和发布开关', () => {
  const build = buildWindowsCommand({ root: ROOT, version: '5.2.0.14', bashPath: 'C:\\Git\\bin\\bash.exe', env: {} });
  assert.equal(build.command, 'powershell.exe');
  assert.deepEqual(build.args, [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'scripts', 'build-win-release.ps1'),
    '-Version', '5.2.0.14', '-GitBashPath', 'C:\\Git\\bin\\bash.exe',
  ]);
  const options = { ...parseArgs(['--version', '5.2.0.14', '--replace-existing', '--dry-run'], {}), fromGithub: false };
  const args = publishArgs({ root: ROOT, version: '5.2.0.14', options });
  assert.equal(args[0], path.join(ROOT, 'scripts', 'gitee-publish-local.js'));
  assert.equal(args[args.indexOf('--asset-dir') + 1], path.join(ROOT, 'release', 'windows'));
  assert.ok(args.includes('--dry-run') && args.includes('--replace-existing') && !args.includes('--skip-refs'));
  const remote = publishArgs({ root: ROOT, version: '5.2.0.14', options: { ...parseArgs(['--version', '5.2.0.14', '--from-github'], {}), fromGithub: true } });
  assert.ok(remote.includes('--from-github') && !remote.includes('--asset-dir'));
});

test('main 先构建再发布；跳过构建、失败与版本非法分支正确', async () => {
  const calls = [];
  const deps = (status = 0) => ({
    log: () => {}, errorLog: () => {}, env: {}, root: ROOT, findGitBash: () => 'C:\\Git\\bin\\bash.exe',
    spawnSync: (command, args) => { calls.push({ command, args }); return { status }; },
  });
  assert.equal(await main(['--version', '5.2.0.14'], deps()), 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].command, 'powershell.exe');
  assert.ok(calls[0].args.includes('5.2.0.14') && calls[0].args.includes('C:\\Git\\bin\\bash.exe'));
  assert.equal(calls[1].command, process.execPath);
  assert.ok(calls[1].args.includes(path.join(ROOT, 'release', 'windows')));
  calls.length = 0;
  assert.equal(await main(['--version', '5.2.0.14', '--skip-build'], deps()), 0);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].args.some((arg) => arg.includes('gitee-publish-local.js')));
  calls.length = 0;
  assert.equal(await main(['--version', '5.2.0.14', '--from-github'], deps()), 0);
  assert.ok(calls.length === 1 && calls[0].args.includes('--from-github') && !calls[0].args.includes('--asset-dir'));
  calls.length = 0;
  assert.equal(await main(['--version', '5.2.0.14'], deps(3)), 3);
  assert.equal(calls.length, 1, '构建失败后不能继续发布');
  calls.length = 0;
  assert.equal(await main(['--version', 'bad'], deps()), 2);
  assert.equal(calls.length, 0);
});

test('Publish-Gitee.cmd 调用本地发布入口', () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'Publish-Gitee.cmd'), 'utf8'), /scripts\\release-local\.js/);
});

test('合规说明文件被采用，validateReleaseNotes 校验标题与板块', (t) => {
  const root = tempRoot(t);
  writeNotes(root, '5.2.0.12', VALID);
  assert.equal(resolveReleaseNotes({ root, version: '5.2.0.12' }), 'docs/releases/v5.2.0.12.md');
  assert.deepEqual(validateReleaseNotes(VALID, '5.2.0.12'), { ok: true, errors: [] });
  const invalid = validateReleaseNotes('# 5.2.0.12\n\n## 更新\n\n## 修复', '5.2.0.12');
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.some((e) => e.includes('标题')));
});
test('安全警告可作为末尾二级板块附加在修复之后', () => {
  const withWarn = '# v5.2.0.12\n\n## 更新\n\n- 新增能力\n\n## 修复\n\n- 修复问题\n\n## 安全警告\n\n- 请勿运行来源不明的脚本\n';
  assert.deepEqual(validateReleaseNotes(withWarn, '5.2.0.12'), { ok: true, errors: [] });
  for (const content of [
    '# v5.2.0.12\n\n## 更新\n\n- 内容\n\n## 安全警告\n\n- 顺序不对\n\n## 修复\n\n- 内容',
    '# v5.2.0.12\n\n## 更新\n\n- 内容\n\n## 修复\n\n- 内容\n\n## 安全警告\n\n- 内容\n\n## 安全警告\n\n- 重复板块',
  ]) {
    assert.equal(validateReleaseNotes(content, '5.2.0.12').ok, false, '顺序错误或重复的安全警告板块必须拒绝');
  }
});
test('格式不合规的说明文件被拒绝', (t) => {
  const root = tempRoot(t);
  const cases = [
    '## 更新\n\n- 缺版本标题\n\n## 修复\n\n- 内容',
    '# WorkDaddy v5.2.0.12\n\n## 更新\n\n- 标题多余\n\n## 修复\n\n- 内容',
    '# v5.2.0.12\n\n## 修复\n\n- 缺更新板块',
    '# v5.2.0.12\n\n## 更新\n\n- 缺修复板块',
    '# v5.2.0.12\n\n## 更新\n\n- 内容\n\n## 修复\n\n- 内容\n\n## 其他\n\n- 多余板块',
    '# v5.2.0.12\n\n## 更新\n\n### 子标题\n\n- 三级标题不合规\n\n## 修复\n\n- 内容',
  ];
  for (const content of cases) {
    writeNotes(root, '5.2.0.12', content);
    assert.throws(() => resolveReleaseNotes({ root, version: '5.2.0.12' }), /格式不合规/);
  }
});
test('缺失或空白说明文件回退自动生成，版本号非法时报错', (t) => {
  const root = tempRoot(t);
  assert.equal(resolveReleaseNotes({ root, version: '5.2.0.12' }), '');
  for (const content of ['   \n\t\n', '\uFEFF  \n']) {
    writeNotes(root, '5.2.0.12', content);
    assert.equal(resolveReleaseNotes({ root, version: '5.2.0.12' }), '');
  }
  assert.throws(() => resolveReleaseNotes({ root, version: '../5.2.0.12' }), /版本号无效/);
  assert.throws(() => resolveReleaseNotes({ root, version: '' }), /版本号无效/);
});
test('CLI 输出相对路径，缺失静默通过，非法版本失败', () => {
  const run = (...args) => spawnSync(process.execPath, ['scripts/release-notes.js', ...args], { cwd: ROOT, encoding: 'utf8' });
  const ok = run('--version', '5.2.0.12');
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout.trim(), 'docs/releases/v5.2.0.12.md');
  const missing = run('--version', '0.0.0');
  assert.equal(missing.status, 0, missing.stderr);
  assert.equal(missing.stdout.trim(), '');
  const bad = run('--version', 'bad');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /版本号无效/);
});
