'use strict';

const { win32: winPath } = require('node:path');

// CDP target 归属判定（纯函数，无副作用，便于单测）。
// 背景：WorkDaddy 现在支持四个客户端（WorkBuddy CN / WorkBuddy AI / CodeBuddy CN /
// CodeBuddy 国际版），每个客户端由独立 daemon（WBSWITCH_PROFILE 绑定）驱动。旧版未绑定
// profile 的 daemon 会扫描 9222-9232 全部 CDP 端口，仅凭 Browser 标识 + 页面标题判断
// "这是 WorkBuddy"，容易把兄弟客户端的页面误认成自己的注入目标：
//   - 对别人的页面执行注入（把组件送错端）；
//   - 注入失败后反复重试，每次先清理旧组件，把对方 daemon 注入好的组件也一并销毁。
// 本模块提供严格的归属判定：自定义 Windows 目标先核对所选安装目录；其余目标
// 优先依据应用包路径 / 登录域名（强信号），无强信号时才按 profile 类型走兜底。

/**
 * 归一化 URL：Electron file:// URL 中空格编码为 %20（如 WorkBuddy%20AI.app），
 * 统一替换为空格便于正则匹配。
 */
function normalizeTargetUrl(url) {
  return String(url || '').replace(/%20/g, ' ');
}

const APP_CN = /\/WorkBuddy\.app(?:\/|$)/i;
const APP_AI = /\/WorkBuddy AI\.app(?:\/|$)/i;
const APP_CBCN = /\/CodeBuddy CN\.app(?:\/|$)/i;
const APP_CBINTL = /\/CodeBuddy\.app(?:\/|$)/i;
// Linux 没有 .app 包：渲染进程页面来自应用安装目录里的 resources（如
// file:///opt/WorkBuddy/resources/app.asar/...）。海外版是复制到 XDG 数据目录的应用副本，
// 路径形如 ~/.local/share/workbuddy-ai/app/workbuddy/...，必须先于 CN 规则判定。
const APP_AI_LINUX = /\/workbuddy-ai\//i;
const APP_CN_LINUX = /\/opt\/WorkBuddy\//i;
// Windows 没有 .app 包，renderer URL 直接落在安装目录的 resources/app.asar 下。
// 四个产品的安装目录名各自唯一，都可以作强信号；但 CN 的通用目录名历史上被 AI
// 预览版共用过，因此它只用于「认领 CN」，不用来否定 AI。
//
// 客户端自更新后会把整份安装内容放进 versions/<版本>/，页面地址因此变成
// file:///…/Programs/WorkBuddyAI/versions/<版本>/resources/app.asar/…。版本号每次
// 更新都会变（四个产品的更新节奏也各不相同），绝不能写进归属判定，只要求中间
// 那层是 versions/<任意一段>。安装目录名里的空格可能编码为 %20，同样可选。
const WIN_APP_PATH_ASAR = String.raw`(?:\/versions\/[^/]+)?\/resources\/app\.asar(?:\/|$)`;
// 四个产品的 Windows 安装目录名互不相同，都是强信号。判定顺序保证互斥：
// `/WorkBuddy/…` 与 `/WorkBuddyAI/…`、`/CodeBuddy CN/…` 与 `/CodeBuddy/…` 因为
// 目录名后面必须紧跟 `/resources`，不会互相吞掉对方的页面。
const APP_CN_WIN = new RegExp(String.raw`\/WorkBuddy${WIN_APP_PATH_ASAR}`, 'i');
const APP_AI_WIN = new RegExp(String.raw`\/WorkBuddy(?:%20| )?AI${WIN_APP_PATH_ASAR}`, 'i');
// CodeBuddy IDE 是 VS Code 系，安装内容是解包后的 resources/app/，不是 app.asar；
// 两个产品的目录名同样唯一，版本层同样可选。
const WIN_APP_PATH_RESOURCES = String.raw`(?:\/versions\/[^/]+)?\/resources\/app(?:\/|$)`;
const APP_CBCN_WIN = new RegExp(String.raw`\/CodeBuddy(?:%20| )?CN${WIN_APP_PATH_RESOURCES}`, 'i');
const APP_CBINTL_WIN = new RegExp(String.raw`\/CodeBuddy${WIN_APP_PATH_RESOURCES}`, 'i');
const DOMAIN_WB_AI = /https?:\/\/(?:[^/]+\.)?workbuddy\.ai(?:\/|$)/i;
const DOMAIN_WB_CN = /https?:\/\/(?:[^/]+\.)?workbuddy\.cn(?:\/|$)/i;
const DOMAIN_CB_CN = /https?:\/\/(?:[^/]+\.)?codebuddy\.cn(?:\/|$)/i;
const DOMAIN_CB_AI = /https?:\/\/(?:[^/]+\.)?codebuddy\.ai(?:\/|$)/i;
// 标题兜底（仅在 profile 已绑定 CDP 端口、且页面没有路径 / 域名强信号时使用）：
// 两个 WorkBuddy 产品的页面标题分别是「WorkBuddy AI」与「WorkBuddy」，必须互斥。
// 旧兜底 /^WorkBuddy(?:\s|$)/ 的后半段会吃掉「WorkBuddy AI」，于是 AI profile 认领
// CN 的页面：真机表现是 CN 占着 9222 时国际版启动器绑到别人的客户端，还把对方端口
// 写进自己的 cdp-port.json，注入层随后以「不属于可信注入目标」拒绝，国际版整个起不来。
// CN 的 Windows 通用目录名仍可能被 AI 预览版共用，所以只在这一层按标题区分。
const TITLE_WB_CN = /^WorkBuddy(?!\s*AI)(?:\s|$)/i;
const TITLE_WB_AI = /^WorkBuddy\s*AI(?:\s|$)/i;
const TITLE_CLAIMS = { 'workbuddy-cn': TITLE_WB_CN, 'workbuddy-ai': TITLE_WB_AI };

