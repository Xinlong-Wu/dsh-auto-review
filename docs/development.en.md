# Development, verification, and limitations

[中文](development.md) · [Back to README](../README.en.md)

## Architecture

- Host: `src/index.ts` connects `tools/pre-execute` and `approval/request`; `orchestrator.ts` owns Guardian, native manual approval, audit, and lifecycle; `targets.ts`/`evidence.ts` build bounded evidence; `audit.ts` writes final JSONL.
- Client: the settings card registers in `settings.plugin.item`; `src/client/review.ts` registers Chat and Trajectory Conversation definitions; normal rendering uses standard `tool-call` plus `tool.call.toolview / auto_review`, with a default-collapsed dedicated fallback card retained.
- Host and Client share minimal JSON through durable Session events; live objects never cross the boundary.

## TypeScript-only workflow

Requires Node `^22.19.0 || >=24`:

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

`pnpm verify` runs the release gates. Git tracks no `.js/.mjs/.cjs`; runtime artifacts are generated only under ignored, publishable `lib/`.

The Client bundle uses DSH ModuleLoader with React and UI primitives external. Official rc.7 types come from runtime, settings, slots, conversation, tool, and trajectory peer dependencies.

## CI and npm publishing

- `.github/workflows/ci.yml` runs `pnpm verify` and coverage for Pull Requests targeting `main`/`master` and for new pushes to either branch.
- `.github/workflows/publish.yml` responds to strict stable semantic-version tags in the form `vX.Y.Z`. The tag must match `package.json`; after verification it publishes `dsh-auto-review-plugin` with repository Secret `TOKEN` and npm dist-tag `latest`.

## Test focus

- Shell/network/MCP/extension classification and one-use `session + callId + live signal` correlation;
- Guardian output, risk policy, cancellation, and disposal;
- native approval waterfall allow/reject/cancel/unavailable outcomes;
- audit-before-allow and JSONL repair/rotation/serialization;
- Session lifecycle field allowlists;
- default-collapsed settings and save/reset/rollback;
- Chat aggregation and Trajectory RunningToolCall → ToolResultNode.

## Local installation verification

```bash
pnpm build
dsh plugin --profile <isolated-profile> add "$PWD"
dsh --profile <isolated-profile> --dump-config
```

Web changes require rebuilding the Client artifact used by the existing GUI and refreshing the real DSH Web page. Do not substitute a standalone Vite page for `dsh web`; the shell depends on `window.__DSH_BOOT__`.

## Known limitations

- The plugin cannot intercept native network connections outside ToolRuntime or manufacture trusted network/MCP provenance that DSH does not expose.
- Shell classification is deliberately conservative; complex safe commands may still be reviewed.
- Guardian cannot call read-only tools for follow-up investigation and decides from bounded Host evidence only.
- The JSONL writer has no cross-process file lock.
- A hard Host crash may leave a start-only UI lifecycle, like any interrupted tool call.
- The settings card requires both the Host Settings namespace and Plugins Settings Slot.
- Current DSH hardcodes built-in permission preset SVGs by name, and `PresetSpec` has no icon field. A plugin-only release cannot register a matching `auto-review` icon; this requires an upstream icon extension point.
