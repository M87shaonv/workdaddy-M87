# WorkDaddy-M87

**WorkDaddy-M87** 是 WorkDaddy / CodeDaddy 桌面端增强工具的社区维护版，基于本机安装版 1.2.23 源码重建，原上游已停止维护。一个面板支持 **WorkBuddy、WorkBuddy AI、WorkBuddy Code CN、WorkBuddy Code** 四个客户端，另提供一键安装**CodeDaddyCLI命令行插件**

**非官方开源项目**：与 WorkBuddy / WorkBuddy Code 官方无隶属关系。工具通过本机回环 CDP 注入面板，不修改官方安装包；账号、会话与配置全部保存在本机。

- **仓库**：[M87shaonv/workdaddy-M87](https://github.com/M87shaonv/workdaddy-M87)
- **镜像**：[M87monster/workdaddy-M87](https://gitee.com/M87monster/workdaddy-M87)
- 当前版本：`5.2.0.21`，`DAEMON_BUILD_ID = release-5.2.0.21-update-download-fixes`
- **产品标识**：WorkDaddy 为 `workbuddy-cn`，WorkDaddy AI 为 `workbuddy-ai`，CodeDaddy CN 为 `codebuddy-cn`，CodeDaddy 为 `codebuddy-intl`
- **适配客户端**：WorkBuddy、WorkBuddy AI、WorkBuddy Code CN（IDE 1.122.1 / genie 5.1.0）、WorkBuddy Code
- **支持平台**：Windows 10/11、macOS 11+、Linux amd64 / arm64
- **运行源码**：`scripts/`

## 主要功能

| 模块                 | 能力                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------------- |
| **多账号管理**          | 直接切换、账号总览、扫码登录、加密备份、账号健康与签到状态、积分不足自动切换；各产品账号池独立，同一官方账号需在每个产品分别登录一次                                  |
| **会话同步**           | 关闭、同步会话、共享会话池三种方式；支持连接图、定时同步、删除即同步、跨账号复制与会话搜索迁移                                                     |
| **自动化**            | 内置静默签到、连续登录奖励、派猫猫旅行、关闭首页弹窗四个模板，WorkBuddy AI 国际版提供静默签到；支持自建任务、全局账号范围、元素拾取、中断恢复与公开任务导入                |
| **增强功能**           | 免打扰五开关、会话续写、灵感暂存、消息索引、快捷短语、自定义图标与悬浮机器人                                                              |
| **主题与界面**          | WorkDaddy 支持主题接管、壁纸、六套主题样式与低负载模式，CodeDaddy 跟随宿主主题；Windows 客户端支持关闭后台节流，WorkBuddy AI 支持软件渲染开关；支持中英文切换 |
| **会话指标与 daddy 小窗** | 展示本轮 Token、积分、速度与耗时，展开可看会话汇总与模型明细；液面计展示上下文占用，并支持滑条调节与模型选择                                           |
| **睡眠与存储**          | 支持允许睡眠、持续禁止睡眠、会话结束后自动睡眠；存储占用统计临时文件、日志、备份与客户端数据，清理前先预览确认                                             |
| **自动更新**           | GitHub 与 Gitee 双源检查更新，按发布清单选择对应产品的安装包并校验 SHA-256；任意版本号递增（含补丁号）都会触发更新，启动时自动检查，也可在关于页手动检查             |

## 下载与安装

- **GitHub Releases**：[下载安装包](https://github.com/M87shaonv/workdaddy-M87/releases)
- **Gitee 发行版**：[下载安装包](https://gitee.com/M87monster/workdaddy-M87/releases)

| 平台                  | 安装包                                   |
| ------------------- | ------------------------------------- |
| Windows 10/11       | Setup 安装版与 Portable 便携版，4 个产品共 8 个文件；另附 4 个 Runtime 轻量更新包供自动更新 |
| macOS 11+           | dmg，4 个产品，共 4 个文件                     |
| Linux amd64 / arm64 | deb，仅 GitHub 发布，4 个产品共 8 个文件          |

三平台安装包统一按「产品 + 区域后缀」命名：国内版加 `-CN`，国际版加 `-AI`。Windows 为 `WorkDaddy-CN-*`、`WorkDaddy-AI-*`、`CodeDaddy-CN-*`、`CodeDaddy-AI-*`（每个产品一份 Setup、一份 Portable 与一份 Runtime），Linux 为 `WorkDaddy-CN_*`、`WorkDaddy-AI_*`、`CodeDaddy-CN_*`、`CodeDaddy-AI_*` 的 `.deb`，macOS 为 `workdaddy-cn-*`、`workdaddy-ai-*`、`codedaddy-cn-*`、`codedaddy-ai-*` 的 `.dmg`；每个产品只有一套文件名，不发布别名副本。三平台共 24 个发布资产，加上 `SHA256SUMS.txt` 与 `update-manifest.json`，Release 共 26 个资产。

每个 Release 附带固定文件名 `update-manifest.json`，按产品、平台与打包方式列出对应的资产名、体积与 SHA-256。客户端更新时优先按清单取包，不再依赖写死的资产名正则：以后产品改名或调整资产命名规则，只需发布端更新清单，支持清单的客户端照常自动更新。历史 Release 没有清单、清单损坏或版本不一致时，回退到产品前缀白名单（大小写不敏感，兼容现行命名与历史命名）；Gitee 镜像的清单按实际镜像文件重新生成。

5.2.0.20 起 Windows 客户端支持轻量运行时更新：清单提供 `runtime` 槽位且本地更新脚本支持时，优先下载体积更小的 Runtime 包，校验后只替换 `scripts` 下的应用运行文件并重启 WorkDaddy 服务，失败会自动回滚并在下次改用 Setup 完整安装包；Runtime 包不包含内置 Node、启动器与安装更新脚本，这些文件不会被轻量更新覆盖，清单未提供 `runtime` 槽位或本地更新脚本不支持时客户端仍走完整安装包。5.2.0.19 及更早版本首次升级到 5.2.0.20 仍会下载完整安装包。

客户端内部按产品前缀白名单（大小写不敏感）同时识别现行命名与历史命名；安装包沿用原产品身份（Windows 同一 AppId 与安装目录、Linux deb 声明 `Conflicts/Replaces/Provides` 旧包名、macOS 覆盖 `/Applications` 下同名应用），直接下载对应产品的包安装即可覆盖旧版并保留数据。`WorkDaddy AI` 与 `CodeDaddy CN` 的资产名未变，旧版客户端可继续自动更新；5.2.0.16 之前的老客户端只认旧名，遇到 `WorkDaddy-CN-*` 或 `CodeDaddy-AI-*` 时应用内检测更新会提示没有适用安装包，从发布页手动下载对应产品的包安装即可完成覆盖升级。

下载后可先校验 `SHA256SUMS.txt`。**Windows 与 macOS 安装包未签名**，首次运行可能被 SmartScreen 或系统拦截，确认文件来自发布页并核对摘要后继续即可。macOS 若提示应用已损坏，可执行 `xattr -dr com.apple.quarantine /Applications/WorkDaddy.app`。

数据目录按产品独立保存，位于系统应用数据根目录下：WorkDaddy 为 `WorkDaddy/`，WorkDaddy AI 为 `WorkDaddy/profiles/workbuddy-ai/`，CodeDaddy CN 为 `WorkDaddy/profiles/codebuddy-cn/`，CodeDaddy 为 `WorkDaddy/profiles/codebuddy-intl/`。守护进程支持通过环境变量 `WBSWITCH_DATA_DIR` 指定自定义数据目录。

## 快速上手

1. **安装并启动**：安装并启动 WorkDaddy，同时确保对应官方客户端已安装
2. **登录账号**：首次使用在官方客户端内正常登录
3. **添加账号**：需要更多账号时，在面板账号页通过系统浏览器扫码添加，授权成功后自动切换
4. **打开面板**：页面加载完成后面板自动注入，daddy 小窗入口位于输入工具栏的机器人图标

## 官方 CodeBuddy CLI 插件

官方独立命令行 `codebuddy` 支持插件扩展。本工具随包提供插件与桥接脚本，安装后可在 `codebuddy` 交互界面使用以下命令，并自带每日自动签到，无需打开 CodeDaddy 客户端。**仅支持国内版官方 CLI**。

| 命令         | 说明                                     |
| ---------- | -------------------------------------- |
| `/check`   | 为全部账号一键签到，或只签指定账号，输出签到报告与汇总，含今日消耗与限流状态 |
| `/switch`  | 列出账号并切换，也可直接指定账号                       |
| `/limits`  | 查看各账号限流模型、解除时间与剩余倒计时                   |
| `/history` | 查看近 7、30、90 天积分消耗图表                    |
| `/wdd`     | 查看插件命令用法                               |

命令输出中的积分使用四芒星标记 **✦ 积分**。

下载 Release 安装包或便携包即可**一键安装**，无需克隆仓库。需要 Node.js 18+，并已安装且登录过 WorkDaddy 或 CodeDaddy CN。

**Windows PowerShell**：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/M87shaonv/workdaddy-M87/master/scripts/install-codebuddy-cli-plugin.ps1 | iex"
```

**macOS / Linux**：

```bash
curl -fsSL https://raw.githubusercontent.com/M87shaonv/workdaddy-M87/master/scripts/install-codebuddy-cli-plugin.sh | bash
```

GitHub 访问不畅时，可将地址中的 `raw.githubusercontent.com` 换成 `gitee.com/M87monster/workdaddy-M87/raw/master`。

在便携包或客户端安装目录内运行命令时，会自动使用包内桥接脚本；也可设置环境变量 `WDD_BRIDGE` 指定 `scripts/codebuddy-cli-bridge.js` 路径。卸载时设置 `WDD_UNINSTALL=1` 后重新执行安装命令，或运行 `bash scripts/install-codebuddy-cli-plugin.sh --uninstall`。

源码用户可双击根目录 `Install-CodeBuddy-Plugin.cmd`，或执行 `node scripts/codebuddy-cli-plugin-install.js`。插件随客户端更新**自动升级**，设置 `WDD_AUTO_UPDATE=0` 可关闭自动更新。

## WorkBuddy Code 升级说明

官方已将 CodeBuddy CN 更名为 **WorkBuddy Code CN**，国际版更名为 **WorkBuddy Code**，安装目录与本工具包名保持不变，可执行文件名仍为 `CodeBuddy CN.exe`、`CodeBuddy.exe`。WorkBuddy 新版客户端的实际进程名可能是 `WorkBuddy-app.exe` 或 `WorkBuddyAI-app.exe`，本工具会按产品识别进程并固定使用对应数据目录。

本版本已适配新版客户端的登录文件、刷新请求头、版本识别与页面归属，账号切换、备份与识别均可正常使用。

## 界面预览

daddy 小窗（深色 / 浅色）：

![daddy 小窗深色](docs/screenshots/daddy-window-dark.png)
![daddy 小窗浅色](docs/screenshots/daddy-window-light.png)

会话指标（深色 / 浅色）：

![会话指标深色](docs/screenshots/metrics-dark.png)
![会话指标浅色](docs/screenshots/metrics-light.png)

## 安全与隐私

- **本机通信**：面板通过本机回环地址与客户端通信，不修改官方安装包
- **本地存储**：账号、会话、配置与备份仅保存在本机数据目录，不上传云端
- **加密备份**：账号导出文件包含登录凭据，请妥善保存；界面不显示账户积分，限额后的额度为估算值
- **使用风险**：免打扰、自动签到、自动切换账号等能力会代替用户执行部分操作，请自行评估使用风险并遵守相关服务条款

## 常见问题

- **Windows 提示已保护你的电脑或安全软件报毒**：安装包未签名，确认来自发布页并核对 `SHA256SUMS.txt` 后继续运行，或自行构建
- **macOS 提示应用已损坏**：按安装说明执行 `xattr` 命令
- **账号显示身份过期或出现 401 Authentication required 错误 3004**：当前账号凭据过期或被吊销，请重新登录该账号；同一账号在每个产品分别登录一次，两台设备不要共用同一份导出，否则可能整条登录链被吊销
- **导出账号怎么选**：迁移导出包含登录凭据，换电脑或重装用，导入后请在旧设备删除或停用这些账号，不含自动化任务；导出设置不含登录凭据，可同步账号备注、账号排序、主账号、签到自动化开关、自动续期、语言与悬浮偏好、账号脱敏、背景外观与主题外观到多台设备，并可附带本机自建自动化任务，导入后默认停用、相同 ID 跳过，不含个性化共享模式与共享会话池开启（共享会话池需在会话页手动开启），本机没有的账号会先保存，登录或迁入后自动套用；导入设置前会先展示变更预览并确认，备注冲突可选保留本机或用文件覆盖
- **换电脑如何迁移**：退出客户端与 WorkDaddy 后复制对应产品数据目录，或旧设备迁移导出、新设备导入并停用旧设备账号
- **两台电脑如何同时使用同一批账号**：每台设备各自官方登录，不要共用迁移导出；自动签到与自动化任务只在一台设备开启，积分与云端会话跟随账号共享
- **四个产品可以同时安装吗**：可以，数据目录相互独立；国内版与国际版登录互不通用，各产品账号池独立，同一官方账号需在每个产品分别登录一次
- **WorkBuddy AI 国际版能自动领每日积分吗**：可以。国际版已上线每日签到领积分
- **会与其它注入插件冲突吗**：agy-capsule 面向 Antigravity，可以同时安装；不建议与 wb-capsule 同装，它会接管 `.cr-model-selector` 导致自动选模型失效
- **为什么界面看不到账户积分**：界面不显示账户积分；模型剩余额度未耗尽时展示官方百分比与重置时间，命中限额后按用量反推估算，仅供参考
- **命令行如何使用账号积分**：全局安装的 `codebuddy` 可直接运行；复用 CodeDaddy 登录态时，设置 `CODEBUDDY_AUTH_FILE_PATH=%APPDATA%\WorkDaddy\profiles\codebuddy-cn\native-current.info` 后再启动 `codebuddy`；需要长期并行使用时请在 CLI 内执行 `/login` 独立登录

## 反馈与贡献

- **问题反馈**：[GitHub Issues](https://github.com/M87shaonv/workdaddy-M87/issues) 或 [Gitee Issues](https://gitee.com/M87monster/workdaddy-M87/issues)
- **问题信息**：请附版本号、系统版本、问题现象与复现步骤，日志与截图请先去除账号、token、cookie 等敏感信息
- **参与贡献**：欢迎提交 Pull Request

## 许可与声明

项目沿用 **GNU Affero General Public License v3.0 or later** 许可，AGPL 全文见 [LICENSE](LICENSE) 与 [LICENSE.AGPL-3.0.txt](LICENSE.AGPL-3.0.txt)，原上游许可声明与第三方归属见 [NOTICE](NOTICE)。界面指标参考 agy-capsule、wb-capsule 等开源项目，详情见 [NOTICE](NOTICE)。

本项目为非商业开源项目，安装包与源码免费提供，不销售安装包或商业授权。与官方无隶属关系，相关商标与资源归其权利人所有，请自行评估使用风险并遵守服务条款。

## 开发与构建

要求 **Node.js 22 或更高版本**。

**语法与门禁检查**：

```powershell
node --check scripts/daemon.js
node --check scripts/inject.js
node --check scripts/win-launcher.js
node scripts/check-release-config.js
node scripts/check-build-matrix.js
node scripts/check-test-inventory.js
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/check-powershell.ps1
```

**运行测试**：

```bash
node --test --test-timeout=120000 scripts/test/*.test.js
```

**构建 Windows 发布包**：

```powershell
powershell -File scripts/build-windows-native.ps1
powershell -File scripts/build-win-release.ps1 -Version 5.2.0.21
```

**单产品与其它平台构建**：

```bash
WORKDADDY_BUILD_PROFILE=codebuddy-cn bash scripts/build-win-zip.sh
bash scripts/build-linux-deb.sh
bash scripts/build-mac-dmg.sh
```

发布说明写在 `docs/releases/v<版本>.md`，包含更新与修复两节，可在末尾附加安全警告。双击 `Publish-Gitee.cmd` 可本地构建并发布 Gitee 发行版。
