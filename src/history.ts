/**
 * history.ts — Undo/redo stack for grid snapshots.
 *
 * A snapshot captures rows and columns at a point in time. Because
 * CSVEditorApp uses immutable-update style (new array references on every
 * mutation), storing a snapshot is cheap — no deep clone required.
 */

import type { ColumnWidths, SortColumn } from "react-data-grid";
import type { Row } from "./clipboardUtils";

/** One entry on the undo/redo stack. */
export interface GridSnapshot {
	rows: Row[];
	columns: { id: symbol; key: string; name: string; headerValue: string }[];
	sortColumns?: SortColumn[];
	/** Column widths at the time of the snapshot, so undo/redo restores widths. */
	columnWidths?: ColumnWidths;
	/** Number of header fields to serialize at the time of the snapshot. */
	headerFieldCount?: number;
}

/** Maximum number of undo steps retained. */
export const HISTORY_CAP = 100;

export interface HistoryState {
	undoStack: GridSnapshot[];
	redoStack: GridSnapshot[];
}

/** Create an empty history state. */
export function createHistory(): HistoryState {
	return { undoStack: [], redoStack: [] };
}

/**
 * Push a snapshot onto the undo stack, clearing the redo stack.
 * Drops the oldest entry when the cap is reached.
 */
export function pushSnapshot(state: HistoryState, snapshot: GridSnapshot): HistoryState {
	const undoStack = [...state.undoStack, snapshot];
	if (undoStack.length > HISTORY_CAP) {
		undoStack.shift();
	}
	return { undoStack, redoStack: [] };
}

/**
 * Undo: pop the top of the undo stack and push it onto the redo stack.
 * Returns null when the undo stack is empty (no-op).
 */
export function undo(
	state: HistoryState,
	current: GridSnapshot,
): { snapshot: GridSnapshot; next: HistoryState } | null {
	if (state.undoStack.length === 0) return null;

	const undoStack = [...state.undoStack];
	const snapshot = undoStack.pop()!;
	const redoStack = [...state.redoStack, current];

	return { snapshot, next: { undoStack, redoStack } };
}

/**
 * Redo: pop the top of the redo stack and push the current state onto the undo stack.
 * Returns null when the redo stack is empty (no-op).
 */
export function redo(
	state: HistoryState,
	current: GridSnapshot,
): { snapshot: GridSnapshot; next: HistoryState } | null {
	if (state.redoStack.length === 0) return null;

	const redoStack = [...state.redoStack];
	const snapshot = redoStack.pop()!;
	const undoStack = [...state.undoStack, current];

	return { snapshot, next: { undoStack, redoStack } };
}
