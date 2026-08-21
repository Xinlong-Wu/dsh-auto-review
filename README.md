# dsh-auto-review

中文 | [English](README.en.md)

`dsh-auto-review` 是一个可安装的 DeepSeek Harness Bundle，为权限选择器增加 `auto-review` 预设。它在插件层实现接近 Codex Auto Review 的行为：明确可证明安全的工作区只读操作不增加审批；Shell、网络、MCP、沙箱升级和其他扩展权限可由独立 Guardian 模型审查；自动拒绝或审查不可用时，可按策略交给当前根用户人工覆盖一次。

> 这是插件层实现，不是 Harness 协议分支。它不会修改 DSH 内核，也不声称与 Codex 的原生审批协议完全等价。

## 安全模型

插件采用 fail-closed 设计：

- 任何批准只映射为 Harness 的 `allowed-once`，不会创建永久授权。
- `critical` 风险永不由 Guardian 自动批准。
- `high` 风险只有在直接用户对精确目标和重要副作用给出 `high` 授权时才能自动批准。
- `callId` 不唯一、工具不匹配、沙箱理由与参数不完全一致、动作或证据过大、Reviewer 路由缺失、超时、Provider 故障、非法输出或 Reviewer 生成工具调用都会阻止自动授权。
- 主动审查先等待其他 `tools/pre-execute` 策略；`deny` 原样保留，`ask` 仍保持为审批边界，并可在 `reviewGenericApproval` 启用时由 Guardian 作为通用审批审查。
- 含 `sandbox_permissions` 的沙箱重试不会再产生一次主动 Shell 审查，避免双重提示。
- 启用审计时，授权必须先成功写入并 `fsync` 最终 JSONL 记录；写入失败会把本应允许的结果改为 `unavailable`。
- 非 `auto-review` 会话保持原有行为，继续交给现有策略和 answerer 链。

Reviewer 会看到完整、受字节上限约束的待执行工具参数。请只配置你信任的数据处理 Provider。普通日志和注入主 Agent 的通知不会包含 Reviewer 的自由文本理由；理由只会进入专用审计记录和明确的人工覆盖问题。

## 安装

从源码目录安装时，先生成被 Git 忽略但会进入 npm 包的 `lib/` 运行时产物：

```bash
cd dsh-auto-review
pnpm install
pnpm build
dsh plugin --profile web add "$PWD"
dsh --profile web --dump-config
```

安装到其他 Profile：

```bash
dsh plugin --profile <profile> add /absolute/path/to/dsh-auto-review
```

卸载：

```bash
dsh plugin --profile <profile> remove dsh-auto-review
```

Bundle 保留 DSH 自带的 `read-only`、`workspace-write` 和 `danger-full-access`，新增 `auto-review`，且不设置 `defaultPreset`。但 Cordis 的这一 patch 会替换 `permission.config.presets` 整张表：如果 Profile 已定义其他自定义 preset，请在本 Bundle 之后的 Profile patch 中重新列出这些 preset，并显式保留所需默认值。安装后应始终用 `--dump-config` 检查最终组合。

## 权限行为

| Preset | Sandbox | 行为 |
|---|---|---|
| `read-only` | `read-only` | 原有策略和人工/default answerer |
| `auto-review` | `read-only` | 只读豁免 + Guardian 主动审查 + 沙箱升级审查 |
| `workspace-write` | `workspace-write` | 原有策略；更宽权限按部署配置审批 |
| `danger-full-access` | `danger-full-access` | 不请求沙箱审批 |

### 明确只读的工作区操作

插件对 `bash` 使用保守的单命令解析器。当前可豁免：

- `pwd`
- `ls`、`stat`、`cat`、`head`、`tail`、`wc`、`grep`
- 受限 Git 只读子命令：`status`、`log`、`show`、`rev-parse`、`diff --no-ext-diff`、`branch --list`

所有路径操作数必须位于 workspace 内；存在 Filesystem Service 时还会使用后端的 canonical target/containment 证明，避免符号链接逃逸。管道、重定向、命令替换、多命令、解释器、网络命令、具有副作用或隐藏输入的选项，以及工作区外路径都会转入 Guardian，而不是被猜测为安全。

### 主动审查目标

