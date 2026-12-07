# 整合包模组下载

目录默认使用项目的 Minecraft 版本和加载器。Modrinth、CurseForge 各自请求一页结果，支持各平台的分类与排序。MC 百科提供中文查找和人工下载。线上目录与本地清单独立加载，打开页面先使用上次清单，在后台刷新实际 JAR。用户可主动检查整包缺失的前置。

## 复用

- 茉可启动器 0.3.0 源码的资源中心和版本详情用于交互参考。中文别名采用其 AGPL-3.0-only 的 47 项人工词条，来源见 `components/catalogDisplay.tsx`。MC 百科的词条由已有客户端按需读取。
- 平台网络、版本、哈希、清单和事务复用 ModMind 的服务。浏览请求使用短时限，已成功的目录页保留最近 32 页、最多 7 天。前置检查减少重复读取，并限制并行请求数。
- 作品介绍沿用现有 Marked 解析器和项目已锁定版本的 DOMPurify 清理 HTML。已收录的中文别名可离线使用，在线目录和模组文件按需获取。

## 工作台

选定多个定版模组后，AI 可一次调用 `modmind_modpack_download_batch`，把 1–200 项 `{ provider, projectId, versionId }` 放进 `versions`。后台合并重复项、解析必需前置，最多同时下载 4 个 JAR。全部就绪后统一写入项目并校验锁文件。用返回的 `taskId` 配合 `operation: "state"` 读取进度与最终结果，或用 `"cancel"` 停止。下载或校验失败时可以修正后重新提交。任务记录保存在当前进程内。

先用 `modmind_modpack_discover` 查询兼容版本。按指定发布安装时，向 `modmind_modpack_plan` 传入 `required: []` 及 `catalogVersion: { provider, projectId, versionId }`。依据返回的新增、复用、替换或冲突预览，向 `modmind_modpack_apply_plan` 传入 `plan: { catalogPlanId }`。预览绑定项目环境和本地文件状态，有效期十分钟。应用流程完成后回读模组锁和校验结果。整包前置检查继续使用 `scanInstalled`。

## 验证

运行 `node scripts/modpack-catalog-smoke.mjs` 检查 Electron 窗口的慢源、详情、安装回读、离线目录和验证码交互。运行 `npx vitest run src/main/modpackDependenciesMcp.test.ts src/main/modpackModsRefresh.test.ts` 验证工作台 MCP 的预览、失效拦截、应用与本地清单刷新。
