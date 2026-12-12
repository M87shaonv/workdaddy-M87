'use strict';

// 图标编辑器回归：这块只改程序与任务栏图标，不碰用户自己的头像；
// 弹窗统一叫 Daddy、选中态要有过渡与回弹而不是粗描边、
// 色板两行排布不撑出滚动条、表情与色名在国际版有英文译文。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..');
const injectSource = fs.readFileSync(path.join(ROOT, 'scripts/inject.js'), 'utf8')
  .replace(/^\uFEFF/, '')
  .replace(/\r\n/g, '\n');

function loadI18n() {
  const start = injectSource.indexOf('var WBS_I18N_EN = {');
  const end = injectSource.indexOf('function wbsIsBuiltinAutomation(');
  assert.ok(start > 0 && end > start, '词典与翻译函数必须在同一段');
  const sandbox = { navigator: { language: 'en' }, RegExp, Math, String, Object, Array, console };
  vm.createContext(sandbox);
  vm.runInContext(injectSource.slice(start, end), sandbox);
  return sandbox;
}

const sandbox = loadI18n();
const en = (value) => sandbox.wbsTranslateString(value, 'en');

test('图标编辑器标题与色组统一用 Daddy 称呼', () => {
  assert.ok(injectSource.includes("avatarTr('自定义 Daddy 图标')"), '标题要写自定义 Daddy 图标');
  assert.ok(injectSource.includes("avatarTr('Daddy 色')"), '机器人色分组要改叫 Daddy 色');
  assert.ok(injectSource.includes("'Daddy 原色'"), '品牌原色条目改叫 Daddy 原色');
  assert.ok(!injectSource.includes('自定义机器人头像'), '旧的机器人头像标题不能再出现');
  assert.ok(!injectSource.includes("'机器人色'"), '旧的机器人色文案不能再出现');
});

test('外观页这块统一叫图标，不再混用头像', () => {
  assert.ok(injectSource.includes('<div class="wbs-pcard-title">图标</div>'), '卡片标题要叫图标');
  assert.ok(injectSource.includes("avatarTr('生成图标')"), '主按钮要写生成图标');
  assert.ok(injectSource.includes("avatarTr('图标预览')"), '预览要叫图标预览');
  assert.ok(injectSource.includes("title=\"编辑图标\""), '铅笔按钮要叫编辑图标');
  assert.ok(injectSource.includes("title=\"删除图标\""), '删除按钮要叫删除图标');
  for (const legacy of ["avatarTr('生成头像')", "avatarTr('头像预览')", "avatarTr('自定义 Daddy 头像')", 'title="编辑头像"', 'title="添加头像"', 'title="删除头像"']) {
    assert.ok(!injectSource.includes(legacy), '旧叫法不该残留：' + legacy);
  }
});

test('图标卡只改程序图标，不覆盖用户自己的头像', () => {
  // 左下角头像是宿主账号的，图标卡一旦往里写就会把用户头像换成机器人图标
  assert.ok(!injectSource.includes('user-menu-trigger-avatar'), '图标卡不能再碰用户头像容器');
  assert.ok(!injectSource.includes("setAttribute('data-wbs-avatar-app'"), '不能再往用户头像上挂自定义图片');
  const applyBlock = injectSource.slice(injectSource.indexOf('function applyAvatar()'), injectSource.indexOf('图标上传按钮'));
  assert.ok(applyBlock.includes('wbs-avatar-preset'), '仍然要回填图标选项的选中态');
  assert.ok(applyBlock.includes("input.value === (avatarPendingPick || saved.selected)"), '选中态要贴合当前图标');
  // 只保留清理旧版本残留的能力
  assert.ok(injectSource.includes("document.querySelectorAll('[data-wbs-avatar-app]')"), '旧版本残留要能清掉');
});

test('重启资源管理器提示跟随面板主题并支持多语言', () => {
  const block = injectSource.slice(injectSource.indexOf('function gateIconChange('), injectSource.indexOf('function pushAvatarIcon('));
  assert.ok(block.includes("mask.id = 'wbs-icon-gate-mask'"), '提示弹窗要有唯一 id，避免重复叠加');
  assert.ok(block.includes('wbs-modal-mask') && block.includes('wbs-modal-btn'), '提示要复用面板弹窗样式');
  assert.ok(!block.includes('#1f2026'), '不能再写死深色背景');
  assert.ok(!block.includes('#e9e9ee'), '不能再写死浅色文字');
  assert.ok(block.includes("avatarTr('需要重启资源管理器')"), '标题要走词典，国际版不残留中文');
  assert.ok(injectSource.includes("'需要重启资源管理器': 'Restart Explorer to apply'"), '缺少英文译文');
  assert.ok(injectSource.includes("'今后不再提示': 'Do not show this again'"), '缺少今后不再提示的译文');
});