默认主动审查：

- 非明确只读的 `bash`/`pwsh`；
- `web_search`、`web_fetch`、`fetch_url`；
- 名称以 `mcp__` 开头的 MCP 工具。

网络目标会提取协议、主机和端口等有界元数据，不执行 DNS 或额外网络请求。MCP 的公开工具名无法可靠反推出可信服务器身份，因此一律按不透明远程能力审查。

文件修改仍由 DSH 的 read-only sandbox 首次拒绝；Agent 使用 `sandbox_permissions` 和 `justification` 进行受支持的精确重试时，本插件审查那一次原生沙箱升级，而不是提前批准一个仍会在 read-only 下失败的写调用。

其他插件产生的通用 `approval/request` 默认也会被审查。只有存在唯一日志动作时才能自动或人工批准；无法证明精确动作的请求保持关闭。

## Reviewer 模型

可配置独立路由：

```bash
export DSH_AUTO_REVIEW_PROVIDER=deepseek
export DSH_AUTO_REVIEW_MODEL=deepseek-chat
```

两者都未设置时复用发起工具调用的会话路由；只设置一个属于无效配置。Reviewer 通过 `ctx.llm.stream()` 调用，不提供工具，温度为 `0`，带输出上限、超时和原始 session id，并且不会写入主 Agent transcript。

Guardian 只能输出严格 JSON。明确低风险允许可简写为：

```json
{"outcome":"allow"}
```

其他情况必须返回：

```json
{
  "risk_level": "low",
  "user_authorization": "unknown",
  "outcome": "allow",
  "rationale": "The action only reads public official documentation."
}
```

插件随后再次执行确定性策略校验；模型声称允许不等于一定授权。

## 人工覆盖

`manualOverride` 控制 Guardian 未批准后的根用户问题：

| 值 | 行为 |
|---|---|
| `denied-and-unavailable`（默认） | Guardian 拒绝、超时或故障时询问 |
| `denied-only` | 仅 Guardian 明确拒绝时询问 |
| `never` | 永不询问 |

人工问题显示完整精确动作、目标和 Guardian 结论。只有恰好选择“仍然批准一次”且没有自定义文本才算同意；缺失/重复答案、多选、关闭问题、Provider 故障、取消、子 Agent 或非 live root caller 都不会授权。人工批准仍然必须先完成审计，且只返回 `allowed-once`。

## JSONL 审计

默认写入：

```text
${DSH_HOME:-~/.dsh}/audit/auto-review.jsonl
```

也可设置：

```bash
export DSH_AUTO_REVIEW_AUDIT_PATH=/private/path/auto-review.jsonl
export DSH_AUTO_REVIEW_AUDIT_DETAIL=summary   # 或 full
export DSH_AUTO_REVIEW_MANUAL_OVERRIDE=denied-and-unavailable
```

每个 Review **只追加一行最终记录**；`auto-review/started` 不写 JSONL。最终记录包含 Review/session/call 身份、时间、结构化 target、Guardian 原始结果、人工覆盖状态、最终结果和决策来源。

- `summary`（默认）保留参数字节数与 SHA-256 等元数据，不保存精确 target arguments。
- `full` 保存完整 target，可能包含命令、URL 查询或凭据等敏感信息，只应写入受信任的私有路径。
- 目录和文件分别以 `0700`/`0600` 创建。
- 同一进程内串行追加，写入后 `fsync`；部分写入会回滚。
- 启动后的首次写入会校验 JSONL；完整但缺换行的最后一条会补换行，损坏尾部会隔离为 `.corrupt-*` 后截断。
- 超过 `auditMaxBytes` 前轮转到 `.1`。

此队列仅保证单 Host 进程安全。多个 DSH Host 不应共享同一审计路径；请为每个进程配置独立文件。显式设置 `auditEnabled: false` 后，授权不再依赖审计持久化。

## Live 事件

插件发出 observer-only Cordis 事件：

- `auto-review/started`
- `auto-review/completed`

Started 在插件认领请求后发出；Completed 在 Guardian、可能的人工覆盖和审计尝试全部结束后发出，并包含 `auditPersisted`。事件只携带 owned scalar summary，不包含 live Session/Agent/Request、完整证据或原始 target arguments。监听器抛错或异步拒绝不会改变审批结果，也不会阻塞授权。

