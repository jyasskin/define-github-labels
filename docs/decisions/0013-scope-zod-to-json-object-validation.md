# 13. Scope Zod to JSON Label Object Validation

Date: 2026-11-22
Updated: 2026-11-28

## Context

`extract-labels-from-org-defaults` and `define-labels` validate two different kinds of inputs: structured label objects and arrays (`{ name, color, description, ... }`, from external JSON files or GitHub REST API responses) and top-level CLI/environment strings.

## Considered Options

- **Manual `typeof` and property guards everywhere** — Requires repetitive structural checks and keeping separate TypeScript interfaces in sync by hand.
- **Use `zod` everywhere, including top-level CLI and environment strings** — Wrapping standalone string validators (`validateOrgName`, `readGitHubToken`) in Zod added net code and custom-error plumbing without simplifying callers.
- **Use `zod` only for `LabelSpecSchema` (`z.object(...)`) and plain TypeScript for top-level arrays** — Previously used in `parseLabelSpecs` with manual `Array.isArray` and `data.length === 0` checks, but duplicated array validation once `z.array(LabelSpecSchema)` was also used to normalize GitHub API label responses.
- **Use `zod` for label objects and arrays (`LabelSpecSchema` / `z.array(LabelSpecSchema)`) and plain TypeScript for top-level strings** — Uses Zod where structural parsing, unknown-key stripping, normalization, and type inference pay off, while keeping scalar checks direct.

## Decision

Use `zod` for `LabelSpecSchema` (`z.object(...)`) and `z.array(LabelSpecSchema)` in `src/label-types.ts` (`parseLabelSpecs`) and `src/define-labels.ts` (normalizing `issues.listLabelsForRepo` responses), inferring `LabelSpec` from the schema, stripping unknown object properties, normalizing hex colors, and defaulting nullish descriptions to `""`.
Validate top-level CLI and environment strings with plain TypeScript functions.

## Consequences

Stripping unknown properties in `LabelSpecSchema` lets external JSON catalogs with extra metadata fields work unmodified, at the cost of silently ignoring misspelled optional keys (such as `desc` instead of `description`, which defaults to `""`).
