export interface Position {
	idx: number;
	rowIdx: number;
}

export interface SelectionRange {
	start: Position;
	end: Position;
}

export const ROW_ID_KEY = "__csvEditorRowId";
/** Hidden key holding the number of fields a row should serialize to (jagged-row preservation). */
export const ROW_FIELD_COUNT_KEY = "__csvEditorFieldCount";

export type Row = Record<string, string> & { [ROW_ID_KEY]: string };

let generatedRowId = 0;

function createRowId(): string {
	generatedRowId += 1;
	return `row-${Date.now().toString(36)}-${generatedRowId.toString(36)}`;
}

export function createRow(cells: readonly string[], colCount = cells.length): Row {
	const row = { [ROW_ID_KEY]: createRowId(), [ROW_FIELD_COUNT_KEY]: String(cells.length) } as Row;

	for (let i = 0; i < colCount; i++) {
		row[`col${i}`] = cells[i] ?? "";
	}

	return row;
}

/** Read a row's serializable field count (0 when unset). */
export function getRowFieldCount(row: Row): number {
	return Number(row[ROW_FIELD_COUNT_KEY]) || 0;
}

export function getRowId(row: Row): string {
	return row[ROW_ID_KEY];
}

export function normalizeRange(a: Position, b: Position): SelectionRange {
	return {
		start: {
			idx: Math.min(a.idx, b.idx),
			rowIdx: Math.min(a.rowIdx, b.rowIdx),
		},
		end: {
			idx: Math.max(a.idx, b.idx),
			rowIdx: Math.max(a.rowIdx, b.rowIdx),
		},
	};
}

export function isInRange(pos: Position, range: SelectionRange): boolean {
	return (
		pos.idx >= range.start.idx &&
		pos.idx <= range.end.idx &&
		pos.rowIdx >= range.start.rowIdx &&
		pos.rowIdx <= range.end.rowIdx
	);
}

/**
 * Quote a TSV cell value (Excel-style). A cell is quoted when it is empty or
 * contains a tab, newline, carriage return, or double quote, so that a single
 * empty cell encodes as `""` and round-trips distinctly from missing content.
 */
export function quoteTSVCell(value: string): string {
	if (
		value === "" ||
		value.includes("	") ||
		value.includes("\n") ||
		value.includes("\r") ||
		value.includes('"')
	) {
		return `"${value.replace(/"/g, '""')}"`;
	}
	return value;
}

/**
 * Encode a string matrix to TSV for the clipboard. Every cell goes through
 * {@link quoteTSVCell} (empty cells become `""`), cells join with tabs and
 * rows with `\n`. An empty matrix encodes as `""`.
 */
export function encodeClipboardMatrix(matrix: string[][]): string {
	if (matrix.length === 0) return "";
	return matrix.map((row) => row.map(quoteTSVCell).join("	")).join("\n");
}

export function extractRangeAsTSV(rows: Row[], range: SelectionRange): string {
	const matrix: string[][] = [];

	for (let r = range.start.rowIdx; r <= range.end.rowIdx; r++) {
		const cells: string[] = [];
		for (let c = range.start.idx; c <= range.end.idx; c++) {
			cells.push(rows[r]?.[`col${c}`] ?? "");
		}
		matrix.push(cells);
	}

	return encodeClipboardMatrix(matrix);
}

/**
 * Shared TSV row parser. Unlike the legacy {@link parseTSV} empty-input
 * shortcut, this core preserves trailing empty rows/cols: text ending in a
 * newline yields a trailing `[""]` row, and a trailing tab yields a trailing
 * `""` cell. Quoted cells may span newlines; a malformed suffix after a
 * closing quote (e.g. `"a"x`) is folded into the cell so parsing always
 * makes progress.
 */
