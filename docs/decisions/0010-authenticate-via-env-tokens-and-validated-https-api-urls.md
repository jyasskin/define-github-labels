# 10. Authenticate via Environment Tokens Against api.github.com

Date: 2026-11-22
Updated: 2026-11-27

## Context

`sync-org-labels` authenticates to GitHub's REST API with a personal access token or GitHub App installation token.
Careless credential input or error formatting can expose secrets in process listings, shell history, or error logs.

## Considered Options

- **Accept a `--token` CLI flag or shell out to `gh auth token` automatically** — CLI flags expose tokens in local process tables and shell history, while implicit `gh` subprocesses hide which account or token is active and couple runtime execution to an external CLI binary.
- **Support a custom `--api-url` flag with `validateApiBaseUrl` for GitHub Enterprise Server** — Previously implemented to allow overriding Octokit's `baseUrl`, but added ~40 lines of URL validation and plumbing for an unused GHES workflow.
- **Accept both `GH_TOKEN` and `GITHUB_TOKEN` with precedence rules** — Previously used, but supporting two environment variables adds precedence ambiguity and extra branching when `GITHUB_TOKEN` is already the standard across GitHub Actions and Node tooling.
- **Require `GITHUB_TOKEN` and target `https://api.github.com` directly** — Keeps credentials out of CLI arguments and error output while keeping token lookup and endpoint configuration minimal.

## Decision

Read authentication tokens strictly from `GITHUB_TOKEN` in `readGitHubToken` (`src/sync-org-labels.ts`), rejecting empty tokens or tokens containing whitespace or control characters without echoing the token value in error messages.
Use Octokit's default `https://api.github.com` endpoint without a `--api-url` override.
