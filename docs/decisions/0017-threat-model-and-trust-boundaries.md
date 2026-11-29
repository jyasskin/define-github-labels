# 17. Scope Security Validation to Exploitable State Changes and Credential Boundaries

Date: 2026-11-27
Updated: 2026-11-28

## Context

`sync-github-org-labels` is a pair of local operator CLIs (`extract-labels-from-org-defaults` and `define-labels`) run by a GitHub organization owner (or CI with an org-scoped token).
Security checks need a clear threat model so the codebase defends real trust boundaries without duplicating invariants that TypeScript cannot enforce across internal calls.

### Inputs and Trust Levels

- **CLI `argv` and local file paths** — Controlled by the local operator at the same OS privilege level; trusted.
- **`GITHUB_TOKEN` environment variable** — Controlled by the local operator or CI secret store; trusted but sensitive (must not leak in error messages or inject invalid HTTP header characters).
- **Saved GitHub settings HTML and local labels JSON** — Produced by the GitHub web UI / org owners or edited locally by the operator; semi-trusted input to an org-wide write tool.
- **GitHub REST API org repository list (`GET /orgs/{org}/repos`)** — Authenticated over HTTPS to `https://api.github.com`; semi-trusted, with repo names constrained by GitHub's identifier rules.
- **GitHub REST API repository labels (`GET /repos/{owner}/{repo}/labels`)** — **Least trusted remote data**: any collaborator with triage/write access on a single repository can create or edit labels in that repository, even though the tool runs with org-owner credentials.

### Sinks

- **Exploitable state-changing and credential sinks (in scope)**:
  - The HTTP `Authorization` header (header injection or malformed credentials).
  - GitHub REST API URL paths (`/orgs/{org}/repos`, `/repos/{owner}/{repo}/labels`, `PATCH /repos/{owner}/{repo}/labels/{name}`), where path traversal or unencoded slashes could redirect an authenticated write.
  - GitHub REST API JSON request bodies (`createLabel`, `updateLabel`).
- **Terminal corruption / log spoofing (out of scope)**:
  - Control characters in `stdout`/`stderr` output, which cannot cause malicious GitHub state changes.
  - `JSON.stringify` already escapes C0 control characters (including `\x1b`, `\r`, `\n`) in stdout JSON and label diff logs, while third-party errors from Node and Octokit flow through `writeCliError` verbatim.

## Considered Options

- **Defend against terminal corruption at every ingress boundary** — Previously attempted via pervasive `rejectControlChars` checks (see ADR 0015), but required repeating an invisible invariant across every module and allowed an unrelated remote label with control characters to abort org-wide synchronization.
- **Add output-escaping wrappers around every log and error formatter** — Adds helper plumbing across all formatting call sites for a threat (terminal escape sequences) outside the state-changing threat model.
- **Validate strictly at credential and URL-identifier boundaries, and rely on safe serializers elsewhere** — Focuses code on genuinely exploitable state-changing sinks with self-contained checks.

## Decision

Scope security validation to credential handling and API request integrity:

- Reject missing, whitespace-containing, or control-character-containing tokens in `readGitHubToken` without echoing token values.
- Validate CLI organization names against GitHub's ASCII identifier grammar (`validateOrgName`) to prevent path traversal or slash injection, and trust `https://api.github.com` for API-returned repository names.
- Reject `.` and `..` label names in `LabelSpecSchema` because `encodeURIComponent` leaves them unencoded and they would otherwise normalize `PATCH` label URLs upward.
- Rely on Octokit's RFC 6570 URI template percent-encoding (which applies JavaScript's `encodeURIComponent` plus `[!'()*]` encoding to path parameters) for `{name}` in `PATCH /repos/{owner}/{repo}/labels/{name}`, and JSON serialization for API request bodies.
- Rely on `JSON.stringify` for JSON output and diff formatting rather than adding custom terminal-escaping helpers.

## Consequences

A repository collaborator cannot redirect `PATCH` requests to another label or endpoint because `existing.name` is percent-encoded by Octokit and only passed to `updateLabel` when `existing.name.toLowerCase()` matches a desired org default label.
Terminal escape sequences in third-party error messages or C1 control characters in remote label fields are not stripped on `stderr`/`stdout`.
