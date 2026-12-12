'use strict';

// 图标文件格式与安装判定的真实执行回归。
// 全部直接 require 真实模块、跑真实函数，不断言源码字符串：
// ICO/ICNS 容器按字节解析校验，安装判定用 mkdtempSync 造两套目录树。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { createAvatarIcon, buildIco, buildIcns, ICO_SIZES, ICNS_ENTRIES } = require('../avatar-icon.js');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// 造一个签名合法、内容随 marker 变的假 PNG（isPng 只校验签名，长度需大于签名）
function png(size, marker = 0) {
  const tail = Buffer.alloc(8);
  tail.writeUInt32BE(size, 0);
  tail.writeUInt16BE(marker, 4);
  tail.writeUInt16BE(0xffff, 6);
  return Buffer.concat([PNG_SIGNATURE, tail]);
}

function entriesOf(buffer) {
  const count = buffer.readUInt16LE(4);
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const at = 6 + i * 16;
    out.push({
      width: buffer[at],
      height: buffer[at + 1],
      colors: buffer[at + 2],
      reserved: buffer[at + 3],
      planes: buffer.readUInt16LE(at + 4),
      bpp: buffer.readUInt16LE(at + 6),
      bytes: buffer.readUInt32LE(at + 8),
      offset: buffer.readUInt32LE(at + 12),
    });
  }
  return out;
}

function chunksOf(buffer) {
  const out = [];
  let at = 8;
  while (at + 8 <= buffer.length) {
    const type = buffer.toString('ascii', at, at + 4);
    const length = buffer.readUInt32BE(at + 4);
    if (length < 8 || at + length > buffer.length) break;
    out.push({ type, length, data: buffer.subarray(at + 8, at + length) });
    at += length;
  }
  return out;
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'wd-icon-'));
}

// 造文件顺带建父目录，避免每个用例重复 mkdir
function makeFile(file, data = '') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

test('buildIco 头部合法，目录项按尺寸升序且偏移量累加', () => {
  const source = [{ size: 256, png: png(256, 3) }, { size: 16, png: png(16, 1) }, { size: 32, png: png(32, 2) }];
  const ico = buildIco(source);
  assert.ok(Buffer.isBuffer(ico), 'ICO 必须生成');
  assert.equal(ico.readUInt16LE(0), 0, '保留位为 0');
  assert.equal(ico.readUInt16LE(2), 1, '类型 1 表示 ICO');
  assert.equal(ico.readUInt16LE(4), 3, '条目数等于合法条目数');

  const list = entriesOf(ico);
  assert.deepEqual(list.map((entry) => entry.width), [16, 32, 0], '条目按尺寸升序，256 记为 0');
  assert.deepEqual(list.map((entry) => entry.height), [16, 32, 0]);
  for (const entry of list) {
    assert.equal(entry.planes, 1, 'planes 恒为 1');
    assert.equal(entry.bpp, 32, 'bpp 恒为 32');
    assert.equal(entry.colors, 0);
    assert.equal(entry.reserved, 0);
  }

  // 偏移量从 6 + 条目数 * 16 起逐条累加，且指向的正是对应 PNG
  let expected = 6 + list.length * 16;
  for (const entry of list) {
    assert.equal(entry.offset, expected, '偏移量累加正确');
    expected += entry.bytes;
  }
  assert.equal(expected, ico.length, '最后一条的偏移加长度正好到文件末尾');

  // 目录顺序 = 尺寸升序，所以 16 的负载在最前
  assert.deepEqual(ico.subarray(list[0].offset, list[0].offset + list[0].bytes), png(16, 1));
  assert.deepEqual(ico.subarray(list[2].offset, list[2].offset + list[2].bytes), png(256, 3));
});

test('buildIco 丢弃非 PNG 与超范围尺寸', () => {
  const ico = buildIco([
    { size: 16, png: Buffer.from('not-a-png-image') },
    { size: 24, png: png(24, 4) },
    { size: 512, png: png(512, 5) },
    { size: 32, png: png(32, 6) },
    { size: 0, png: png(0, 7) },
  ]);
  assert.ok(ico);
  assert.equal(ico.readUInt16LE(4), 1, '只有 32 这一条合法');
  assert.deepEqual(entriesOf(ico).map((entry) => entry.width), [32]);
});

test('buildIco 对同尺寸去重，只保留首个合法条目', () => {
  const first = png(16, 1);
  const ico = buildIco([
    { size: 16, png: first },
    { size: 16, png: png(16, 2) },
    { size: 48, png: png(48, 3) },
  ]);
  assert.equal(ico.readUInt16LE(4), 2);
  const list = entriesOf(ico);
  assert.deepEqual(list.map((entry) => entry.width), [16, 48]);
  assert.deepEqual(ico.subarray(list[0].offset, list[0].offset + list[0].bytes), first);
});

