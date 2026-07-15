# Enforce mobile compatibility via ESLint rule

Status: ready-for-human

Per ADR 0005, `src/` must not import from Node built-ins or `electron`. Today this is passively enforced (`esbuild.config.mjs` lists `...builtinModules` as externals, so a stray `node:fs` import fails to bundle). Add active enforcement at lint time so the failure surfaces immediately, not at build.

## Changes

### `eslint.config.mjs` (or root eslint config)

Add a rule that bans imports of Node built-ins and `electron` from `src/`:

```js
import { builtinModules } from "node:module";

// ...inside the relevant `files: ["src/**/*.{ts,tsx}"]` block:
{
  rules: {
    "no-restricted-imports": ["error", {
      paths: [
        ...builtinModules.flatMap((m) => [
          { name: m, message: "Node built-ins are not available on Obsidian mobile (ADR 0005)." },
          { name: `node:${m}`, message: "Node built-ins are not available on Obsidian mobile (ADR 0005)." },
        ]),
        { name: "electron", message: "Electron is desktop-only; this plugin must run on mobile (ADR 0005)." },
      ],
    }],
  },
}
```

Exception: `esbuild.config.mjs`, `version-bump.mjs`, and anything under `scripts/` are build-time only — exempt them.

### `package.json`

Confirm `bun run lint` already calls `eslint .`. No script change needed.

### CI (if any)

If CI is added later, `bun run lint` should be part of the gate. (No CI file in the repo today, so this is forward-looking.)

## Acceptance

- A new file that does `import { readFileSync } from "node:fs"` fails `bun run lint`.
- A new file that does `import { app } from "electron"` fails `bun run lint`.
- `esbuild.config.mjs` and other build scripts are unaffected.
- The error message points at ADR 0005 so future contributors know *why*.

## Out of scope

- Banning specific browser APIs that exist but are mobile-flaky (e.g. `Clipboard.read`). Lint can't enforce runtime behaviour; that's the mobile-UX verification issue.
- Vendor-prefixed or vendor-specific Web APIs.

## Comments

<!-- 2026-07-14 -->
Status moved to `ready-for-human`: the ESLint enforcement this issue asked for is now implemented and in the tree, pending human verification/closure.

- `eslint.config.mts` adds a `no-restricted-imports` rule scoped to `src/**/*.{ts,tsx}` that bans every Node built-in (both bare and `node:`-prefixed) plus `electron`, each with an ADR 0005 message.
- Verified against the acceptance criteria: a `node:fs` import and an `electron` import in `src/` both fail `bun run lint`; build scripts (`esbuild.config.mjs`, `version-bump.mjs`) remain exempt via `globalIgnores`.
- CI now runs `bun run lint` as part of the gate (`.github/workflows/lint.yml`).
