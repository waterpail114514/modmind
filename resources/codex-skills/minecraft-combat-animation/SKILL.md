---
name: minecraft-combat-animation
description: Design, explain, implement, or refine Java Minecraft combat animation for players, mobs, bosses, and summons. Use for attacks, blocks, hit reactions, paired finishers, readable timing, and recovery.
---

# Minecraft 战斗动作

先从请求里找出谁在动、对谁或什么位置出招、观察者需要看懂哪一拍。主体可以是玩家、Boss、普通生物或召唤物。用户只问思路、手感或合理性时，直接用一个符合其场景的例子讲清动作和理由。需要落地时再检查项目的 AI 或输入入口、命中判定、客户端控制器和骨架。

**设计一招。** 先定接触姿势，再向前找蓄力，向后找余势。写清哪个部位先动、哪里承重、目标何时反应，以及双方何时可以做下一件事。用时序区分挥空、被挡与命中。例如石像抡锤，起手都先沉肩转髋。砸空时锤头带着身体多走半步，被盾挡住时手肘折回，命中时目标先顺着锤的方向失衡。重剑与双人处决可参考[同一招的三种结果](references/heavy-sword.md)。

**决定何时交回控制。** 玩家招式注明何时允许转向、移动、取消或接下一招。Boss 招式注明何时锁定攻击方向、玩家从哪一拍起能躲、AI 何时恢复追击。双人处决先检查距离、朝向和空间；预备、落空、目标消失和中断都应能回到有效状态。伤害、格挡与击杀沿用服务端判定。需要命中停顿时，短停对应角色的表现时钟。

**选能读清动作的视角。** 玩家持械时，第一人称看握点、剑锋和目标能否同时读清，第三人称看全身重心与双方距离。大型生物从对手实战时的高度和距离看预备动作。适用的视角共用动作进度与结算结果。

实现时复用项目已有的控制器和匹配版本的 Epic Fight、GeckoLib 等依赖。要编辑骨架或片段时，读本轮可用的 `modmind-blockbench-modeling`；动作要配刀光或冲击帧时，读 `minecraft-combat-vfx`。验证时优先走该主体的真实触发入口，先关掉附加光效看动作，再检查结果分支、中断和下一次操作。
