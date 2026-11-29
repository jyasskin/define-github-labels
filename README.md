# sync-github-org-labels

Two Node.js 26 native TypeScript scripts to ensure a GitHub organization's default repository labels exist with matching name casing, color, and description across the organization's repositories.

Because GitHub does not expose an organization's **Repository defaults** labels over REST or GraphQL, this workflow splits into two composable scripts connected by JSON:

1. `src/define-labels.ts`: Reads a labels JSON file and synchronizes those labels across an organization's repositories via GitHub's REST API (`octokit`).
2. `src/extract-labels-from-org-defaults.ts`: Optional helper that extracts default labels from one or more saved `https://github.com/organizations/<org>/settings/repository-defaults` HTML pages into JSON.

## LLM Use

LLMs (Gemini) wrote almost all of the code, tests, and documentation (including the architecture decision records) in this repository.
I reviewed the code and ADRs, but not the tests, paying the most attention to parts that could change Github state.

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

If the organization has multiple pages of default labels (`?page=2`, etc.), save all pages and pass every file to `extract-labels-from-org-defaults.ts`. The parser verifies the total unique label count against the page header's `.js-labels-count` and fails fast if any page is missing.

### 2. Parse HTML to JSON and preview (dry-run)

Parse the saved HTML page(s) to a JSON file, inspect or edit it if desired, and run a dry-run sync (or pass any compatible JSON array of `{ name, color, description? }` objects directly as the positional `<labels-file>` argument — unknown properties are ignored, and GitHub's 50-character label name limit and [100-character description API limit](https://docs.github.com/en/rest/issues/labels#create-a-label) are validated upfront):

```bash
export GITHUB_TOKEN="$(gh auth token)"

node src/extract-labels-from-org-defaults.ts page1.html page2.html > labels.json
node src/define-labels.ts --org <org> labels.json
```

### 3. Apply changes

Re-run with `--apply` to create missing labels and update mismatched ones:

```bash
node src/define-labels.ts --org <org> --apply labels.json
```

## Authentication & Reconciliation Rules

- **Authentication**: Reads `GITHUB_TOKEN` from the environment. It never shells out to `gh`.
- **Targeted repositories**: Targets all non-archived, non-disabled, non-fork repositories (public, internal, and private, including repositories with Issues disabled since PRs use labels).
- **Label matching & updates**:
  - Matches existing repository labels **case-insensitively**.
  - Creates missing labels, and updates name casing (`new_name`), `color`, and `description` when they differ.
  - If a label definition has an empty `description` (`""`), any existing description on the repository's label is **preserved**.
  - Leaves other repository labels untouched.
- **Safety & errors**: Runs in dry-run mode unless `--apply` is specified, and **fails fast** on the first GitHub API error.

## Architecture Decisions

Significant design choices and rejected alternatives are recorded in [docs/decisions/](docs/decisions/README.md).

## Development

```bash
pnpm test
pnpm typecheck
```