test('buildIco 没有合法条目时返回 null', () => {
  assert.equal(buildIco([]), null);
  assert.equal(buildIco(null), null);
  assert.equal(buildIco([{ size: 16, png: Buffer.from('nope') }]), null);
  assert.equal(buildIco([{ size: 96, png: png(96) }]), null, '96 不在允许尺寸里');
});

test('buildIcns 生成 icns 魔术字、总长与 ic07 ic08 ic09 条目', () => {
  const icns = buildIcns([{ size: 512, png: png(512, 5) }, { size: 128, png: png(128, 1) }, { size: 256, png: png(256, 2) }]);
  assert.ok(Buffer.isBuffer(icns));
  assert.equal(icns.toString('ascii', 0, 4), 'icns');
  assert.equal(icns.readUInt32BE(4), icns.length, '总长字段等于文件长度');

  const chunks = chunksOf(icns);
  assert.deepEqual(chunks.map((chunk) => chunk.type), ['ic07', 'ic08', 'ic09'], '按 128 256 512 顺序');
  assert.deepEqual(chunks.map((chunk) => chunk.length), [
    png(128, 1).length + 8,
    png(256, 2).length + 8,
    png(512, 5).length + 8,
  ]);
  assert.deepEqual(chunks[0].data, png(128, 1));
  assert.deepEqual(chunks[1].data, png(256, 2));
  assert.deepEqual(chunks[2].data, png(512, 5));
});

test('buildIcns 跳过缺失尺寸，无合法尺寸时返回 null', () => {
  const only128 = buildIcns([{ size: 128, png: png(128, 1) }]);
  assert.deepEqual(chunksOf(only128).map((chunk) => chunk.type), ['ic07']);
  assert.equal(only128.readUInt32BE(4), only128.length);

  // 256 缺、512 在：只剩 ic07 与 ic09，长度只算这两条
  const no256 = buildIcns([{ size: 128, png: png(128, 1) }, { size: 512, png: png(512, 5) }]);
  assert.deepEqual(chunksOf(no256).map((chunk) => chunk.type), ['ic07', 'ic09']);
  assert.equal(no256.readUInt32BE(4), 8 + 8 + png(128, 1).length + 8 + png(512, 5).length);

  assert.equal(buildIcns([]), null);
  assert.equal(buildIcns([{ size: 16, png: png(16, 1) }, { size: 32, png: png(32, 2) }, { size: 64, png: png(64, 3) }]), null,
    '64 及以下不是 ICNS 尺寸');
});

