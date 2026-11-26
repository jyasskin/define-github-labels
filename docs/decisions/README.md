# Architecture Decision Records

This directory records the significant architectural and design decisions made in `sync-github-org-labels`.

## Format & Conventions

As established in [0001-record-architecture-decisions.md](./0001-record-architecture-decisions.md):

- Status is encoded by path and omitted from ADR content: active records live directly in `docs/decisions/NNNN-kebab-case-title.md`, unapproved proposals live in `draft/NNNN-kebab-case-title.md`, and retired records whose topic no longer applies move to `obsolete/NNNN-kebab-case-title.md`.
- Each record uses lightweight Markdown with `# N. <Title>`, plain metadata (`Date` and optional `Updated`), `Context`, `Considered Options` (grouped into `###` sub-sections when spanning multiple axes), `Decision`, and an optional `Consequences` section limited to non-obvious consequences or caveats, with lines split at sentence boundaries.
- Records are living documents rather than append-only snapshots: when an accepted decision changes, update the existing ADR in place, add or update `Updated: YYYY-MM-DD` beneath `Date`, and record the former decision under `Considered Options` noting that it was previously used and why it changed.

## Active Decisions

| ADR | Title | Summary |
| --- | --- | --- |
| [0001](./0001-record-architecture-decisions.md) | Record Living Architecture Decisions in Markdown | Living Markdown ADRs updated in place, with `draft/` and `obsolete/` subdirectories |
| [0002](./0002-two-script-html-and-json-pipeline.md) | Split HTML Extraction and Repository Sync into Two JSON-Connected Scripts | Parse browser-saved HTML to JSON on `stdout` and sync repos from a JSON file in two CLIs |
| [0003](./0003-native-node-typescript-runtime.md) | Run Native TypeScript on Node.js 26 LTS | Execute `.ts` directly on Node 26 using erasable syntax and `tsc --noEmit` |
| [0004](./0004-use-octokit-for-github-rest-api.md) | Use Octokit for GitHub REST API Access | Call `octokit` directly for pagination, retries, and rate limits, injecting `fetch` in tests |
| [0005](./0005-parse-cli-arguments-with-node-parseargs.md) | Parse CLI Arguments with Built-in `node:util` `parseArgs` | Use `parseArgs` with explicit `HELP_TEXT` and injectable CLI I/O streams |
| [0006](./0006-run-tests-with-node-test.md) | Run Tests with Built-in `node:test` | Run unit and integration suites directly via `node --test 'test/*.test.ts'` |
| [0007](./0007-parse-settings-html-with-cheerio.md) | Parse GitHub Settings HTML with Cheerio | Use `cheerio` (`parse5`) and strip `<template>` nodes instead of a custom scanner |
| [0008](./0008-target-active-non-fork-repositories-by-default.md) | Target Active Non-Fork Repositories | Skip archived, disabled, and fork repos (keeping PR-only repos) |
| [0009](./0009-reconcile-labels-with-non-destructive-case-insensitive-upserts.md) | Reconcile Labels with Non-Destructive Case-Insensitive Upserts | Match case-insensitively, preserve non-default labels and local descriptions under `""` |
| [0010](./0010-authenticate-via-env-tokens-and-validated-https-api-urls.md) | Authenticate via Environment Tokens Against `api.github.com` | Require env tokens without echoing secrets and target `https://api.github.com` |
| [0011](./0011-default-to-dry-run-and-require-apply-for-writes.md) | Default to Dry-Run Mode and Require `--apply` for Writes | Preview planned changes safely unless `--apply` is specified |
| [0012](./0012-fail-fast-on-repository-api-errors.md) | Fail Fast on Repository API Errors | Abort immediately on the first repository API failure with `org/repo` context |
| [0013](./0013-scope-zod-to-json-object-validation.md) | Scope Zod to JSON Label Object Validation | Validate JSON label objects with `zod`; keep top-level strings and array checks in plain TS |
| [0014](./0014-validate-github-limits-and-identifiers-upfront.md) | Validate GitHub Identifier and Label Limits Upfront | Enforce documented GitHub name, hex color, and description limits before writes |
| [0015](./0015-eager-control-character-rejection.md) | Rely on Domain Validators and Safe Serializers Instead of Pervasive Control-Character Rejection | Drop cross-cutting control-char guards; rely on boundary validators and safe serializers |
| [0016](./0016-ignore-oldnames-label-migrations.md) | Ignore `oldnames` Label Rename Metadata | Strip `oldnames` for now rather than migrating issues/PRs off legacy label names |
| [0017](./0017-threat-model-and-trust-boundaries.md) | Scope Security Validation to Exploitable State Changes and Credential Boundaries | Document trust boundaries; defend credential/URL/body sinks and exclude terminal corruption |
