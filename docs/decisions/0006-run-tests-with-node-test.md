# 6. Run Tests with Built-in node:test

Date: 2026-11-22
Updated: 2026-11-27

## Context

Unit and integration tests need to run directly against native `.ts` ESM source files on Node.js 26 LTS without a build step or network access.

## Considered Options

- **`jest` (with `ts-jest` or `@swc/jest`)** — Adds a separate TypeScript transform pipeline and requires experimental VM module flags for native ESM.
- **`vitest`** — Fast and ESM-native, but pulls in Vite/Rollup dependencies and transforms `.ts` files through its own bundler pipeline rather than Node's native TypeScript loader.
- **Built-in `node:test` and `node:assert/strict`** — Ships with Node.js (`node --test`) with zero external packages and runs tests under the exact same runtime loader used in production.

## Decision

Write all test suites in `test/*.test.ts` using `describe` and `it` from `node:test` and `assert` from `node:assert/strict`, executed directly via `node --test 'test/*.test.ts'`.

## Consequences

Running tests through Node's native TypeScript strip-only loader catches Node-specific runtime errors (such as missing `.ts` import extensions or non-erasable TypeScript syntax) that bundler-backed test runners would silently transpile away.
