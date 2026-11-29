# 5. Parse CLI Arguments with Built-in node:util parseArgs

Date: 2026-11-22
Updated: 2026-11-28

## Context

Both `extract-labels-from-org-defaults` and `define-labels` expose a small, flat set of POSIX/GNU flags (`--org`, `--apply`, `-h`/`--help`, and positional file paths) with no subcommands, and both CLIs are tested in-process via `runExtractLabelsCli` and `runDefineLabelsCli` using injected `stdout`, `stderr`, and file I/O hooks.

## Considered Options

- **Manual `process.argv` loop** — Zero dependencies, but error-prone around `--flag=value` syntax, short flag aliases (`-l`, `-n`, `-h`), repeatable options, and `--` option terminators.
- **Third-party CLI frameworks (`commander`, `yargs`)** — Auto-generate `--help` text and declarative flag constraints, but add a runtime dependency and default to writing directly to `process.stdout`/`process.stderr` and calling `process.exit()`, requiring framework-specific overrides (`exitOverride`, custom output streams) for in-process tests.
- **Built-in `node:util` `parseArgs` with explicit `HELP_TEXT` and injectable I/O** — Parses flags natively in Node and returns plain `{ values, positionals }` data without mutating or exiting the host process.

## Decision

Use `parseArgs` from `node:util` in both `src/extract-labels-from-org-defaults.ts` and `src/define-labels.ts`, paired with hand-written `HELP_TEXT` constants, explicit required-flag/positional checks, and injectable `CliIO` options returning numeric exit codes.

## Consequences

Option definitions in `parseArgs` and usage text in `HELP_TEXT` are maintained separately, so adding or renaming a CLI flag requires updating both places manually.
