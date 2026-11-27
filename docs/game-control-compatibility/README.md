# ModMind 当前版本后台操控适配调查

静态来源采集于 2026-10-29；本页由当前生成器重新整理。范围：当前工作区内置与联网项目目录的并集。后台要求为 AI 看见真实画面并独立操作，用户可同时使用前台软件。

## 覆盖范围与结论

已逐项调查 **63 个 Java 游戏版本、133 个 Fabric/Quilt/Forge/NeoForge 组合**，并检查它们实际选择的 **185 份 Loader 启动配置**。范围从当前目录中的 1.6.4 到 26.2；没有额外纳入旧 Alpha/Beta 或周快照。当前目录包含实验性目标，这些也保留。

对 13 种相关输入库 JAR 做了 SHA-1 校验和 class 方法检查，基础接入点均存在。Windows 选中的后端为 15 个 LWJGL 2、48 个 GLFW、0 个 SDL3 版本。方法签名支持相应适配器的设计，不能证明后台行为相同。

**本目录的版本/Loader 矩阵是独立的静态调查快照。** 实际运行结果另存为 runtime-results.json、loader-runtime-results.json；原版样本不计为 Loader 组合通过。持续进度见 overnight-progress.md。

| 交付文件 | 内容 |
| --- | --- |
| [逐版本矩阵](versions.md) | 每个游戏版本的 Java、实际输入库和已有 Loader |
| [逐 Loader 组合矩阵](loader-combinations.md) | 每个组合的精确 Loader 版本、真实启动入口、输入声明与必做适配 |
| [服务端与其他目标](server-and-other-targets.md) | 79 个插件目标、Velocity API 与基岩/网易目录的边界 |
| [结构化完整矩阵](compatibility-matrix.json) | 逐组合数据、profile 来源、证据及未完成项 |
| [输入库检查](input-hook-inspection.json) | JAR 哈希、class 哈希、方法描述符和可选 API |
| [启动配置检查](loader-profile-inspection.json) | 精确 profile URL、启动类、JVM 参数及部分 ZIP 读取证据 |
| [完整性检查](verification.json) | 静态命令的计数、覆盖断言和仓库选版规则哈希 |
| [真实运行状态](runtime-status.md) | 逐版本、逐加载器配置的实际运行记录，与静态调查独立计数 |

## 确认的差异与实施安排

1. **1.6.4—1.12.2 的已有目标**走 LWJGL 2 队列/轮询及 Display 分支，处理虚拟按住、字符、鼠标抓取和焦点。1.6.4 的官方 JSON 没有声明 Java 版本，保留项目 Java 8 策略，必须实际验证。
2. **1.13.2、1.14—1.14.2**的所查 GLFW 绑定没有 glfwRawMouseMotionSupported 方法，采用光标增量分支；不能无条件调用新版 raw-mouse API。
3. **1.14.3—现代版本**按实查绑定探测 raw-mouse 能力。Java 8/16/17/21/25 分别验收桥接 class 格式、模块访问和 Loader 类加载，不强行替换项目原有 Java。
4. **1.18/1.18.1/1.18.2**官方声明 java-runtime-beta，仓库选择 gamma，Java 大版本均为 17。这是组件选择差异，尚未证明它是运行故障；需要核对实际运行时，不将它误报为 Java 大版本错误。
5. Loader profile 实际出现 **8 种启动类**。除 Knot、LaunchWrapper、ModLauncher 外，还有不同 BootstrapLauncher、ForgeBootstrap 与 NeoForge Client。需要按真实启动链验证 Agent 可见性，不能只用 Fabric 的启动成功推断全部 Loader。
6. Forge 1.6.4/1.7.2 在启动 JSON 中重新声明 LWJGL 及 OS 规则；逐组合对照 Windows 分支后仍可落到已检查的坐标。运行时最终 JAR 哈希仍需核对，因为坐标相同并不保证不同分发源的字节相同。
7. 后台焦点、失焦清键、锁鼠标、用户物理输入隔离、普通遮挡、最小化/隐藏后的新帧是**每个组合的共同验收项**。替代渲染 Mod 需根据实际后端额外验收，元数据不能证明加载后的 OpenGL 路径。

L2、GLFW 与 SDL 公共桥已实现并接入默认链路。实际运行按矩阵逐行验证各启动链和 Java 档位；覆盖完成以全部 133 个现有组合逐项通过为门槛。每次新建测试会话检查实际加载的库和后端；版本目录变化时重新生成矩阵。

