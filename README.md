# WorkDaddy-M87（社区维护分支）

WorkBuddy / CodeBuddy 桌面端增强助手修复更新分支，一套运行时构建 **WorkDaddy**、**WorkDaddy AI**、**CodeDaddy CN**、**CodeDaddy** 四个产品：多账号独立备份与账号池互通、点切即用；免打扰模式让 AI 无人值守跑长任务；跨账号会话迁移、异常中断自动续接；暂存/快捷提示词；毛玻璃主题与更多实用功能，账号与配置全部留在本机。本机回环 CDP 注入。

本仓库基于本机安装版 **1.2.23** 的完整源码重建，用于在原作者停止维护后继续修复与安全维护。

- 项目仓库：https://github.com/M87shaonv/workdaddy-M87
- 上游状态：原上游仓库已不可用，本仓库为独立维护分支。
- 当前版本：`5.2.0.9`（`DAEMON_BUILD_ID = release-5.2.0.9-official-space-groups`）
- 产品矩阵（`scripts/profiles.js` 的 `BUILD_PRODUCTS`，四项固定）：`workbuddy-cn` → WorkDaddy、`workbuddy-ai` → WorkDaddy AI、`codebuddy-cn` → CodeDaddy CN、`codebuddy-intl` → CodeDaddy
- 源码目录：`scripts/`（纯 Node.js / 浏览器 JavaScript，无构建期打包）
- 平台：Windows 10/11（当前维护重点）；macOS / Linux 脚本保留

## 本分支已做修复与更新

### 新功能

- 一套运行时四个产品：同一份 `scripts/` 构建 WorkDaddy / WorkDaddy AI / CodeDaddy CN / CodeDaddy，八项面板能力共用
- 账号池互通：账号页只读扫描其它三个产品的已登录账号并可一键导入，已存在的不覆盖
- 低负载模式：手动开启后停用毛玻璃、注入层动画与视频壁纸，并降低后台轮询频率
- 面板性能：侧边栏分组接口 15 秒缓存，写操作立即失效，页面隐藏时暂停轮询
- 账号与会话：所有账号共用一套会话，切换只转移归属；积分低于 100 时任务完成自动切到积分最高账号
- 会话工具：跨账号复制与迁移、自动同步、Fork、全局搜索、置顶同步、导入导出
- 客户端全盘发现，支持非系统盘与新电脑，可一键恢复丢失的调试端口
- Windows 自动检查更新，按安装形态匹配包型并校验 SHA-256

### 修复

- 会话同步覆盖删除：开启自动同步后，官方删除也会按来源关系删掉其它账号的同源副本，不再复活
- 删除前两级确认：先预览会话数与涉及账号，再单独说明不可恢复与跨账号影响，危险按钮冷却后才可点
- 修复点「删除」没有任何反应：面板内改用本地 `tr()`，并补一条真实驱动删除流程的运行时测试
- 会话分组对齐官方空间：按 `space_id` 分组、标题用 `spaces.name`，排序沿用置顶与 `sort_order`，目录只作兜底
- 空空间也列出：官方空间即使没有会话也显示成分组，并区分「该空间还没有会话」与「当前筛选下没有会话」
- 空间边界：目录反查按账号分域，空间写入后立即作废缓存，读取失败保留最近索引最多 5 分钟
- 版本化安装导致注入目标被拒：判定统一容忍一层 `versions/<版本>`，不写死版本号
- CodeDaddy 切号后右上角仍是旧账号：切号后刷新所有 `workbench.html`
- CodeDaddy 滚动条与 WorkDaddy 不一致：统一为 6px 圆角、悬停显色
- 低负载模式开关报 `ReferenceError`：改为按 DOM 查询控件，状态正常落盘
- CodeDaddy 面板静默缺少整块 UI：共用卡片不再放进只有 WorkDaddy 会走的分支，`pane-parity` 用真实拼接校验
- CodeDaddy 主题与页面操作不同步：面板跟随宿主深浅色，页面操作走 IDE CDP 回落
- 新增界面文案冗余：去掉机制解释、括号计数与句末句号，只保留状态
- 便携包启动器没有图标：Go 改目录模式构建并提交 `rsrc.syso`，安装包图标按产品探测
- 挂到 `.wbs-root` 外的浮层背景透明：持久浮层统一带 `data-wbs-panel-overlay`
- 构建不清场导致测到旧包：全量构建先清理 `release/`，只保留 `.cache/`
- 账号与会话：修复版本化安装导致的账号读取失败与自动登录失效，附件过多的会话不再无法 Fork
- 共享会话池：备份改用一致性快照，恢复失败自动回滚；去重改为隔离区搬运，冲突返回 `409`
- 客户端发现：修复新电脑或非系统盘安装找不到客户端
- 进程探测：补入 `WorkBuddy-app.exe` / `WorkBuddyAI-app.exe`，状态未知时不再误判未运行
- 退出收尾：客户端完全退出后数秒内自动收尾，不再等 2 分钟
- 过期 `watchdog.pid`：提权后与标准用户一致按进程快照判定
- 更新链路：修复点「安装新版本」抛 `ReferenceError`，包型按安装形态匹配，缺可信 SHA-256 即停止
- 更新进度：下载按磁盘字节推进，安装按 `STAGE` 回执显示百分比
- 本地 API 认证：重启客户端同样需要本地 token

## 开发与构建

要求 Node.js >= 22（daemon 使用 `--experimental-sqlite`）。

