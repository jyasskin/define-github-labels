# 10. Authenticate via Environment Tokens and Validated https:// API URLs

Date: 2026-11-22

## Context

`sync-org-labels` authenticates to GitHub's REST API with a personal access token or GitHub App installation token and supports overriding the API base URL (`--api-url`) for GitHub Enterprise Server.
Because requests send that bearer token to the configured API base URL, careless credential input or URL handling can expose secrets in process listings, shell history, error logs, or plaintext network traffic.

## Considered Options

- **Accept a `--token` CLI flag or shell out to `gh auth token` automatically** — CLI flags expose tokens in local process tables and shell history, while implicit `gh` subprocesses hide which account or token is active and couple runtime execution to an external CLI binary.
- **Allow arbitrary `--api-url` schemes or URL components** — Sending `Authorization` headers to `http://` URLs or URLs containing embedded credentials, query strings, or fragments risks leaking bearer tokens.
- **Require environment-variable tokens and strict `https://` API base URL validation** — Keeps credentials out of CLI arguments and error output while ensuring tokens are only sent over HTTPS to clean base URLs.

## Decision

Read authentication tokens strictly from `GH_TOKEN` (preferred) or `GITHUB_TOKEN` in `readGitHubToken` (`src/sync-org-labels.ts`), rejecting empty or whitespace-containing tokens without echoing the token value in error messages.
Validate `--api-url` in `validateApiBaseUrl` using `URL.parse()` to require the `https:` protocol and reject embedded usernames, passwords, query parameters, and URL fragments.
