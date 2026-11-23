# 16. Ignore oldnames Label Rename Metadata

Date: 2026-11-22

## Context

GitHub's organization default-label settings only define each label's current `name`, `color`, and `description`, whereas some JSON label catalogs also include an `oldnames` array on a label entry listing legacy names that the label replaced.
`sync-org-labels` accepts such JSON catalogs as input.

## Considered Options

- **Reject unknown fields such as `oldnames` during JSON validation** — Forces callers to strip extra fields before passing external JSON catalogs to `sync-org-labels`.
- **Migrate `oldnames` labels to the new name during sync** — Requires no persisted state: sync could rename an old label via `new_name` when the target label is absent, or search for issues and pull requests carrying the old label and update them to use the new name (removing the old label) when both exist.
  Potentially useful in a future iteration, but adds `oldnames` conflict validation, issue/PR search and mutation API calls, and extra dry-run reporting beyond what we need right now.
- **Accept and strip `oldnames` without migrating legacy labels** — Lets JSON catalogs containing `oldnames` work directly as input while keeping sync scoped to creating and updating current default labels.

## Decision

Ignore `oldnames` metadata (stripping unknown properties in `LabelSpecSchema`) rather than migrating legacy label names across issues and pull requests for now.

## Consequences

Repositories that still carry a label listed in `oldnames` receive the new label alongside the legacy label, leaving existing issues and pull requests tagged with the old name unless migrated separately.
