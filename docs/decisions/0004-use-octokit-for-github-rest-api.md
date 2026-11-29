# 4. Use Octokit for GitHub REST API Access

Date: 2026-11-22
Updated: 2026-11-27

## Context

Synchronizing labels across an organization requires listing all organization repositories and each repository's labels across paginated REST responses (`per_page=100`), creating missing labels, updating existing labels whose names may contain reserved URL characters (`+`, `:`, `/`, spaces), and honoring GitHub primary and secondary rate limits.

## Considered Options

- **Direct `fetch` calls** — Zero external dependencies, but requires manually implementing `Link`-header pagination, secondary rate-limit backoff, transient 5xx retries, and RFC 3986 path-segment percent-encoding for label names.
- **Shelling out to the `gh` CLI (`gh api`)** — Delegates authentication and pagination to an external binary, but couples runtime behavior to a local `gh` installation and spawns subprocesses per repository and label mutation.
- **Minimal `@octokit/core` or `@octokit/rest` without throttling/retry plugins** — Smaller install footprint than the `octokit` meta-package, but omits automatic rate-limit throttling and transient retries unless assembled manually from separate `@octokit/plugin-*` packages.
- **Lazy-loaded `octokit` behind a local `GitHubLabelClient` adapter interface** — Previously used via `createOctokitLabelClient`, `createDefaultOctokitClient`, and `MockGitHubClient` in tests, but added ~60 lines of adapter boilerplate and duplicated mock layers between unit and integration tests.
- **Direct static `Octokit` usage with injectable `request.fetch` in tests** — Uses Octokit's typed REST methods and `octokit.paginate` directly without a wrapper layer while testing real pagination and URL percent-encoding offline.

## Decision

Import `Octokit` statically in `src/define-labels.ts` and call `octokit.paginate` (for `repos.listForOrg` and `issues.listLabelsForRepo`), `octokit.rest.issues.createLabel`, and `octokit.rest.issues.updateLabel` directly.
Accept an `Octokit` instance in `defineLabels` and an optional synchronous `createOctokit` factory in `runDefineLabelsCli` so `test/define-labels.test.ts` can inject `new Octokit({ auth, request: { fetch } })` offline.
