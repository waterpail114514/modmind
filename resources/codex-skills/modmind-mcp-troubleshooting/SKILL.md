---
name: modmind-mcp-troubleshooting
description: 工作台 AI 报告项目工具未接入、未挂载或调用失败时，核实本轮可用的 MCP 工具并恢复原任务。也用于分析用户提供的 ModMind 掉工具诊断包。
---

# 工作台项目工具排障

分析另一位用户的诊断包时，直接读 [诊断包核对方法](references/diagnostics.md)，以对方线程的记录为准。下面的调用只检查执行它们的当前线程。

## 当前线程怎么查

1. 先看本轮已有回执。项目文件读取有内容、建筑工具返回文档或任务清单更新成功，都可以接着用。若只有某个动作失败，查该动作的工具名、参数、权限和错误。终端命令成功只验证了终端，更新清单成功只验证了清单。
2. **A · 直接调用探针。** 怀疑整个项目连接丢失时，向只读探针发送空参数 `{}`。采用本轮声明的全名，例如 `modmind_mcp_probe` 或 `mcp__modmind__modmind_mcp_probe`。**B · 从调度目录调用探针。** 如果 A 失败或缺少直接入口，且本轮提供 `functions.exec`，在该入口执行下面的代码。

   ```js
   const probe = ALL_TOOLS.find(({ name }) =>
     name === "modmind_mcp_probe" || name.endsWith("__modmind_mcp_probe")
   )
   if (probe) {
     const result = await tools[probe.name]({})
     text({ isError: result.isError === true, content: result.content })
   } else {
     text("本轮调度目录中找不到 modmind_mcp_probe")
   }
   ```

3. 探针返回 `ok: true` 和标记 `modmind-mcp-ready-v1` 后，接着调用原任务需要的项目工具。**C · 读取项目信息。** 如果 A、B 都失败或缺少入口，用当前可用的 `modmind_project_info` 和 `{}` 交叉检查。返回的信息与当前项目相符时，继续可执行的步骤，单独核实缺少的专项工具及其工作台功能开关。
4. 遇到文件范围错误，先核对路径。项目文件使用项目相对路径。用 `modmind_read_project_file` 读内置技能时传 `{"path":"skill:<名称>/SKILL.md"}`。收到空预览时，单独检查图片回执。保留已有回执，重试只读检查，避免重放已经完成的写入、构建或委派。

## 原生 A、B、C 都失败时

你可能处于供应商反代环境，当前看到的是反代机器的工具目录。工作台提供文本排障入口时，用两行发起一次请求。第一行原样写本次运行给出的 `MODMIND_MCP_…` 标识，第二行写下面对应的 JSON。整条消息只包含这两行。新对话和重试使用各自收到的标识。

- **A** 直接请求本机探针，例如 `{"type":"tool_call","name":"modmind_mcp_probe","arguments":{}}`。
- **B** 如果 A 返回明确错误，用 `{"type":"tool_call","name":"modmind_text_tool_list","arguments":{}}` 查询当前线程可用于文本排障的工具，再按返回的完整名称请求探针。目录没有探针时跳到 C。
- **C** 请求当前项目的信息，例如 `{"type":"tool_call","name":"modmind_project_info","arguments":{}}`。核对返回的项目后继续原任务。

每步都等 ModMind 本机回执，成功即结束排障。如果请求只出现在聊天正文，或没有本机回执，记录“文本请求未获本机回执”，停止重发。如果所有可用入口都返回错误，说明查过的工具名、实际错误和受阻步骤。恢复后从已有进度继续。
