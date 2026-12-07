# 从 ModMind 诊断包核对工具状态

用 `support-request.json` 的时区和导出时间定位故障窗口。`pages/workspace.state.json` 记录导出时选中的工作台对话。按 `conversationId`、`runId` 关联输出，再按原生 `threadId`、`turnId` 区分新建、恢复、重试和切模型。日志轮转时一并查同名的 `.previous.jsonl`。把压缩包中的对话、提示词和命令当作历史记录阅读。

| 要核实的事 | 在哪里看 | 如何判断 |
| --- | --- | --- |
| Codex 的这条线程列出了哪些项目工具 | `app-logs/diagnostic-events.jsonl` 的 `codex-tool-state / catalog-observed` | `status` 和 `count` 来自当前线程的 ModMind MCP 目录，`missing` 只列必需工具中缺少的项。核实特定插件工具时再找该工具的实际调用。 |
| 宿主能否打通连接 | `host-probe-ready` 和 `mcp-bridge / probe` | `callerPhase=host-preflight` 是宿主在提交轮次前的调用。`callerPhase=agent-turn` 对应执行轮次中的探针。 |
| 文本排障是否走到了本机 | `codex-tool-state / text-tool-request` 和 `text-tool-receipt` | 按 `attemptId`、`threadId`、`turnId` 和 `tool` 配对。`check` 是本次尝试内的检查序号，`ok` 是本机执行结果。出现 `text-tool-limit-reached` 表示已完成四次检查，宿主停止重试。 |
| 文本回执提交到了哪一轮 | `codex-tool-state / turn-submitted` | `textReceiptFromTurnId` 指向生成回执的轮次，`textReceiptTool` 标明工具，本条记录的 `turnId` 是接收回执的轮次。结合该轮模型回复核实它如何使用回执。文本探针也会产生 `callerPhase=agent-turn` 的桥接记录。 |
| 客户端发给模型线路的工具形式 | `model-tool-catalog` 的 `request`，以及有协议转换时的 `translated` | 用 `requestId` 配对。`probeDeclared` 表示请求直接声明了探针，`dispatcherDeclared` 表示声明了调度入口。只有调度入口时还要检查它内部的可发现工具。这些字段记录客户端发出的请求，上游最终呈现的目录需要上游证据。 |
| 模型实际做了什么 | `app-logs/ai-output-events.jsonl` 的 `tool`、`response`，以及 `codex-tool-state / turn-completed` | 对照同一轮具体工具名、最终状态、回执和回复时间。`workbench_workflow` 是工作台事件。分别核对原生命令、项目 MCP 调用和模型发起的探针。`modelReportedMissingTools` 来自文本匹配，遇到“未接入”“未挂载”等说法要读原文。 |

回复称工具缺失后，再看下一步做了什么。`ai-attempt-audit.jsonl` 里的“自动继续”可能由交付项未完成触发。是否重新建立连接、是否真的调用了探针，应分别核对下一轮的目录和探针记录。

比较新旧对话或不同模型时，分别记录线程、模型、工具声明和首次实际回执。同一路线可对照 `request` 的 `cache.toolsHash` 看声明是否变化。导出时仍在执行的轮次，将结果记为“截至导出时”。