/**
 * 依据目标页 URL / 标题判定它属于哪个 client profile。
 * 只返回强信号：明确命中某个客户端的 app 包路径或登录域名。
 * 无强信号返回 null（调用方按 profile 类型走宽松兜底）。
 * @returns {string|null} profile id（workbuddy-cn / workbuddy-ai / codebuddy-cn / codebuddy-intl）
 */
function classifyTarget(url, title, description) {
  const u = normalizeTargetUrl(url);
  if (APP_AI.test(u)) return 'workbuddy-ai';
  if (APP_AI_LINUX.test(u)) return 'workbuddy-ai';
  if (APP_AI_WIN.test(u)) return 'workbuddy-ai';
  if (APP_CN.test(u)) return 'workbuddy-cn';
  if (APP_CN_LINUX.test(u)) return 'workbuddy-cn';
  // Windows 版本化安装：四个产品各自的目录名 + resources 组合，版本层已由
  // WIN_APP_PATH_ASAR / WIN_APP_PATH_RESOURCES 吸收，这里不出现任何版本号。
  // CodeBuddy CN 必须先判，避免被国际版规则（同样以 /CodeBuddy 开头）抢先。
  if (APP_CBCN_WIN.test(u)) return 'codebuddy-cn';
  if (APP_CBINTL_WIN.test(u)) return 'codebuddy-intl';
  // CN 的 Windows 目录名历史上可能与 AI 预览版共用，只作 CN 的正向认领，
  // 不在这里返回，交由 isTargetForProfile 按 profile 判断，避免把 AI 判成 CN。
  if (APP_CBCN.test(u)) return 'codebuddy-cn';
  if (APP_CBINTL.test(u)) return 'codebuddy-intl';
  if (DOMAIN_WB_AI.test(u)) return 'workbuddy-ai';
  if (DOMAIN_WB_CN.test(u)) return 'workbuddy-cn';
  if (DOMAIN_CB_CN.test(u)) return 'codebuddy-cn';
  if (DOMAIN_CB_AI.test(u)) return 'codebuddy-intl';
  return null;
}

