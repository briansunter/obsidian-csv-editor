# CSV Sheet Editor

Open a CSV from your vault, edit it like a spreadsheet, and save it back to the same file. Choose **Tabs from column** to turn a column such as region or project into sheet tabs. Sorting changes the view and keeps the row order on disk.

https://github.com/user-attachments/assets/8288e85d-28cf-4b5d-84a2-c2c69da61e14

![A coffee tasting log open as a grid with sheet tabs for each origin](./docs/screenshot.png)

## Try it

1. Open a `.csv` file and double-click a cell to edit it.
2. Select a cell and paste a rectangular range from a spreadsheet. Use **Undo** to revert the whole paste.
3. Choose a column under **Tabs from column** and select a tab to see matching rows. Edits save automatically unless you turn off **Auto-save** in settings.

## Install

Requires Obsidian 1.13.0 or later.

Open **Settings → Community plugins → Browse**, search for **CSV Sheet Editor**, then choose **Install** and **Enable**. [View the directory listing](https://community.obsidian.md/plugins/csv-editor).

For a manual installation:

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/briansunter/obsidian-csv-editor/releases/latest).
2. Place all three files in `.obsidian/plugins/csv-editor/` inside your vault.
3. Reload Obsidian, open **Settings → Community plugins**, and enable **CSV Sheet Editor**.

![The Ethiopia tab filters the ledger while a range of cells is selected](./docs/sheet-tabs.png)

## Finding and editing cells

Use the magnifying glass or **Cmd/Ctrl+F** to find text in the current sheet. The search includes offscreen data cells, ignores case and follows the displayed row order. Press **Enter** or **Shift+Enter** to move through matches, then **Escape** to return to the grid.

Sheet tabs show the number of rows in each group. When a column has more than 24 groups, use **Find tab** and press **Enter** to open the first match, or use **Show more** to browse. **All** returns to the full file.

Select a range with Shift+Arrow or Shift+click. **Delete** or **Backspace** clears the selected cells. Use the toolbar **Undo** button to restore the entire range in one step. In a filtered sheet, hidden rows stay untouched.

## Keyboard shortcuts

| Action | Shortcut |
|---|---|
| Find in sheet | Cmd/Ctrl+F |
| Move between cells | Arrow keys |
| Edit cell | Enter, F2, or start typing |
| Commit + move down | Enter |
| Commit + move up | Shift+Enter |
| Insert a line break while editing | Alt/Option+Enter |
| Move to next/prev cell | Tab / Shift+Tab |
| Extend selection | Shift+Arrow keys |
| Clear selected cells | Delete or Backspace |
| Copy selection | Cmd/Ctrl+C |
| Cut selection | Cmd/Ctrl+X |
| Paste at active cell | Cmd/Ctrl+V |
| Undo | Cmd/Ctrl+Z |
| Redo | Cmd/Ctrl+Shift+Z (or Cmd/Ctrl+Y) |
| Clear range selection | Escape |

Tab wraps to the next row at the end of a row; Shift+Tab wraps to the previous row at the start.

The command palette has **CSV Sheet Editor: Save CSV file** and **CSV Sheet Editor: Select all cells**. They have no default hotkeys, so they don't clash with Obsidian's own Cmd/Ctrl+S and Cmd/Ctrl+A. Assign hotkeys under **Settings → Hotkeys** if you want them.

Right-click a cell and choose **Rename column** to rename that column. Sorting compares numbers numerically, including decimals and negatives, and keeps empty cells at the bottom.

## Settings

| Setting | Default | Description |
|---|---|---|
| **Delimiter** | `Auto-detect` | Field separator. Auto-detect sniffs the file (falls back to comma), or pick comma, semicolon, tab, pipe, or **Custom…** for any other single character (not a double quote, space or line break). |
| **First row is header** | `on` | Treat the first row as column names. Turn off for headerless files so no data row is consumed as a header. |
| **Auto-save** | `on` | Automatically save edits back to the file. |
| **Auto-save delay** | `300 ms` | Debounce delay for auto-save (100–2000 ms). |
| **Column resizing** | `on` | Allow column widths to be resized by dragging. Mobile users may want to disable this. |

When auto-save is off, the toolbar **Save** button writes the current grid to disk on demand. If you change **Delimiter** or **First row is header** while a file has edits that were not saved (auto-save off or paused), the editor asks whether to save and switch, discard and switch, or cancel. Cancel keeps that file on its current settings until you reopen it.

## Clipboard and draft recovery

Select cells and use the system Copy, Cut, or Paste command. Obsidian supplies only the text from that clipboard event. If a save fails, or Obsidian quits or is sent to the background with unsaved edits, the editor keeps a recovery draft in vault-specific storage. Two panes showing the same file share one draft. Drafts over 1,000,000 characters are kept only until Obsidian closes, and the editor shows a notice asking you to save them.

If a save failed in **1.0.0** and the draft has not been recovered, install [1.0.2](https://github.com/briansunter/obsidian-csv-editor/releases/tag/1.0.2), reopen the affected CSV in its original vault, and save the recovered changes. You can then install the latest release. Version 1.0.3 and later read only vault-scoped recovery records.

## File format

CSVs are parsed and re-serialized with semantic round-trip guarantees. The detected delimiter, EOL style (`LF`, `CRLF`, or `CR`, including files that mix them line by line), trailing-newline presence, UTF-8 BOM, and jagged row widths are preserved when the data is unchanged. Serialization canonicalizes optional quotes around plain fields; fields containing the delimiter, double-quote, or newlines are quoted using RFC 4180 rules, with embedded quotes doubled.

A double quote that appears after other text in an unquoted field (for example `27" monitor`) is kept as a literal character, as in Excel and most CSV libraries. The editor shows a formatting warning for it, and a save writes that field in quoted form. While a file has formatting warnings, auto-save is paused and a banner explains what saving will change. Choose **Save anyway** to normalize the file, which resumes auto-save. The toolbar save asks for confirmation once. Spaces count as field content, so in `a, "b,c"` the quote does not start a quoted field and the comma inside it separates fields. Remove the space after the delimiter to keep such a value in one cell.

The plugin preserves your column count: if some rows have fewer fields than the header, missing cells render as empty.

When **First row is header** is on (default), the first row is the header / column names. When it is off, every row is data, the grid shows generated column names ("Column N"), and the saved file omits the header line.

## Development

Run `bun install --frozen-lockfile` and `bun run build` to produce the plugin bundle. The grid uses [react-data-grid](https://github.com/adazzle/react-data-grid). All file operations run locally in the vault.

### Architecture

```
src/
  main.ts            # Plugin entry — registers the view and settings tab
  csvView.tsx        # FileView that renders React into the leaf
  CSVEditorApp.tsx   # Main grid component (react-data-grid wrapper)
  SheetFind.tsx      # Find and navigate matches in the current sheet
  SheetTabs.tsx      # Browse or search groups with row counts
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

On mobile, tap a cell and choose **Edit cell**. To select a rectangle, tap its first cell, choose **Select range**, then tap the opposite corner. Scroll the cell toolbar for row and column actions. Undo, redo, and search are available in the top toolbar. Use the system editing menu for cell text. Range selection and the context menu support a mouse and keyboard. Touch-only editing and external clipboard behavior still need verification on iOS and Android.

## License

0BSD — see [LICENSE](./LICENSE).

Third-party license texts are included in the [bundled dependency notices](./THIRD-PARTY-NOTICES.txt).

Portions derived from the Obsidian plugin template are copyright (C) 2020–2025 by Dynalist Inc. and distributed under the same 0BSD license.
