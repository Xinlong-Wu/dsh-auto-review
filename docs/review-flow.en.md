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

They contain review/call identity, tool name, target kind, bounded summary, the per-review Trajectory boolean, timing, enum-like statuses, duration, audit status, and one Guardian decision reason capped at 240 characters with common credentials and URL query values redacted. They never contain raw arguments or evidence.

These events power Web replay but do not change JSONL rules: JSONL still receives exactly one `auto-review/final` per Review.

## Chat card

In a normal DSH Web composition, Conversation definitions project one lifecycle as a standard `tool-call` Chat node and register the shared `AutoReviewCard` at `tool.call.toolview / auto_review`. If that Tool View declaration is unavailable, the same component registers at `conversation.chat.node / auto-review`. The card is collapsed by default and shows `Guardian Review`, bounded target summary, and Reviewing / Awaiting approval / Approved / Allowed once / Denied / Cancelled / Unavailable.

Expanding shows tool, target kind, Guardian status, a concise decision reason, risk, authorization, manual approval, audit, and duration; the duplicate Status row is omitted. Inspect appears only when that Review captured `trajectoryEnabled: true` and DSH supplies an inspect callback; it remains hidden while Trajectory is disabled. Full commands, URL arguments, and evidence are deliberately absent.

## Trajectory stage

No `trajectory` contribution is emitted by default. The same lifecycle is projected to Trajectory only when that Review captured `trajectoryEnabled: true` at start:

- before completion it is a synthetic `RunningToolCall` with wire name `auto_review` and display title `Guardian Review`;
- after completion it updates to a synthetic `ToolResultNode`;
- Host timestamps provide real duration to the official Trajectory renderer;
- call args/result contain summary and target kind only.

This does not pretend the review was a real main-agent tool call. Current DSH does not retain Step location for third-party standalone settled Tools, so enabled nodes are laid out as orphan tools and may sit outside the original timeline. Setting changes affect later Reviews only.

## Cancellation and failures

Request cancellation or graceful plugin disposal aborts Guardian and attempts to append a cancelled terminal state. A hard Host crash may leave a start-only record, like any other interrupted tool call. Failure to append the Session end UI event is logged, while authorization safety remains enforced by Guardian policy and JSONL audit-before-allow.
