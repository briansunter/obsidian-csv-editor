# Mobile compatibility is a hard constraint, not a preference

The plugin must run on iOS and Android Obsidian. `manifest.json` has `isDesktopOnly: false` and is locked there. `src/` code uses only browser-safe APIs — no `node:*` imports, no `electron` calls, no child processes, no filesystem access outside Obsidian's vault API (`app.vault.*`). Every dependency added to `src/` must execute in a sandboxed browser context.

This is recorded as a *constraint* rather than a *choice* because it shapes everything downstream:

- The CSV parser library swap (`.scratch/replace-csv-parser/`) must pick a browser-only package. `papaparse` qualifies; `csv-parse` (uses streams) does not without bundling `readable-stream`; anything that calls `node:fs` is out.
- Future features that might reach for a child process (semantic CSV operations, external tools) cannot be added without flipping `isDesktopOnly` to `true`, which is a separate ADR — not a casual choice.
- Build externals in `esbuild.config.mjs` include `...builtinModules`, so a stray `node:fs` import fails to bundle. This is passive enforcement; the active enforcement (an ESLint rule that blocks the import at lint time) is tracked in `.scratch/enforce-mobile-compat/`.

Compare to `obsidian-insights`, which is explicitly desktop-only because the QMD CLI needs child processes — that's recorded as a load-bearing trade-off in *that* repo's ADR 0002. Here, the mobile audience (iOS / iPad users editing data files in vaults) is large enough that giving it up would be a regression.

## What "mobile-compatible" still doesn't cover

- **Touch UX is a separate concern.** Right-click context menu, keyboard shortcuts, range-drag selection — all assume desktop input today. Mobile-specific UX needs verification and possibly long-press / touch handlers. Tracked in `.scratch/mobile-ux-verification/`.
- **Performance.** Large CSVs on mobile (a 50k-row Goodreads export on an iPhone) have not been profiled.

## Implication

When evaluating any new dependency or API: if the answer to "does this work in a browser tab?" is anything other than "yes," it needs an explicit `isDesktopOnly: true` ADR superseding this one. The default for `src/` is browser-only; mobile is the contract, not the bonus.
