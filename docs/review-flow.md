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

## 临时实时生命周期

Host 只在内存中发布 `start → status → end` 更新。Web 通过 Typert Remote 打开一个当前 Session 的 watcher，并约每 250 ms 轮询；卡片因此可完整显示 Reviewing、Awaiting approval 和最终状态。

watcher 在打开前不接收历史更新，也不回放旧状态。刷新页面、切换 Session、插件重载或 Host 重启都会清除卡片；同一 Session 的新 `start` 替换旧卡片，只有匹配当前 `reviewId` 的 `status/end` 才会生效。队列、watcher 数量和闲置时间均有上限。

插件当前不会向 Session 追加 `auto-review/start`、`auto-review/status` 或 `auto-review/end`。旧的 durable Session 写入以及 Chat/Tool View/Trajectory 投影代码仍保留并标注 `TODO(dsh-session-events)`，但生产入口已禁用。只有 DSH 正式支持第三方 log-only 事件，并能在 JSONL/SQLite、cold load 与 Client replay 中端到端持久化 `ignorable: true` 后，才应恢复该路径。

## 实时卡片

`conversation.input.dock` 在输入框上方显示一个默认折叠的 **Guardian Review** 卡片。header 显示受限 target summary，以及 Reviewing / Awaiting approval / Approved / Allowed once / Denied / Cancelled / Unavailable。

展开后显示工具、target kind、Guardian status、简短判断原因、risk、authorization、manual approval、audit 和 duration；不重复显示 Status 行。不会显示完整命令、URL 参数或证据。Guardian 判断原因最多 240 字符，并遮盖常见凭据和 URL query values。

## Trajectory 兼容路径

`trajectoryEnabled` 仍由 Host schema、环境变量和旧配置接受，以避免破坏已有组合；当前 Web Settings 隐藏该字段，生产 Client 也不会注册 Trajectory 投影，所以它现在不产生 UI 效果。旧实现及测试保留，待 DSH 支持可安全回放的第三方 Session 事件后恢复。

## 取消和故障

请求取消或插件 graceful disposal 会终止 Reviewer，并发布尽力而为的临时取消终态。传输、卡片或 watcher 故障不会改变授权结果；Guardian 策略与 JSONL audit-before-allow 仍是安全边界。Host 硬崩溃不会留下新的自定义 Session 事件，但实时卡片会随内存状态一起消失。
