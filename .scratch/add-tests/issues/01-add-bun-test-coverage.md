# Add `bun test` coverage for parser, clipboard, and grid state

Status: ready-for-human

The repo has no automated tests today. Manual testing in a real vault is the only safety net, which makes the upcoming parser swap (`.scratch/replace-csv-parser/`) and the planned undo/redo work (`.scratch/undo-redo/`) high-risk. Add `bun test` coverage for the parts where regressions would be silent.

## Setup

- Add `"test": "bun test"` and `"test:coverage": "bun test --coverage"` to `package.json` scripts.
- Tests live under `tests/` at the repo root (matching the `obsidian-data-editor` and `obsidian-schema` sibling repos' convention).
- Use a `mocks/obsidian.ts` shim if any module under test transitively imports from `obsidian`; pure utility modules (`csvParser.ts`, `clipboardUtils.ts`) shouldn't need it.
- Run on CI? No CI today — leaving CI setup out of scope. `bun test` should pass locally as the contract.

## Coverage areas

### `csvParser.ts` — round-trips

**This is the most important coverage, because it gates the parser-library swap.** A test fixture set of real-world CSVs should `parse → serialize → bytes-identical` (or document the exact transformations applied).

Fixtures to cover:

- Simple comma-delimited with headers (`a,b\n1,2\n`)
- Quoted fields containing commas (`a,b\n"hello, world",2\n`)
- Escaped quotes (`a,b\n"she said ""hi""",2\n`)
- Embedded newlines in quoted fields (`a,b\n"line1\nline2",2\n`)
- Trailing newline vs no trailing newline (preserve which one the source had — currently unclear from the parser code)
- `\r\n`, `\n`, and `\r` line endings (preserve the source style)
- Semicolon, tab, and pipe delimiters
- Empty file
- Headers-only (no data rows)
- Single row of data (no header? — wait, ADR 0006 says first row is always header)
- A 10k-row CSV (performance smoke; not a regression test, just an upper bound)

### `clipboardUtils.ts` — TSV interop (ADR 0008)

- Round-trip: `cellsToTsv([[a, b], [c, d]])` then `tsvToCells(...)` returns the same matrix.
- Cells containing tabs are quoted; quoted-tab round-trips through both directions without splitting.
- Cells containing newlines are quoted; quoted-newline round-trips.
- A paste from Excel-formatted clipboard data (which uses `\r\n` between rows) parses correctly.
- Pasting a 1×N strip grows rows; pasting an N×M block fills the grid starting at the active cell, growing rows as needed.

### Header behaviour (ADR 0006)

Once the React grid state is testable (a small extraction may be needed in `CSVEditorApp.tsx`), cover:

- Rename column updates `headers[i]` but not any data row.
- Insert column adds a `""` header and inserts an empty cell into every row at the same index.
- Delete column removes the header and the column from every row.
- Add row inserts an empty row of `headers.length` empty strings.

### Sort indirection (ADR 0004)

- Click-sort produces a display order; the underlying `rows` array is unchanged.
- Edit while sorted: the edit lands at the correct on-disk row, *not* at the displayed row's array position.
- Toggling sort off restores display order to match disk.

### Round-trip regression catcher

A single test that parses every file under `tests/fixtures/`, serialises, and asserts no diff. Add new failing files as `tests/fixtures/*.csv` whenever a real-world CSV breaks the round-trip. This becomes the corpus the parser-library swap must satisfy before merging.

## Acceptance

- `bun test` runs from a clean checkout and passes.
- The parser-swap issue (`.scratch/replace-csv-parser/issues/01-...`) is updated to require this test suite as a precondition.
- A new `tests/fixtures/README.md` explains the corpus convention.

## Out of scope

- UI / interaction tests for the React grid (Playwright or similar) — too heavy for what this gains today. Manual testing in a vault remains the UI strategy.
- Performance benchmarks (the 10k-row smoke test is the only bound).
- Mocking `react-data-grid` itself — test the data layer, not the rendering library.

## Comments

<!-- 2026-07-14 -->
Status moved to `ready-for-human`: the test harness this issue asked for is now implemented and in the tree, pending human verification/closure.

- The runner is **Vitest**, not `bun test` — `package.json` exposes `test`, `test:unit`, `test:browser`, `test:types`, `test:coverage`. (`bun test` would not drive the Vitest/JSDOM/Playwright setup the suite needs.)
- Unit tests cover the parser, clipboard, grid, history, and save-coordination layers under `tests/unit/`; grid interactions are covered under `tests/component/` and `tests/browser/` (Chromium via Playwright). Current baseline: 296 tests passing across 6 files.
- The **round-trip regression catcher** this issue called "the most important coverage" is codified in `tests/unit/csvParser.test.ts` (semantic parse → serialize preservation, with byte-identical assertions for canonical input, including all three EOL styles, trailing-newline preservation, BOM, and the four delimiters). Redundant optional quoting is intentionally canonicalized and documented in `README.md` / `CONTEXT.md`. Coverage thresholds (lines/functions/statements 95%, branches 90%) are enforced via `vitest.config.ts` and run in CI.
- CI (`.github/workflows/lint.yml`) now runs build, lint, `test:types`, unit/component tests, coverage, and the browser suite.
- Header behaviour is now partly governed by the global `firstRowIsHeader` setting (ADR 0009) — the acceptance bullet assuming ADR 0006's unconditional header is superseded.
