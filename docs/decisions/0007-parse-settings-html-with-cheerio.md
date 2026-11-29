# 7. Parse GitHub Settings HTML with Cheerio

Date: 2026-11-22

## Context

GitHub's `settings/repository-defaults` page embeds default labels inside `<form class="... js-update-label ...">` elements containing `<input>` tags for `label[name]`, `label[description]`, and `label[color]`.
Observed pages vary `<input>` attribute ordering (`value=` before or after `name=`), encode HTML character references (`&#39;`, `&amp;`), place unrelated `<span class="js-labels-count">` / form fragments inside comments, `<script>` JSON payloads, or `<template>` blocks, and nest a delete form preceded by GitHub's dangling-markup defense prefix (`<!-- '"` --><!-- </textarea></xmp> --></option></form><form class="d-inline js-delete-label">`) inside each label update form.

## Considered Options

- **Ad-hoc regular expressions** — Too fragile across reordered attributes, `>` inside quoted attribute values, HTML entities, and spoofed markup in comments or `<script>` blocks.
- **Custom zero-dependency HTML scanner and entity decoder** — Built initially (~332 lines in `src/extract-labels-from-org-defaults.ts`), avoiding runtime dependencies, but accounted for roughly 60% of the parser file, decoded only a small subset of named entities, and required maintaining a custom tokenizer.
- **Non-WHATWG lightweight DOM parsers (`linkedom`, `node-html-parser`) or `jsdom`** — Non-WHATWG parsers risk diverging from browsers on GitHub's unmatched `</option></form>` tags and nested `<form>` markup, while `jsdom` pulls in full browser DOM emulation unnecessary for static extraction.
- **Direct `parse5` AST walk** — Lighter transitive dependency graph than `cheerio`, but requires ~50–60 lines of manual tree walking and class/attribute helpers instead of CSS selectors.
- **`cheerio` (backed by `parse5`)** — Combines full WHATWG HTML5 parsing with concise selector queries.

## Decision

Parse each saved HTML page in `extractLabelsFromOrgDefaultsHtml` using `cheerio` (`load(page.html)`), remove `<template>` nodes (`$('template').remove()`) so template fragments cannot match CSS selectors, check for sign-in pages via `form[action="/session"]` or `<title>`, validate `.js-labels-count`, and extract label inputs from `form.js-update-label`.

## Consequences

Spec-compliant HTML5 parsing maps `&#0;` character references to `U+FFFD` (replacement character) rather than NUL, and extraction remains coupled to GitHub's undocumented `.js-labels-count`, `.js-update-label`, and `label[...]` markup on the web settings page.
