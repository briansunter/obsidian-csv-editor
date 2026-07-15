# Not a spreadsheet: no formulas, no computed cells

The plugin is a CSV *file editor* — every cell is a value, what you see is what's on disk. There are no formulas, no `=SUM(A1:A10)`, no dependency graph, no recomputation. Users who need spreadsheet semantics use Excel, Numbers, or Google Sheets and import / export CSVs from there.

This is a deliberate scope boundary. Adding formulas pulls in: a formula parser, an evaluation engine, a circular-dependency detector, error states (`#REF!` / `#VALUE!`), cell-typing beyond "string", recalculation order, and a way to represent computed-cell values on disk (CSV has no native concept of "this cell is a formula"). Each of those changes the data model in irreversible ways.

The grid UI looks spreadsheet-y because that's the best way to render a CSV. The product is not.

## What *is* in scope (just not built)

**Undo / redo across cell edits.** This is now shipped as an in-memory, per-file history stack capped at 100 snapshots (`src/history.ts`). Auto-save can still commit a misclick quickly, but Cmd/Ctrl+Z restores the prior grid state and rewrites the file; the history is dropped when the view closes. This remains a value-editing feature and does not violate this ADR.

## Implication

When a contributor proposes "let's add cell references", "let's add computed columns", or "let's auto-detect numeric columns and sum them in a footer row", that proposal needs a new ADR superseding this one — not a casual feature. The product line between "edit the file" and "compute new values" is the load-bearing distinction.

Allowed adjacent features (do not violate this ADR):
- Sorting (already shipped, view-only — ADR 0004)
- Filtering (would be view-only by the same logic)
- Column type hints for *display only* (e.g. right-align numeric-looking columns) — no parsing into typed values
- Find / replace
- Undo / redo

Disallowed without a superseding ADR:
- Formula evaluation
- Computed / derived columns
- Cross-sheet references
- Pivot tables
- Any feature where the saved CSV's bytes differ from what the user typed in cells