## 库层检查

| 输入库 | JAR 字节 | class major | 必需方法 | raw-mouse 查询 | Windows 游戏版本数 |
| --- | --- | --- | --- | --- | --- |
| org.lwjgl:lwjgl-glfw:3.1.6 | 114101 | 52 | 存在 | 无 API | 1 |
| org.lwjgl:lwjgl-glfw:3.2.1 | 116708 | 52 | 存在 | 无 API | 3 |
| org.lwjgl:lwjgl-glfw:3.2.2 | 108907 | 52 | 存在 | 有 API | 16 |
| org.lwjgl:lwjgl-glfw:3.3.1 | 128801 | 52 | 存在 | 有 API | 7 |
| org.lwjgl:lwjgl-glfw:3.3.2 | 135828 | 52 | 存在 | 有 API | 3 |
| org.lwjgl:lwjgl-glfw:3.3.3 | 135546 | 52 | 存在 | 有 API | 14 |
| org.lwjgl:lwjgl-glfw:3.4.1 | 151893 | 52 | 存在 | 有 API | 4 |
| org.lwjgl.lwjgl:lwjgl:2.9.0 | 994633 | 49 | 存在 | 不适用 | 2 |
| org.lwjgl.lwjgl:lwjgl:2.9.1 | 1014790 | 49 | 存在 | 不适用 | 2 |
| org.lwjgl.lwjgl:lwjgl:2.9.1-nightly-20130708-debug3 | 996625 | 49 | 存在 | 不适用 | 0 |
| org.lwjgl.lwjgl:lwjgl:2.9.1-nightly-20131017 | 1016818 | 49 | 存在 | 不适用 | 0 |
| org.lwjgl.lwjgl:lwjgl:2.9.2-nightly-20140822 | 1045632 | 49 | 存在 | 不适用 | 0 |
| org.lwjgl.lwjgl:lwjgl:2.9.4-nightly-20150209 | 1047168 | 49 | 存在 | 不适用 | 11 |

class major 49/52 是被检查的库 class 格式，不是 Minecraft 对 Java 的要求。少数历史 macOS 分支的 JAR 也检查了，它们不会扩大游戏版本范围或代表 macOS 后台行为通过。

## 方法与验证边界

范围由实际执行仓库 bundledLoaderCatalog、downloadLoaderCatalog 与 ServerPluginCatalog 的选择逻辑得到；只将网络传输换为审计缓存，没有替换筛选逻辑。原始官方 manifest 元数据按 SHA-1 校验。Fabric/Quilt 读取官方 profile；Forge/NeoForge 使用已有 yauzl 的随机访问能力，只以 HTTP Range 读取 ZIP 目录和 version.json/install_profile.json，未执行安装器，未验证完整安装器哈希。

字节码检查复用仓库 @xmcl/asm 1.0.1，归档读取复用 archiveInspection，不新增依赖。这组静态调查命令没有下载游戏客户端、贴图、Java 或完整安装器，也不启动游戏或调用 MCP；后续实现和真实运行证据另见 runtime-status.md、phase4.md，不能把本段解释为项目尚未实现或测试。输入库 JAR 缓存在忽略目录，文档不分发第三方二进制。

服务端 API 目标共有 79 个：复用同版本真实客户端，但仍需测试服启动/进服及插件行为。Velocity 的 29 项是代理 API 版本，不能当作 29 个游戏版本。现有基岩/网易 5 个创作目标单列；它们不属于 Java Agent 路线，不能宣传已由该桥覆盖。

来源包括 [Mojang 版本目录](https://piston-meta.mojang.com/mc/game/version_manifest_v2.json)、[Fabric Meta](https://meta.fabricmc.net/v2/versions/game)、[Quilt Meta](https://meta.quiltmc.org/v3/versions/game)、Forge/NeoForge 官方 Maven，以及各 profile 中记录的精确 URL。本地快照哈希见 summary.json 和 verification.json。

## 重跑

在仓库根目录依次执行：

```powershell
node scripts/audit-game-control-versions.mjs
node scripts/inspect-game-input-artifacts.mjs
node scripts/inspect-game-loader-profiles.mjs
node scripts/render-game-control-audit.mjs
```

前三条加 --offline 可使用本轮本地证据缓存重跑；缓存缺失时明确失败，不把联网失败当无对应版本。报告完整性断言检查版本、组合、启动 profile 和库层证据是否缺失。一次调查只有静态证据，后台输入、画面及真实 MCP 验收仍是实施交付的一部分。
