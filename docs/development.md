# 开发、验证和限制

[English](development.en.md) · [返回 README](../README.md)

## 架构

- Host：`src/index.ts` 连接 `tools/pre-execute` 和 `approval/request`；`orchestrator.ts` 管理 Guardian、原生人工审批、审计和生命周期；`targets.ts`/`evidence.ts` 构造有界证据；`audit.ts` 写最终 JSONL。
- Client：设置卡注册到 `settings.plugin.item`；`src/client/review.ts` 注册 Chat 与 Trajectory Conversation definitions；正常使用标准 `tool-call` 与 `tool.call.toolview / auto_review`，并保留默认折叠的专用 fallback 卡。
- Host/Client 通过 durable Session events 共享最小 JSON 数据，不跨边界传递 live object。

## TypeScript-only 工作流

要求 Node `^22.19.0 || >=24`：

```bash
pnpm install
pnpm typecheck
pnpm lint
pnpm test
pnpm coverage
pnpm publint
pnpm check:no-js
npm pack --dry-run
```

`pnpm verify` 执行发布门禁。Git 不跟踪 `.js/.mjs/.cjs`；运行时产物仅生成到被忽略但会发布的 `lib/`。

Client bundle 使用 DSH ModuleLoader，React 和 UI primitives 为 external；官方 rc.7 类型来自 runtime、settings、slots、conversation、tool 和 trajectory peer dependencies。

## CI 与 npm 发布

- `.github/workflows/ci.yml` 在目标为 `main`/`master` 的 Pull Request，以及这两个分支的新 push 上执行 `pnpm verify` 和 coverage。
- `.github/workflows/publish.yml` 响应严格稳定语义版本 tag `vX.Y.Z`。tag 必须与 `package.json` 版本一致，验证通过后使用仓库 Secret `TOKEN` 发布 `dsh-auto-review-plugin`，npm dist-tag 固定为 `latest`。

## 测试重点

- Shell/network/MCP/extension target 分类和一次性 `session + callId + live signal` correlation；
- Guardian 输出、风险策略、取消和 disposal；
- 原生 approval waterfall 的 allow/reject/cancel/unavailable；
- audit-before-allow、JSONL 修复/轮转/并发序列；
- Session lifecycle 字段白名单；
- 设置卡默认折叠、保存/重置/回滚；
- Chat node 合并、折叠卡和 Trajectory RunningToolCall → ToolResultNode。

## 本地安装验证

```bash
pnpm build
dsh plugin --profile <isolated-profile> add "$PWD"
dsh --profile <isolated-profile> --dump-config
```

Web 变更需要重建实际 GUI 使用的 Client artifact，并刷新现有 DSH Web 页面。不要启动一个独立 Vite 页面替代 `dsh web`，因为 Web shell 依赖 `window.__DSH_BOOT__`。

## 已知限制

- 插件不能拦截绕过 ToolRuntime 的原生网络连接，也不能制造 DSH 未提供的可信网络/MCP provenance。
- Shell 分类有意保守；复杂但安全的命令仍可能被审查。
- Guardian 无法调用只读工具继续调查，只能使用 Host 给出的有界证据。
- JSONL writer 没有跨进程文件锁。
- Host 硬崩溃可能留下 start-only UI lifecycle，与其他中断工具调用相同。
- Settings card 需要 Host Settings namespace 与 Plugins Settings Slot。
- 当前 DSH 将内置 permission preset SVG 按名称硬编码，`PresetSpec` 没有 icon 字段。plugin-only 版本无法为 `auto-review` 注册一致图标；需要上游图标扩展点后再实现。
