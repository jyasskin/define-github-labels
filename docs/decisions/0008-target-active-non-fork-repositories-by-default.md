# 8. Target Active Non-Fork Repositories

Date: 2026-11-22
Updated: 2026-11-27

## Context

GitHub organizations mix active source repositories (public, internal, private, and pull-request-only repositories with Issues disabled) alongside archived or disabled read-only repositories and forks of external projects.
GitHub's REST API rejects label writes on archived or disabled repositories, while pull requests still use repository labels even when the Issues tab is disabled.

## Considered Options

- **Target every repository returned for the organization** — Fails on archived or disabled repositories and mutates forks whose labels may track an upstream project rather than organization defaults.
- **Skip repositories with Issues disabled (`has_issues: false`)** — Misses pull-request-only repositories that still rely on organization labels for pull request triage.
- **Target active non-fork repositories by default with `--include-forks`, `--repo`, and `--exclude-repo` overrides** — Previously used in `selectTargetRepos` and `runSyncCli`, but added ~90 lines of selector parsing, warning plumbing, and flag handling for secondary filtering workflows.
- **Always target non-archived, non-disabled, non-fork repositories** — Protects forks and read-only repositories out of the box while keeping repository selection trivial to review.

## Decision

Select target repositories in `selectTargetRepos` (`src/sync-org-labels.ts`) by including all non-archived, non-disabled, non-fork repositories in the organization, including private repositories and repositories with Issues disabled, sorted alphabetically by name.
