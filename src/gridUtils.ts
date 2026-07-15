import { ROW_FIELD_COUNT_KEY, ROW_ID_KEY, getRowFieldCount, getRowId, type Position, type Row } from "./clipboardUtils";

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

export function rebuildRow(row: Row, colCount: number, resolveValue: (columnIndex: number) => string): Row {
	const nextRow = { [ROW_ID_KEY]: getRowId(row), [ROW_FIELD_COUNT_KEY]: String(colCount) } as Row;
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

export function getCellPositionFromElement(el: Element): Position | null {
	const cell = el.closest("[role='gridcell'], [role='columnheader']");
	if (!cell) return null;

	const colIdx = Number(cell.getAttribute("aria-colindex")) - 1;
	const row = cell.closest("[aria-rowindex]");
	if (!row) return null;

	const rowIdx = Number(row.getAttribute("aria-rowindex")) - 1;
	if (Number.isNaN(colIdx) || Number.isNaN(rowIdx)) return null;

	return { idx: colIdx, rowIdx };
}
