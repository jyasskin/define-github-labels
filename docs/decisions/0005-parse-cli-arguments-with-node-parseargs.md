# 5. Parse CLI Arguments with Built-in node:util parseArgs

Date: 2026-11-22
Updated: 2026-11-25

## Context

Both `parse-default-labels` and `sync-org-labels` expose a small, flat set of POSIX/GNU flags (booleans, strings, repeatable `--repo` and `--exclude-repo` filters, `-h`/`--help`, and positional HTML file paths) with no subcommands, and both CLIs are tested in-process via `runParseCli` and `runSyncCli` using injected `stdout`, `stderr`, and file I/O hooks.

## Considered Options

- **Manual `process.argv` loop** — Zero dependencies, but error-prone around `--flag=value` syntax, short flag aliases (`-l`, `-n`, `-h`), repeatable options, and `--` option terminators.
- **Third-party CLI frameworks (`commander`, `yargs`)** — Auto-generate `--help` text and declarative flag constraints, but add a runtime dependency and default to writing directly to `process.stdout`/`process.stderr` and calling `process.exit()`, requiring framework-specific overrides (`exitOverride`, custom output streams) for in-process tests.
- **Built-in `node:util` `parseArgs` with explicit `HELP_TEXT` and injectable I/O** — Parses flags natively in Node and returns plain `{ values, positionals }` data without mutating or exiting the host process.

## Decision

Use `parseArgs` from `node:util` in both `src/parse-default-labels.ts` and `src/sync-org-labels.ts`, paired with hand-written `HELP_TEXT` constants, explicit required-flag and mutual-exclusion checks (`--apply` vs `--dry-run`), and injectable I/O interfaces (`ParseCliIO` and `SyncCliIO`) returning numeric exit codes.

## Consequences

Option definitions in `parseArgs` and usage text in `HELP_TEXT` are maintained separately, so adding or renaming a CLI flag requires updating both places manually.
