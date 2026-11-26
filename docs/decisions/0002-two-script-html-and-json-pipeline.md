# 2. Split HTML Extraction and Repository Sync into Two JSON-Connected Scripts

Date: 2026-11-22
Updated: 2026-11-25

## Context

GitHub lets organization owners configure default repository labels in web settings (`organizations/<org>/settings/repository-defaults`), but those defaults only apply to newly created repositories and are not exposed via GitHub's REST or GraphQL APIs.
Reading that settings page requires an organization owner's browser session and may trigger web sudo/2FA prompts where API tokens (`GH_TOKEN` / `GITHUB_TOKEN`) cannot authenticate.

## Considered Options

- **Single script using Playwright browser automation** — Handles interactive login and pagination automatically, but adds a heavy browser dependency and fragile sudo/passkey automation.
- **Single script fetching live HTML via exported session cookies** — Avoids a browser engine, but requires extracting sensitive web session cookies and breaks whenever GitHub prompts for sudo mode.
- **Supporting `stdin` input and optional `-o`/`--output` file writing (`-` sentinel)** — Previously implemented, but `stdin` piping added TTY detection, `node:stream/consumers`, and `-` handling, while `-o`/`--output` duplicated shell redirection (`>`).
- **Explicit input files with `stdout` output from `parse-default-labels` and required `--labels <file>` input for `sync-org-labels`** — Keeps both CLIs minimal without losing the ability to inspect intermediate JSON or redirect `stdout` to a file.

## Decision

Split the workflow into two standalone CLI scripts in [src/](../../src/) connected by normalized `[{ name, color, description }]` JSON:

- `src/parse-default-labels.ts` reads one or more browser-saved HTML files, cross-checks the unique label count against `.js-labels-count` to fail fast on missing paginated pages (`?page=2`, etc.) or accidental sign-in HTML, and unconditionally writes normalized JSON to `stdout`.
- `src/sync-org-labels.ts` reads label JSON from the required `-l`/`--labels <file>` flag and reconciles those labels across targeted repositories in `--org`.

## Consequences

Decoupling the two scripts lets `sync-org-labels` consume hand-maintained or external JSON label catalogs directly via `--labels` without an HTML settings page, while saving `parse-default-labels` output uses shell redirection (`>`).
Conversely, organizations with multiple pages of default labels must save each settings page (`?page=2`, etc.) manually in a browser, relying on `.js-labels-count` validation to catch omitted pages.