/**
 * 目标页是否属于 WorkDaddy 支持的四客户端之一（含 CodeBuddy Editor 的 vscode-file:// 页面）。
 * 用于「清理历史误注入」时区分：同族页面上可能存在其他 profile daemon 注入的合法组件，
 * 不得当作"误注入"清理；只有明显不属于任何客户端的页面（如任意 Chromium 应用）才清理。
 */
function looksLikeWbFamilyTarget(target) {
  if (!target) return false;
  const url = String(target.url || '');
  const title = String(target.title || '');
  const desc = String(target.description || '');
  if (classifyTarget(url, title, desc)) return true;
  const haystack = `${url} ${title} ${desc}`;
  const u = normalizeTargetUrl(url);
  return (
    /\/CodeBuddy(?: CN)?\.app(?:\/|$)/i.test(u) ||
    APP_CN_LINUX.test(u) ||
    APP_CN_WIN.test(u) ||
    APP_AI_LINUX.test(u) ||
    /^vscode-/i.test(url) ||
    /codebuddy/i.test(haystack) ||
    /^WorkBuddy(?:\s|$)/i.test(title)
  );
}

/**
 * 判定一个 CDP target 是否属于当前 daemon 的 profile。
 * @param {object} target CDP /json/list 中的 page target
 * @param {object} profile profiles.js 中的 profile 对象
 */
