import { ROW_EOL_KEY, ROW_FIELD_COUNT_KEY, ROW_ID_KEY, getRowFieldCount, getRowId, type Position, type Row } from "./clipboardUtils";

export function getMaxRowLength(rows: string[][]): number {
	let maxLength = 0;
	for (const row of rows) {
		if (row.length > maxLength) maxLength = row.length;
	}
	return maxLength;
}

export function getNextTabPosition(
	rowCount: number,
	columnCount: number,
	current: Position,
	shiftKey: boolean,
): Position {
	if (rowCount === 0 || columnCount === 0) return current;

	let nextRowIdx = current.rowIdx;
	let nextIdx = current.idx + (shiftKey ? -1 : 1);

	if (shiftKey) {
		if (nextIdx < 0) {
			if (nextRowIdx > 0) {
				nextRowIdx -= 1;
				nextIdx = columnCount - 1;
			} else {
				nextIdx = 0;
			}
		}
	} else if (nextIdx >= columnCount) {
		if (nextRowIdx < rowCount - 1) {
			nextRowIdx += 1;
			nextIdx = 0;
		} else {
			nextIdx = columnCount - 1;
		}
	}

	return { idx: nextIdx, rowIdx: nextRowIdx };
}

/**
 * Rebuild a row for a new column width while preserving its serializable
 * field count (jagged-row preservation): by default the row keeps
 * `min(declared field count, colCount)` instead of being forced to the full
 * grid width. Rows without field-count metadata fall back to `colCount`.
 * Pass `opts.fieldCount` for an explicit width (e.g. when expanding a row).
 * The result is always clamped to `[0, colCount]`.
 */
export function rebuildRow(
	row: Row,
	colCount: number,
	resolveValue: (columnIndex: number) => string,
	opts?: { fieldCount?: number },
): Row {
	const hasFieldCount = Object.prototype.hasOwnProperty.call(row, ROW_FIELD_COUNT_KEY);
	const declared =
		opts?.fieldCount ?? (hasFieldCount ? getRowFieldCount(row) : colCount);
	const safe = Number.isFinite(declared) ? declared : colCount;
	const preserved = Math.min(Math.max(safe, 0), colCount);
	const nextRow = { [ROW_ID_KEY]: getRowId(row), [ROW_FIELD_COUNT_KEY]: String(preserved) } as Row;
	if (row[ROW_EOL_KEY] !== undefined) nextRow[ROW_EOL_KEY] = row[ROW_EOL_KEY];
	for (let i = 0; i < colCount; i++) {
		nextRow[`col${i}`] = resolveValue(i);
	}
	return nextRow;
}

export function objectsToRows(objs: Row[], colCount: number): string[][] {
	return objs.map((obj) => {
		const row: string[] = [];
		for (let i = 0; i < colCount; i++) {
			row.push(obj[`col${i}`] ?? "");
		}
		return row;
	});
}

/**
 * Convert rows to a 2D array, preserving each row's original serializable field
 * count (jagged-row preservation). Rows that were never given a field count fall
 * back to colCount. Each emitted row is clamped to [0, colCount].
 */
export function objectsToRowsWithFieldCounts(objs: Row[], colCount: number): string[][] {
	return objs.map((obj) => {
		// Rows created before jagged-row metadata existed (or by callers outside
		// the editor) should retain the normal grid width rather than silently
		// serializing as zero fields. An explicit metadata value of 0 remains a
		// valid empty row.
		const hasFieldCount = Object.prototype.hasOwnProperty.call(obj, ROW_FIELD_COUNT_KEY);
		const declared = hasFieldCount ? getRowFieldCount(obj) : colCount;
		const count = Math.min(Math.max(declared, 0), colCount);
		const row: string[] = [];
		for (let i = 0; i < count; i++) {
			row.push(obj[`col${i}`] ?? "");
		}
		return row;
	});
}

/** Column insert/delete edit used by {@link remapSortKeys}. */
export type SortEdit = { type: "insert"; index: number } | { type: "delete"; index: number };

/**
 * Remap `colN`-keyed sort columns across a column insert/delete: on insert,
 * keys with `N >= index` shift up by one; on delete, the sort on the removed
 * column is dropped and keys with `N > index` shift down by one. Non-`colN`
 * keys pass through untouched.
 */
export function remapSortKeys<T extends { columnKey: string }>(
	sortColumns: readonly T[],
	edit: SortEdit,
): T[] {
	const out: T[] = [];
	for (const sort of sortColumns) {
		const match = /^col(\d+)$/.exec(sort.columnKey);
		if (!match) {
			out.push(sort);
			continue;
		}
		const n = Number(match[1]);
		if (edit.type === "insert") {
			out.push(n >= edit.index ? { ...sort, columnKey: `col${n + 1}` } : sort);
		} else {
			if (n === edit.index) continue; // drop sorts on the deleted column
			out.push(n > edit.index ? { ...sort, columnKey: `col${n - 1}` } : sort);
		}
	}
	return out;
}

export function getCellPositionFromElement(el: Element): Position | null {
	// Header clicks are not data cells.
	const cell = el.closest("[role='gridcell']");
	if (!cell) return null;

	const colAttr = cell.getAttribute("aria-colindex");
	// Search from the cell's parent so a `closest` match can never be the
	// cell itself; the row must be a distinct [role='row'] or
	// [aria-rowindex] ancestor.
	const row = cell.parentElement?.closest("[role='row'], [aria-rowindex]") ?? null;
	if (!row) return null;

	const rowAttr = row.getAttribute("aria-rowindex");
	if (colAttr === null || rowAttr === null) return null;
	// The header row (aria-rowindex "1") is not a data row.
	if (rowAttr.trim() === "1") return null;

	// Header is row 1, so the first data row is 2 -> 0-based rowIdx 0.
	const colIdx = Number(colAttr) - 1;
	const rowIdx = Number(rowAttr) - 2;
	if (!Number.isInteger(colIdx) || !Number.isInteger(rowIdx)) return null;
	if (colIdx < 0 || rowIdx < 0) return null;

	return { idx: colIdx, rowIdx };
}

const NUMERIC_RE = /^\s*[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?\s*$/;

/** Finite numeric value of a cell, or null when the cell is not a plain number. */
function numericValue(value: string): number | null {
	if (!NUMERIC_RE.test(value)) return null;
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
}

const textCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * Compare two non-empty cell values for sorting. Numbers sort before text
 * and compare numerically (decimals, negatives, exponents); text uses a
 * locale-aware, case-insensitive natural compare. Partitioning keeps the
 * order transitive for columns that mix numbers and text, and a final
 * code-unit tie-break makes it total.
 */
export function compareCellValues(a: string, b: string): number {
	if (a === b) return 0;
	const an = numericValue(a);
	const bn = numericValue(b);
	if (an !== null && bn !== null) {
		if (an !== bn) return an < bn ? -1 : 1;
	} else if (an !== null || bn !== null) {
		return an !== null ? -1 : 1;
	} else {
		const text = textCollator.compare(a, b);
		if (text !== 0) return text;
	}
	return a < b ? -1 : 1;
}
