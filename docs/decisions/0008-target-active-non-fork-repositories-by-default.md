# 8. Target Active Non-Fork Repositories by Default

Date: 2026-11-22

## Context

GitHub organizations mix active source repositories (public, internal, private, and pull-request-only repositories with Issues disabled) alongside archived or disabled read-only repositories and forks of external projects.
GitHub's REST API rejects label writes on archived or disabled repositories, while pull requests still use repository labels even when the Issues tab is disabled.

## Considered Options

- **Target every repository returned for the organization** — Fails on archived or disabled repositories and mutates forks whose labels may track an upstream project rather than organization defaults.
- **Skip repositories with Issues disabled (`has_issues: false`)** — Misses pull-request-only repositories that still rely on organization labels for pull request triage.
- **Target non-archived, non-disabled, non-fork repositories by default, with explicit CLI overrides** — Protects forks and read-only repositories out of the box while still covering private and pull-request-only repositories.

## Decision

Select target repositories in `selectTargetRepos` (`src/sync-org-labels.ts`) by including all non-archived, non-disabled, non-fork repositories in the organization, including private repositories and repositories with Issues disabled.
Provide `--include-forks`, repeatable `--repo <name>`, and repeatable `--exclude-repo <name>` flags to override the default set, failing fast on unknown `--repo` names and emitting a warning on `stderr` when an explicitly requested `--repo` is skipped because it is archived, disabled, or a fork (without `--include-forks`).
