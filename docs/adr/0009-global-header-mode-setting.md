# Global header mode setting (`firstRowIsHeader`)

Status: Accepted. Supersedes [ADR 0006 — First row is always treated as the header](./0006-first-row-is-header.md).

ADR 0006 recorded that *every* CSV is treated as having a header (the first row is consumed as the column names, with no opt-out). That is now **configurable** via a single global setting: `firstRowIsHeader` (settings.ts, default `true`).

This keeps the 0006 default — vault CSVs are almost always user-curated data with headers — while giving users an explicit escape hatch for the documented edge case (server log dumps, raw sensor exports, numeric-only files, GTFS-style feeds) that 0006 said should be reopened as a real need. The setting is global (per-plugin, stored in `data.json`), not per-file, matching the existing **Delimiter** setting's granularity.

## Behaviour (as implemented)

- `firstRowIsHeader: true` (default) — ADR 0006 behaviour. `parseCSV` returns `{ headers: matrix[0], rows: matrix.slice(1) }`; the header row is editable via **Rename column**; serialization emits the header line first.
- `firstRowIsHeader: false` — `parseCSV` returns `{ headers: [], rows: matrix }`: **no data row is consumed as a header**, every row is data. The grid shows auto-generated column names ("Column N"); serialization emits only the data rows (no header line). See `src/csvParser.ts` (`parseCSV` / `serializeCSV`) and `src/CSVEditorApp.tsx`.

Because the header line is skipped on both parse and serialize when the setting is off, opening a headerless file and re-saving it round-trips (the first row is no longer eaten). This is the regression ADR 0006 warned about ("the typed first row is still consumed as a header"), now fixed by giving the user the toggle 0006 said would be added when concrete no-header use cases appeared.

## Why global, not per-file

0006 suggested a per-file setting "if users start surfacing concrete no-header use cases." We chose global first because:

- The setting is consistent with the existing global **Delimiter** / **Auto-save** / **Column resizing** settings — one settings tab, one mental model.
- Per-file metadata would need a storage location (`data.json` keyed by vault path) and UI to set it per file, which is a larger surface for a toggle most users never touch.
- A user who opens headerless CSVs usually opens a *class* of them (all logs, all exports) — a global default serves that class.

The forward path to per-file (if needed) is additive: store an override map keyed by vault path and let it fall back to the global setting. Nothing in this ADR blocks that.

## Relationship to ADR 0006

0006's load-bearing implication still holds anywhere the code touches "row 0": when `firstRowIsHeader` is true, row 0 is a *named row* (the header), not just "the first data row." The distinction between header-as-row and header-as-API is preserved. 0006 is superseded only on the "always / no toggle" point; its analysis of the trade-off remains the rationale for the default.

## Implication

When evaluating "should this CSV have a header?" the answer is "whatever `firstRowIsHeader` says" — defaulting to yes (ADR 0006's stance). Features that assume a header exists (rename, sort, round-trip header emission) must consult the setting; they must not hard-code "first row is the header."
