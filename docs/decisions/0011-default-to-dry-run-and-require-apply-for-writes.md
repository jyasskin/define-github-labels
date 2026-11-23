# 11. Default to Dry-Run Mode and Require --apply for Writes

Date: 2026-11-22

## Context

A single `sync-org-labels` invocation can create or update labels across dozens or hundreds of repositories in an organization.
In the standard pipeline ([0002](./0002-two-script-html-and-json-pipeline.md)), `sync-org-labels` also reads label JSON from `stdin`, leaving `stdin` unavailable for interactive terminal prompts.

## Considered Options

- **Write changes by default (with `--dry-run` opt-in)** — Makes an accidental invocation immediately mutate every active repository in the organization.
- **Prompt `[y/N]` interactively before applying changes** — Conflicts with reading piped JSON from `stdin` and complicates unattended or CI usage.
- **Run in dry-run mode by default and require `--apply` to mutate GitHub** — Lets operators preview exact per-repository diffs safely before opting into writes.

## Decision

Default `syncOrgLabels` and `runSyncCli` (`src/sync-org-labels.ts`) to dry-run mode—fetching repository and label state and printing all planned creates and updates without mutating GitHub—unless `--apply` is passed.
Accept `-n` / `--dry-run` as an explicit alias for the default mode, and fail fast if `--apply` and `--dry-run` are passed together.

## Consequences

Even in dry-run mode, `sync-org-labels` requires a valid token and performs read API calls across all targeted repositories so the preview reflects live repository state.
