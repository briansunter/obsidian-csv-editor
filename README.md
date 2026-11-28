# CSV Editor for Obsidian

A spreadsheet-like editor for `.csv` files inside Obsidian. Opens any CSV in the vault as a grid you can navigate with the keyboard, sort, range-select, copy/paste, and edit in place — with auto-save back to disk.

Built on [react-data-grid](https://github.com/adazzle/react-data-grid) for fast, virtualised rendering.

![CSV Editor opening a Goodreads library export as a spreadsheet inside Obsidian](./docs/screenshot.png)

## Features

- **Native CSV view.** `.csv` files open in a grid by default — no need to invoke a command.
- **Keyboard-first editing.** Tab / Shift+Tab to move between cells, Enter / Shift+Enter to move down/up, arrow keys to navigate, type to start editing.
- **Range selection.** Shift+Click, Shift+Arrow keys, or click-and-drag to select a rectangular range; selected cells are highlighted.
- **Clipboard.** Copy (`Cmd/Ctrl+C`), Cut (`Cmd/Ctrl+X`), and Paste (`Cmd/Ctrl+V`) work over single cells *and* ranges. Pasting tab-separated content (e.g. from Excel/Google Sheets) fills the grid starting at the active cell, growing rows as needed.
- **Sheet tabs.** Choose **Tabs from column** to filter the grid by a column value. The footer shows how many rows are visible. Adding rows or pasting past the end of a group keeps new rows in that group unless the paste supplies a different value.
- **Right-click context menu.** Open it from the keyboard with Shift+F10. Use the arrow keys to move between actions and Escape to return to the cell.
  - Insert row above / below
  - Delete row
  - Insert column left / right
  - Delete column
  - Clear cell
  - Copy / Cut / Paste
- **Column sorting.** Click any column header to sort ascending / descending. Sorting is non-destructive and round-trips back to the original on-disk order.
- **Rename columns.** Use the **Rename column** toolbar action to update the header value (which becomes the first row of the saved CSV).
- **Add rows / columns.** Toolbar buttons append rows or columns; context menu inserts at a specific position.
- **Auto-save with debounce.** Edits are debounced and written back to the underlying `.csv` file. Configurable delay, or turn it off and use **Save** manually.
- **Undo / redo.** Cmd/Ctrl+Z to undo, Cmd/Ctrl+Shift+Z (or Cmd/Ctrl+Y) to redo. One paste or one column delete is a single undo step. Undoing across an auto-save rewrites the file so disk follows your logical state. Up to 100 steps are kept per file.
- **Configurable delimiter.** Comma, semicolon, tab, or pipe — or **Auto-detect** (the default), which sniffs the file and picks one. Set in plugin settings.
- **First row is header (optional).** On by default (the first row is the column names). Turn it off for headerless files (logs, raw exports) so no data row is consumed as a header.
- **Themed.** Colors and borders follow your active Obsidian theme (light or dark) via CSS variables.
- **Mobile compatible.** No desktop-only APIs; the plugin runs on iOS and Android. See [Mobile support](#mobile-support) for the touch UX that still needs device verification.

## Install

### From source

```bash
git clone <this repo> csv-editor
cd csv-editor
bun install
bun run build
```

Then copy `main.js`, `manifest.json`, and `styles.css` into your vault:

```
<Vault>/.obsidian/plugins/csv-editor/
```

Reload Obsidian and enable **CSV Editor** under **Settings → Community plugins**.

### Development

```bash
bun run dev   # watch + rebuild on change
```

For convenience, point your dev folder directly at the plugin folder in a test vault:

```bash
ln -s "$(pwd)" "<TestVault>/.obsidian/plugins/csv-editor"
```

## Usage

1. Open any `.csv` file in your vault — it will render as a grid.
2. Click a cell to select it; double-click or start typing to edit.
3. Use the toolbar to add rows / columns or rename the active column.
4. Right-click for the full context menu.
5. Edits auto-save back to the file (configurable).

### Keyboard shortcuts

| Action | Shortcut |
|---|---|
| Move between cells | Arrow keys |
| Edit cell | Enter, F2, or start typing |
| Commit + move down | Enter |
| Commit + move up | Shift+Enter |
| Move to next/prev cell | Tab / Shift+Tab |
| Extend selection | Shift+Arrow keys |
| Copy selection | Cmd/Ctrl+C |
| Cut selection | Cmd/Ctrl+X |
| Paste at active cell | Cmd/Ctrl+V |
| Undo | Cmd/Ctrl+Z |
| Redo | Cmd/Ctrl+Shift+Z (or Cmd/Ctrl+Y) |

Tab wraps to the next row at the end of a row; Shift+Tab wraps to the previous row at the start.

## Settings

| Setting | Default | Description |
|---|---|---|
| **Delimiter** | `Auto-detect` | Field separator. Auto-detect sniffs the file (falls back to comma), or pick comma, semicolon, tab, or pipe. |
| **First row is header** | `on` | Treat the first row as column names. Turn off for headerless files so no data row is consumed as a header. |
| **Auto-save** | `on` | Automatically save edits back to the file. |
| **Auto-save delay** | `300 ms` | Debounce delay for auto-save (100–2000 ms). |
| **Column resizing** | `on` | Allow column widths to be resized by dragging. Mobile users may want to disable this. |

When auto-save is off, the toolbar **Save** button writes the current grid to disk on demand.

## File format

CSVs are parsed and re-serialized with semantic round-trip guarantees. The detected delimiter, EOL style (`LF`, `CRLF`, or `CR`), trailing-newline presence, UTF-8 BOM, and jagged row widths are preserved when the data is unchanged. Serialization canonicalizes optional quotes around plain fields; fields containing the delimiter, double-quote, or newlines are quoted using RFC 4180 rules, with embedded quotes doubled.

The plugin preserves your column count: if some rows have fewer fields than the header, missing cells render as empty.

When **First row is header** is on (default), the first row is the header / column names. When it is off, every row is data, the grid shows generated column names ("Column N"), and the saved file omits the header line.

## Architecture

```
src/
  main.ts            # Plugin entry — registers the view and settings tab
  csvView.tsx        # FileView that renders React into the leaf
  CSVEditorApp.tsx   # Main grid component (react-data-grid wrapper)
  csvParser.ts       # RFC 4180 parse / serialize + delimiter sniffing
  clipboardUtils.ts  # Range / TSV helpers for copy/paste
  gridUtils.ts       # Tab navigation, row rebuild, cell-position helpers
  history.ts         # Undo/redo snapshot stack (cap 100)
  saveCoordinator.ts # Serializes onSave calls so the latest edit always wins
  settings.ts        # Settings tab + defaults
```

Build is esbuild-based (`esbuild.config.mjs`), bundling everything into a single `main.js`. Tooling uses [Bun](https://bun.sh) for install / scripts.

## Testing

```bash
bun run test          # default unit + component suite (vitest)
bun run test:unit     # unit + component tests
bun run test:browser  # browser suite (Chromium via Playwright)
bun run test:types    # type-check test sources + vitest configs
bun run test:coverage # coverage gate
```

The parser, clipboard, grid, and history modules are covered by unit tests under `tests/unit/`; grid interactions are covered by component and browser tests under `tests/component/` and `tests/browser/`. File-session integration tests exercise vault writes, conflicts, and draft recovery under `tests/integration/`. CI (`.github/workflows/lint.yml`) runs build, lint, types, unit/component tests, coverage, and the browser suite.

## Mobile support

The plugin is mobile-compatible by constraint (ADR 0005): `isDesktopOnly: false`, no Node/Electron APIs in `src/` (enforced at lint time), browser-safe dependencies only. Opening, tapping, and editing cells, sorting, renaming columns, and adding rows/columns work via touch and the on-screen keyboard.

The following desktop-shaped interactions still need real device verification on iOS/iPadOS/Android and may not have touch equivalents yet:

- **Right-click context menu** — relies on a contextmenu event that does not fire on touch. The same actions are reachable from the toolbar / add-column / add-row buttons; long-press handling for the menu is not verified.
- **Range selection** — Shift+click, click-drag, and Shift+arrows assume a mouse/keyboard; touch range selection is not verified.
- **Clipboard (copy/cut/paste)** — uses `navigator.clipboard`, which on iOS Safari can fail without a user gesture; paste from external apps may not work on all devices.
- **Undo/redo keyboard shortcuts** — require a hardware keyboard; on touch only the toolbar buttons are available.

See `.scratch/mobile-ux-verification/` for the device-test plan.

## License

0BSD — see [LICENSE](./LICENSE).
