# Add undo / redo across cell edits

Status: ready-for-human

The plugin has no in-app undo / redo. With auto-save firing 300ms after the last edit (ADR 0002), a misclick into the wrong cell is committed to disk before the user can react. Recovery today is git / iCloud / Obsidian Sync history — which is *external* and discontinuous from the editing flow.

Add an in-memory history stack that:

- Captures every state-changing operation (cell edit, header rename, row insert/delete, column insert/delete, paste, sort *no* — sorting is view-only per ADR 0004).
- Cmd/Ctrl+Z undoes; Cmd/Ctrl+Shift+Z (or Cmd/Ctrl+Y on Windows-style keyboards) redoes.
- Undoing across an auto-save still rewrites the file — i.e. undo restores the *full* prior state including the on-disk content.
- Toolbar buttons (matching the existing Add row / Add column buttons) for Undo / Redo with their keyboard shortcut in the tooltip.

## Why this is `ready-for-agent` (not human-first)

The shape is well-defined: an array of past states (or operations + their inverses), a pointer, push on edit, pop on undo. No UX design call needed — Obsidian convention is Cmd+Z and a toolbar button. The interesting questions (granularity of an "edit", paste-as-one-undo vs paste-as-N-undos) have obvious answers from Excel / Sheets convention.

## Shape

### State capture

Two reasonable approaches; pick whichever fits `CSVEditorApp.tsx` better:

1. **Snapshot stack** — push the full `{ rows, columns }` (with `structuredClone`) on each edit. Simple, memory-cost is one copy per edit. Cap at e.g. 100 entries.
2. **Operation log** — each `DataOperation`-style record carries its inverse; undo applies the inverse. Lower memory but every operation type needs an `invert()` function.

Recommendation: snapshot stack. 100 × a typical CSV's `rows[][]` is fine; you save on never having to maintain an `invert()` matrix.

### Auto-save interaction

The history is in-memory. After an auto-save fires, the disk content matches the head state. On undo, we apply the prior state to memory *and* fire a save — the file follows the user's logical state, not just the visible grid.

If the user closes the file, the history is dropped. Re-opening the file starts a new history at the on-disk state. (Don't try to persist history across file opens — that's a bigger feature for later.)

### Cmd / Ctrl mapping

Use the existing platform detection logic in `clipboardUtils.ts` (it already handles `metaKey` vs `ctrlKey`). Match it.

### Paste granularity

A single paste action — even a paste that fills 50 cells — is one undo step. Same for "delete column" (one step, not N cell deletes).

### Toolbar buttons

Two new buttons in the existing toolbar: Undo, Redo. Disabled state when the stack is empty in that direction. Tooltip includes the keyboard shortcut.

## Acceptance

- Edit a cell, press Cmd+Z: the cell value reverts, the disk file is rewritten to match (verifiable with the file's `mtime` advancing again).
- Press Cmd+Shift+Z: redo, cell returns to the new value.
- Paste a 3 × 4 block into the grid, press Cmd+Z once: all 12 cells revert in one step.
- Insert a row, type into 3 cells, press Cmd+Z four times: the cells empty in reverse order, then the row disappears.
- After 100 edits, the oldest entry is dropped (no unbounded growth).
- Toolbar Undo button is greyed out when nothing to undo.

## Out of scope

- Persisting history across file opens.
- Branching history (redo after a divergent edit just throws away the redo stack — standard).
- Undoing across file switches (each file has its own history).
- A history *panel* visualising the stack.
- Formula evaluation or computed-cell undo — ADR 0007 makes those non-features.

## Comments

<!-- 2026-07-14 -->
Status moved to `ready-for-human`: undo/redo is now implemented and in the tree, pending human verification/closure.

- Implemented as the recommended **snapshot stack** in `src/history.ts` (`createHistory`, `pushSnapshot`, `undo`, `redo`; `HISTORY_CAP = 100`). Because the grid uses immutable updates, snapshots store references without deep cloning.
- Cmd/Ctrl+Z undoes; Cmd/Ctrl+Shift+Z redoes; toolbar Undo/Redo buttons are wired in `src/CSVEditorApp.tsx`. Sort is correctly excluded (view-only, ADR 0004).
- Undoing across an auto-save rewrites the file, honouring the **Auto-save** contract from `CONTEXT.md` (disk follows the user's logical state, not just the visible grid).
- Covered by `tests/unit/history.test.ts` and the component/browser grid suites. CONTEXT.md documents it as the **Undo / Redo** term; README lists the shortcuts and behaviour.
