# 15. Reject Control Characters Eagerly Instead of Escaping Output

Date: 2026-11-22
Updated: 2026-11-25

## Context

Untrusted CLI flags, saved HTML pages (including numeric character references such as `&#10;` or `&#27;`), JSON label files, or remote repository label data could contain C0 (`U+0000`–`U+001F`), DEL (`U+007F`), or C1 (`U+0080`–`U+009F`) control characters.
Unchecked control characters risk terminal escape injection in dry-run diffs and error output or corrupted label names and descriptions.

## Considered Options

- **Sanitize all logged and thrown strings on output (`escapeControlChars` / `quoteForLog`)** — Initially implemented in `src/cli-utils.ts`, but meant every log, warning, and error formatter had to defensively escape characters that have no legitimate reason to appear in any input or label data.
- **Rely solely on `LabelSpecSchema` string checks** — Misses CLI arguments, file paths, raw HTML/JSON files, form IDs, `.js-labels-count`, and remote repository labels returned by GitHub.
- **Reject control characters eagerly at every input boundary and drop escaping helpers** — Eliminates control characters once on ingress instead of working around them on output.

## Decision

Replace `escapeControlChars` and `quoteForLog` with `rejectControlChars` and `rejectTextControlChars` in `src/cli-utils.ts`:

- Reject any C0, DEL, or C1 control character (`rejectControlChars`) eagerly on CLI `argv` in both CLIs, file paths, org/repo/URL/token validators, HTML form IDs and `.js-labels-count`, all `LabelSpecSchema` fields (`abort: true` so decoded HTML entities like `&#27;` fail cleanly), and both desired and existing remote repository labels in `planRepoLabelChanges`.
- Reject non-whitespace control characters (`rejectTextControlChars`, allowing `\t`, `\n`, `\r`) immediately when reading input files in `readTextFile` and HTML pages in `parseDefaultLabelsHtml`.
- Format values in error and diff messages directly with `JSON.stringify`.

## Consequences

If a remote repository already contains an existing label with control characters, synchronization aborts rather than printing an escaped diff, and internal errors thrown directly by third-party libraries pass through `writeCliError` verbatim.