test('isWindowsInstall 判否带 .git 的源码树，即使 Launcher 与 profile-id 都在', () => {
  const dir = tempDir();
  try {
    const scripts = path.join(dir, 'src', 'scripts');
    makeFile(path.join(dir, 'src', '.git', 'HEAD'), 'ref: refs/heads/main\n');
    makeFile(path.join(scripts, 'profile-id.txt'), 'workdaddy\n');
    makeFile(path.join(dir, 'src', 'WorkDaddyLauncher.exe'), 'MZ');
    makeFile(path.join(scripts, 'runtime', 'node', 'node.exe'), 'MZ');

    const icon = createAvatarIcon({ dataDir: path.join(dir, 'data'), scriptsDir: scripts });
    assert.equal(icon.isWindowsInstall(path.join(dir, 'src')), false, '.git 优先判否');
    assert.equal(icon.isWindowsInstall(), false, '默认取 scriptsDir 的上一级');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('isWindowsInstall 判否缺少 runtime/node/node.exe 的目录', () => {
  const dir = tempDir();
  try {
    const scripts = path.join(dir, 'no-runtime', 'scripts');
    makeFile(path.join(scripts, 'profile-id.txt'), 'workdaddy\n');
    makeFile(path.join(dir, 'no-runtime', 'WorkDaddyLauncher.exe'), 'MZ');

    const icon = createAvatarIcon({ dataDir: path.join(dir, 'data'), scriptsDir: scripts });
    assert.equal(icon.isWindowsInstall(), false, '没有运行时就是源码树或残缺目录');
    // scripts 目录必须随入参推导：否则传任意外部目录都会借用本进程的 scriptsDir 判成安装
    assert.equal(icon.isWindowsInstall(path.join(dir, 'elsewhere')), false,
      '入参目录自身没有 scripts 时判否，不能 fail-open');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('isWindowsInstall 判真安装形态，并兼容 versions 版本目录层级', () => {
  const dir = tempDir();
  try {
    // 便携包：<安装根>/scripts/runtime/node/node.exe + <安装根>/WorkDaddyLauncher.exe
    const flatScripts = path.join(dir, 'portable', 'scripts');
    makeFile(path.join(flatScripts, 'runtime', 'node', 'node.exe'), 'MZ');
    makeFile(path.join(dir, 'portable', 'WorkDaddyLauncher.exe'), 'MZ');
    const flat = createAvatarIcon({ dataDir: path.join(dir, 'data'), scriptsDir: flatScripts });
    assert.equal(flat.isWindowsInstall(), true, '启动器在就算安装');
    assert.equal(flat.winInstallDir(), path.join(dir, 'portable'));

    // 版本目录：<安装根>/versions/<版本>/scripts，层级不写死
    const versionScripts = path.join(dir, 'versions-install', 'versions', '1.2.3', 'scripts');
    makeFile(path.join(versionScripts, 'runtime', 'node', 'node.exe'), 'MZ');
    makeFile(path.join(versionScripts, 'profile-id.txt'), 'workdaddy\n');
    const versioned = createAvatarIcon({ dataDir: path.join(dir, 'data'), scriptsDir: versionScripts });
    assert.equal(versioned.winInstallDir(), path.join(dir, 'versions-install', 'versions', '1.2.3'));
    assert.equal(versioned.isWindowsInstall(), true, 'profile-id 在版本目录内同样成立');

    // 有运行时但既无启动器也无 profile-id：仍判否
    const bareScripts = path.join(dir, 'bare', 'scripts');
    makeFile(path.join(bareScripts, 'runtime', 'node', 'node.exe'), 'MZ');
    const bare = createAvatarIcon({ dataDir: path.join(dir, 'data'), scriptsDir: bareScripts });
    assert.equal(bare.isWindowsInstall(), false, '两个原有判据都不能省');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('启动器原件备份按安装目录区分，同一数据目录不会互相串用', () => {
  const dir = tempDir();
  try {
    const dataDir = path.join(dir, 'data');
    const a = createAvatarIcon({ dataDir, scriptsDir: path.join(dir, 'a', 'scripts') });
    const b = createAvatarIcon({ dataDir, scriptsDir: path.join(dir, 'b', 'scripts') });
    const pa = a.launcherBackupPath();
    const pb = b.launcherBackupPath();
    assert.notEqual(pa, pb, '两个安装目录必须各存一份原件，否则还原会写回别的目录的 exe');
    assert.equal(path.dirname(pa), path.join(dataDir, 'avatar-icon'), '备份仍在数据目录内');
    assert.equal(a.launcherBackupPath(), pa, '同一目录重复调用必须稳定');
    assert.match(path.basename(pa), /^launcher-original-[0-9a-f]{8}\.exe$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('开发目录形态下应用图标不写 scripts 内的 ico，提示指向便携包', async () => {
  const dir = tempDir();
  try {
    const root = path.join(dir, 'repo');
    const scripts = path.join(root, 'scripts');
    makeFile(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    makeFile(path.join(scripts, 'profile-id.txt'), 'workdaddy\n');
    makeFile(path.join(root, 'WorkDaddyLauncher.exe'), 'MZ');
    const factoryIco = Buffer.from('factory-ico');
    makeFile(path.join(scripts, 'WorkDaddy.ico'), factoryIco);

    const dataDir = path.join(dir, 'data');
    const icon = createAvatarIcon({ dataDir, scriptsDir: scripts, platform: 'win32' });
    icon.save({ pngs: [{ size: 256, png: png(256, 1) }], config: { expr: 'smile' } });
    assert.ok(fs.existsSync(path.join(dataDir, 'avatar-icon', 'WorkDaddy.ico')), '数据目录里正常产出 ico');

    const result = await icon.apply({ cdpPort: 0 });
    assert.equal(result.platforms.windows, false, '开发目录不算安装成功');
    assert.deepEqual(fs.readFileSync(path.join(scripts, 'WorkDaddy.ico')), factoryIco,
      '编译输入 scripts/WorkDaddy.ico 必须原样保留');
    assert.ok(result.notes.includes('当前目录不替换程序图标，便携包里点生成才会生效'),
      '提示要说清现状与下一步');
    // 面向用户的提示不能出现内部术语，用户看不出 daemon 是从哪种布局启动的
    for (const note of result.notes) {
      assert.doesNotMatch(note, /源码树|开发树|\.git|runtime/, `提示里不该有内部术语：${note}`);
    }

    for (const note of result.notes) {
      assert.doesNotMatch(note, /[（(][^）)]*[）)]/, `提示里不该有括号补充：${note}`);
      assert.doesNotMatch(note, /\*/, `提示里不该有星号：${note}`);
      assert.doesNotMatch(note, /[“”‘’「」『』]/, `提示里不该有中文引号：${note}`);
      assert.doesNotMatch(note, /[\u4e00-\u9fff][：:][\u4e00-\u9fff]/, `提示里不该有解释性冒号：${note}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ICO 与 ICNS 尺寸表与产物保持一致', () => {
  assert.deepEqual(ICO_SIZES, [16, 32, 48, 64, 128, 256]);
  assert.deepEqual(ICNS_ENTRIES, [[128, 'ic07'], [256, 'ic08'], [512, 'ic09']]);
  // 尺寸表里的每个尺寸都能单独进 ICO，且目录项数守恒
  for (const size of ICO_SIZES) {
    const ico = buildIco([{ size, png: png(size) }]);
    assert.equal(ico.readUInt16LE(4), 1, `${size} 尺寸必须被接受`);
    assert.equal(entriesOf(ico)[0].width, size >= 256 ? 0 : size);
  }
});
