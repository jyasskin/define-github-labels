# 11. Default to Dry-Run Mode and Require --apply for Writes

Date: 2026-11-22
Updated: 2026-11-27

## Context

A single `define-labels` invocation can create or update labels across dozens or hundreds of repositories in an organization.

## Considered Options

- **Write changes by default (with `--dry-run` opt-in)** — Makes an accidental invocation immediately mutate every active repository in the organization.
- **Prompt `[y/N]` interactively before applying changes** — Breaks unattended or CI invocations and delays seeing the complete summary of planned changes across all repositories.
- **Default to dry-run and also accept `-n` / `--dry-run` as an explicit alias** — Previously implemented with a mutual-exclusion check against `--apply`, but added an unnecessary flag for the default behavior.
- **Run in dry-run mode by default and require `--apply` to mutate GitHub** — Lets operators preview exact per-repository diffs safely before opting into writes, with a minimal flag set.

## Decision

Default `defineLabels` and `runDefineLabelsCli` (`src/define-labels.ts`) to dry-run mode—fetching repository and label state and printing all planned creates and updates without mutating GitHub—unless `--apply` is passed.

## Consequences

Even in dry-run mode, `define-labels` requires a valid token and performs read API calls across all targeted repositories so the preview reflects live repository state.
