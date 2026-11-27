# 按项目选择渲染方案

制作 Shader Graph 或使用 Photon 原生资源面板时，在「实机预览」中进入单人世界，点击「打开原生编辑器」。工作台 AI 可用 `modmind_test_capture` 确认世界画面，然后用 `modmind_test_action` 发送 `/photon_editor`。再次截图确认出现 FX Hierarchy、Scene 和 Inspector。在原生编辑器的 File 菜单打开或保存 `.fxproj`，切回桌面工程后重新读取同一文件，或导入原生另存的副本。

在工作台制作 Photon 2 工程时启用「特效」。用 `modmind_photon_project_query` 的 `list`、`overview` 找到原生 `.fxproj`、对象树、轨道与资源引用。大型工程按 `offset` 翻页，用 `fields` 读取完整列表和实际字段类型。修改颜色时保留透明度，分别设置发射器延迟和片段起点。用 `modmind_photon_project_edit` 的 `set` 携带最新修订号，一次提交相关字段。

用 `addObject` 创建分组、粒子、光束、两种拖尾，或用 `fx_instance` 引用已有特效资源。用 `addTrack` 选择轨道类型。激活、动画和速度轨道绑定对象 UUID，控制轨道把目标绑定在片段上。需要在命中帧发声时添加音频轨道，编辑片段的 `sound` 和 `start`。需要驱动其他逻辑时用 `addSignal` 添加具名信号，并在项目里接收它。后处理轨道的 `effect` 指向已有后处理资源，分组轨道可作为其他轨道的父级。导出前查询目标输出修订号。独立纹理、材质和子效果随项目提供。在加载 Photon、LDLib2 和最新项目资源的后台测试实例中执行导出结果的播放命令，再读取游戏截图。

先用 `modmind_project_info`、`modmind_project_files` 查看加载器、MC 版本、项目已声明的依赖与现有渲染入口。手持、骨骼或挂点需要编辑时查本轮的 Blockbench 工具；静态网格和动作可在模型工作台中核对。Shadertoy 可用来研究明暗、噪声和时间函数，游戏里的相机、深度和目标遮罩由项目提供。

工作台工具缺失时查 `modmind_feature_catalog`。按实际任务选前置与联动（`relationships`）、模型工作台（`model-studio`）或测试（`testing`），通过 `modmind_recommend_features` 按用户的安装模式准备，可用入口以本轮返回为准。

需要普通 Modrinth 依赖时，用 `modmind_dependency_search` 查兼容项目、`modmind_dependency_install` 安装选定版本；Maven 坐标走 `modmind_maven_dependency_install`。开发针对第三方 Mod 的扩展时，用 `modmind_addon_prepare` 准备匹配的版本和前置，再用 `modmind_addon_relationships` 查回实际结果。实现后用 `modmind_build_project` 构建。需要看实际画面时，先查 `modmind_test_session` 的 capabilities，再用已开放的渲染会话、`modmind_test_action` 和 `modmind_test_capture` 触发并回看。

- **已有原生渲染入口**：优先查项目精确版本与映射。在客户端帧回调插值锚点；连续光束沿起点到终点拉伸网格，给细亮核心加一层较宽、较暗的外缘。世界效果参与深度测试。第一人称刀光另查持物矩阵，避免把第三人称骨骼的变换套到相机上。
- **Photon**。核对 Minecraft、加载器、Photon 与 LDLib 的组合。2.2 系列提供 Trail、Beam、时间轴及后处理。在游戏里的编辑器制作、预览并导出效果，先用播放命令检查朝向和尺度，再按项目事件通过 Java API 管理实例。编辑工程是 `.fxproj`，运行时资源是 `.fx`，效果及引用资源可随 `.fxpack` 分发。[Photon 官方文档](https://low-drag-mc.github.io/LowDragMC-Doc/zh/photon2/) · [官方分发说明](https://low-drag-mc.github.io/LowDragMC-Doc/en/photon2/distribution.html)
- **在 ModMind 里做空间刀轨**。通过功能目录启用 `photon-studio`。用 `modmind_photon_query` 的 `list` 取模板，按触发位置设置相对控制点（格）、起末宽度、颜色、挥动和残留（tick）。用 `modmind_photon_save` 保存，再用 `query` 的 `preview` 核对分段位置与时序。修改已有工程前用 `read` 取修订号。用 `modmind_photon_export` 导出可在 Photon 里继续编辑的 `.fxproj`，或为 NeoForge 1.21.1 导出运行时 `.fx`。这个工具生成预设空间曲线。跟踪角色骨骼、逐帧取样、绑定命中事件和屏幕后处理要接项目的客户端逻辑。游戏内使用 Photon 2.2.11 与 LDLib2，检查材质、遮挡和实际视角。[官方编辑器入口](https://low-drag-mc.github.io/LowDragMC-Doc/en/photon2/getting-started.html)
- **黑白冲击帧**：局部图形可用原创放射纹理或网格。要让整幅场景变黑白、目标仍可辨认，应在该版本支持的客户端后处理阶段读取场景颜色，以亮度阈值分色；若有目标遮罩，单独保留剪影。放射线中心投影到实际接触点。只在本地已启用且接到确认事件时短暂显示，离场恢复原管线。Unity 的 URP shader 可参考轮廓和阈值算法；移植时重新接 MC 的帧缓冲和深度输入。[MIT 参考实现](https://github.com/chakhkievk/Unity-Impact-Frame-System) · [MC 成品的配置设计](https://modrinth.com/project/C9eoybL0)
