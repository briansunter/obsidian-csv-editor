export interface Position {
	idx: number;
	rowIdx: number;
}

export interface SelectionRange {
	start: Position;
	end: Position;
}

export const ROW_ID_KEY = "__csvEditorRowId";

export type Row = Record<string, string> & { [ROW_ID_KEY]: string };

let generatedRowId = 0;

function createRowId(): string {
	generatedRowId += 1;
	return `row-${Date.now().toString(36)}-${generatedRowId.toString(36)}`;
}

export function createRow(cells: readonly string[], colCount = cells.length): Row {
	const row = { [ROW_ID_KEY]: createRowId() } as Row;

	for (let i = 0; i < colCount; i++) {
		row[`col${i}`] = cells[i] ?? "";
	}

	return row;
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

export function extractRangeAsTSV(rows: Row[], range: SelectionRange): string {
	const lines: string[] = [];

	for (let r = range.start.rowIdx; r <= range.end.rowIdx; r++) {
		const cells: string[] = [];
		for (let c = range.start.idx; c <= range.end.idx; c++) {
			cells.push(rows[r]?.[`col${c}`] ?? "");
		}
		lines.push(cells.join("\t"));
	}

	return lines.join("\n");
}

export function parseTSV(text: string): string[][] {
	if (!text) return [];

	const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
	if (lines.length > 0 && lines[lines.length - 1] === "") {
		lines.pop();
	}

	return lines.map((line) => line.split("\t"));
}

export function makeEmptyRow(colCount: number): Row {
	return createRow([], colCount);
}

const NUMERIC_RE = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;

export function smartCompare(a: string, b: string): number {
	if (a === b) return 0;
	if (a === "") return 1;
	if (b === "") return -1;

	if (NUMERIC_RE.test(a) && NUMERIC_RE.test(b)) {
		const diff = Number(a) - Number(b);
		if (diff !== 0) return diff;
	}

	return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}