test('选中态走过渡与回弹动效，不再用粗描边撑体量', () => {
  assert.match(injectSource, /\.wbs-avatar-editor-face\{[^}]*transition:transform \.18s/, '表情卡要有 transform 过渡');
  assert.match(injectSource, /\.wbs-avatar-editor-face\.is-active\{[^}]*animation:wbs-avatar-pick/, '表情卡选中要有回弹动画');
  assert.match(injectSource, /\.wbs-avatar-editor-swatch\{[^}]*transition:transform \.18s/, '色块要有 transform 过渡');
  assert.match(injectSource, /\.wbs-avatar-editor-swatch\.is-active\{[^}]*animation:wbs-avatar-pop/, '色块选中要有回弹动画');
  assert.ok(injectSource.includes('@keyframes wbs-avatar-pick'), '缺少表情卡关键帧');
  assert.ok(injectSource.includes('@keyframes wbs-avatar-pop'), '缺少色块关键帧');
  assert.ok(injectSource.includes('@media (prefers-reduced-motion:reduce){.wbs-avatar-editor-face'), '动画要尊重减少动态偏好');
});

test('色板两行排布，选中放大不会撑出水平滚动条', () => {
  assert.ok(injectSource.includes('.wbs-avatar-editor-grid.is-swatches{grid-template-columns:repeat(7,minmax(0,1fr))'));
  assert.ok(injectSource.includes("preview.style.background = 'radial-gradient("), '预览底色要跟随外壳色');
});

test('选中项同步 aria-pressed，读屏能分辨当前选择', () => {
  assert.ok(injectSource.includes('aria-pressed="false"'));
  assert.ok(injectSource.includes("b.setAttribute('aria-pressed', on ? 'true' : 'false')"));
});

test('表情名与色名在国际版都有英文译文', () => {
  const names = [
    '自定义 Daddy 图标', '图标', '图标预览', '编辑图标', '添加图标', '自定义图标', '删除图标', '生成图标', '生成中',
    'Daddy 色', 'Daddy 原色', '表情', '天线球色',
    '经典', '微笑', '开心', '眨眼', '酷', '思考', '爱心', '困倦', '专注',
    '暖白', '冷白', '米白', '粉白', '紫白', '银白', '青白', '奶油', '薄荷白', '天蓝白', '柠檬白', '玫瑰白',
    '珊瑚红', '琥珀橙', '柠黄', '青柠', '薄荷绿', '青绿', '天蓝', '靛蓝', '紫',
  ];
  for (const name of names) {
    assert.doesNotMatch(en(name), /[\u4e00-\u9fff]/, name + ' 缺少英文译文');
  }
  // 长词必须先命中，否则紫白会翻成 Violet 加中文尾巴
  assert.equal(en('紫白'), 'Lilac white');
  assert.equal(en('天蓝白'), 'Sky white');
});

test('删除图标前先弹确认，取消不动数据', () => {
  assert.ok(injectSource.includes('requestAvatarDelete(removeAvatar.getAttribute(\'data-avatar-delete\'))'), '删除按钮必须先走确认入口');
  assert.ok(injectSource.includes('function confirmAvatarDelete('), '缺少删除确认弹窗');
  assert.ok(injectSource.includes("mask.id = 'wbs-avatar-delete-mask'"), '确认弹窗要有唯一 id，避免重复叠加');
  assert.ok(injectSource.includes('data-avatar-delete-act="ok"'), '确认按钮要独立标记');
  assert.match(injectSource, /data-avatar-delete-act="ok">' \+ avatarTr\('删除'\)/, '确认按钮写删除');
  // 取消只关弹窗，不能顺手删数据：确认回调里才调用 avatarLibrary.remove
  const confirmBlock = injectSource.slice(injectSource.indexOf('function confirmAvatarDelete('), injectSource.indexOf('function deleteAvatarIcon('));
  assert.ok(!confirmBlock.includes('avatarLibrary.remove'), '取消路径不能删数据');
  assert.ok(confirmBlock.includes('onOk()'), '确认后才执行删除');
});

test('删掉当前程序图标时恢复出厂图标并刷新缓存', () => {
  assert.ok(injectSource.includes('function deleteAvatarIcon('), '缺少删除执行函数');
  const block = injectSource.slice(injectSource.indexOf('function deleteAvatarIcon('), injectSource.indexOf('var ICON_HINT_KEY'));
  assert.ok(block.includes('restoreAvatarProgramIcon({ silent: true })'), '删除当前图标要复用恢复链路');
  assert.ok(block.includes('restartPending = true'), 'Windows 删除图标后要标记重建资源管理器');
  assert.ok(block.includes('finishIconChange()'), '恢复完成后要触发刷新，否则任务栏仍是旧图');
  assert.ok(block.includes('图标已删除，程序图标已恢复默认'), '要说明程序图标已恢复');
});

test('切换图标的选中态不被 2 秒轮询拨回旧值', () => {
  assert.ok(injectSource.includes('var avatarPendingPick = '), '缺少待切换项状态');
  assert.ok(injectSource.includes('input.value === (avatarPendingPick || saved.selected)'), '选中态要优先跟随待切换项');
  const handler = injectSource.slice(injectSource.indexOf("if (t && t.name === 'wbs-avatar-preset')"), injectSource.indexOf("if (t && t.id === 'wbs-theme-file')"));
  assert.ok(handler.indexOf('avatarPendingPick = nextPick') < handler.indexOf('gateIconChange('), '先记待切换项再弹窗');
  assert.ok(handler.includes('avatarPendingPick = \'\';'), '确认或取消后要清掉待切换项');
});
