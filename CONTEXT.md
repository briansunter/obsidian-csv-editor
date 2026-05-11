# CSV Editor

An Obsidian plugin that registers a spreadsheet-style view for `.csv` files. The product is a **file editor**, not a spreadsheet (ADR 0007) — every cell is a value, what you see is what's on disk. Most vocabulary is borrowed from spreadsheet UIs; the terms below are the ones with meanings specific to this plugin.

## Language

**Cell**:
A single editable string at a given (display) row and (display) column. Cells are always strings on disk — the plugin does no type inference.
_Avoid_: Field, value (overloaded: a **Cell**'s value is the string; "value" alone is ambiguous).

**Row** / **Column**:
The two axes of the grid. Both have a *display* identity (what you see) and a *storage* identity (the array index on disk). See **Display order vs storage order**.
_Avoid_: Record (suggests typed schema — we have none).

**Header**:
The single row at storage index `0`. Per ADR 0006, every CSV is treated as having a header — the first row's cells *are* the column names. The **Header** is editable via the **Rename column** toolbar action, not by clicking row 0 of the grid.
_Avoid_: Title, name, first row (each loses the distinction between header-as-row and header-as-API).

**Active cell**:
The single cell with input focus. Keyboard navigation moves the **Active cell**; typing starts an edit there.
_Avoid_: Focused cell, current cell, selected cell (the last is reserved for **Range**).

**Range**:
A rectangular contiguous selection of **Cells**, used for copy / cut / paste and bulk delete. Always axis-aligned; non-rectangular selection is not supported.
_Avoid_: Selection (without "range") — too generic; we say *range* even for a single cell selected via Shift+click.

**Delimiter**:
The single character used to separate fields when reading and writing the file on disk. One of `,`, `;`, `\t`, `|` — chosen per-plugin in settings, not per-file. Distinct from the **TSV clipboard** separator, which is unconditionally `\t`.
_Avoid_: Separator, sep (ambiguous with clipboard vs file).

**Auto-save**:
The default save mode (ADR 0002). Changes are debounced 300ms after the last keystroke, then written via `app.vault.modify`. Can be disabled in settings, in which case **Save** is a toolbar action. **Auto-save** is the contract that "what you typed is on disk" — undo/redo (`.scratch/undo-redo/`) must extend this contract by rewriting the file on undo, not just the in-memory grid.
_Avoid_: Save-on-blur, save-as-you-type (each implies different semantics).

**Display order** / **Storage order**:
The grid's row order may differ from the file's row order while a sort is active. **Storage order** is what's on disk; **Display order** is what the user sees. Per ADR 0004, editing while sorted writes to **Storage order** — the **Display order** is purely a view concern.
_Avoid_: Sort order, sorted rows (each conflates the two).

**Round-trip preservation**:
The property that opening, doing N read-only operations (including sort), and closing produces a file with bytes identical to the original. The test harness in `.scratch/add-tests/` codifies this. Anything that breaks round-trip without a `lossiness`-style signal is a regression.
_Avoid_: Idempotent, lossless (round-trip is the precise term — operations are the round).

**TSV clipboard**:
The clipboard payload format. Always tab-separated values regardless of the file's **Delimiter** (ADR 0008). Cells containing tabs or newlines are RFC 4180-quoted so copy/paste through external apps (Excel, Numbers, Sheets) round-trips losslessly.
_Avoid_: System clipboard (ambiguous), CSV clipboard (wrong — it's TSV, not CSV-shaped).

## Relationships

- A CSV file is `Header` + N `Rows`, each of `headers.length` `Cells`. **Insert column** widens every **Row** including the **Header**; **Insert row** adds a row of `headers.length` empty **Cells**.
- The grid renders one **Cell** per (**Display row**, **Column**) intersection. **Active cell** is at most one position; **Range** is zero or one rectangle.
- A copy / cut targets the **Range** (or the **Active cell** if no **Range**); the payload is **TSV clipboard** format; pasting fills cells starting at the **Active cell** in **Display order**, growing **Rows** as needed (in **Storage order**).
- A sort operation changes the mapping from **Display order** to **Storage order**; it does *not* touch the on-disk file. **Auto-save** does not fire on sort.

## Example dialogue

> **Dev:** "If I open a file, click a column header to sort descending, then edit the cell that's now visually at row 0 — which on-disk row gets the edit?"
> **Domain expert:** "The on-disk row whose **Storage order** index is whatever the sorted view is showing at **Display order** 0 — not storage index 0. Sort is view-only (ADR 0004), so the edit follows the indirection. The header row at storage index 0 is unchanged because the header isn't part of the sortable rows."
>
> **Dev:** "What if the user copies a 3×4 range and pastes into Excel?"
> **Domain expert:** "They get tab-separated text, even if the source file uses pipes. Excel's clipboard expects TSV (ADR 0008); matching the file's **Delimiter** would mean Excel sees the whole row as one cell. We always speak TSV on the clipboard."
>
> **Dev:** "If the user opens a CSV with no header row — a server log dump, say — what happens?"
> **Domain expert:** "Per ADR 0006 the first data row is consumed as the **Header**. The user can rename those columns, but they can't recover the row except by re-opening the file in another tool. This is a deliberate scope choice; CSVs in an Obsidian vault are almost always user-curated data with headers."

## Flagged ambiguities

- "Row" is used for both a **Display row** (what's at grid Y position N) and a **Storage row** (what's at `rows[N]` on disk). Qualify when the distinction matters — most user-facing copy says "row" and means **Display row**; most parser/serialise code means **Storage row**.
- "Header" can mean the **Header** (storage row 0) or the column-header *cell* (one position within the header row). The latter is rare in code; prefer "header cell" if you need to disambiguate.
- "Save" can mean **Auto-save** (the default) or the manual **Save** action (when auto-save is off). The toolbar button is `Save`; the contract is the same regardless of trigger.
