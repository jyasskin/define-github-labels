# 3. Run Native TypeScript on Node.js 26 LTS

Date: 2026-11-22

## Context

`sync-github-org-labels` is a standalone CLI tool.
We want static type safety across HTML parsing, JSON validation, and repository synchronization without maintaining a separate compiled output directory or third-party runtime loader.

## Considered Options

- **Python 3** — Can run simple scripts without a build step, but lacks an official GitHub SDK comparable to Node's ecosystem and still requires a virtual environment and external typechecker (`mypy` or `pyright`) once third-party HTML/validation libraries and static types are added.
- **Plain JavaScript ESM (`.mjs`)** — Runs directly in Node without compilation, at the cost of either losing static types or writing verbose JSDoc `@ts-check` annotations.
- **Compiled TypeScript (`tsc` build output or `tsx`)** — Supports non-erasable TypeScript constructs, but introduces generated `dist/` artifacts that can drift from source or adds a third-party runtime loader dependency.
- **Node.js 26 LTS native TypeScript** — Executes `.ts` files directly via built-in type stripping while checking types statically with `tsc --noEmit`.

## Decision

Run `.ts` files directly on Node.js 26 LTS (`>=26.0.0` in `.nvmrc` and `package.json`) with `typescript` and `@types/node` as `devDependencies` solely for `tsc --noEmit` typechecking.
Configure `tsconfig.json` with `noEmit: true`, `erasableSyntaxOnly: true`, `verbatimModuleSyntax: true`, and `allowImportingTsExtensions: true`, and guard CLI entrypoints with `import.meta.main`.

## Consequences

Node's built-in type stripping ignores `tsconfig.json` and does not check types at runtime, so type errors are only caught when running `tsc --noEmit`.
