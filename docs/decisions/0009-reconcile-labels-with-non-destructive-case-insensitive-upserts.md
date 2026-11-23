# 9. Reconcile Labels with Non-Destructive Case-Insensitive Upserts

Date: 2026-11-22

## Context

Existing repositories in an organization often already have repository-specific labels, differently cased versions of default labels (`Bug` vs `bug`), drifted colors or descriptions, or custom local descriptions on labels whose organization default leaves the description blank.
GitHub treats label names within a repository as case-insensitive unique keys, rejecting attempts to create `bug` when `Bug` already exists.

## Considered Options

- **Strict mirror (delete non-default labels and overwrite every field)** — Destroys repository-specific labels and wipes out local descriptions whenever an organization default has an empty description.
- **Create-only mode (skip any label that already exists)** — Leaves drifted colors, outdated descriptions, and inconsistent name casing across the organization.
- **Non-destructive case-insensitive upsert preserving local descriptions under blank defaults** — Converges casing, colors, and non-empty descriptions across the organization without deleting repository-specific labels or erasing custom descriptions when a default description is empty.

## Decision

In `planRepoLabelChanges` (`src/sync-org-labels.ts`), match desired labels against existing repository labels case-insensitively: create missing labels, rename casing mismatches via `new_name`, update mismatched colors and non-empty descriptions, preserve an existing repository label description when the desired default description is `""`, and leave non-default repository labels untouched.

## Consequences

Preserving local descriptions when a default description is `""` means synchronization cannot clear an existing non-empty repository label description back to empty.
