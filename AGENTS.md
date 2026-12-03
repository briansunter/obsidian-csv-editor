Work in this checkout and verify the change locally.

- Gate: `bun run build && bun run lint && bun run test:types && bun run test:coverage && bun run test:browser` (browser suite needs `bunx playwright install --only-shell chromium`).
- Saving must preserve unchanged data byte-for-byte for canonical CSV (delimiter, EOL, BOM, trailing newline, blank lines, jagged rows); writes go through `app.vault.process`.
- Release: set the version in package.json, run `npm_package_version=<ver> bun version-bump.mjs`, commit, and push a tag equal to the version (no `v`). `.github/workflows/release.yml` publishes main.js, manifest.json and styles.css.
