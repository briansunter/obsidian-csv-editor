# First row is always treated as the header

> **Superseded by [ADR 0009 — Global header mode setting (`firstRowIsHeader`)](./0009-global-header-mode-setting.md).**
> The "always, no toggle" stance below is now configurable via the global `firstRowIsHeader` setting (default `true`, preserving this ADR's default). 0009 supersedes only the "no opt-out" point; the trade-off analysis here remains the rationale for the default. Kept for history.

`parseCSV` splits the parsed matrix into `{ headers: matrix[0], rows: matrix.slice(1) }` and the entire UI is built around the header being editable as a separate concept (the **Rename column** toolbar action, column reordering by header). There is no setting for "this CSV has no header row," and the typed value path assumes headers are strings.

Trade-off: opening a CSV whose first row is data (server log dumps, raw sensor exports, numeric-only files, GTFS-style transit feeds) presents that row as the column names. The user can rename them, but the typed first row is still consumed as a header — it can only be recovered by reading the file in another tool.

This is accepted because the realistic content of a CSV in an Obsidian vault is user-curated data with headers — Goodreads library exports, Letterboxd watchlists, expense logs, contact lists, music libraries — not raw machine output. A toggle for "no header" would double the surface area of the parser, the column model, the rename UI, the sort logic, and the round-trip serialisation, in exchange for files that arguably belong in a different tool.

## When this should be reconsidered

If users start surfacing concrete no-header use cases for vault-stored CSVs (e.g. a `.scratch/no-header-csvs/` issue with several real files), revisit. The fix at that point is a per-file setting (stored in `data.json` keyed by vault path) rather than a global one — most files in the vault still have headers, and the no-header case is the exception.

## Implication

Anywhere the code touches "row 0", treat it as a *named row* (the header), not just "the first data row." The distinction is load-bearing — collapsing them is the regression this ADR exists to prevent.
