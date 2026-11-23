# 14. Validate GitHub Identifier and Label Limits Upfront

Date: 2026-11-22

## Context

GitHub enforces length and character constraints on organization names, repository names, and label fields, and unvalidated organization or repository names interpolated into REST API paths could introduce path-traversal segments (`.` or `..`) or fail late midway through a multi-repository sync.

## Considered Options

- **Defer validation to GitHub's REST API** — Fails late with HTTP 404 or 422 midway through `--apply`, misses invalid label lengths or colors completely during `--dry-run` or HTML parsing, and leaves untrusted org or repo strings unchecked before URL construction.
- **Check only URL path safety locally (`.` / `..` / `/` and non-empty strings) while leaving length and format rules to GitHub** — Prevents path traversal, but still lets invalid org names or overlong label names and descriptions pass `parse-default-labels` and `--dry-run` only to fail during `--apply`.
- **Validate GitHub's identifier and label constraints upfront** — Catches invalid org names, repo names, colors, and overlong label fields during HTML parsing and `--dry-run` before any writes are attempted.

## Decision

Validate label fields in `LabelSpecSchema` (`src/label-types.ts`) against 3- or 6-digit hex colors, GitHub's 50-character `name` limit (documented via `data-maxlength="50"` in GitHub's settings form HTML and enforced with HTTP 422, as GitHub's REST API docs omit a name length cap), and GitHub's [100-character `description` limit](https://docs.github.com/en/rest/issues/labels#create-a-label).
Validate organization names in `validateOrgName` (`src/sync-org-labels.ts`) against GitHub's [39-character organization name rules](https://docs.github.com/en/enterprise-cloud@latest/admin/managing-iam/iam-configuration-reference/username-considerations-for-external-authentication) and repository names in `validateRepoName` (both CLI selectors and API responses) against GitHub's [100-character repository name rules](https://docs.github.com/en/repositories/creating-and-managing-repositories/creating-a-new-repository), rejecting dot-only path segments (`.` and `..`).

## Consequences

Enforcing GitHub's current limits locally means if GitHub later relaxes a cap (such as allowing longer label names or descriptions), our validators must be updated before those inputs will be accepted.
