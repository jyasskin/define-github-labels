# 2. Split HTML Extraction and Repository Sync into Two JSON-Connected Scripts

Date: 2026-11-22

## Context

GitHub lets organization owners configure default repository labels in web settings (`organizations/<org>/settings/repository-defaults`), but those defaults only apply to newly created repositories and are not exposed via GitHub's REST or GraphQL APIs.
Reading that settings page requires an organization owner's browser session and may trigger web sudo/2FA prompts where API tokens (`GH_TOKEN` / `GITHUB_TOKEN`) cannot authenticate.

## Considered Options

- **Single script using Playwright browser automation** — Handles interactive login and pagination automatically, but adds a heavy browser dependency and fragile sudo/passkey automation.
- **Single script fetching live HTML via exported session cookies** — Avoids a browser engine, but requires extracting sensitive web session cookies and breaks whenever GitHub prompts for sudo mode.
- **Two composable CLI scripts reading browser-saved HTML and passing normalized JSON** — Keeps HTML extraction completely offline while keeping repository synchronization automated over the REST API.

## Decision

Split the workflow into two standalone CLI scripts in [src/](../../src/) connected by a normalized `[{ name, color, description }]` JSON array:

- `src/parse-default-labels.ts` reads one or more browser-saved HTML files (or `stdin`), cross-checks the unique label count against `.js-labels-count` to fail fast on missing paginated pages (`?page=2`, etc.) or accidental sign-in HTML, and outputs normalized JSON to `stdout` or `-o`/`--output`.
- `src/sync-org-labels.ts` reads label JSON from `--labels <file>` or `stdin` and reconciles those labels across targeted repositories in `--org`.

## Consequences

Decoupling the two scripts lets `sync-org-labels` consume hand-maintained or external JSON label catalogs directly without an HTML settings page.
Conversely, organizations with multiple pages of default labels must save each settings page (`?page=2`, etc.) manually in a browser, relying on `.js-labels-count` validation to catch omitted pages.
