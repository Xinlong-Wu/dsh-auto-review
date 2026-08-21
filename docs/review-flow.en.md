# Review flow and Web UI

[中文](review-flow.md) · [Back to README](../README.en.md)

## Flow

1. The plugin claims approvals only while the current preset is `auto-review`.
2. `tools/pre-execute` waits for downstream policies first. A downstream `deny` is preserved; a downstream `ask` remains an approval boundary.
3. Conservatively proven workspace-local Shell reads may be exempt. Other Shell, known network tools, and `mcp__*` are proactively reviewed by default.
4. A proactive request stores one exact target by `session + callId + live signal identity` and gives the standard approval chain a bounded human-readable reason. Copying the reason, presenting a mismatched signal, or replaying a consumed marker returns `unavailable`.
5. Guardian runs in a separate no-tools, temperature-0 stream with timeout and output limits.
6. If Guardian does not approve and `manualOverride` permits, the plugin calls the current approval listener's `next()`. This reuses DSH's native Reject / Allow once panel without cloning the request or recursively re-entering Auto Review.
7. `allowed-once` is possible only after the final JSONL audit gate succeeds.

## Durable Session lifecycle

The plugin appends minimal log-only Session events:

- `auto-review/start`
- `auto-review/status`, currently `awaiting-manual-approval`
- `auto-review/end`

They contain review/call identity, tool name, target kind, bounded summary, timing, enum-like statuses, duration, and audit status. They never contain raw arguments, evidence, credentials, query values, or Guardian rationale.

These events power Web replay but do not change JSONL rules: JSONL still receives exactly one `auto-review/final` per Review.

## Chat card

Conversation definitions aggregate one lifecycle into one `auto-review` Chat node. Its card is collapsed by default. The header shows `Guardian Review`, bounded target summary, and Reviewing / Awaiting approval / Approved / Allowed once / Denied / Cancelled / Unavailable.

Expanding shows tool, target kind, Guardian status, risk, authorization, manual approval, audit, and duration. Full commands, URL arguments, evidence, and free-form rationale are deliberately absent.

## Trajectory stage

The same lifecycle is projected to the `trajectory` target:

- before completion it is a synthetic `RunningToolCall` named `Guardian Review`;
- after completion it updates to a synthetic `ToolResultNode`;
- Host timestamps provide real duration to the official Trajectory renderer;
- call args/result contain summary and target kind only.

This creates a distinct review stage without pretending it was a real main-agent tool call.

## Cancellation and failures

Request cancellation or graceful plugin disposal aborts Guardian and attempts to append a cancelled terminal state. A hard Host crash may leave a start-only record, like any other interrupted tool call. Failure to append the Session end UI event is logged, while authorization safety remains enforced by Guardian policy and JSONL audit-before-allow.
