# Clipboard is always TSV, regardless of the file's delimiter

Copy / cut / paste in the grid uses tab-separated values, even when the underlying CSV file uses commas, semicolons, or pipes as its delimiter (`settings.delimiter`). The file's delimiter is for *storage*; the clipboard convention is for *interop*.

The trade-off: someone might expect "copy → paste into a text editor" to produce the same delimiter as the file. They don't get that. What they do get: a paste that round-trips losslessly with Excel, Numbers, Google Sheets, and every other spreadsheet tool — all of which use TSV on the system clipboard regardless of the source file's format. A "match-file-delimiter" clipboard would mean pasting a row from a pipe-delimited CSV into Excel would land as a single cell containing `a|b|c`, which is worse for the realistic paste target.

Cells containing tabs or newlines are quoted using the same RFC 4180 rules as the file format, so a tab-in-a-cell round-trips through copy/paste without splitting.

## Implication

Do not branch clipboard handling on `settings.delimiter`. Anywhere in `clipboardUtils.ts` that needs to know "what separator are we using on the clipboard", the answer is unconditional `\t`. The delimiter setting is only consulted at parse / serialize time for the file itself.

If users start asking for "copy as CSV" as a *separate action* (alongside the default "copy as TSV"), that's a new menu item, not a flip of the default. The default stays TSV.
