<div align="center">

<img src="resources/readme-logo.png" alt="ModMind" width="820" />

### 从一个想法，到可以进入游戏的 Minecraft 项目

AI 辅助开发 · 模组与整合包 · 资源创作 · 游戏测试

**[官网与客户端下载](https://ether-studio.top/)** · **[GitHub 2.0 正式版](https://github.com/waterpail114514/modmind/releases/tag/2.0.10)** · **[更新日志](https://github.com/waterpail114514/modmind/releases)**

[功能一览](#功能一览) · [开始使用](#开始使用) · [本地开发](#本地开发) · [文档与社区](#文档与社区)

</div>

---

ModMind 是面向 Minecraft 创作者的桌面工作台。你可以先在灵感台整理想法，再让 AI 协助编写代码、制作资源、处理依赖，并在项目中构建和测试。编辑器、对话、图片、模型、整合包和服务端工具都集中在同一个工作区。

## 2.0 正式系列（当前 2.0.10）

ModMind 主线已进入 2.0 正式系列：

- **全新界面与导航**：极窄主侧栏与跨项目对话面板，顶部切换「工作」与「灵感」，账号、云空间、设置与深浅主题统一收拢至左下角头像入口。
- **智能工作流与长上下文管理**：支持专员并行修改与回放、灵感台多角色评审、长任务日志整理与按行回读，并提供托管三档选模、多组自定义 API 及本机 Codex 订阅额度支持。
- **模块化功能与协作**：创作工具拆分为独立功能包按需安装与更新，内置开发者工作台、桌面云空间加密备份、项目协作、手机设备联动，以及图像无限画布、数据包编辑、建筑与离线预览、后台游戏测试等能力。

当前官方发布提供 **Windows x64** 与 **macOS（Apple Silicon arm64 / Intel x64）** 安装包；Linux 提供源码构建命令。

## 版本与仓库

| 版本线 | 仓库 | 状态与下载 |
| --- | --- | --- |
| 桌面 2.0 正式版 | [modmind](https://github.com/waterpail114514/modmind) | 持续维护 · [2.0.10](https://github.com/waterpail114514/modmind/releases/tag/2.0.10) |
| 桌面 1.4 系列 | [modmind-1.4](https://github.com/waterpail114514/modmind-1.4) | **已停止维护** · [历史归档](https://github.com/waterpail114514/modmind-1.4/releases) |
| Android 独立版 | [modmind-mobile](https://github.com/waterpail114514/modmind-mobile) | 预览维护中 · [发布页](https://github.com/waterpail114514/modmind-mobile/releases) |

三个仓库保留各自开发历史。Android 独立版源码位于 `android-mobile/`，与桌面仓库中的 `android-twa/` 网页壳不同。

## 开始使用

**[访问官网 ether-studio.top](https://ether-studio.top/)** 即可下载客户端，查看使用流程，并使用账号管理、桌面授权、模型服务接入、额度与用量查询、兑换充值等功能。官网不只是下载页，更多功能可在登录后查看。

也可以从 **[GitHub Releases](https://github.com/waterpail114514/modmind/releases/tag/2.0.10)** 下载。具体版本与更新内容以发布页为准，仓库中的开发代码可能领先于已发布版本。

| 你的设备 | 获取方式 |
| --- | --- |
| Windows 10 及以上（x64） | 下载 `ModMind-Setup-<版本>.exe` |
| Mac · Apple Silicon（M 系列） | 下载文件名包含 `arm64` 的 `.dmg` 或 `.zip` |
| Mac · Intel | 下载文件名包含 `x64` 的 `.dmg` 或 `.zip` |
| Linux | 按下方步骤运行 `npm run dist:linux` 从源码构建 |

macOS 最低版本按当前构建配置为 **macOS 13**。

> 当前发布包未进行代码签名，macOS 也未进行 Apple 公证，首次安装或打开时可能出现系统安全提示。请务必从官网或本仓库发布页获取文件；Mac 安装遇到拦截时，可按系统“隐私与安全性”中的提示处理。

下载后，按官网流程连接账号，或在应用设置中配置所需的 AI 服务，然后创建或导入项目。官网模型服务按实际使用计费，开源软件许可证不包含模型服务额度。

## 功能一览

| 工作区 | 可以做什么 |
| --- | --- |
| **灵感台** | 讨论玩法与实现方案，引用项目知识，按需联网检索、分析日志、检查 JAR，并查看来源与证据。 |
| **AI 开发工作台** | 接入 Codex，结合文件与文档附件处理任务，管理对话、历史恢复与任务状态。 |
| **项目与协作** | 创建或导入项目，编辑文件，支持云空间加密备份、项目协作、手机设备联动、依赖、Git、快照与版本迁移。 |
| **图像与模型** | 使用图片生成预设与无限画布节点工作流，通过 MiniPaint、Blockbench 与建筑离线预览处理贴图、模型和结构资源。 |
| **整合包与内容** | 导入 Modrinth / CurseForge 整合包，管理模组、配置、资源包、自制模块、FTB Quests 与 Patchouli 内容。 |
| **测试与服务端** | 执行构建、客户端/服务端检查、GameTest 和玩家测试，查看运行日志与诊断结果。 |
| **插件与外观** | 安装扩展面板和工具，使用主题配色、自定义颜色及图片/视频背景。 |

### 项目类型

- **Java 模组**：Fabric、Quilt、Forge、NeoForge。
- **服务端插件**：Paper、Spigot、Folia、Velocity。
- **Add-on 与网易项目**：国际基岩版、网易 PC 和网易手游。
- **整合包与资源**：整合包、资源包、任务书、图片和模型相关工作流。

不同平台与 Minecraft 版本的构建和测试能力有所区别，以项目界面中的可用功能为准。

### 物品与装备编辑器

在 Java 自制 Mod 的「创作 → 物品与装备」中，可以创建和修改普通物品、剑、镐、斧、锹、锄与护甲。编辑器管理物品注册、背包模型、中英文名称和导入的 PNG 贴图；武器与工具可设置等级、攻击属性，护甲可选择槽位与原版材质。它只回写自己创建的物品，不解析手写注册代码或修改第三方 JAR。

生成器支持 Fabric 1.20.1/1.21.1、Quilt 1.20.1/1.21、Forge 1.20.1/1.21.1、NeoForge 1.21.1。其他版本会在页面内提示未验证。护甲穿戴外观沿用所选原版材质；配方、交互行为和自定义材质仍通过代码与资源工作流制作。

### 从外部 coding agent 调用 ModMind

外部 coding agent 可以从「设置 → 集成 → MCP 接入」复制本机 stdio 配置。ModMind 运行时，agent 可以列出、选择或新建项目，用 `modmind_guide` 查看使用示例，用 `modmind_skills` 读取适用的工作流程及参考文件。切项目和重启桌面沿用同一份配置。

### 真实游戏交互测试

Java 模组的真实界面测试实验性接入 [Minecraft Mod MCP](https://github.com/langyo/minecraft-mod-mcp)。支持的版本与加载器组合可以启动隔离客户端，获取原生截图和状态，并执行点击、输入、按键等玩家操作。

该能力不是全版本通用；目录中有适配包不代表已经实测兼容，启动成功也不等于玩法验收通过，具体支持范围以应用内提示为准。

## 本地开发

使用 **Node.js 22.12 或更新的受支持版本**。首次克隆后执行：

```sh
git clone https://github.com/waterpail114514/modmind.git
cd modmind
npm ci
npm run dev
```

修改仓库内功能插件时，可用本地实时加载模式，无需上传或从功能商店重新下载：

```sh
npm run dev:features -- --only=image-studio
```

保存插件源码后会自动构建并刷新对应界面与后端；版本号不变也会生效。逗号分隔可开发多个功能，例如 `--only=image-studio,resource-packs`；省略 `--only` 则构建全部可选功能。运行任务期间延后加载，构建失败保留上一版。使用独立开发配置，首次需要重新登录并打开测试项目；热更新会重建插件界面，未保存的页面状态可能重置。详见[本地功能开发流程](docs/extensions-development.zh-CN.md#仓库内功能的本地实时加载)。

运行 `npm run features:build` 可将独立功能包和工作台包构建到 `feature-plugin-dist/`，供本地安装。需要单独构建某个包时，可用 `npm run features:build -- --only=image-studio`。

### 检查与测试

`npm test` 包含独立 MCP 仓库的测试。首次运行前使用以下命令检出固定版本；已有检出目录会保留并校验：

```sh
npm run setup:tests
```

```sh
npm run typecheck
npm run sync:mcp
npm test
npm run build
```

`npm run sync:mcp` 从应用内 MCP 源码生成独立检出的服务实现；执行前请保存该文件已有修改并检查生成差异。`npm test` 会检查两份实现是否同步，并应用固定版本的换行分帧与图片回归补丁。`npm run verify:workspace` 校验工作区依赖和 MCP 固定提交。测试默认最多使用 4 个 worker。

构建前会自动检查主题颜色与插件模板是否和源码一致。部分集成测试需要 Java 或额外运行环境，请同时查看测试输出中的跳过项。

### 构建安装包

| 平台 | 命令 | 构建条件 |
| --- | --- | --- |
| Windows 未签名 | `npm run dist:win:unsigned` | 在 Windows 上运行 |
| Windows 签名 | `npm run dist:win` | 配置有效签名身份 |
| macOS 未签名 | `npm run dist:mac:unsigned` | 在对应架构的 Mac 上运行 |
| macOS 签名与公证 | `npm run dist:mac` | 对应架构的 Mac，以及 Apple 签名和公证凭据 |
| Linux | `npm run dist:linux` | 输出 AppImage 和 ZIP |

**没有 Mac 也可以构建。** 在 GitHub Actions 中运行 [Validate macOS](https://github.com/waterpail114514/modmind/actions/workflows/build-macos.yml)，云端会分别构建 arm64 和 x64，执行打包应用烟雾测试与归档校验，通过后可从运行页面下载附件。

<details>
<summary><strong>维护者配置与更新分发</strong></summary>

设备授权网站由 `MODMIND_SITE_URL` 或 `resources/service-config.json` 的 `siteUrl` 指定，必须是 HTTPS 源地址，不能包含路径、查询参数或凭据。桌面协议为 `mcdev://`。

Windows 更新地址由 `MODMIND_UPDATE_URL` 或同一文件中的 `updateUrl` 指定，必须使用 HTTPS。**GitHub 发布附件与应用配置的更新源是两个位置**；使用对象存储时，还需单独同步更新文件。

Windows 更新文件位于 `release/update`。稳定版使用 `latest.yml`，预发布版使用 `beta.yml`。上传顺序为安装包、blockmap、最后 YAML；不要用预发布元数据覆盖稳定版。保留旧安装包和 blockmap，以便跨版本差分更新。

`npm run version:patch` 会同步更新 `package.json` 与 `package-lock.json`，不会自动创建 Git 标签。

测试运行器按需下载 Java、Minecraft 资源和加载器。Java 模组构建使用项目固定的 Gradle Wrapper：Windows 为 `gradlew.bat`，macOS/Linux 为 `./gradlew`，Gradle 版本由项目配置决定。

新项目使用 `modmind.project.json` 与 `.modmind`，同时兼容旧版 ModTool 的 `modtool.project.json` 与 `.modtool` 布局。

</details>

## 文档与社区

| 入口 | 内容 |
| --- | --- |
| [ModMind 官网](https://ether-studio.top/) | 客户端下载、使用流程、账号与模型服务 |
| [发布记录](https://github.com/waterpail114514/modmind/releases) | 安装包、更新日志与校验文件 |
| [问题反馈](https://github.com/waterpail114514/modmind/issues) | 报告问题与提出建议 |
| [mmfeature 与 mmstudio 开发](docs/extensions-development.zh-CN.md) | 原生功能包、领域工作台、最小示例、MCP 与构建安装 |
| [ModMind 开发者工作台](docs/developer-workbench.zh-CN.md) | 应用内独立开发工程、AI 创作、UI 预览、动作与 MCP 调试、扩展包导出 |
| [第三方插件开发指南](docs/plugin-development.zh-CN.md) | iframe 面板、plugin.json、工具与权限 |
| [界面与功能设计规范](docs/design-spec.zh-CN.md) | ModMind 桌面界面设计、功能评审与 MCP 适配规范 |
| [全局主题系统](docs/theme-system.zh-CN.md) | 共享语义主题变量与浅色/深色/自定义主题规则 |
| [ModMind-MCP](https://github.com/waterpail114514/ModMind-MCP) | 独立维护的 MCP 服务 |

参与开发前请阅读 [贡献说明](CONTRIBUTING.md)。提交时只包含相关源码与必要资源，避免上传本地缓存、凭据和测试运行数据。

## 开源与授权

项目原创代码自 `1.4.4` 起采用 **[AGPL-3.0-only](LICENSE)**；`1.4.3` 及更早版本已发布的 MIT 授权不被撤销。

第三方组件与内置工具适用各自许可证，见 [第三方声明](THIRD_PARTY_NOTICES.md)。ModMind 名称与标志的商标权不随软件许可证授予，见 [商标说明](TRADEMARKS.md)。
