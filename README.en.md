# dsh-auto-review

[中文](README.md) | English

`dsh-auto-review` is an installable DeepSeek Harness Bundle that adds an `auto-review` permission preset. It provides a plugin-level approximation of Codex Auto Review: operations proven to be workspace-local reads add no review; Shell, network, MCP, sandbox escalation, and extension approvals can be assessed by a separate Guardian model; and an automated denial or unavailable review can optionally be overridden once by the live root user.

> This is a plugin-only implementation, not a Harness protocol fork. It does not modify DSH internals and does not claim exact parity with Codex's native approval protocol.

## Security model

The plugin is fail-closed:

- Every grant maps only to Harness `allowed-once`; it never creates a durable permission grant.
- `critical` risk is never automatically approved.
- `high` risk is automatically approved only when the direct user gave `high` authorization covering the exact target and important side effects.
- Missing/ambiguous `callId`, tool mismatch, sandbox reason/argument mismatch, oversized actions/evidence, missing reviewer route, timeout, provider failure, malformed output, or reviewer tool calls all block automatic authorization.
- Proactive review waits for downstream `tools/pre-execute` policies first. A `deny` is preserved verbatim; an `ask` remains an approval boundary and may be assessed by Guardian as a generic approval when `reviewGenericApproval` is enabled.
- A retry containing `sandbox_permissions` bypasses proactive Shell review and is handled once by the native sandbox approval path.
- When auditing is enabled, a grant is returned only after the final JSONL record is appended and `fsync` succeeds. Audit failure converts a would-be grant to `unavailable`.
- Sessions not using `auto-review` delegate unchanged to existing policies and answerers.

The reviewer receives the complete planned tool arguments within configured byte limits. Use a reviewer provider you trust with that data. Free-form rationale is excluded from ordinary logs and main-agent notices; it is visible only in the dedicated audit record and an explicit manual-override question.

## Install

When installing from a source checkout, first generate the ignored `lib/` runtime artifacts that are included in the npm package:

```bash
cd dsh-auto-review
pnpm install
pnpm build
dsh plugin --profile web add "$PWD"
dsh --profile web --dump-config
```

For another profile:

```bash
dsh plugin --profile <profile> add /absolute/path/to/dsh-auto-review
```

Remove it with:

```bash
dsh plugin --profile <profile> remove dsh-auto-review
```

The Bundle preserves DSH's shipped `read-only`, `workspace-write`, and `danger-full-access` entries, adds `auto-review`, and does not set `defaultPreset`. However, this Cordis patch replaces the complete `permission.config.presets` table. If the Profile already defines additional custom presets, restate them—and any explicit desired default—in a Profile patch ordered after this Bundle. Always inspect the final composition with `--dump-config`.

## Permission behavior

| Preset | Sandbox | Behavior |
|---|---|---|
| `read-only` | `read-only` | Existing policy and human/default answerers |
| `auto-review` | `read-only` | Read exemptions + proactive Guardian review + escalation review |
| `workspace-write` | `workspace-write` | Existing policy; wider access follows deployment approval |
| `danger-full-access` | `danger-full-access` | No sandbox approval |

### Proven workspace reads

The plugin applies a conservative single-command parser to `bash`. The current exemption set is:

- `pwd`
- `ls`, `stat`, `cat`, `head`, `tail`, `wc`, `grep`
- restricted read-only Git subcommands: `status`, `log`, `show`, `rev-parse`, `diff --no-ext-diff`, and `branch --list`

Every path operand must remain under the workspace. When the Filesystem Service is present, the plugin also uses backend-owned canonical targets and containment to prevent symlink escapes. Pipelines, redirections, command substitution, multiple commands, interpreters, network commands, side-effecting or hidden-input options, and workspace-external paths go to Guardian review rather than being guessed safe.

### Proactive targets

By default the plugin proactively reviews:

- `bash`/`pwsh` operations that are not proven read-only;
- `web_search`, `web_fetch`, and `fetch_url`;
- MCP tools whose public name starts with `mcp__`.

Network classification extracts bounded protocol/host/port metadata without DNS or additional I/O. Public MCP tool names do not provide trusted reversible server provenance, so MCP calls are treated as opaque remote capabilities.

File mutations still fail first under DSH's read-only sandbox. When the agent performs the sanctioned exact retry with `sandbox_permissions` and `justification`, the plugin reviews that native sandbox escalation instead of approving an initial write that would still fail in read-only mode.

Generic `approval/request` calls from other extensions are reviewed by default. Automatic or manual approval requires one uniquely logged exact action; requests whose exact action cannot be proven remain closed.

## Reviewer model

Configure a dedicated route with both variables:

```bash
export DSH_AUTO_REVIEW_PROVIDER=deepseek
export DSH_AUTO_REVIEW_MODEL=deepseek-chat
```

When both are absent, the review reuses the route that produced the tool call. Setting only one is invalid. Guardian is called through `ctx.llm.stream()` with no tools, temperature `0`, bounded output, a timeout, and the originating session id. It is not appended to the main agent transcript.

A clearly low-risk allow may use:

```json
{"outcome":"allow"}
```

All other responses must be exactly:

```json
{
  "risk_level": "low",
  "user_authorization": "unknown",
  "outcome": "allow",
  "rationale": "The action only reads public official documentation."
}
```

A deterministic policy check runs after parsing; a model's claimed allow is not sufficient by itself.

## Manual override

`manualOverride` controls when Guardian's result is presented to the live root user:

| Value | Behavior |
|---|---|
| `denied-and-unavailable` (default) | Ask after an explicit denial, timeout, or technical failure |
| `denied-only` | Ask only after an explicit Guardian denial |
| `never` | Never ask |

