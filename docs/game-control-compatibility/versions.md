# ModMind 逐游戏版本适配矩阵

由 `node scripts/render-game-control-audit.mjs` 生成。只包含当前 ModMind Java 目录中的实际版本；每行均读取并校验了官方元数据。输入库按 Windows x64 规则选择。方法存在不等于后台控制已通过。

| Minecraft | 客户端 Java | 输入后端 | 输入库版本 | ModMind Loader | 当前结论 |
| --- | --- | --- | --- | --- | --- |
| 26.2 | 25 | LWJGL 3 / GLFW | 3.4.1 | Fabric / Forge / NeoForge | 静态 Hook 已核对；实机另计 |
| 26.1.2 | 25 | LWJGL 3 / GLFW | 3.4.1 | Fabric / Forge / NeoForge | 静态 Hook 已核对；实机另计 |
| 26.1.1 | 25 | LWJGL 3 / GLFW | 3.4.1 | Fabric / Forge / NeoForge | 静态 Hook 已核对；实机另计 |
| 26.1 | 25 | LWJGL 3 / GLFW | 3.4.1 | Fabric / Forge / NeoForge | 静态 Hook 已核对；实机另计 |
| 1.21.11 | 21 | LWJGL 3 / GLFW | 3.3.3 | Fabric / Forge / NeoForge | 静态 Hook 已核对；实机另计 |
| 1.21.10 | 21 | LWJGL 3 / GLFW | 3.3.3 | Fabric / Forge / NeoForge | 静态 Hook 已核对；实机另计 |
| 1.21.9 | 21 | LWJGL 3 / GLFW | 3.3.3 | Fabric / Forge / NeoForge | 静态 Hook 已核对；实机另计 |
| 1.21.8 | 21 | LWJGL 3 / GLFW | 3.3.3 | Fabric / Forge / NeoForge | 静态 Hook 已核对；实机另计 |
| 1.21.7 | 21 | LWJGL 3 / GLFW | 3.3.3 | Fabric / Forge / NeoForge | 静态 Hook 已核对；实机另计 |
| 1.21.6 | 21 | LWJGL 3 / GLFW | 3.3.3 | Fabric / Forge / NeoForge | 静态 Hook 已核对；实机另计 |
| 1.21.5 | 21 | LWJGL 3 / GLFW | 3.3.3 | Fabric / Forge / NeoForge | 静态 Hook 已核对；实机另计 |
| 1.21.4 | 21 | LWJGL 3 / GLFW | 3.3.3 | Fabric / Forge / NeoForge | 静态 Hook 已核对；实机另计 |
| 1.21.3 | 21 | LWJGL 3 / GLFW | 3.3.3 | Fabric / Forge / NeoForge | 静态 Hook 已核对；实机另计 |
| 1.21.2 | 21 | LWJGL 3 / GLFW | 3.3.3 | Fabric / NeoForge | 静态 Hook 已核对；实机另计 |
| 1.21.1 | 21 | LWJGL 3 / GLFW | 3.3.3 | Fabric / NeoForge / Forge | 静态 Hook 已核对；实机另计 |
| 1.21 | 21 | LWJGL 3 / GLFW | 3.3.3 | Fabric / Forge / NeoForge / Quilt | 静态 Hook 已核对；实机另计 |
| 1.20.6 | 21 | LWJGL 3 / GLFW | 3.3.3 | Fabric / Forge / NeoForge / Quilt | 静态 Hook 已核对；实机另计 |
| 1.20.5 | 21 | LWJGL 3 / GLFW | 3.3.3 | Fabric / NeoForge | 静态 Hook 已核对；实机另计 |
| 1.20.4 | 17 | LWJGL 3 / GLFW | 3.3.2 | Fabric / NeoForge / Forge / Quilt | 静态 Hook 已核对；实机另计 |
| 1.20.3 | 17 | LWJGL 3 / GLFW | 3.3.2 | Fabric / Forge / NeoForge | 静态 Hook 已核对；实机另计 |
| 1.20.2 | 17 | LWJGL 3 / GLFW | 3.3.2 | Fabric / Forge / NeoForge / Quilt | 静态 Hook 已核对；实机另计 |
| 1.20.1 | 17 | LWJGL 3 / GLFW | 3.3.1 | Fabric / Forge / Quilt | 静态 Hook 已核对；实机另计 |
| 1.20 | 17 | LWJGL 3 / GLFW | 3.3.1 | Fabric / Forge | 静态 Hook 已核对；实机另计 |
| 1.19.4 | 17 | LWJGL 3 / GLFW | 3.3.1 | Fabric / Forge / Quilt | 静态 Hook 已核对；实机另计 |
| 1.19.3 | 17 | LWJGL 3 / GLFW | 3.3.1 | Fabric / Forge | 静态 Hook 已核对；实机另计 |
| 1.19.2 | 17 | LWJGL 3 / GLFW | 3.3.1 | Fabric / Forge / Quilt | 静态 Hook 已核对；实机另计 |
| 1.19.1 | 17 | LWJGL 3 / GLFW | 3.3.1 | Fabric / Forge | 静态 Hook 已核对；实机另计 |
| 1.19 | 17 | LWJGL 3 / GLFW | 3.3.1 | Fabric / Forge | 静态 Hook 已核对；实机另计 |
| 1.18.2 | 17 | LWJGL 3 / GLFW | 3.2.2 | Fabric / Forge / Quilt | Java 组件别名差异；实机见 runtime-status.md |
| 1.18.1 | 17 | LWJGL 3 / GLFW | 3.2.2 | Fabric / Forge | Java 组件别名差异；实机见 runtime-status.md |
| 1.18 | 17 | LWJGL 3 / GLFW | 3.2.2 | Fabric / Forge | Java 组件别名差异；实机见 runtime-status.md |
| 1.17.1 | 16 | LWJGL 3 / GLFW | 3.2.2 | Fabric / Forge | 静态 Hook 已核对；实机另计 |
| 1.17 | 16 | LWJGL 3 / GLFW | 3.2.2 | Fabric | 静态 Hook 已核对；实机另计 |
| 1.16.5 | 8 | LWJGL 3 / GLFW | 3.2.2 | Fabric / Forge | 静态 Hook 已核对；实机另计 |
| 1.16.4 | 8 | LWJGL 3 / GLFW | 3.2.2 | Fabric / Forge | 静态 Hook 已核对；实机另计 |
| 1.16.3 | 8 | LWJGL 3 / GLFW | 3.2.2 | Fabric / Forge | 静态 Hook 已核对；实机另计 |
| 1.16.2 | 8 | LWJGL 3 / GLFW | 3.2.2 | Fabric / Forge | 静态 Hook 已核对；实机另计 |
| 1.16.1 | 8 | LWJGL 3 / GLFW | 3.2.2 | Fabric / Forge | 静态 Hook 已核对；实机另计 |
| 1.16 | 8 | LWJGL 3 / GLFW | 3.2.2 | Fabric | 静态 Hook 已核对；实机另计 |
| 1.15.2 | 8 | LWJGL 3 / GLFW | 3.2.2 | Fabric / Forge | 静态 Hook 已核对；实机另计 |
| 1.15.1 | 8 | LWJGL 3 / GLFW | 3.2.2 | Fabric / Forge | 静态 Hook 已核对；实机另计 |
| 1.15 | 8 | LWJGL 3 / GLFW | 3.2.2 | Fabric / Forge | 静态 Hook 已核对；实机另计 |
| 1.14.4 | 8 | LWJGL 3 / GLFW | 3.2.2 | Fabric / Forge | 静态 Hook 已核对；实机另计 |
| 1.14.3 | 8 | LWJGL 3 / GLFW | 3.2.2 | Fabric / Forge | 静态 Hook 已核对；实机另计 |
| 1.14.2 | 8 | LWJGL 3 / GLFW | 3.2.1 | Fabric / Forge | 静态 Hook 已核对；实机另计 |
| 1.14.1 | 8 | LWJGL 3 / GLFW | 3.2.1 | Fabric | 静态 Hook 已核对；实机另计 |
| 1.14 | 8 | LWJGL 3 / GLFW | 3.2.1 | Fabric | 静态 Hook 已核对；实机另计 |
| 1.13.2 | 8 | LWJGL 3 / GLFW | 3.1.6 | Forge | 静态 Hook 已核对；实机另计 |
| 1.12.2 | 8 | LWJGL 2 | 2.9.4-nightly-20150209 | Forge | 静态 Hook 已核对；实机另计 |
| 1.12.1 | 8 | LWJGL 2 | 2.9.4-nightly-20150209 | Forge | 静态 Hook 已核对；实机另计 |
| 1.12 | 8 | LWJGL 2 | 2.9.4-nightly-20150209 | Forge | 静态 Hook 已核对；实机另计 |
| 1.11.2 | 8 | LWJGL 2 | 2.9.4-nightly-20150209 | Forge | 静态 Hook 已核对；实机另计 |
| 1.11 | 8 | LWJGL 2 | 2.9.4-nightly-20150209 | Forge | 静态 Hook 已核对；实机另计 |
| 1.10.2 | 8 | LWJGL 2 | 2.9.4-nightly-20150209 | Forge | 静态 Hook 已核对；实机另计 |
| 1.10 | 8 | LWJGL 2 | 2.9.4-nightly-20150209 | Forge | 静态 Hook 已核对；实机另计 |
| 1.9.4 | 8 | LWJGL 2 | 2.9.4-nightly-20150209 | Forge | 静态 Hook 已核对；实机另计 |
| 1.9 | 8 | LWJGL 2 | 2.9.4-nightly-20150209 | Forge | 静态 Hook 已核对；实机另计 |
| 1.8.9 | 8 | LWJGL 2 | 2.9.4-nightly-20150209 | Forge | 静态 Hook 已核对；实机另计 |
| 1.8.8 | 8 | LWJGL 2 | 2.9.4-nightly-20150209 | Forge | 静态 Hook 已核对；实机另计 |
| 1.8 | 8 | LWJGL 2 | 2.9.1 | Forge | 静态 Hook 已核对；实机另计 |
| 1.7.10 | 8 | LWJGL 2 | 2.9.1 | Forge | 静态 Hook 已核对；实机另计 |
| 1.7.2 | 8 | LWJGL 2 | 2.9.0 | Forge | 静态 Hook 已核对；实机另计 |
| 1.6.4 | 未声明（项目选 8） | LWJGL 2 | 2.9.0 | Forge | Java 声明缺失；项目选择 Java 8，实机另计 |
