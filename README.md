# Define Labels Across a GitHub Organization

Node.js 26 native TypeScript scripts to define a set of repository labels (matching name casing, color, and description) across a GitHub organization's repositories:

1. `src/define-labels.ts` (`bin`: `define-github-labels`): Reads a labels JSON file and synchronizes those labels across an organization's repositories via GitHub's REST API (`octokit`).
2. `src/extract-labels-from-org-defaults.ts` (`bin`: `extract-labels-from-github-org-defaults`): Optional helper that extracts default labels from one or more saved `https://github.com/organizations/<org>/settings/repository-defaults` HTML pages into JSON, since GitHub does not expose an organization's **Repository defaults** labels over REST or GraphQL.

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

### 1. Prepare a labels JSON file

`define-labels.ts` takes any JSON array of `{ name, color, description? }` objects as its positional `<labels-file>` argument.
Unknown properties are ignored, and GitHub's 50-character label name limit and [100-character description API limit](https://docs.github.com/en/rest/issues/labels#create-a-label) are validated upfront.

If you want to extract labels from your organization's GitHub **Repository defaults** settings instead of maintaining a JSON file by hand:

1. Open `https://github.com/organizations/<org>/settings/repository-defaults` in a browser while signed in as an organization owner and save the HTML page (`Save Page As...` -> Webpage, HTML Only).
   If the organization has multiple pages of default labels (`?page=2`, etc.), save every page.
2. Extract the labels to JSON (the script verifies the total unique label count against `.js-labels-count` and fails fast if any page is missing):

   ```bash
   node src/extract-labels-from-org-defaults.ts page1.html page2.html > labels.json
   ```

   (Or `extract-labels-from-github-org-defaults page1.html page2.html > labels.json` when installed.)

### 2. Preview changes (dry-run)

Set `GITHUB_TOKEN` and run a dry-run sync to preview planned creates and updates without mutating GitHub:

```bash
export GITHUB_TOKEN="$(gh auth token)"
node src/define-labels.ts --org <org> labels.json
```

(Or `define-github-labels --org <org> labels.json` when installed.)

### 3. Apply changes

Re-run with `--apply` to create missing labels and update mismatched ones:

```bash
node src/define-labels.ts --org <org> --apply labels.json
```

## Authentication & Reconciliation Rules

- **Authentication**: Reads `GITHUB_TOKEN` from the environment (it never shells out to `gh`).
  To create or update labels with `--apply`, the token needs **Issues** write or **Pull requests** write access on the target repositories (see GitHub's [label endpoint permissions](https://docs.github.com/en/rest/issues/labels#create-a-label)).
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
