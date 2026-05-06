# CSV Editor for Obsidian

A spreadsheet-like editor for `.csv` files inside Obsidian. Opens any CSV in the vault as a grid you can navigate with the keyboard, sort, range-select, copy/paste, and edit in place — with auto-save back to disk.

Built on [react-data-grid](https://github.com/adazzle/react-data-grid) for fast, virtualised rendering.

![CSV Editor opening a Goodreads library export as a spreadsheet inside Obsidian](./docs/screenshot.png)

## Features

- **Native CSV view.** `.csv` files open in a grid by default — no need to invoke a command.
- **Keyboard-first editing.** Tab / Shift+Tab to move between cells, Enter / Shift+Enter to move down/up, arrow keys to navigate, type to start editing.
- **Range selection.** Shift+Click, Shift+Arrow keys, or click-and-drag to select a rectangular range; selected cells are highlighted.
- **Clipboard.** Copy (`Cmd/Ctrl+C`), Cut (`Cmd/Ctrl+X`), and Paste (`Cmd/Ctrl+V`) work over single cells *and* ranges. Pasting tab-separated content (e.g. from Excel/Google Sheets) fills the grid starting at the active cell, growing rows as needed.
- **Right-click context menu.**
  - Insert row above / below
  - Delete row
  - Insert / rename / delete column
  - Clear cell
  - Copy / Cut / Paste
- **Smart column sorting.** Click any column header to sort. Numeric columns sort numerically; text uses locale-aware comparison. Sorting is non-destructive and round-trips back to the original on-disk order.
- **Rename columns.** Hover any header for an inline edit button, use the **Rename column** toolbar action, or pick it from the right-click menu.
- **Save status.** A status badge in the toolbar shows whether changes are pending, saving, saved, or failed.
- **External edit detection.** If the underlying file changes on disk (e.g. via sync), the open view reloads automatically.
- **Add rows / columns.** Toolbar buttons append rows or columns; context menu inserts at a specific position.
- **Auto-save with debounce.** Edits are debounced and written back to the underlying `.csv` file. Configurable delay, or turn it off and use **Save** manually.
- **Configurable delimiter.** Comma, semicolon, tab, or pipe — set in plugin settings.
- **Themed.** Colors and borders follow your active Obsidian theme (light or dark) via CSS variables.
- **Mobile compatible.** No desktop-only APIs; works on iOS and Android.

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
| Select all | Cmd/Ctrl+A |
| Clear selection | Escape |
| Copy selection | Cmd/Ctrl+C |
| Cut selection | Cmd/Ctrl+X |
| Paste at active cell | Cmd/Ctrl+V |
| Clear selected range | Delete / Backspace |
| Save now | Cmd/Ctrl+S |

Tab wraps to the next row at the end of a row; Shift+Tab wraps to the previous row at the start.

## Settings

| Setting | Default | Description |
|---|---|---|
| **Delimiter** | `,` | Field separator. Comma, semicolon, tab, or pipe. |
| **Auto-save** | `on` | Automatically save edits back to the file. |
| **Auto-save delay** | `300 ms` | Debounce delay for auto-save (100–2000 ms). |

When auto-save is off, the toolbar **Save** button writes the current grid to disk on demand.

## File format

CSVs are parsed and re-serialized round-trip. The first row is treated as the header / column names. Quoting follows RFC 4180: fields containing the delimiter, double-quote, or newlines are quoted; embedded quotes are doubled.

The plugin preserves your column count: if some rows have fewer fields than the header, missing cells render as empty.

## Architecture

```
src/
  main.ts            # Plugin entry — registers the view and settings tab
  csvView.tsx        # FileView that renders React into the leaf
  CSVEditorApp.tsx   # Main grid component (react-data-grid wrapper)
  csvParser.ts       # RFC 4180 parse / serialize
  clipboardUtils.ts  # Range / TSV helpers for copy/paste
  settings.ts        # Settings tab + defaults
```

Build is esbuild-based (`esbuild.config.mjs`), bundling everything into a single `main.js`. Tooling uses [Bun](https://bun.sh) for install / scripts.

## License

0BSD — see [LICENSE](./LICENSE).
