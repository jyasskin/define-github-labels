# 14. Validate GitHub Identifier and Label Limits Upfront

Date: 2026-11-22
Updated: 2026-11-27

## Context

GitHub enforces length and character constraints on organization names and label fields, and unvalidated organization names interpolated into REST API paths could introduce path-traversal segments (`.` or `..`) or fail late midway through a multi-repository sync.

## Considered Options

- **Defer validation to GitHub's REST API** — Fails late with HTTP 404 or 422 midway through `--apply`, misses invalid label lengths or colors completely during dry-run or HTML parsing, and leaves untrusted org strings unchecked before URL construction.
- **Check only URL path safety locally (`.` / `..` / `/` and non-empty strings) while leaving length and format rules to GitHub** — Prevents path traversal, but still lets invalid org names or overlong label names and descriptions pass `extract-labels-from-org-defaults` and dry-run only to fail during `--apply`.
- **Also validate API-returned repository names locally (`validateRepoName`)** — Previously used when `--repo`/`--exclude-repo` CLI selectors existed, but once those flags and `--api-url` were removed, repository names come solely from `https://api.github.com` and do not need redundant local validation.
- **Validate GitHub's organization-name and label constraints upfront** — Catches invalid org names, colors, and overlong label fields during HTML parsing and dry-run before any writes are attempted.

## Decision

Validate label fields in `LabelSpecSchema` (`src/label-types.ts`) against 3- or 6-digit hex colors, GitHub's 50-character `name` limit (documented via `data-maxlength="50"` in GitHub's settings form HTML and enforced with HTTP 422, as GitHub's REST API docs omit a name length cap), and GitHub's [100-character `description` limit](https://docs.github.com/en/rest/issues/labels#create-a-label).
Validate organization names in `validateOrgName` (`src/define-labels.ts`) against GitHub's [39-character organization name rules](https://docs.github.com/en/enterprise-cloud@latest/admin/managing-iam/iam-configuration-reference/username-considerations-for-external-authentication).

## Consequences

Enforcing GitHub's current limits locally means if GitHub later relaxes a cap (such as allowing longer label names or descriptions), our validators must be updated before those inputs will be accepted.