function isTargetForProfile(target, profile) {
  if (!target || target.type !== 'page') return false;
  const url = String(target.url || '');
  const title = String(target.title || '');
  const desc = String(target.description || '');
  const haystack = `${url} ${title} ${desc}`;

  // 自定义 Windows 客户端的安装路径是用户显式绑定的身份，可能与基础 profile
  // 的 CN/AI 分类不同。file 页面必须位于所选程序的安装目录内，不能用通用标题
  // 或裸应用名覆盖目录不匹配，否则会认领另一安装目录下的同名客户端。
  if (profile.customTarget && /^[A-Za-z]:[\\/]/.test(profile.appPath || '') && /^file:/i.test(url)) {
    try {
      const pageUrl = new URL(url);
      if (pageUrl.hostname) return false;
      const pagePath = decodeURIComponent(pageUrl.pathname);
      if (!/^\/[A-Za-z]:\//.test(pagePath)) return false;
      const relative = winPath.relative(winPath.dirname(profile.appPath), pagePath.slice(1));
      return !!relative && relative !== '..' && !relative.startsWith('..\\') && !winPath.isAbsolute(relative);
    } catch (_) {
      return false;
    }
  }

  // Windows 官方安装目录（含 versions/<版本> 这一层）是可靠归属证据，必须先于
  // 标题兜底判断。AI 的专属目录名可以正反判定；CN 的通用目录名可能被 AI 预览版
  // 共用，因此只用于「认领 CN」，不会把 AI 判成 CN 或反过来拒掉 AI。
  const cls = classifyTarget(url, title, desc);
  const normalizedUrl = normalizeTargetUrl(url);
  const windowsFilePage = /^file:\/\/\/[A-Za-z]:\//i.test(normalizedUrl);
  if (windowsFilePage && APP_AI_WIN.test(normalizedUrl)) return cls === profile.id;
  // CN 的目录名只用于「认领 CN」：AI 预览版历史上也可能装进同一个通用目录，
  // 所以对 AI 一侧不在这里直接否定，继续走下方已绑定 profile 的标题兜底。
  if (windowsFilePage && APP_CN_WIN.test(normalizedUrl) && profile.id === 'workbuddy-cn') return true;

  // 企业专享版沿用 CN/AI 的 UI 能力，但应用路径和登录域均由用户选择后生成。
  // 企业模式只接受它自己的精确信号，不再回落到官方域名或通用标题。
  if (profile.customTarget) {
    const signals = [];
    try { if (profile.apiHost) signals.push(new URL(profile.apiHost).hostname.toLowerCase()); } catch (_) {}
    for (const hint of profile.targetHints || []) {
      const value = String(hint || '').trim().toLowerCase();
      if (value.length >= 4) signals.push(value);
    }
    const lower = haystack.toLowerCase();
    return signals.some((signal) => lower.includes(signal));
  }

  if (cls) return cls === profile.id;

  // CodeBuddy：Editor 模式的 target URL 通常是 vscode-file://，不包含产品名；
  // profile 已由启动器绑定到独立 CDP 端口，因此选第一个普通页面即可覆盖 Agents/Editor。
  if (profile.kind === 'codebuddy') {
    if (/^(devtools|chrome|about):/i.test(url)) return false;
    if (!/codebuddy/i.test(haystack) && !/^vscode-/i.test(url)) return false;
    if (profile.id === 'codebuddy-intl' && /codebuddy\s*cn|中文/i.test(haystack)) return false;
    return true;
  }

  // WorkBuddy 家族无强信号（罕见）：
  //   - 已绑定 profile（WBSWITCH_PROFILE 固定了 CDP 端口）：标题兜底可以接受；
  //   - 未绑定（旧式 CN daemon 扫描多端口）：禁止裸标题匹配，避免误连兄弟客户端。
  // 每条标题规则只认自己产品的标题，互斥关系写在 TITLE_CLAIMS。
  if (process.env.WBSWITCH_PROFILE) {
    const claim = TITLE_CLAIMS[profile.id];
    if (claim && claim.test(String(title || ''))) return true;
  }
  return false;
}

/**
 * Pick the renderer page for WorkDaddy injection. WorkBuddy can expose a
 * separate settings utility window before the main conversation page; that
 * window shares the same app URL and must not become the CDP session target.
 */
function selectPageTarget(targets, profile) {
  const candidates = (Array.isArray(targets) ? targets : []).filter((target) => {
    if (!isTargetForProfile(target, profile)) return false;
    // CodeBuddy's standalone Agents window is distinct from the IDE and its
    // extension webviews. Wait for that window instead of attaching to the IDE.
    // [CodeBuddy IDE 状态栏] 主连接保持 1.2.9 原行为：只认 agentManager.html。
    // IDE 主窗口（workbench.html）不走主连接——daemon 会先选到先出现的 workbench
    // 且不再重选，导致后打开的 agents 窗口永远等不到完整面板注入；因此 workbench
    // 由 selectIdeTargets 交给 daemon 内独立的 IDE 浮层管理器并行注入。
    if (profile.kind !== 'codebuddy') return true;
    return /\/agentManager\.html(?:[?#]|$)/i.test(String(target.url || ''));
  });
  const score = (target) => {
    const url = String(target && target.url || '');
    if (/windowAppId=settings|windowKind=settings|windowPreset=utility/i.test(url)) return 20;
    if (/accountSnapshot=|[?&]locale=/i.test(url)) return 0;
    return 10;
  };
  return candidates.sort((a, b) => score(a) - score(b))[0] || null;
}

/**
 * [CodeBuddy IDE 状态栏] 选出需要注入轻量浮层的 IDE 工作台页面。
 * codebuddy profile 专属：返回全部 workbench.html 页面（每个 IDE 窗口一条独立连接，
 * 由 daemon 的 IDE 浮层管理器维护）；非 codebuddy profile 返回空数组。
 * inject.js 运行时通过 location.href 自判 IDE 模式，无需 target 侧附加标记。
 */
function selectIdeTargets(targets, profile) {
  if (!profile || profile.kind !== 'codebuddy') return [];
  return (Array.isArray(targets) ? targets : []).filter((target) =>
    isTargetForProfile(target, profile)
    && /\/workbench\.html(?:[?#]|$)/i.test(String(target.url || '')));
}

module.exports = { normalizeTargetUrl, classifyTarget, looksLikeWbFamilyTarget, isTargetForProfile, selectPageTarget, selectIdeTargets };
