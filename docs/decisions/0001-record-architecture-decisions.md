# 1. Record Living Architecture Decisions in Markdown

Date: 2026-11-22

## Context

Significant design choices, GitHub API constraints, and rejected approaches in `sync-github-org-labels` would otherwise remain scattered across commit history and review discussions.
For a compact (~1,100 LOC) repository, decision records need to stay lightweight, reflect current reality when decisions evolve instead of forcing readers through chains of superseded files, and keep active records separate from unapproved drafts or retired topics.

## Considered Options

### Overall Format

- **Michael Nygard's classic ADRs** — Clean prose and plain Markdown metadata, but lacks a dedicated section for rejected alternatives.
- **MADR v4 (full or minimal with YAML frontmatter and fill-in-the-blank phrasing)** — Explicit `Considered Options` is valuable, but full MADR has too many sections for a small CLI, YAML frontmatter adds metadata overhead without a static site generator, and formulaic option/pros/cons prefixes read unnaturally.
- **Y-Statements (Zimmermann)** — Compresses an entire decision into a single multi-clause sentence, which reads awkwardly and is cramped when citing external API documentation or multi-part rules.
- **Lightweight Markdown combining Nygard prose with `Considered Options` and optional `Consequences`** — Captures context, alternatives, the decision, and any non-obvious caveats in natural prose without frontmatter or template boilerplate.

### Where to Record Status

- **`Status` section in the ADR body only (all files in `docs/decisions/`)** — Keeps file paths stable across transitions, but intermixes unapproved drafts and retired records with active decisions in directory listings.
- **Status token in the filename (`0001-accepted-...` or `accepted-0001-...`)** — Putting status after the number still intermixes non-active files in sorted listings, while prefixing every active filename with `accepted-` adds visual clutter and still breaks links on transitions.
- **Subdirectories for non-active records (`draft/` and `obsolete/`), with status omitted from ADR content** — Restricts `docs/decisions/` to active decisions without filename clutter or an in-file `Status` section that could drift from the file's path.

### Updating Decisions Over Time

- **Immutable, append-only records (`Superseded by ...`)** — Preserves point-in-time snapshots, but forces readers to follow chains of superseded files instead of seeing the current design for a topic in one place.
- **Living records updated in place** — Maintains one authoritative record per active topic, moving a file to `obsolete/` only when the entire topic or subsystem no longer applies.

### Capturing History in Living ADRs

- **Rely on version control alone** — Hides from readers of the file that an earlier approach was already used in this codebase and why we moved away from it.
- **Maintain a separate `History` section** — Duplicates rationale between `History` and `Considered Options`.
- **Move prior decisions into `Considered Options` and add an `Updated` date** — Keeps all rejected and previously used approaches together alongside why we changed course, while `Updated: YYYY-MM-DD` signals that the record changed after initial creation.

## Decision

- Store active ADRs in `docs/decisions/NNNN-kebab-case-title.md` (indexed in `docs/decisions/README.md`), place unapproved proposals in `docs/decisions/draft/NNNN-kebab-case-title.md`, and move retired records (when an entire topic or subsystem no longer applies) to `docs/decisions/obsolete/NNNN-kebab-case-title.md`, creating those subdirectories when needed.
  Omit status from the ADR content itself.
- Format each record with `# N. <Title>`, `Date: YYYY-MM-DD` (plus `Updated: YYYY-MM-DD` beneath `Date` when revised after creation), `Context`, `Considered Options` (grouped into `###` sub-sections when covering multiple independent axes), `Decision`, and an optional `Consequences` section written in natural prose without YAML frontmatter or formulaic prefixes, splitting lines at sentence boundaries.
- Include `Consequences` only to highlight non-obvious consequences, subtle trade-offs, or operational caveats that do not already follow directly from `Considered Options` and `Decision`; omit it otherwise.
- Treat ADRs as living documents: when an accepted decision changes, update the ADR in place, add or update `Updated: YYYY-MM-DD`, and move the prior decision into `Considered Options` noting that it was previously used and why we changed course (with no separate `History` section).

## Consequences

Moving an ADR between `draft/`, `docs/decisions/`, and `obsolete/` changes its path on `main`, breaking external `blob/main` URLs and changing the directory depth of relative links into the repository, though updating accepted decisions in place makes moves to `obsolete/` rare.
