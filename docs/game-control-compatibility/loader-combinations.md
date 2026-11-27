# ModMind 逐 Loader 组合适配矩阵

每个组合的内置/联网版本分别检查实际启动 profile，共 185 份。Forge/NeoForge 只读取安装器的 ZIP 元数据与启动 JSON，未完整下载安装器、未执行安装器；完整安装器哈希未验证。已有固定上游包只表示目录存在，不表示自研后台控制已完成。

全部组合的静态入口已核对，共享自研 Agent 已接入。L2/G3/SDL 工作项列出适配依据；每份配置的实际结果见 runtime-status.md，不从静态方法推断实机通过。

| Minecraft | Loader | 检查的 Loader 版本 | 启动入口 | Windows 输入库 | 现有控制目录 | 必做适配 |
| --- | --- | --- | --- | --- | --- | --- |
| 26.2 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.4.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J25：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 26.1.2 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.4.1 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J25：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 26.1.1 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.4.1 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J25：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 26.1 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.4.1 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J25：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.11 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.10 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.9 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.8 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.7 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.6 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.5 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.4 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.3 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.2 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.1 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.1 | NeoForge | 内置 21.1.244；联网 21.1.265 | CPW BootstrapLauncher | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.21 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.6 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.5 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.4 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.4 | NeoForge | 内置 20.4.251；联网 20.4.253 | CPW BootstrapLauncher | lwjgl-glfw:3.3.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.3 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.2 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.1 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.1 | Forge | 内置 1.20.1-47.4.0；联网 1.20.1-47.4.28 | CPW BootstrapLauncher | lwjgl-glfw:3.3.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.1 | Quilt | 内置 0.27.1；联网 0.30.1 | Quilt Knot | lwjgl-glfw:3.3.1 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Quilt Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.20 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.19.4 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.19.3 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.19.2 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.19.1 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.19 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.3.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.18.2 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Java 17 组件别名需核验；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.18.1 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Java 17 组件别名需核验；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.18 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Java 17 组件别名需核验；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.17.1 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J16：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.17 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.2 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J16：模块/类加载隔离；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.16.5 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.16.5 | Forge | 内置/联网 1.16.5-36.2.42 | ModLauncher | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；ModLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.16.4 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.16.3 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.16.2 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.16.1 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.16 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.2 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.15.2 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.15.1 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.15 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.14.4 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.14.3 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.14.2 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；无 raw-mouse API：走光标增量分支；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.14.1 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.1 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；无 raw-mouse API：走光标增量分支；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.14 | Fabric | 内置 0.19.3；联网 0.20.1 | Fabric Knot | lwjgl-glfw:3.2.1 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；无 raw-mouse API：走光标增量分支；Fabric Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.12.2 | Forge | 内置 1.12.2-14.23.5.2860；联网 1.12.2-14.23.5.2864 | LaunchWrapper | lwjgl:2.9.4-nightly-20150209 | 有固定上游包 | L2：队列/轮询/Display 焦点/虚拟抓取；无 raw-mouse API：走光标增量分支；LaunchWrapper；后台持续出帧；MCP 实调用；取消释放 |
| 1.8.9 | Forge | 内置/联网 1.8.9-11.15.1.2318-1.8.9 | LaunchWrapper | lwjgl:2.9.4-nightly-20150209 | 有固定上游包 | L2：队列/轮询/Display 焦点/虚拟抓取；无 raw-mouse API：走光标增量分支；LaunchWrapper；后台持续出帧；MCP 实调用；取消释放 |
| 1.7.10 | Forge | 内置/联网 1.7.10-10.13.4.1614-1.7.10 | LaunchWrapper | lwjgl:2.9.1 | 有固定上游包 | L2：队列/轮询/Display 焦点/虚拟抓取；无 raw-mouse API：走光标增量分支；LaunchWrapper；后台持续出帧；MCP 实调用；取消释放 |
| 1.6.4 | Forge | 内置/联网 1.6.4-9.11.1.1345 | LaunchWrapper | lwjgl:2.9.0 | 无固定上游包 | L2：队列/轮询/Display 焦点/虚拟抓取；无 raw-mouse API：走光标增量分支；官方未声明 Java：保留项目 Java 8 策略，启动待验；LaunchWrapper；后台持续出帧；MCP 实调用；取消释放 |
| 26.2 | Forge | 联网 26.2-65.1.5 | ForgeBootstrap | lwjgl-glfw:3.4.1 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J25：模块/类加载隔离；ForgeBootstrap；后台持续出帧；MCP 实调用；取消释放 |
| 26.2 | NeoForge | 联网 26.2.0.93 | NeoForge Client | lwjgl-glfw:3.4.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J25：模块/类加载隔离；NeoForge Client；后台持续出帧；MCP 实调用；取消释放 |
| 26.1.2 | Forge | 联网 26.1.2-64.1.5 | ForgeBootstrap | lwjgl-glfw:3.4.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J25：模块/类加载隔离；ForgeBootstrap；后台持续出帧；MCP 实调用；取消释放 |
| 26.1.2 | NeoForge | 联网 26.1.2.125 | NeoForge Client | lwjgl-glfw:3.4.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J25：模块/类加载隔离；NeoForge Client；后台持续出帧；MCP 实调用；取消释放 |
| 26.1.1 | Forge | 联网 26.1.1-63.0.2 | ForgeBootstrap | lwjgl-glfw:3.4.1 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J25：模块/类加载隔离；ForgeBootstrap；后台持续出帧；MCP 实调用；取消释放 |
| 26.1.1 | NeoForge | 联网 26.1.1.15-beta | NeoForge Client | lwjgl-glfw:3.4.1 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J25：模块/类加载隔离；NeoForge Client；后台持续出帧；MCP 实调用；取消释放 |
| 26.1 | Forge | 联网 26.1-62.0.9 | ForgeBootstrap | lwjgl-glfw:3.4.1 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J25：模块/类加载隔离；ForgeBootstrap；后台持续出帧；MCP 实调用；取消释放 |
| 26.1 | NeoForge | 联网 26.1.0.19-beta | NeoForge Client | lwjgl-glfw:3.4.1 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J25：模块/类加载隔离；NeoForge Client；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.11 | Forge | 联网 1.21.11-61.2.4 | ForgeBootstrap | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；ForgeBootstrap；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.11 | NeoForge | 联网 21.11.48 | NeoForge Client | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；NeoForge Client；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.10 | Forge | 联网 1.21.10-60.1.18 | ForgeBootstrap | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；ForgeBootstrap；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.10 | NeoForge | 联网 21.10.64 | NeoForge Client | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；NeoForge Client；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.9 | Forge | 联网 1.21.9-59.0.5 | ForgeBootstrap | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；ForgeBootstrap；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.9 | NeoForge | 联网 21.9.16-beta | NeoForge Client | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；NeoForge Client；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.8 | Forge | 联网 1.21.8-58.1.26 | ForgeBootstrap | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；ForgeBootstrap；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.8 | NeoForge | 联网 21.8.57 | CPW BootstrapLauncher | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.7 | Forge | 联网 1.21.7-57.0.3 | ForgeBootstrap | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；ForgeBootstrap；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.7 | NeoForge | 联网 21.7.25-beta | CPW BootstrapLauncher | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.6 | Forge | 联网 1.21.6-56.0.9 | ForgeBootstrap | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；ForgeBootstrap；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.6 | NeoForge | 联网 21.6.20-beta | CPW BootstrapLauncher | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.5 | Forge | 联网 1.21.5-55.1.18 | ForgeBootstrap | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；ForgeBootstrap；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.5 | NeoForge | 联网 21.5.101 | CPW BootstrapLauncher | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.4 | Forge | 联网 1.21.4-54.1.22 | ForgeBootstrap | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；ForgeBootstrap；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.4 | NeoForge | 联网 21.4.161 | CPW BootstrapLauncher | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.3 | Forge | 联网 1.21.3-53.1.16 | ForgeBootstrap | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；ForgeBootstrap；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.3 | NeoForge | 联网 21.3.100 | CPW BootstrapLauncher | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.2 | NeoForge | 联网 21.2.1-beta | CPW BootstrapLauncher | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.21.1 | Forge | 联网 1.21.1-52.1.20 | ForgeBootstrap | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；ForgeBootstrap；后台持续出帧；MCP 实调用；取消释放 |
| 1.21 | Forge | 联网 1.21-51.0.33 | ForgeBootstrap | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；ForgeBootstrap；后台持续出帧；MCP 实调用；取消释放 |
| 1.21 | NeoForge | 联网 21.0.167 | CPW BootstrapLauncher | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.21 | Quilt | 联网 0.30.1 | Quilt Knot | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；Quilt Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.6 | Forge | 联网 1.20.6-50.2.14 | ForgeBootstrap | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；ForgeBootstrap；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.6 | NeoForge | 联网 20.6.144 | CPW BootstrapLauncher | lwjgl-glfw:3.3.3 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.6 | Quilt | 联网 0.30.1 | Quilt Knot | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；Quilt Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.5 | NeoForge | 联网 20.5.21-beta | CPW BootstrapLauncher | lwjgl-glfw:3.3.3 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J21：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.4 | Forge | 联网 1.20.4-49.2.13 | ForgeBootstrap | lwjgl-glfw:3.3.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；ForgeBootstrap；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.4 | Quilt | 联网 0.30.1 | Quilt Knot | lwjgl-glfw:3.3.2 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Quilt Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.3 | Forge | 联网 1.20.3-49.0.2 | ForgeBootstrap | lwjgl-glfw:3.3.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；ForgeBootstrap；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.3 | NeoForge | 联网 20.3.8-beta | CPW BootstrapLauncher | lwjgl-glfw:3.3.2 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.2 | Forge | 联网 1.20.2-48.1.0 | Forge BootstrapLauncher | lwjgl-glfw:3.3.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Forge BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.2 | NeoForge | 联网 20.2.93 | CPW BootstrapLauncher | lwjgl-glfw:3.3.2 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.20.2 | Quilt | 联网 0.30.1 | Quilt Knot | lwjgl-glfw:3.3.2 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Quilt Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.20 | Forge | 联网 1.20-46.0.14 | CPW BootstrapLauncher | lwjgl-glfw:3.3.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.19.4 | Forge | 联网 1.19.4-45.4.5 | CPW BootstrapLauncher | lwjgl-glfw:3.3.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.19.4 | Quilt | 联网 0.30.1 | Quilt Knot | lwjgl-glfw:3.3.1 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Quilt Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.19.3 | Forge | 联网 1.19.3-44.1.23 | CPW BootstrapLauncher | lwjgl-glfw:3.3.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.19.2 | Forge | 联网 1.19.2-43.5.2 | CPW BootstrapLauncher | lwjgl-glfw:3.3.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.19.2 | Quilt | 联网 0.30.1 | Quilt Knot | lwjgl-glfw:3.3.1 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Quilt Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.19.1 | Forge | 联网 1.19.1-42.0.9 | CPW BootstrapLauncher | lwjgl-glfw:3.3.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.19 | Forge | 联网 1.19-41.1.0 | CPW BootstrapLauncher | lwjgl-glfw:3.3.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.18.2 | Forge | 联网 1.18.2-40.3.12 | CPW BootstrapLauncher | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Java 17 组件别名需核验；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.18.2 | Quilt | 联网 0.30.1 | Quilt Knot | lwjgl-glfw:3.2.2 | 无固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Java 17 组件别名需核验；Quilt Knot；后台持续出帧；MCP 实调用；取消释放 |
| 1.18.1 | Forge | 联网 1.18.1-39.1.2 | CPW BootstrapLauncher | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Java 17 组件别名需核验；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.18 | Forge | 联网 1.18-38.0.17 | CPW BootstrapLauncher | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J17：模块/类加载隔离；Java 17 组件别名需核验；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.17.1 | Forge | 联网 1.17.1-37.1.1 | CPW BootstrapLauncher | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；J16：模块/类加载隔离；CPW BootstrapLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.16.4 | Forge | 联网 1.16.4-35.1.37 | ModLauncher | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；ModLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.16.3 | Forge | 联网 1.16.3-34.1.42 | ModLauncher | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；ModLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.16.2 | Forge | 联网 1.16.2-33.0.61 | ModLauncher | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；ModLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.16.1 | Forge | 联网 1.16.1-32.0.108 | ModLauncher | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；ModLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.15.2 | Forge | 联网 1.15.2-31.2.62 | ModLauncher | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；ModLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.15.1 | Forge | 联网 1.15.1-30.0.51 | ModLauncher | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；ModLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.15 | Forge | 联网 1.15-29.0.4 | ModLauncher | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；ModLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.14.4 | Forge | 联网 1.14.4-28.2.30 | ModLauncher | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；ModLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.14.3 | Forge | 联网 1.14.3-27.0.60 | ModLauncher | lwjgl-glfw:3.2.2 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；ModLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.14.2 | Forge | 联网 1.14.2-26.0.63 | ModLauncher | lwjgl-glfw:3.2.1 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；无 raw-mouse API：走光标增量分支；ModLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.13.2 | Forge | 联网 1.13.2-25.0.223 | ModLauncher | lwjgl-glfw:3.1.6 | 有固定上游包 | G3：回调/轮询/虚拟焦点/相对鼠标；无 raw-mouse API：走光标增量分支；ModLauncher；后台持续出帧；MCP 实调用；取消释放 |
| 1.12.1 | Forge | 联网 1.12.1-14.22.1.2485 | LaunchWrapper | lwjgl:2.9.4-nightly-20150209 | 有固定上游包 | L2：队列/轮询/Display 焦点/虚拟抓取；无 raw-mouse API：走光标增量分支；LaunchWrapper；后台持续出帧；MCP 实调用；取消释放 |
| 1.12 | Forge | 联网 1.12-14.21.1.2443 | LaunchWrapper | lwjgl:2.9.4-nightly-20150209 | 有固定上游包 | L2：队列/轮询/Display 焦点/虚拟抓取；无 raw-mouse API：走光标增量分支；LaunchWrapper；后台持续出帧；MCP 实调用；取消释放 |
| 1.11.2 | Forge | 联网 1.11.2-13.20.1.2588 | LaunchWrapper | lwjgl:2.9.4-nightly-20150209 | 有固定上游包 | L2：队列/轮询/Display 焦点/虚拟抓取；无 raw-mouse API：走光标增量分支；LaunchWrapper；后台持续出帧；MCP 实调用；取消释放 |
| 1.11 | Forge | 联网 1.11-13.19.1.2199 | LaunchWrapper | lwjgl:2.9.4-nightly-20150209 | 有固定上游包 | L2：队列/轮询/Display 焦点/虚拟抓取；无 raw-mouse API：走光标增量分支；LaunchWrapper；后台持续出帧；MCP 实调用；取消释放 |
| 1.10.2 | Forge | 联网 1.10.2-12.18.3.2511 | LaunchWrapper | lwjgl:2.9.4-nightly-20150209 | 有固定上游包 | L2：队列/轮询/Display 焦点/虚拟抓取；无 raw-mouse API：走光标增量分支；LaunchWrapper；后台持续出帧；MCP 实调用；取消释放 |
| 1.10 | Forge | 联网 1.10-12.18.0.2000-1.10.0 | LaunchWrapper | lwjgl:2.9.4-nightly-20150209 | 无固定上游包 | L2：队列/轮询/Display 焦点/虚拟抓取；无 raw-mouse API：走光标增量分支；LaunchWrapper；后台持续出帧；MCP 实调用；取消释放 |
| 1.9.4 | Forge | 联网 1.9.4-12.17.0.2317-1.9.4 | LaunchWrapper | lwjgl:2.9.4-nightly-20150209 | 有固定上游包 | L2：队列/轮询/Display 焦点/虚拟抓取；无 raw-mouse API：走光标增量分支；LaunchWrapper；后台持续出帧；MCP 实调用；取消释放 |
| 1.9 | Forge | 联网 1.9-12.16.1.1938-1.9.0 | LaunchWrapper | lwjgl:2.9.4-nightly-20150209 | 无固定上游包 | L2：队列/轮询/Display 焦点/虚拟抓取；无 raw-mouse API：走光标增量分支；LaunchWrapper；后台持续出帧；MCP 实调用；取消释放 |
| 1.8.8 | Forge | 联网 1.8.8-11.15.0.1655 | LaunchWrapper | lwjgl:2.9.4-nightly-20150209 | 有固定上游包 | L2：队列/轮询/Display 焦点/虚拟抓取；无 raw-mouse API：走光标增量分支；LaunchWrapper；后台持续出帧；MCP 实调用；取消释放 |
| 1.8 | Forge | 联网 1.8-11.14.4.1577 | LaunchWrapper | lwjgl:2.9.1 | 有固定上游包 | L2：队列/轮询/Display 焦点/虚拟抓取；无 raw-mouse API：走光标增量分支；LaunchWrapper；后台持续出帧；MCP 实调用；取消释放 |
| 1.7.2 | Forge | 联网 1.7.2-10.12.2.1161-mc172 | LaunchWrapper | lwjgl:2.9.0 | 有固定上游包 | L2：队列/轮询/Display 焦点/虚拟抓取；无 raw-mouse API：走光标增量分支；LaunchWrapper；后台持续出帧；MCP 实调用；取消释放 |