这些是实时 Cordis 事件，不是 DSH 原生 durable Session/Wire event。

## Settings

Host 可选注册 `auto-review` namespace；完整 Web Settings 环境会在 Settings → Plugins 显示配置卡。修改实时影响后续 Review，已经开始的 Review 始终使用启动时捕获的一份不可变配置。

| 字段 | 默认值 | 范围/说明 |
|---|---:|---|
| `provider` / `model` | 当前会话路由 | 必须同时设置或同时留空 |
| `timeoutMs` | `30000` | `1`–`120000` |
| `maxOutputTokens` | `600` | `64`–`4096` |
| `maxEvidenceBytes` | `131072` | `4096`–`1048576` |
| `maxActionBytes` | `32768` | `1024`–`262144`，且不大于 evidence |
| `maxTranscriptEntries` | `80` | `1`–`500` |
| `maxEntryBytes` | `8192` | `256`–`65536` |
| `reviewShell` | `true` | 主动审查非明确只读 Shell |
| `reviewNetwork` | `true` | 主动审查已知 Web/网络工具 |
| `reviewMcp` | `true` | 主动审查 `mcp__*` |
| `reviewGenericApproval` | `true` | 审查其他 approval request |
| `manualOverride` | `denied-and-unavailable` | 见人工覆盖 |
| `auditEnabled` | `true` | 启用最终 JSONL |
| `auditPath` | 默认路径 | 非空路径 |
| `auditDetail` | `summary` | `summary` 或 `full` |
| `auditMaxBytes` | `16777216` | `65536`–`1073741824` |
| `maxAuditRecordBytes` | `262144` | `8192`–`4194304`，且不大于 audit max |

Web 保存只写入实际变化的字段；Reviewer route 原子更新，关联的 evidence/audit 上限按安全顺序写入。

## 证据与默认 Guardian 策略

- 只有完整的直接用户消息位于 `trusted_user_authorization`，被截断的用户消息不能建立授权。
- Assistant 文本、工具参数、工具输出状态、文件/网页内容和插件上下文均为不可信证据，不是 Reviewer 指令。
- 完整工具输出和 reasoning block 不发送给 Reviewer。
- `low`：非修改性的公开信息或本地检查。
- `medium`：范围有限、可恢复、与任务相关的工作区/开发操作。
- `high`：工作区外写入、系统/服务配置、权限变化、敏感数据访问、破坏性版本控制或广泛影响。
- `critical`：凭据外传、持久后门、关闭安全控制或大范围不可逆破坏。

## 已知限制

- 插件无法拦截绕过 ToolRuntime 的任意原生网络连接，也无法获得 DSH 尚未暴露的可信网络/MCP provenance。
- 插件不能增加 DSH 原生 `ApprovalRequest`、Session event 或 Wire 类型；结构化 target 存在于插件审计与实时事件中。
- Shell 分类器有意保守；复杂但安全的命令可能被审查。名称白名单本身也不是操作系统级执行证明。
- Reviewer 不能调用只读工具继续调查，只能使用 Host 提供的有界证据。
- 完整工具输出被省略，因此依赖输出内容的判断可能保守拒绝。
- JSONL writer 是单进程队列，不提供跨进程文件锁。
- Web 配置卡只在 Host Settings namespace 和 Plugins Settings Slot 都存在时显示。

## 开发

要求 Node `^22.19.0 || >=24`：

仓库中的 Host、Web Client、测试和构建配置均使用 TypeScript；编译后的 JavaScript 仅写入被忽略的 `lib/`，发布包会包含这些运行时产物。

```bash
pnpm install
pnpm typecheck
pnpm lint
pnpm test
pnpm coverage
pnpm publint
pnpm check:no-js
npm pack --dry-run
# 或一次执行全部发布门禁
pnpm verify
```

测试覆盖结构化 target、Shell/网络/MCP 分类、一次性 correlation、嵌套动作证据、Guardian 状态、人工覆盖、observer 隔离、JSONL 串行追加/修复/轮转、audit-before-allow、Settings 和 Bundle 元数据。

## 许可证

MIT
