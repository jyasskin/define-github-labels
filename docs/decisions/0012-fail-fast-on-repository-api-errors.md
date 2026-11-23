# 12. Fail Fast on Repository API Errors

Date: 2026-11-22

## Context

Synchronizing labels across an organization issues sequential list, create, and update API calls across many repositories.
An API failure may stem from a systemic problem (expired token, missing organization scope, secondary rate limit) or from permissions on a single repository.

## Considered Options

- **Log per-repository errors, continue through remaining repositories, and exit non-zero at the end** — Maximizes progress when one repository has restricted permissions, but keeps making doomed API requests across every remaining repository when credentials or rate limits are broken.
- **Abort immediately on the first repository API error** — Surfaces broken credentials, permissions, or rate limits right away with the failing `org/repo` context.

## Decision

Abort `syncOrgLabels` (`src/sync-org-labels.ts`) on the first repository or label API error, wrapping the error with `Failed on <org>/<repo>: ...` while preserving `{ cause: error }`.

## Consequences

Failing mid-run during `--apply` leaves earlier repositories updated and remaining repositories untouched; because label reconciliation ([0009](./0009-reconcile-labels-with-non-destructive-case-insensitive-upserts.md)) is idempotent, operators can fix permissions or skip a single problematic repository with `--exclude-repo` ([0008](./0008-target-active-non-fork-repositories-by-default.md)) and re-run safely.