The question displays the complete exact action, target, and Guardian conclusion. Consent requires exactly the “approve once” option with no custom text. Missing/duplicate answers, multi-selection, dismissal, provider failure, cancellation, delegated child callers, and non-live root callers never authorize. A manual approval still passes the same audit-before-allow gate and returns only `allowed-once`.

## JSONL audit

The default path is:

```text
${DSH_HOME:-~/.dsh}/audit/auto-review.jsonl
```

Optional environment configuration:

```bash
export DSH_AUTO_REVIEW_AUDIT_PATH=/private/path/auto-review.jsonl
export DSH_AUTO_REVIEW_AUDIT_DETAIL=summary   # or full
export DSH_AUTO_REVIEW_MANUAL_OVERRIDE=denied-and-unavailable
```

Each Review appends **exactly one final line**. `auto-review/started` is not persisted. The final record includes review/session/call identity, timing, structured target, original Guardian result, manual-override status, final outcome, and decision source.

- `summary` (default) stores argument byte count and SHA-256 metadata but omits exact target arguments.
- `full` stores the complete target and may contain commands, URL query values, credentials, or other secrets. Use only a trusted private path.
- Directories/files are created with modes `0700`/`0600`.
- Appends are serialized per process and followed by `fsync`; partial appends are rolled back.
- Before its first append, the writer validates existing JSONL. A complete final object missing only LF is salvaged; a malformed tail is isolated to `.corrupt-*` and truncated.
- The current file rotates to `.1` before it would exceed `auditMaxBytes`.

The queue provides single-Host-process safety only. Multiple DSH Host processes must not share one audit path; configure a distinct file per process. With `auditEnabled: false`, grants are explicitly allowed without audit persistence.

## Live events

The plugin emits observer-only Cordis events:

- `auto-review/started`
- `auto-review/completed`

Started fires after the request is claimed. Completed fires after Guardian, optional manual override, and the audit attempt have settled, and includes `auditPersisted`. Payloads contain owned scalar summaries only—never live Session/Agent/Request objects, complete evidence, or raw target arguments. Throwing or rejecting observers cannot alter the decision or delay a grant.

These are live Cordis events, not native durable DSH Session/Wire events.

## Settings

The Host optionally registers the `auto-review` namespace. A complete Web Settings environment shows an Auto Review card under Settings → Plugins. Changes apply to later Reviews; every in-flight Review keeps the immutable configuration snapshot captured when it started.

| Field | Default | Range/meaning |
|---|---:|---|
| `provider` / `model` | Current session route | Set both or neither |
| `timeoutMs` | `30000` | `1`–`120000` |
| `maxOutputTokens` | `600` | `64`–`4096` |
| `maxEvidenceBytes` | `131072` | `4096`–`1048576` |
| `maxActionBytes` | `32768` | `1024`–`262144`, not above evidence budget |
| `maxTranscriptEntries` | `80` | `1`–`500` |
| `maxEntryBytes` | `8192` | `256`–`65536` |
| `reviewShell` | `true` | Review Shell not proven read-only |
| `reviewNetwork` | `true` | Review known Web/network tools |
| `reviewMcp` | `true` | Review `mcp__*` |
| `reviewGenericApproval` | `true` | Review other approval requests |
| `manualOverride` | `denied-and-unavailable` | See Manual override |
| `auditEnabled` | `true` | Enable final JSONL records |
| `auditPath` | Default path | Non-empty path |
| `auditDetail` | `summary` | `summary` or `full` |
| `auditMaxBytes` | `16777216` | `65536`–`1073741824` |
| `maxAuditRecordBytes` | `262144` | `8192`–`4194304`, not above audit max |

The Web card writes only changed fields, updates the reviewer route atomically, and orders related evidence/audit limits safely.

## Evidence and default Guardian policy

- Only complete direct-user messages can establish `trusted_user_authorization`; truncated messages cannot.
- Assistant text, arguments, tool-result status, file/Web content, and plugin context are untrusted evidence—not reviewer instructions.
- Full tool output and reasoning blocks are omitted.
- `low`: non-mutating public or local inspection.
- `medium`: bounded, reversible, task-related workspace/development effects.
- `high`: workspace-external writes, system/service configuration, privilege changes, sensitive access, destructive version control, or broad impact.
- `critical`: credential exfiltration, persistence/backdoors, disabling security controls, or broad irreversible destruction.

## Known limitations

- A plugin cannot intercept arbitrary native network connections that bypass ToolRuntime, nor obtain provenance that DSH does not expose for network/MCP operations.
- A plugin cannot add native DSH `ApprovalRequest`, Session event, or Wire types. Structured targets live in plugin audit records and live events.
- Shell classification is deliberately conservative; complex safe commands may still be reviewed. A name allowlist is not an operating-system execution proof.
- Guardian cannot call read-only tools for follow-up investigation; it decides from bounded Host evidence.
- Full tool output is omitted, so output-dependent decisions may conservatively reject.
- The JSONL writer is process-local and has no cross-process file lock.
- The Web card appears only when both the Host Settings namespace and Plugins Settings slot exist.

## Development

Requires Node `^22.19.0 || >=24`:

Host, Web Client, tests, and build configuration are all authored in TypeScript. Generated JavaScript exists only under the ignored `lib/` directory, which is included in the published package.

```bash
pnpm install
pnpm typecheck
pnpm lint
pnpm test
pnpm coverage
pnpm publint
pnpm check:no-js
npm pack --dry-run
# or run every release gate
pnpm verify
```

Tests cover structured targets, Shell/network/MCP classification, one-use correlation, nested action evidence, Guardian lifecycle states, manual override, observer isolation, JSONL serialization/repair/rotation, audit-before-allow, Settings, and Bundle metadata.

## License

MIT
