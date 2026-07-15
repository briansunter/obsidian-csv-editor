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

/** Quote a TSV cell value if it contains special characters (Excel-style). */
function quoteTSVCell(value: string): string {
	if (value.includes("\t") || value.includes("\n") || value.includes("\r") || value.includes('"')) {
		return `"${value.replace(/"/g, '""')}"`;
	}
	return value;
}

export function extractRangeAsTSV(rows: Row[], range: SelectionRange): string {
	const lines: string[] = [];

	for (let r = range.start.rowIdx; r <= range.end.rowIdx; r++) {
		const cells: string[] = [];
		for (let c = range.start.idx; c <= range.end.idx; c++) {
			cells.push(quoteTSVCell(rows[r]?.[`col${c}`] ?? ""));
		}
		lines.push(cells.join("\t"));
	}

	return lines.join("\n");
}

export function parseTSV(text: string): string[][] {
	if (!text) return [];

	const rows: string[][] = [];
	let i = 0;
	const n = text.length;

	while (i <= n) {
		const row: string[] = [];

		while (i <= n) {
			if (i === n) {
				// End of input: finalize the last cell (empty) and stop
				// Only push the trailing empty cell if the row is non-empty (avoids trailing row)
				if (row.length > 0) row.push("");
				break;
			}

			const ch = text[i];

			if (ch === '"') {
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
				if (i < n && text[i] === "\t") {
					i++;
					continue;
				}
				// Be defensive about malformed clipboard data such as `"a"x\tb`.
				// Consume the unexpected suffix so the parser always makes progress
				// instead of repeatedly processing the same character forever.
				if (i < n && text[i] !== "\r" && text[i] !== "\n") {
					const lastCell = row.length - 1;
					while (i < n && text[i] !== "\t" && text[i] !== "\r" && text[i] !== "\n") {
						row[lastCell] = row[lastCell]! + text[i];
						i++;
					}
					if (i < n && text[i] === "\t") {
						i++;
						continue;
					}
				}
				// Fall through to newline / end handling
			} else {
				// Unquoted cell: read until tab or newline
				let cell = "";
				while (i < n && text[i] !== "\t" && text[i] !== "\n" && text[i] !== "\r") {
					cell += text[i];
					i++;
				}
				row.push(cell);
				if (i < n && text[i] === "\t") {
					i++;
					continue;
				}
			}

			// At a newline or end of input
			if (i < n) {
				if (text[i] === "\r" && i + 1 < n && text[i + 1] === "\n") {
					i += 2; // CRLF
				} else if (text[i] === "\r" || text[i] === "\n") {
					i += 1;
				}
			} else {
				i++; // advance past end to exit outer while
			}
			break; // end of this row
		}

		if (row.length > 0) {
			rows.push(row);
		} else {
			break;
		}
	}

	return rows;
}

export function makeEmptyRow(colCount: number): Row {
	const row = createRow([], colCount);
	// An appended empty row emits colCount fields (matches the existing grid contract).
	row[ROW_FIELD_COUNT_KEY] = String(colCount);
	return row;
}

let inMemoryClipboard = "";

export async function writeClipboard(text: string): Promise<void> {
	inMemoryClipboard = text;
	try {
		await navigator.clipboard.writeText(text);
	} catch {
		// in-memory buffer is the fallback
	}
}

export async function readClipboard(): Promise<string> {
	try {
		const text = await navigator.clipboard.readText();
		inMemoryClipboard = text;
		return text;
	} catch {
		return inMemoryClipboard;
	}
}