```powershell
node --check scripts/daemon.js
node --check scripts/inject.js
node --check scripts/win-launcher.js

# 构建矩阵 / 测试清单 / PowerShell 语法守卫
node scripts/check-build-matrix.js
node scripts/check-test-inventory.js
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/check-powershell.ps1

# Windows 原生启动器（需要 Go 1.24+）
powershell -File scripts/build-windows-native.ps1

# 四个产品全量构建（需要 Git Bash、Inno Setup 6、Python、Go）
powershell -File scripts/build-win-release.ps1 -Version 5.2.0.9

# 只打一个产品的便携包（不清理 release/，避免删掉其它产品的产物）
WORKDADDY_BUILD_PROFILE=codedaddycn bash scripts/build-win-zip.sh
```

`release/` 是产物目录，不要直接改里面的脚本当作修复；修复必须落在 `scripts/` 再重新构建。全量构建与不指定 profile 的打包会先调用 `scripts/clean-release.js` 清空旧产物（保留 `.cache/` 工具链），单产品 staging 默认不清场，需要时加 `WORKDADDY_CLEAN_RELEASE=1`。清理失败通常是产品仍在运行或残留 `node.exe` 占用目录，完全退出后重试。

新增界面只写是什么、值多少、下一步做什么：不写机制解释和说明性副标题，不用括号补充、引号包裹分类名、省略号、解释性冒号和句末句号，状态靠颜色与字重区分。`scripts/test/build-and-bridge.test.js` 会对新增界面文案做拦截，改完文案必须重新打包才会生效，运行中的旧包不会体现。

运行数据默认位于 `%APPDATA%\WorkDaddy`，账号备份位于其 `accounts/` 子目录；CodeDaddy CN 使用 `%APPDATA%\WorkDaddy\profiles\codebuddy-cn`。这些数据不属于源码，已被 `.gitignore` 排除。

`scripts/node_modules/ws` 是运行时唯一内置依赖（MIT），为保持仓库可直接运行而保留；新增依赖时请同时提交 `package.json` 与锁文件。

测试文件（`scripts/test/*.test.js`）纳入版本控制。每次推送与 PR 都会执行源码语法、版本一致性、构建矩阵、测试清单、PowerShell 解析、全部单元测试和 Go 启动器测试；任一失败都不会构建新包：

```bash
node scripts/check-release-config.js
node scripts/check-build-matrix.js
node scripts/check-test-inventory.js
node --test --test-timeout=120000 scripts/test/*.test.js
```

当前基线：**252 项测试 / 28 个测试文件**。只有 `scripts/test/` 顶层的 `*.test.js` 会被流水线收集，子目录或其它位置的测试视为未覆盖；`check-test-inventory.js` 会直接拦下这类孤岛测试。

推送前可在本地启用同一套门禁，测试不通过会直接中止 `git push`：

```bash
git config core.hooksPath .githooks
```

钩子只需要 Node；检测到 PowerShell 时会额外校验 `.ps1` 语法，涉及打包 staging 的测试需要 Python，缺失时会明确跳过，并在 CI 上完整执行。

### 发布流程

- 推送任意分支或发起 PR：只做校验，不发布；PR 额外构建一个 `workbuddy-cn` 便携包并检查包内文件，验证打包链路。
- 推送到 `master` 时，若 `scripts/daemon.js` 的 `DAEMON_VERSION` 对应的 `v<版本>` 标签尚不存在，自动构建 4 个产品 × Setup/Portable 共 8 个主包，外加 `WorkDaddy-AI-*`、`CodeDaddy-CN-*` 旧名别名 4 个，共 12 个包与 `SHA256SUMS.txt`，发布 GitHub Release（13 个资产）。
- 发布前逐个校验 12 个包的哈希、6 个便携 ZIP 的必需文件与 `profile-id.txt`，`SHA256SUMS.txt` 必须正好 12 条。
- 同一版本重复推送：Release 已完整（13 个资产）时跳过构建，只跑校验。
- 需要重建同一版本：手动运行 `Windows Release` 工作流并勾选 `force_release`。
- 版本号必须与 README、`DAEMON_BUILD_ID` 同步，否则校验阶段直接失败。

## 许可

本项目沿用上游 **GNU Affero General Public License v3.0 or later（AGPL-3.0-or-later）**。上游原始许可声明（含版权署名与中文声明，已原样保留）见 `LICENSE`，GNU AGPL v3 全文见 `LICENSE.AGPL-3.0.txt`，本分支的修改说明见 `NOTICE`。

AGPL 允许使用、修改、分发和商业使用，但有义务：

- 修改版必须以 AGPL-3.0-or-later 发布；
- 分发二进制或安装包时，必须向接收者提供完整的对应源码；
- 通过网络提供服务时，应按 AGPL 第 13 条向用户提供源码获取方式；
- 保留版权、许可与修改说明，不得移除原有声明。

仅在自己电脑上使用通常不触发分发义务；一旦公开分发安装包或提供在线服务，请先完成上述合规动作。

第三方组件：`ws`（MIT）、React / ReactDOM（MIT，见 `toast-runtime.js`）、DOMPurify（Apache-2.0 / MPL-2.0）、marked（MIT）等，相关许可声明保留在源文件中。

## 声明

本项目与 WorkBuddy / CodeBuddy 官方无隶属关系；WorkBuddy 及相关商标、资源归其权利人所有。请自行评估使用风险并遵守相关服务条款。
