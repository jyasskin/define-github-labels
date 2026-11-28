# 15. Rely on Domain Validators and Safe Serializers Instead of Pervasive Control-Character Rejection

Date: 2026-11-22
Updated: 2026-11-27

## Context

Strings flow through both CLIs from CLI arguments, saved HTML pages, JSON label files, environment variables, and GitHub REST API responses.
Because "absence of control characters" is not represented in TypeScript's `string` type, maintaining a cross-cutting control-character invariant across every internal function boundary adds boilerplate and is easy to drift out of sync.

## Considered Options

- **Sanitize all logged and thrown strings on output (`escapeControlChars` / `quoteForLog`)** — Initially implemented in `src/cli-utils.ts`, but added defensive escaping wrappers across every log and error formatter for terminal-output concerns outside the state-changing threat model.
- **Reject control characters eagerly at every input boundary (`containsControlChars` / `rejectControlChars` / `rejectTextControlChars`)** — Previously used across all four `src/` files, but duplicated checks already enforced by strict domain validators (`validateOrgName`, hex color, `/^\d+(?:,\d+)*$/`) and safe serializers (`JSON.parse`, `JSON.stringify`, and Octokit's RFC 6570 URI template percent-encoding).
  It also created a denial-of-service footgun: an unrelated repository-specific label containing a control character aborted the entire organization sync under fail-fast (ADR 0012).
- **Validate only at credential and identifier boundaries and rely on safe serializers** — Keeps security checks localized to genuinely exploitable sinks (ADR 0017) without cross-cutting control-character helpers.

## Decision

Remove `containsControlChars`, `rejectControlChars`, and `rejectTextControlChars` from `src/cli-utils.ts` and all callers across `src/`.
Keep the whitespace/control-character check in `readGitHubToken` (`src/sync-org-labels.ts`) to guard the HTTP `Authorization` header, keep strict ASCII domain validators for org names, hex colors, and `.js-labels-count`, and rely on `JSON.stringify` and Octokit's URL template encoding at output and API sinks.
