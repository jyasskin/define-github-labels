# sync-github-org-labels

Two Node.js 26 native TypeScript scripts to ensure a GitHub organization's default repository labels exist with matching name casing, color, and description across the organization's repositories.

Because GitHub does not expose an organization's **Repository defaults** labels over REST or GraphQL, this workflow splits into two composable scripts connected by JSON:

1. `src/parse-default-labels.ts`: Extracts default labels from one or more saved `https://github.com/organizations/<org>/settings/repository-defaults` HTML pages into JSON.
2. `src/sync-org-labels.ts`: Reads that JSON and synchronizes the labels across the organization's repositories via GitHub's REST API (`octokit`).

## Requirements

- **Node.js 26 LTS** (uses native TypeScript execution and `import.meta.main`; see `.nvmrc`)
- **pnpm**

Install dependencies:

```bash
pnpm install
```

## Usage

### 1. Save your organization's default labels page(s)

Open `https://github.com/organizations/<org>/settings/repository-defaults` in a browser while signed in as an organization owner and save the HTML page (`Save Page As...` -> Webpage, HTML Only).

If the organization has multiple pages of default labels (`?page=2`, etc.), save all pages and pass every file to `parse-default-labels.ts`. The parser verifies the total unique label count against the page header's `.js-labels-count` and fails fast if any page is missing.

### 2. Parse HTML to JSON and preview (dry-run)

Pipe directly from HTML parsing into a dry run:

```bash
export GH_TOKEN="$(gh auth token)"

node src/parse-default-labels.ts repository-defaults.html \
  | node src/sync-org-labels.ts --org <org>
```

Or save and inspect/edit the intermediate JSON first (or pass any compatible JSON array of `{ name, color, description? }` objects — unknown properties are ignored, and GitHub's 50-character label name limit and [100-character description API limit](https://docs.github.com/en/rest/issues/labels#create-a-label) are validated upfront):

```bash
node src/parse-default-labels.ts page1.html page2.html -o labels.json
node src/sync-org-labels.ts --org <org> --labels labels.json
```

### 3. Apply changes

Re-run with `--apply` to create missing labels and update mismatched ones:

```bash
node src/sync-org-labels.ts --org <org> --labels labels.json --apply
```

## Authentication & Reconciliation Rules

- **Authentication**: Reads `GH_TOKEN` or `GITHUB_TOKEN` from the environment (`GH_TOKEN` takes precedence). It never shells out to `gh`.
- **Targeted repositories**: Targets all non-archived, non-disabled, non-fork repositories (public, internal, and private, including repositories with Issues disabled since PRs use labels).
  - `--include-forks`: Also sync forked repositories.
  - `--repo <name>`: Limit to specific repository (`<name>` or `<org>/<name>`, repeatable).
  - `--exclude-repo <name>`: Exclude specific repository (`<name>` or `<org>/<name>`, repeatable).
  - `--api-url <url>`: Override the GitHub REST API base URL (for GitHub Enterprise Server; requires `https://`).
- **Label matching & updates**:
  - Matches existing repository labels **case-insensitively**.
  - Creates missing labels, and updates name casing (`new_name`), `color`, and `description` when they differ.
  - If an organization default label has an empty `description` (`""`), any existing description on the repository's label is **preserved**.
  - Leaves non-default repository labels untouched.
- **Safety & errors**: Runs in dry-run mode unless `--apply` is specified, and **fails fast** on the first GitHub API error.

## Architecture Decisions

Significant design choices and rejected alternatives are recorded in [docs/decisions/](docs/decisions/README.md).

## Development

```bash
pnpm test
pnpm typecheck
```