function parseTSVCore(text: string): string[][] {
	const rows: string[][] = [];
	let i = 0;
	const n = text.length;

	// Outer loop parses one row per iteration. `text` is guaranteed non-empty
	// by the callers, so the first iteration always produces at least one row.
	while (true) {
		const row: string[] = [];

		// EOF exactly at a row boundary means the text ended with a newline:
		// emit the trailing empty row instead of dropping it.
		if (i >= n) {
			row.push("");
			rows.push(row);
			break;
		}

		while (true) {
			if (i >= n) {
				// Trailing tab left a dangling empty cell.
				row.push("");
			} else if (text[i] === '"') {
				// Quoted cell
				let cell = "";
				i++; // skip opening quote
				while (i < n) {
					if (text[i] === '"') {
						if (i + 1 < n && text[i + 1] === '"') {
							// Escaped quote
							cell += '"';
							i += 2;
						} else {
							i++; // skip closing quote
							break;
						}
					} else {
						cell += text[i];
						i++;
					}
				}
				row.push(cell);
				// After closing quote, expect tab, newline, or end
				if (i < n && text[i] === "	") {
					i++;
					continue;
				}
				// Be defensive about malformed clipboard data such as `"a"x\tb`.
				// Consume the unexpected suffix so the parser always makes progress
				// instead of repeatedly processing the same character forever.
				if (i < n && text[i] !== "\r" && text[i] !== "\n") {
					const lastCell = row.length - 1;
					while (i < n && text[i] !== "	" && text[i] !== "\r" && text[i] !== "\n") {
						row[lastCell] = row[lastCell]! + text[i];
						i++;
					}
					if (i < n && text[i] === "	") {
						i++;
						continue;
					}
				}
				// Fall through to newline / end handling
			} else {
				// Unquoted cell: read until tab or newline
				let cell = "";
				while (i < n && text[i] !== "	" && text[i] !== "\n" && text[i] !== "\r") {
					cell += text[i];
					i++;
				}
				row.push(cell);
				if (i < n && text[i] === "	") {
					i++;
					continue;
				}
			}

			// At a newline or end of input
			if (i >= n) {
				rows.push(row);
				return rows;
			}
			if (text[i] === "\r" && i + 1 < n && text[i + 1] === "\n") {
				i += 2; // CRLF
			} else {
				i += 1; // LF or CR
			}
			rows.push(row);
			break; // end of this row
		}
	}

	return rows;
}

/**
 * Legacy TSV decoder kept for existing callers: empty input yields `[]` (so
 * pasting an empty clipboard stays a no-op) while trailing newlines now yield
 * a trailing `[""]` row (lossless).
 *
 * Accepts either a raw string or a `{ text }` result-shaped object as a
 * temporary bridge: `readClipboard()` now resolves a result object, and
 * passing it straight through keeps unmigrated call sites compiling and
 * working until they switch to `readClipboardText()` or
 * `decodeClipboardMatrix(result.text)`.
 */
export function parseTSV(text: string | { text: string }): string[][] {
	const raw = typeof text === "string" ? text : text.text;
	if (!raw) return [];
	return parseTSVCore(raw);
}

/**
 * Lossless clipboard decoder and inverse of {@link encodeClipboardMatrix}.
 * Unlike the legacy {@link parseTSV} wrapper, empty input decodes to a
 * single empty cell (`[[""]]`) instead of `[]`.
 *
 * Known asymmetry (documented choice): `encodeClipboardMatrix([])` is `""`,
 * which decodes back to `[[""]]`, not `[]`. Callers that must distinguish an
 * empty selection from a single empty cell should check matrix length before
 * decoding instead of round-tripping through text.
 */
export function decodeClipboardMatrix(text: string): string[][] {
	if (text === "") return [[""]];
	return parseTSVCore(text);
}

export function makeEmptyRow(colCount: number): Row {
	const row = createRow([], colCount);
	// An appended empty row emits colCount fields (matches the existing grid contract).
	row[ROW_FIELD_COUNT_KEY] = String(colCount);
	return row;
}

let inMemoryClipboard = "";

/** Result of {@link writeClipboard}. `fallback: true` is unused on the
 * failure branch: the in-memory buffer unconditionally holds the text, so
 * even `{ ok: false }` leaves the data pastable inside the plugin. */
export type ClipboardWriteResult = { ok: true; fallback: boolean } | { ok: false; error: unknown };

export async function writeClipboard(text: string): Promise<ClipboardWriteResult> {
	inMemoryClipboard = text;
	try {
		await navigator.clipboard.writeText(text);
		return { ok: true, fallback: false };
	} catch (error) {
		// In-memory buffer is the fallback: it was already set above.
		return { ok: false, error };
	}
}

/** Result of {@link readClipboard}. `fromFallback` is true when the system
 * clipboard was unreadable and the text comes from the in-memory buffer. */
export interface ClipboardReadResult {
	text: string;
	fromFallback: boolean;
}

export async function readClipboard(): Promise<ClipboardReadResult> {
	try {
		const text = await navigator.clipboard.readText();
		inMemoryClipboard = text;
		return { text, fromFallback: false };
	} catch {
		return { text: inMemoryClipboard, fromFallback: true };
	}
}

/**
 * Legacy wrapper returning just the clipboard text (the pre-F07
 * `readClipboard` shape). New code should use {@link readClipboard} and its
 * `fromFallback` flag directly.
 */
export async function readClipboardText(): Promise<string> {
	return (await readClipboard()).text;
}
