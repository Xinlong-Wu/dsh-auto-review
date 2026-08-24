# 审查流程与 Web UI

[English](review-flow.en.md) · [返回 README](../README.md)

## 流程

1. 插件只在当前 preset 为 `auto-review` 时认领审批。
2. `tools/pre-execute` 先等待其他策略。下游 `deny` 原样保留；下游 `ask` 仍保持审批边界。
3. 可证明位于 workspace 内的保守只读 Shell 可豁免。其他 Shell、已知网络工具和 `mcp__*` 默认主动审查。
4. 主动请求用 `session + callId + live signal identity` 保存一次性精确 target，并向标准审批链提供受限的可读 reason。复制 reason、signal 不匹配或已消费 marker 的重放请求返回 `unavailable`。
5. Guardian 在无工具、温度 `0`、有超时和输出上限的独立流中判断。
6. Guardian 未批准且 `manualOverride` 允许时，插件调用当前 `approval/request` listener 的 `next()`，复用 DSH 原生 Reject / Allow once 面板；不会克隆请求，也不会递归进入 Auto Review。
7. 最终 JSONL 审计完成后才可能返回 `allowed-once`。

## Durable Session 生命周期

插件写入最小的 log-only Session 事件：

- `auto-review/start`
- `auto-review/status`，当前用于 `awaiting-manual-approval`
- `auto-review/end`

它们仅包含 review/call 身份、工具名、target kind、受限 summary、本轮 Trajectory 展示布尔值、时间、枚举状态、耗时、审计状态，以及最多 240 字符且经过常见凭据和 URL query 脱敏的 Guardian 判断原因。它们不包含 raw arguments 或证据。

这组 Session 事件用于 Web 回放，不改变 JSONL 规则：JSONL 仍然每次 Review 只有一条 `auto-review/final`。

## Chat 卡片

正常 DSH Web 中，Conversation registry 将同一个 `reviewId` 的 lifecycle 投影为标准 `tool-call` Chat node，并把统一的 `AutoReviewCard` 注册到 `tool.call.toolview / auto_review`；Tool View declaration 不可用时，同一个组件改为注册到 `conversation.chat.node / auto-review`。卡片默认折叠，header 显示：

- `Guardian Review`
- 受限 target summary
- Reviewing / Awaiting approval / Approved / Allowed once / Denied / Cancelled / Unavailable

展开后显示工具、target kind、Guardian status、简短判断原因、risk、authorization、manual approval、audit 和 duration；不再重复显示 Status 行。只有本轮 `trajectoryEnabled` 为 `true` 且 DSH 提供 inspect callback 时才显示 Inspect 按钮；Trajectory 关闭时不会显示。不会显示完整命令、URL 参数或证据。

## Trajectory 阶段

默认不向 `trajectory` target 投影。只有本轮启动时捕获的 `trajectoryEnabled` 为 `true`，相同 lifecycle 才投影到 Trajectory：

- 完成前是 wire name 为 `auto_review`、显示名为 `Guardian Review` 的合成 `RunningToolCall`；
- 完成后更新为合成 `ToolResultNode`；
- `callTime` 与完成时间来自 Host 事件，因此官方 Trajectory 可显示真实耗时；
- args/result 只携带 summary 和 target kind。

它不会伪造主 Agent 的真实工具历史。由于当前 DSH 不为第三方 standalone settled Tool 保留 Step location，开启后该节点会按 orphan tool 布局，可能游离在原始时间线之外。设置变化只影响之后启动的 Review。

## 取消和故障

请求取消或插件 graceful disposal 会终止 Reviewer，并尽力写入取消终态。Host 硬崩溃可能留下 start-only 记录，与其他未完成工具调用一样显示为 in-flight。Session end UI 事件写入失败会记录 Host 警告，但授权安全仍由 Guardian 策略与 JSONL audit-before-allow 保证。
