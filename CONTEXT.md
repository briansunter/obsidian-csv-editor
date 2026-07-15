# CSV Editor

An Obsidian plugin that registers a spreadsheet-style view for `.csv` files. The product is a **file editor**, not a spreadsheet (ADR 0007) — every cell is a value, what you see is what's on disk. Most vocabulary is borrowed from spreadsheet UIs; the terms below are the ones with meanings specific to this plugin.

## Language

**Cell**:
A single editable string at a given (display) row and (display) column. Cells are always strings on disk — the plugin does no type inference.
_Avoid_: Field, value (overloaded: a **Cell**'s value is the string; "value" alone is ambiguous).

**Row** / **Column**:
The two axes of the grid. Both have a _display_ identity (what you see) and a _storage_ identity (the array index on disk). See **Display order vs storage order**.
_Avoid_: Record (suggests typed schema — we have none).

**Header**:
A file's optional row at storage index `0`. Whether a file has a **Header** is governed by the global `firstRowIsHeader` setting (default `true`; ADR 0009, which supersedes the "always" stance of ADR 0006). When the setting is on, the first row's cells _are_ the column names and the **Header** is editable via the **Rename column** toolbar action, not by clicking row 0 of the grid. When the setting is off, _no_ data row is consumed as a header — every row is data, the grid shows auto-generated column names ("Column N"), and serialization omits the header line.
_Avoid_: Title, name, first row (each loses the distinction between header-as-row and header-as-API).

**Active cell**:
The single cell with input focus. Keyboard navigation moves the **Active cell**; typing starts an edit there.
_Avoid_: Focused cell, current cell, selected cell (the last is reserved for **Range**).

**Range**:
A rectangular contiguous selection of **Cells**, used for copy / cut / paste and bulk delete. Always axis-aligned; non-rectangular selection is not supported.
_Avoid_: Selection (without "range") — too generic; we say _range_ even for a single cell selected via Shift+click.

**Delimiter**:
The single character used to separate fields when reading and writing the file on disk. One of `,`, `;`, `\t`, `|` — chosen per-plugin in settings, not per-file. The default is **Auto-detect**, which sniffs the file and resolves to one of those four (falling back to `,`). Distinct from the **TSV clipboard** separator, which is unconditionally `\t`.
_Avoid_: Separator, sep (ambiguous with clipboard vs file).

**Auto-save**:
The default save mode (ADR 0002). Changes are debounced 300ms after the last keystroke, then written via `app.vault.modify`. Can be disabled in settings, in which case **Save** is a toolbar action. **Auto-save** is the contract that "what you typed is on disk" — **Undo/Redo** extends this contract by rewriting the file on undo, not just the in-memory grid.
_Avoid_: Save-on-blur, save-as-you-type (each implies different semantics).

**Undo / Redo**:
An in-memory history of grid snapshots (`src/history.ts`, cap 100) across state-changing operations — cell edits, header renames, row/column insert/delete, paste, clear. Cmd/Ctrl+Z undoes; Cmd/Ctrl+Shift+Z (or Y) redoes. One paste or one column delete is a single step. Undoing across an auto-save rewrites the file so disk follows the user's logical state; the history is per-file and dropped on close (not persisted). Sorting is _not_ on the stack — it is view-only (ADR 0004). Tracked from `.scratch/undo-redo/`, now shipped.
_Avoid_: History (the internal stack — prefer "undo/redo" in user-facing copy).

**Display order** / **Storage order**:
The grid's row order may differ from the file's row order while a sort is active. **Storage order** is what's on disk; **Display order** is what the user sees. Per ADR 0004, editing while sorted writes to **Storage order** — the **Display order** is purely a view concern.
_Avoid_: Sort order, sorted rows (each conflates the two).

**Round-trip preservation**:
The property that parsing and re-serializing unchanged data preserves its cell contents and structural file metadata: the resolved delimiter, EOL style (`LF`, `CRLF`, or `CR`), trailing-newline presence, UTF-8 BOM, and jagged row widths. Serialization canonicalizes optional quotes around plain fields, so byte identity is guaranteed for canonical input but not for redundant quoting. The test harness in `tests/unit/csvParser.test.ts` codifies this. Anything that changes cell contents or structural metadata without an explicit lossiness decision is a regression.
_Avoid_: Idempotent, lossless (round-trip is the precise term — operations are the round).

**TSV clipboard**:
The clipboard payload format. Always tab-separated values regardless of the file's **Delimiter** (ADR 0008). Cells containing tabs or newlines are RFC 4180-quoted so copy/paste through external apps (Excel, Numbers, Sheets) round-trips losslessly.
_Avoid_: System clipboard (ambiguous), CSV clipboard (wrong — it's TSV, not CSV-shaped).

## Relationships

- When `firstRowIsHeader` is on, a CSV file is `Header` + N `Rows`; when it is off, every storage row is a data **Row** and the header line is omitted on serialization. Rows may be jagged on disk; the grid width is the widest row/header, unchanged row field counts are preserved, and explicit column operations widen rows consistently. **Insert row** adds a row of the current grid width.
- The grid renders one **Cell** per (**Display row**, **Column**) intersection. **Active cell** is at most one position; **Range** is zero or one rectangle.
- A copy / cut targets the **Range** (or the **Active cell** if no **Range**); the payload is **TSV clipboard** format; pasting fills cells starting at the **Active cell** in **Display order**, growing **Rows** as needed (in **Storage order**).
- A sort operation changes the mapping from **Display order** to **Storage order**; it does _not_ touch the on-disk file. **Auto-save** does not fire on sort.

## Example dialogue

> **Dev:** "If I open a file, click a column header to sort descending, then edit the cell that's now visually at row 0 — which on-disk row gets the edit?"
> **Domain expert:** "The on-disk row whose **Storage order** index is whatever the sorted view is showing at **Display order** 0 — not storage index 0. Sort is view-only (ADR 0004), so the edit follows the indirection. The header row at storage index 0 is unchanged because the header isn't part of the sortable rows."
>
> **Dev:** "What if the user copies a 3×4 range and pastes into Excel?"
> **Domain expert:** "They get tab-separated text, even if the source file uses pipes. Excel's clipboard expects TSV (ADR 0008); matching the file's **Delimiter** would mean Excel sees the whole row as one cell. We always speak TSV on the clipboard."
>
> **Dev:** "If the user opens a CSV with no header row — a server log dump, say — what happens?"
> **Domain expert:** "That depends on the **firstRowIsHeader** setting (ADR 0009, superseding the old 'always a header' stance of ADR 0006). With the default on, the first data row is consumed as the **Header** — it can be renamed but not recovered as data. With the setting off, no row is consumed as a header: every row is data, the grid shows generated column names, and re-saving no longer eats the first row. The default is on because vault CSVs are almost always user-curated data with headers."

## Flagged ambiguities

- "Row" is used for both a **Display row** (what's at grid Y position N) and a **Storage row** (what's at `rows[N]` on disk). Qualify when the distinction matters — most user-facing copy says "row" and means **Display row**; most parser/serialise code means **Storage row**.
- "Header" can mean the **Header** (storage row 0) or the column-header _cell_ (one position within the header row). The latter is rare in code; prefer "header cell" if you need to disambiguate.
- "Save" can mean **Auto-save** (the default) or the manual **Save** action (when auto-save is off). The toolbar button is `Save`; the contract is the same regardless of trigger.
