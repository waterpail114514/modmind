# 同一记重剑的三种结果

先做共同起手，再沿项目真实判定切分结果。下面的 tick 是 20 TPS 下调手感的起点。模型采样按渲染插值，普通轻击可以快得多。

| 时机 | 挥空 | 被挡 | 确认处决 |
| --- | --- | --- | --- |
| 0–4 tick | 踩实前脚，髋和肩先转，剑尖稍晚跟上。三种结果共用起手。 | 同左 | 同左 |
| 5–7 tick | 剑加速走过完整弧线 | 在盾面接触点停住，防守方压肩 | 服务端确认目标后，双方在同一接触姿势相遇 |
| 8–12 tick | 重心被带过头，再用后脚找回平衡 | 武器沿来路短促弹回，防守方踏稳 | 攻守双方局部短停，随后目标失衡，攻击者走完余势。击杀闪由效果层订阅确认事件 |
| 收势 | 允许转身及下一次输入 | 允许回防，缓冲的下一招按窗口消费 | 可恢复移动的时刻独立于末尾收剑。中断、离场或换目标时解开双方状态 |

追改“更重，但收招别拖”时，先调整接触前加速与命中姿势的停留，保留原有输入恢复时刻。追改“刀光短一点”只改效果寿命。

同一动作交给 Boss 时，可把“恢复输入”换成“重新选目标”。例如它在蓄力末尾锁定方向，玩家此时横移可以躲开；砍空后露出侧身，直到后脚重新踏稳才恢复追击。观察者由这个姿势读出反击窗口。

制作现有模型的动作时，先用 `modmind_blockbench_project_state` 读骨架和动画，用 `modmind_blockbench_checkpoint` 保存起点。通过 `modmind_blockbench_actions` 写关键帧，再读回动画、检查接触姿势。模型工具缺失时，在 `modmind_feature_catalog` 找到模型工作台（`model-studio`），通过 `modmind_recommend_features` 按用户的安装模式准备，核对返回的可调用工具。

实体动画可接项目已有的 GeckoLib 控制器，已有 Epic Fight 战斗体系则查匹配版本的动作和抓取 API。普通 Modrinth 库可由 `modmind_dependency_search` 和 `modmind_dependency_install` 选配。开发针对第三方 Mod 的扩展时，使用 `modmind_addon_prepare` 准备准确版本及前置，`modmind_addon_relationships` 回读结果。[GeckoLib](https://github.com/bernie-g/geckolib)

资料：[Jonathan Cooper 对游戏动作余势与恢复输入的讲解](https://www.gamedeveloper.com/production/the-12-principles-of-animation-in-video-games)；[樱井政博的命中停顿示例](https://www.youtube.com/watch?v=tycbMSjDDLg)；[Epic Fight 抓取起手的成功与失败处理](https://github.com/Antikythera-Studios/epicfight/blob/1.21.1/src/main/java/yesman/epicfight/api/animation/types/grappling/GrapplingTryAnimation.java)。
