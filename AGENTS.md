# YNAB Connector

A stateless Cloudflare Workers MCP server for reading and editing YNAB data. Clients authenticate with OAuth 2.1; we authenticate to YNAB with OAuth 2.0. Per-user YNAB tokens live encrypted inside the client's bearer token, never in our storage.

It runs in production at `https://ynab.mcp.moen.ai/mcp` against real people's money. Treat writes accordingly. Prefer the smallest change that makes the correct behavior unsurprising, and fight scope creep.

## Hard guardrails

- **Never change `MCP_RESOURCE` in production** (`https://ynab.mcp.moen.ai/mcp`): every existing token's audience is bound to it.
- **Refresh YNAB tokens only in `src/token-refresh.ts`:** YNAB refresh tokens rotate; refreshing inside a tool call races concurrent calls and strands the grant.
- **Never test writes against a real plan:** use a dedicated test plan ([development](docs/operations/development.md#calling-ynab-directly)).
- **Do not widen the write surface without maintainer approval:** manual transaction creation, deletes, and arbitrary scheduled edits are excluded on purpose ([write tools](docs/internals/write-tools.md)).
- **Never push to `master` unless asked:** every push to `master` deploys to production. Work on a branch.

## Commands & verifying

```bash
bun run verify       # check, lint, fmt --check, and test (same as CI)
bun run dev          # wrangler dev on localhost:8787
bun run eval         # replay real agent regressions against fixture plans
bun fmt              # format
```

- Run `bun run verify` before pushing.
- Test behavior that can break (compute logic, goal interpretation, request bodies, response interpretation, batch errors). Skip tests for what types already guarantee, render copy, and wiring.
- Extend an existing test case or fixture before adding a new one. Every read tool's compute test parses its fixture result through the tool's zod schema.

## Architecture & taste

`src/index.ts` wraps everything in `workers-oauth-provider`. Each request builds a fresh stateless MCP server (`buildServer(props)` in `src/server.ts`) and registers tools through `src/tool.ts`, which centralizes the `canWrite` gate, error wrapping, and default annotations. Read [overview](docs/internals/overview.md), [glossary](docs/internals/glossary.md), and [YNAB API](docs/internals/ynab-api.md) for cross-file constraints and API quirks.

- **Exemplars:** copy `src/tools/get-category.ts` for a read tool and `src/tools/create-categories.ts` for a write tool (pure `compute*`, pure `render*`, handler fetches and returns `result(render(x), x)`).
- **Vocabulary:** say **Plan**, never "budget", except in YNAB wire fields (`budgeted`, `to_be_budgeted`, `on_budget`, …).
- **Schemas:** result types are zod schemas (`z.infer`), never hand-written interfaces beside a schema. Multi-outcome results are discriminated unions on a literal (`status`, `kind`, `ok`) without boolean-gated optional fields.
- **Shared helpers:** keep money in milliunits until render (`fmtMoney`); use `interpretGoal` / `isUnderfunded`, `src/predicates.ts`, `normalizeName`, `src/month-window.ts`, and `src/format.ts` instead of re-deriving YNAB rules. Keep tool-local helpers in the tool file.
- **Compute functions:** take required inputs; don't add optional parameters just for tests.
- **Comments:** default to none; write one only for a constraint, YNAB quirk, or non-obvious invariant. No section banners, field narration, or commented-out code.

## Issues, PRs, and docs

- Issues live on `greatgitsby/ynab-connector` (`gh`). Triage labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`.
- Never open a PR unless asked. Body: problem in a sentence or two, then the fix, ending with the model and harness.
- Most changes need no doc update (`docs/internals/` is only for cross-file decisions and YNAB traps, not field catalogs or PR summaries). Never commit plans, research notes, or scratch files.
