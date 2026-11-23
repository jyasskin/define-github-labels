# 4. Use Octokit for GitHub REST API Access

Date: 2026-11-22

## Context

Synchronizing labels across an organization requires listing all organization repositories and each repository's labels across paginated REST responses (`per_page=100`), creating missing labels, updating existing labels whose names may contain reserved URL characters (`+`, `:`, `/`, spaces), honoring GitHub primary and secondary rate limits, and supporting GitHub Enterprise Server base URLs (`--api-url`).

## Considered Options

- **Direct `fetch` calls** — Zero external dependencies, but requires manually implementing `Link`-header pagination, secondary rate-limit backoff, transient 5xx retries, and RFC 3986 path-segment percent-encoding for label names.
- **Shelling out to the `gh` CLI (`gh api`)** — Delegates authentication and pagination to an external binary, but couples runtime behavior to a local `gh` installation and spawns subprocesses per repository and label mutation.
- **Minimal `@octokit/core` or `@octokit/rest` without throttling/retry plugins** — Smaller install footprint than the `octokit` meta-package, but omits automatic rate-limit throttling and transient retries unless assembled manually from separate `@octokit/plugin-*` packages.
- **`octokit` behind a narrow local client interface** — Provides official typed REST endpoint methods, `octokit.paginate`, rate-limit throttling, and transient retries out of the box while keeping core sync logic decoupled for unit tests.

## Decision

Use `octokit` in `src/sync-org-labels.ts`, adapted behind the four-method `GitHubLabelClient` interface via `createOctokitLabelClient` (`octokit.paginate` for `repos.listForOrg` and `issues.listLabelsForRepo`, plus `issues.createLabel` and `issues.updateLabel`).
Dynamically `import('octokit')` inside `createDefaultOctokitClient` only after CLI arguments, JSON inputs, and `GH_TOKEN`/`GITHUB_TOKEN` have been validated.

## Consequences

Lazy-loading `octokit` avoids paying its module initialization cost on `--help`, validation errors, and unit tests that inject a fake `GitHubLabelClient`, while `test/octokit-integration.test.ts` exercises a real `Octokit` instance with a custom `request.fetch` handler to verify pagination and URL percent-encoding offline.
