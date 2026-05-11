# Auto-save on by default with a 300ms debounce

CSV edits are written back to the underlying file automatically, debounced 300ms after the last keystroke. This matches Obsidian's own convention for `.md` files — notes save as you type, with no Cmd+S step — and treats CSVs as live data files (versioned in git, synced via iCloud / Obsidian Sync) rather than documents you might want to discard. The trade-off is no "close without saving" escape hatch for accidental edits; users who want that turn auto-save off in settings and use the manual **Save** action.
