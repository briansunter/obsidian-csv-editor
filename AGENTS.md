# CSV Sheet Editor — agent notes

This is an Obsidian community plugin that registers a custom view for `.csv` files and edits them in a spreadsheet grid.

## Project layout

```
src/
  main.ts            # Plugin entry — registers the view and settings tab
  csvView.tsx        # FileView that renders the React app into the leaf
  CSVEditorApp.tsx   # Grid component (react-data-grid wrapper)
  csvParser.ts       # RFC 4180 parse / serialize + delimiter sniffing
  clipboardUtils.ts  # Range / TSV helpers for copy/paste
  gridUtils.ts       # Tab navigation, row rebuild, cell-position helpers
  history.ts         # Undo/redo snapshot stack (cap 100)
  saveCoordinator.ts # Serializes onSave calls so the latest edit always wins
  settings.ts        # Settings tab + defaults
manifest.json        # Obsidian plugin manifest
versions.json        # version → minAppVersion map
esbuild.config.mjs   # Bundler config
```

Bundle output is `main.js` at the repo root. It is gitignored. Pushing a tag that equals the manifest version (no `v` prefix) runs `.github/workflows/release.yml`, which re-runs the gate, attests, and attaches `main.js`, `manifest.json`, and `styles.css` to the GitHub release.

## Tooling

- **Package manager: Bun.** Use `bun install`, `bun run dev`, `bun run build`. Do not commit `package-lock.json`.
- **Bundler: esbuild** via `esbuild.config.mjs`.
- **Lint: ESLint** with `eslint-plugin-obsidianmd`. Run `bun run lint`. A `no-restricted-imports` rule actively bans Node built-ins and `electron` from `src/` (ADR 0005); build scripts (`esbuild.config.mjs`, `version-bump.mjs`) are exempt via `globalIgnores`.
- **Types: strict TypeScript.** `bun run build` type-checks `src/`; `bun run test:types` type-checks `tests/` + vitest configs.
- **Tests: Vitest.** Unit/component tests under `tests/` and a Chromium browser suite (`tests/browser/`).

### Common commands

```bash
bun install
bun run dev          # watch + rebuild
bun run build        # type-check src/ + production bundle
bun run lint
bun run test         # default unit + component suite
bun run test:unit    # unit + component
bun run test:browser # browser suite (Chromium via Playwright)
bun run test:types   # type-check tests + vitest configs
bun run test:coverage
```


## Plugin lifecycle

`main.ts` is intentionally tiny: it loads settings, registers the view (`registerView` + `registerExtensions(["csv"], ...)`), and adds the settings tab. Grid behavior lives in `CSVEditorApp.tsx`; file lifecycle and serialized-save coordination live in `csvView.tsx` and `saveCoordinator.ts`.

The view (`csvView.tsx`) is a `FileView` that mounts a React root in `contentEl`. On `onLoadFile` it reads the file content, mounts `CSVEditorApp`, and passes an `onSave` callback that writes back via `app.vault.process` (rejecting the write if the disk diverged from the last known content). On `onUnloadFile` it unmounts the React root.

## Conventions

- Keep `main.ts` minimal — lifecycle only.
- Bundle everything into `main.js`; no unbundled runtime deps.
- No Node/Electron APIs (`isDesktopOnly: false`).
- Use `this.register*` helpers anywhere a listener / interval is created so unload is clean.
- Persist settings via `loadData()` / `saveData()`.
- Stable command + view IDs; never rename `csv-editor` (the view type / plugin id) once released.
- Sentence case for UI strings.

## Manifest rules

- `id`, `version` (SemVer, no `v` prefix), `minAppVersion`, `description`, `isDesktopOnly` are required.
- Bump `version` in `manifest.json` and add an entry to `versions.json` for any release. The release tag must equal the version exactly.

## Testing manually

1. `bun run build`
2. Copy `main.js`, `manifest.json`, `styles.css` into `<TestVault>/.obsidian/plugins/csv-editor/` (or symlink the repo there).
3. Reload Obsidian, enable **CSV Sheet Editor** under Community plugins.
4. Open any `.csv` file.

## Don't

- Don't add network calls — this plugin is local-only.
- Don't introduce a different package manager or bundler unless the user asks.
- Don't commit `main.js`, `node_modules/`, or `data.json`.
- Don't rename the plugin `id` (`csv-editor`) or view type (`VIEW_TYPE_CSV_EDITOR`).

## References

- Obsidian API: <https://docs.obsidian.md>
- Plugin guidelines: <https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines>
- react-data-grid: <https://github.com/adazzle/react-data-grid>

## Agent skills

### Issue tracker

Issues live as local markdown files under `.scratch/<feature-slug>/` in this repo. See `docs/agents/issue-tracker.md`.

### Triage labels

Canonical defaults: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.
