# 13. Scope Zod to JSON Label Object Validation

Date: 2026-11-22

## Context

`parse-default-labels` and `sync-org-labels` validate two different kinds of inputs: untrusted JSON label objects (`{ name, color, description, ... }`, which may also carry unknown properties from external catalogs) and top-level CLI/environment strings or outer JSON arrays.

## Considered Options

- **Manual `typeof` and property guards everywhere** — Requires repetitive structural checks and keeping separate TypeScript interfaces in sync by hand.
- **Use `zod` everywhere (top-level strings, `z.array(...).min(1)`, and label objects)** — Tried during refactoring, but wrapping top-level string validators and `Array.isArray` / `data.length === 0` checks in Zod added net code and custom-error plumbing without simplifying callers.
- **Use `zod` only for `LabelSpecSchema` (`z.object(...)`) and plain TypeScript for top-level strings and arrays** — Uses Zod where structural object parsing, unknown-key stripping, and type inference pay off, while keeping scalar and array checks direct.

## Decision

Use `zod` solely in `src/label-types.ts` via `LabelSpecSchema` (`z.object(...)`), inferring `LabelSpec` and `RawLabelSpecInput` from the schema, stripping unknown object properties, normalizing hex colors, and defaulting nullish descriptions to `""`.
Check `Array.isArray(data)` and `data.length === 0` directly in `parseLabelSpecs`, and validate top-level CLI and environment strings with plain TypeScript functions.

## Consequences

Stripping unknown properties in `LabelSpecSchema` lets external JSON catalogs with extra metadata fields work unmodified, at the cost of silently ignoring misspelled optional keys (such as `desc` instead of `description`, which defaults to `""`).
