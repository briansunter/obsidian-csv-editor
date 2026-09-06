import { Platform } from "obsidian";
import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type SubmitEventHandler } from "react";
import { createPortal } from "react-dom";
import {
	DataGrid,
	type CellCopyArgs,
	type CellKeyDownArgs,
	type CellKeyboardEvent,
	type CellMouseArgs,
	type CellMouseEvent,
	type CellPasteArgs,
	type CellSelectArgs,
	type Column,
	type ColumnWidths,
	type DataGridHandle,
	type RowsChangeData,
	type SortColumn,
	renderTextEditor,
} from "react-data-grid";
import { parseCSV, serializeCSV, type SerializeOptions } from "./csvParser";
import {
	createRow,
	extractRangeAsTSV,
	getRowFieldCount,
	getRowId,
	isInRange,
	makeEmptyRow,
	normalizeRange,
	parseTSV,
	readClipboard,
	writeClipboard,
	ROW_FIELD_COUNT_KEY,
	type Position,
	type Row,
	type SelectionRange,
} from "./clipboardUtils";
import { getCellPositionFromElement, getMaxRowLength, getNextTabPosition, objectsToRowsWithFieldCounts, rebuildRow } from "./gridUtils";
import { createHistory, pushSnapshot, undo as historyUndo, redo as historyRedo, type HistoryState, type GridSnapshot } from "./history";
import { SaveCoordinator } from "./saveCoordinator";

interface CSVEditorAppProps {
	initialData: string;
	delimiter: string;
	autoSave: boolean;
	autoSaveDelay: number;
	allowColumnResize: boolean;
	/** When false, all rows are data rows; column names display as "Column 1..N". */
	firstRowIsHeader?: boolean;
	onSave: (csvText: string) => Promise<void>;
	/** Called once on mount with a flush function that saves pending changes. */
	onFlushReady?: (flush: () => Promise<void>) => void;
	/** Called whenever the grid has unsaved changes (dirty=true) or after a successful save (dirty=false). */
	onDirtyChange?: (dirty: boolean) => void;
}

interface ContextMenuState {
	rowIdx: number;
	colIdx: number;
	x: number;
	y: number;
}

interface HeaderEditorState {
	colIdx: number;
	value: string;
}

type CSVColumn = Column<Row> & {
	key: string;
	name: string;
	headerValue: string;
};

function makeColumn(index: number, headerValue = "", resizable = true): CSVColumn {
	return {
		key: `col${index}`,
		name: headerValue || `Column ${index + 1}`,
		headerValue,
		renderEditCell: renderTextEditor,
		resizable,
		sortable: true,
	};
}

/** Remap sort keys across a column insert/delete (local to this file; do not move to gridUtils). */
function remapSort(
	sortColumns: SortColumn[],
	edit: { type: "insert"; index: number } | { type: "delete"; index: number },
): SortColumn[] {
	const out: SortColumn[] = [];
	for (const sort of sortColumns) {
		const match = /^col(\d+)$/.exec(sort.columnKey);
		if (!match) {
			out.push(sort);
			continue;
		}
		const idx = parseInt(match[1]!, 10);
		if (edit.type === "insert") {
			out.push(idx >= edit.index ? { ...sort, columnKey: `col${idx + 1}` } : sort);
		} else {
			if (idx === edit.index) continue;
			out.push(idx > edit.index ? { ...sort, columnKey: `col${idx - 1}` } : sort);
		}
	}
	return out;
}

/** Normalize readClipboard() shapes: legacy string or { text } object. */
function normalizeClipboardText(value: unknown): string {
	if (typeof value === "string") return value;
	if (value && typeof value === "object" && typeof (value as { text?: unknown }).text === "string") {
		return (value as { text: string }).text;
	}
	return "";
}

/** Normalize writeClipboard() result: void (ok) or { ok: false } (failure). */
function isClipboardWriteOk(result: unknown): boolean {
	if (result && typeof result === "object" && "ok" in result) {
		return (result as { ok?: unknown }).ok !== false;
	}
	return true;
}
export default function CSVEditorApp({ initialData, delimiter, autoSave, autoSaveDelay, allowColumnResize, firstRowIsHeader = true, onSave, onFlushReady, onDirtyChange }: CSVEditorAppProps) {
	const parsedCSV = useMemo(() => parseCSV(initialData, delimiter, { firstRowIsHeader }), [delimiter, initialData, firstRowIsHeader]);
	// Preserve the original file's encoding and line-structure metadata on save.
	const serializeOptions = useMemo<SerializeOptions>(
		() => ({ eol: parsedCSV.eol, trailingNewline: parsedCSV.trailingNewline, hasBOM: parsedCSV.hasBOM }),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[],
	);
	const initialColumnCount = useMemo(
		() => Math.max(parsedCSV.headers.length, getMaxRowLength(parsedCSV.rows)),
		[parsedCSV],
	);

	const makeCol = useCallback(
		(index: number, headerValue = "") => makeColumn(index, headerValue, allowColumnResize),
		[allowColumnResize],
	);

	const [columns, setColumns] = useState<CSVColumn[]>(() =>
		Array.from({ length: initialColumnCount }, (_, index) =>
			// When firstRowIsHeader is false headers are empty — column names are auto-generated ("Column N")
			makeColumn(index, firstRowIsHeader ? (parsedCSV.headers[index] ?? "") : "", allowColumnResize),
		),
	);
	const [rows, setRows] = useState<Row[]>(() =>
		parsedCSV.rows.map((row) => createRow(row, initialColumnCount)),
	);
	const [sortColumns, setSortColumns] = useState<SortColumn[]>([]);
	const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
	const [selectionRange, setSelectionRange] = useState<SelectionRange | null>(null);
	const [headerEditor, setHeaderEditor] = useState<HeaderEditorState | null>(null);
	const [hasCellSelected, setHasCellSelected] = useState(false);

	// Column widths: controlled state so widths survive column insert/delete/rename.
	const [columnWidths, setColumnWidths] = useState<ColumnWidths>(() => new Map());
	// Number of header fields to serialize. Tracked separately from `columns`
	// (which is padded to the grid width) so jagged files preserve their widths.
	const [headerFieldCount, setHeaderFieldCount] = useState<number>(() => (firstRowIsHeader ? parsedCSV.headers.length : 0));

	const gridRef = useRef<DataGridHandle>(null);
	const containerRef = useRef<HTMLDivElement | null>(null);
	const currentCellPosition = useRef<Position>({ idx: 0, rowIdx: 0 });
	// Stable anchor for shift+click / shift+arrow selection (set on plain click only).
	const selectionAnchor = useRef<Position | null>(null);
	// The moving "focus" end of a shift+arrow selection — tracked independently of
	// normalizeRange so the cursor can move through the anchor in either direction.
	const selectionFocus = useRef<Position | null>(null);
	const isDragging = useRef(false);
	const dragStart = useRef<Position | null>(null);
	// Undo/redo history: mutable ref so pushes don't trigger re-renders.
	const historyRef = useRef<HistoryState>(createHistory());
	// F04: document session token captured before async clipboard reads; bumped on mount.
	const docSessionRef = useRef(0);
	// F04: latest-state mirror for use inside async clipboard continuations.
	const stateRef = useRef({ rows: [] as Row[], columns: [] as CSVColumn[], headerFieldCount: 0, sortColumns: [] as SortColumn[], sortedRows: [] as Row[], columnWidths: new Map() as ColumnWidths });
	// F08: last failed cut for retry.
	const pendingCutRef = useRef<null | { tsv: string }>(null);
	const [clipboardError, setClipboardError] = useState<string | null>(null);

	const clearRangeSelection = useCallback(() => {
		selectionAnchor.current = null;
		selectionFocus.current = null;
		setSelectionRange(null);
	}, []);

	// Save coordinator: serializes onSave calls so the latest edit always wins.
	// Settings and callbacks are fixed for the lifetime of this file view; the
	// view is remounted when settings are refreshed, so the coordinator must not
	// be recreated during ordinary React renders.
	const [coordinator] = useState(
		() =>
			new SaveCoordinator({
				save: onSave,
				autoSave,
				autoSaveDelay,
				onDirtyChange,
			}),
	);

	const sortedRows = useMemo(() => {
		if (sortColumns.length === 0) {
			return rows;
		}

		return [...rows].sort((a, b) => {
			for (const sort of sortColumns) {
				const aVal = a[sort.columnKey] ?? "";
				const bVal = b[sort.columnKey] ?? "";
				const comparison = aVal.localeCompare(bVal, undefined, { numeric: true });
				if (comparison !== 0) {
					return sort.direction === "ASC" ? comparison : -comparison;
				}
			}

			return 0;
		});
	}, [rows, sortColumns]);

	const rowSourceIndexById = useMemo(() => {
		const indexById = new Map<string, number>();
		rows.forEach((row, index) => {
			indexById.set(getRowId(row), index);
		});
		return indexById;
	}, [rows]);

	// F04: mirror latest state each render for async paste/cut continuations.
	stateRef.current = { rows, columns, headerFieldCount, sortColumns, sortedRows, columnWidths };

	const getOwnerDoc = useCallback(
		(): Document => containerRef.current?.ownerDocument ?? document,
		[],
	);

	const getOwnerBody = useCallback(
		(): HTMLElement => containerRef.current?.ownerDocument?.body ?? document.body,
		[],
	);

	// F04: bump the document session on mount so stale async pastes can abort.
	useEffect(() => {
		docSessionRef.current += 1;
	}, []);

	const renderedColumns = useMemo(
		() =>
			columns.map((column, columnIndex) => ({
				...column,
				renderCell: selectionRange
					? (props: { row: Row; column: Column<Row>; rowIdx: number }) => {
							const inRange = isInRange({ idx: columnIndex, rowIdx: props.rowIdx }, selectionRange);
							if (inRange) {
								return <div className="cell-in-range">{props.row[props.column.key] ?? ""}</div>;
							}

							return props.row[props.column.key] ?? "";
						}
					: undefined,
			})),
		[columns, selectionRange],
	);

	const buildCsvText = useCallback(
		(targetRows: Row[], targetColumns: CSVColumn[] = columns, targetHeaderFC: number = headerFieldCount) =>
			serializeCSV(
				targetColumns.slice(0, Math.max(targetHeaderFC, 0)).map((column) => column.headerValue),
				objectsToRowsWithFieldCounts(targetRows, targetColumns.length),
				delimiter,
				{ ...serializeOptions, firstRowIsHeader },
			),
		[columns, delimiter, firstRowIsHeader, headerFieldCount, serializeOptions],
	);

	const saveNow = useCallback(
		async (targetRows: Row[] = rows, targetColumns: CSVColumn[] = columns, targetHeaderFC: number = headerFieldCount) => {
			const csvText = buildCsvText(targetRows, targetColumns, targetHeaderFC);
			try {
				await coordinator.saveNow(csvText);
			} catch {
				// Already logged by SaveCoordinator; rejection signals dirty-not-saved.
			}
		},
		[buildCsvText, columns, coordinator, headerFieldCount, rows],
	);

	const triggerSave = useCallback(
		(targetRows: Row[], targetColumns: CSVColumn[] = columns, targetHeaderFC: number = headerFieldCount) => {
			const csvText = buildCsvText(targetRows, targetColumns, targetHeaderFC);
			coordinator.schedule(csvText);
		},
		[buildCsvText, columns, coordinator, headerFieldCount],
	);

	/**
	 * Capture the current grid state as a snapshot for the undo stack.
	 * Used by commit() and handleRowsChange.
	 */
	const captureSnapshot = useCallback(
		(prevRows: Row[], prevColumns: CSVColumn[], prevSortColumns: SortColumn[]): GridSnapshot => ({
			rows: prevRows,
			columns: prevColumns.map((c) => ({ key: c.key, name: c.name, headerValue: c.headerValue })),
			sortColumns: prevSortColumns,
			columnWidths,
			headerFieldCount,
		}),
		[columnWidths, headerFieldCount],
	);

	/**
	 * Apply a new rows+columns state, push the previous state onto the undo stack,
	 * and trigger a save. This is the single choke-point for all mutations.
	 */
	const commit = useCallback(
		(nextRows: Row[], nextColumns: CSVColumn[], nextSortColumns: SortColumn[], nextHeaderFC: number, triggerSaveFn: (r: Row[], c: CSVColumn[], h: number) => void) => {
			historyRef.current = pushSnapshot(
				historyRef.current,
				captureSnapshot(rows, columns, sortColumns),
			);
			if (nextColumns !== columns) {
				setColumns(nextColumns);
			}
			setRows(nextRows);
			if (nextSortColumns !== sortColumns) {
				setSortColumns(nextSortColumns);
			}
			if (nextHeaderFC !== headerFieldCount) {
				setHeaderFieldCount(nextHeaderFC);
			}
			triggerSaveFn(nextRows, nextColumns, nextHeaderFC);
		},
		[captureSnapshot, columns, headerFieldCount, rows, sortColumns],
	);

	const applyGridState = useCallback(
		(nextRows: Row[], nextColumns: CSVColumn[] = columns, resetSort = false, nextHeaderFC: number = headerFieldCount) => {
			const nextSortColumns = resetSort ? [] : sortColumns;
			commit(nextRows, nextColumns, nextSortColumns, nextHeaderFC, triggerSave);
		},
		[columns, commit, headerFieldCount, sortColumns, triggerSave],
	);

	const getSourceRowIndex = useCallback(
		(visibleRowIdx: number): number => {
			const visibleRow = sortedRows[visibleRowIdx];
			if (!visibleRow) return -1;

			return rowSourceIndexById.get(getRowId(visibleRow)) ?? -1;
		},
		[rowSourceIndexById, sortedRows],
	);

	const updateVisibleRow = useCallback(
		(visibleRowIdx: number, updater: (row: Row) => Row): Row[] | null => {
			const sourceIndex = getSourceRowIndex(visibleRowIdx);
			if (sourceIndex === -1) return null;

			const nextRows = [...rows];
			nextRows[sourceIndex] = updater(nextRows[sourceIndex]!);
			return nextRows;
		},
		[getSourceRowIndex, rows],
	);

	const appendRow = useCallback(() => {
		const creatingFirstColumn = columns.length === 0;
		const nextColumns = columns.length > 0 ? columns : [makeCol(0)];
		const nextRows = [...rows, makeEmptyRow(nextColumns.length)];
		// Creating the first column on an empty header-mode file starts the header line.
		const nextHeaderFC = creatingFirstColumn && firstRowIsHeader ? nextColumns.length : headerFieldCount;

		clearRangeSelection();
		applyGridState(nextRows, nextColumns, sortColumns.length > 0, nextHeaderFC);
		setContextMenu(null);

		const rowIdx = nextRows.length - 1;
		currentCellPosition.current = { idx: 0, rowIdx };
		requestAnimationFrame(() => {
			gridRef.current?.selectCell({ idx: 0, rowIdx }, { shouldFocusCell: true, enableEditor: true });
		});
	}, [applyGridState, clearRangeSelection, columns, firstRowIsHeader, headerFieldCount, makeCol, rows, sortColumns.length]);

	const selectGridCell = useCallback((position: Position, enableEditor = false) => {
		currentCellPosition.current = position;
		gridRef.current?.selectCell(position, { shouldFocusCell: true, enableEditor });
	}, []);

	const appendColumn = useCallback(() => {
		const insertIdx = columns.length;
		const nextColumns = [...columns, makeCol(insertIdx)];
		const nextRows = rows.map((row) =>
			rebuildRow(row, nextColumns.length, (columnIndex) => row[`col${columnIndex}`] ?? ""),
		);

		clearRangeSelection();
		applyGridState(nextRows, nextColumns, false, firstRowIsHeader ? nextColumns.length : 0);
	}, [applyGridState, clearRangeSelection, columns, firstRowIsHeader, makeCol, rows]);

	const renameSelectedColumn = useCallback(() => {
		// Headers are intentionally omitted from serialization when firstRowIsHeader is
		// false, so renaming would have no effect on disk — disable it entirely.
		if (!firstRowIsHeader || columns.length === 0) return;

		const selectedIdx = Math.min(currentCellPosition.current.idx, columns.length - 1);
		setHeaderEditor({
			colIdx: selectedIdx,
			value: columns[selectedIdx]?.headerValue ?? "",
		});
	}, [columns, firstRowIsHeader]);

	const submitHeaderRename = useCallback<SubmitEventHandler<HTMLFormElement>>(
		(event) => {
			event.preventDefault();
			if (!headerEditor) return;

			const nextColumns = columns.map((column, index) =>
				index === headerEditor.colIdx
					? {
							...column,
							headerValue: headerEditor.value,
							name: headerEditor.value || `Column ${index + 1}`,
						}
					: column,
			);

			const renamedIdx = headerEditor.colIdx;
			// Editing a header cell beyond the current header width widens the header line.
			applyGridState(rows, nextColumns, false, Math.max(headerFieldCount, headerEditor.colIdx + 1));
			setHeaderEditor(null);
			// F15: focus returns to the header cell.
			requestAnimationFrame(() => {
				try {
					gridRef.current?.selectCell({ idx: renamedIdx, rowIdx: 0 }, { shouldFocusCell: true });
				} catch {
					// best-effort
				}
			});
		},
		[applyGridState, columns, headerEditor, headerFieldCount, rows],
	);

	const cancelHeaderRename = useCallback(() => {
		const colIdx = headerEditor?.colIdx ?? 0;
		setHeaderEditor(null);
		// F15: focus returns to the header cell.
		requestAnimationFrame(() => {
			try {
				gridRef.current?.selectCell({ idx: colIdx, rowIdx: 0 }, { shouldFocusCell: true });
			} catch {
				// best-effort
			}
		});
	}, [headerEditor]);

	// Register the flush function with the parent (e.g. csvView) so it can await pending
	// saves before unmounting. Also install a fire-and-forget fallback on unmount.
	useEffect(() => {
		onFlushReady?.(() => coordinator.flush());

		return () => {
			// Fire-and-forget fallback flush on unmount (best-effort, async cannot be awaited here).
			// The awaited path is csvView's onUnloadFile, which calls the registered flush.
			// Swallow rejection here — failure is already logged and dirty state retained.
			coordinator.flush().catch(() => {});
		};
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	useEffect(() => {
		if (!contextMenu) return;

		const ownerDoc = getOwnerDoc();
		const handleClick = () => setContextMenu(null);
		const handleKey = (event: globalThis.KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				setContextMenu(null);
				try {
					gridRef.current?.selectCell(
						{ idx: contextMenu.colIdx, rowIdx: contextMenu.rowIdx },
						{ shouldFocusCell: true },
					);
				} catch {
					// best-effort focus restore
				}
			}
		};
		ownerDoc.addEventListener("click", handleClick);
		ownerDoc.addEventListener("keydown", handleKey);
		return () => {
			ownerDoc.removeEventListener("click", handleClick);
			ownerDoc.removeEventListener("keydown", handleKey);
		};
	}, [contextMenu, getOwnerDoc]);

	useEffect(() => {
		const gridEl = gridRef.current?.element;
		if (!gridEl) return;

		const ownerDoc = getOwnerDoc();
		const handlePointerMove = (event: PointerEvent) => {
			if (!isDragging.current || !dragStart.current) return;

			// F06: ignore header drags — only body cells extend a range selection.
			const targetEl = event.target as HTMLElement | null;
			if (targetEl?.closest?.('[role="columnheader"]')) return;

			const target = ownerDoc.elementFromPoint(event.clientX, event.clientY);
			if (!target) return;

			const position = getCellPositionFromElement(target);
			if (!position) return;

			setSelectionRange(normalizeRange(dragStart.current, position));
		};

		const handlePointerUp = () => {
			isDragging.current = false;
		};

		gridEl.addEventListener("pointermove", handlePointerMove);
		ownerDoc.addEventListener("pointerup", handlePointerUp);
		return () => {
			gridEl.removeEventListener("pointermove", handlePointerMove);
			ownerDoc.removeEventListener("pointerup", handlePointerUp);
		};
	}, [renderedColumns, getOwnerDoc]);

	// F15: header modal Escape cancels + focus restore is handled on close.
	useEffect(() => {
		if (!headerEditor) return;
		const ownerDoc = getOwnerDoc();
		const handleKey = (event: globalThis.KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				const colIdx = headerEditor.colIdx;
				setHeaderEditor(null);
				requestAnimationFrame(() => {
					try {
						gridRef.current?.selectCell({ idx: colIdx, rowIdx: 0 }, { shouldFocusCell: true });
					} catch {
						// best-effort
					}
				});
			}
		};
		ownerDoc.addEventListener("keydown", handleKey);
		return () => ownerDoc.removeEventListener("keydown", handleKey);
	}, [headerEditor, getOwnerDoc]);

	const handleRowsChange = useCallback(
		(nextVisibleRows: Row[], data: RowsChangeData<Row>) => {
			// Push current state to undo stack before applying the edit.
			historyRef.current = pushSnapshot(
				historyRef.current,
				captureSnapshot(rows, columns, sortColumns),
			);

			// Editing a cell beyond its row's field count extends only that row.
			const editedColIdx = data.column?.idx ?? 0;
			const extendsFieldCount = (row: Row): Row => ({
				...row,
				[ROW_FIELD_COUNT_KEY]: String(Math.max(getRowFieldCount(row), editedColIdx + 1)),
			});

			if (sortColumns.length === 0) {
				const nextRows = nextVisibleRows.map((row, idx) =>
					data.indexes.includes(idx) ? extendsFieldCount(row) : row,
				);
				setRows(nextRows);
				triggerSave(nextRows);
				return;
			}

			const nextRows = [...rows];
			for (const visibleRowIdx of data.indexes) {
				const updatedRow = nextVisibleRows[visibleRowIdx];
				if (!updatedRow) continue;

				const sourceIndex = rowSourceIndexById.get(getRowId(updatedRow));
				if (sourceIndex !== undefined) {
					nextRows[sourceIndex] = extendsFieldCount(updatedRow);
				}
			}

			setRows(nextRows);
			triggerSave(nextRows);
		},
		[captureSnapshot, columns, rowSourceIndexById, rows, sortColumns, triggerSave],
	);

	const handleSelectedCellChange = useCallback((args: CellSelectArgs<Row>) => {
		// F10: plain navigation resets the selection anchor/focus and clears any range.
		// Shift+arrow and shift+click manage selectionAnchor/Focus themselves and do not
		// route through selectCell, so reaching here means plain navigation.
		const newPos: Position = {
			idx: args.column.idx,
			rowIdx: args.rowIdx,
		};
		currentCellPosition.current = newPos;
		selectionAnchor.current = newPos;
		selectionFocus.current = newPos;
		setSelectionRange(null);
		setHasCellSelected(true);
	}, []);

	const handleCellMouseDown = useCallback((args: CellMouseArgs<Row>) => {
		const pos = { idx: args.column.idx, rowIdx: args.rowIdx };
		currentCellPosition.current = pos;
		// Do NOT touch the selection anchor here: onCellMouseDown fires before
		// onCellClick and cannot tell a plain click from a shift+click (no shiftKey
		// is available on CellMouseArgs). Resetting the anchor would make shift+click
		// anchor at the shift-clicked cell instead of the prior plain-click cell.
		// The anchor is owned by plain clicks (handleCellClick) and the first
		// shift+arrow (handleCellKeyDown). Drag selection uses `dragStart` below.
		isDragging.current = true;
		dragStart.current = pos;
	}, []);

	const handleCellClick = useCallback(
		(args: CellMouseArgs<Row>, event: CellMouseEvent) => {
			const clickPosition: Position = { idx: args.column.idx, rowIdx: args.rowIdx };

			if (event.shiftKey) {
				// Extend from the stable anchor (set on the last plain click), not the current cell.
				const anchor = selectionAnchor.current ?? currentCellPosition.current;
				setSelectionRange(normalizeRange(anchor, clickPosition));
				// Track the click target as the new moving focus.
				selectionFocus.current = clickPosition;
				args.selectCell(false);
				// currentCellPosition tracks the focused cell (the clicked target), but the
				// anchor must NOT move on shift+click so that subsequent shift+clicks extend
				// from the same origin (Excel semantics).
				currentCellPosition.current = clickPosition;
				return;
			}

			// Plain click: reset anchor, focus, and selection.
			selectionAnchor.current = clickPosition;
			selectionFocus.current = null;
			setSelectionRange(null);
			args.selectCell(false);
			currentCellPosition.current = clickPosition;
		},
		[],
	);

	/**
	 * Restore a snapshot's rows and columns into state and trigger a save.
	 * Used by both performUndo and performRedo.
	 */
	const restoreSnapshot = useCallback(
		(snapshot: GridSnapshot) => {
			const restoredColumns: CSVColumn[] = snapshot.columns.map((sc, index) =>
				makeColumn(index, sc.headerValue, allowColumnResize),
			);
			setColumns(restoredColumns);
			setRows(snapshot.rows);
			if (snapshot.sortColumns !== undefined) {
				setSortColumns(snapshot.sortColumns);
			}
			if (snapshot.columnWidths !== undefined) {
				setColumnWidths(snapshot.columnWidths);
			}
			const restoredHeaderFC = snapshot.headerFieldCount ?? headerFieldCount;
			if (snapshot.headerFieldCount !== undefined) {
				setHeaderFieldCount(snapshot.headerFieldCount);
			}
			clearRangeSelection();
			triggerSave(snapshot.rows, restoredColumns, restoredHeaderFC);
		},
		[allowColumnResize, clearRangeSelection, headerFieldCount, triggerSave],
	);

	const performUndo = useCallback(() => {
		const current: GridSnapshot = captureSnapshot(rows, columns, sortColumns);
		const result = historyUndo(historyRef.current, current);
		if (!result) return;
		historyRef.current = result.next;
		restoreSnapshot(result.snapshot);
	}, [captureSnapshot, columns, restoreSnapshot, rows, sortColumns]);

	const performRedo = useCallback(() => {
		const current: GridSnapshot = captureSnapshot(rows, columns, sortColumns);
		const result = historyRedo(historyRef.current, current);
		if (!result) return;
		historyRef.current = result.next;
		restoreSnapshot(result.snapshot);
	}, [captureSnapshot, columns, restoreSnapshot, rows, sortColumns]);

	/**
	 * F04: commit using the LATEST state as the undo base (for async continuations).
	 * Synchronous handlers keep using commit()/applyGridState; async paste/cut must use
	 * this so the undo snapshot reflects edits that landed while the clipboard promise
	 * was in flight.
	 */
	const commitLatest = useCallback(
		(nextRows: Row[], nextColumns: CSVColumn[], nextSortColumns: SortColumn[], nextHeaderFC: number) => {
			const prev = stateRef.current;
			historyRef.current = pushSnapshot(historyRef.current, {
				rows: prev.rows,
				columns: prev.columns.map((c) => ({ key: c.key, name: c.name, headerValue: c.headerValue })),
				sortColumns: prev.sortColumns,
				columnWidths: prev.columnWidths,
				headerFieldCount: prev.headerFieldCount,
			});
			if (nextColumns !== prev.columns) {
				setColumns(nextColumns);
			}
			setRows(nextRows);
			if (nextSortColumns !== prev.sortColumns) {
				setSortColumns(nextSortColumns);
			}
			if (nextHeaderFC !== prev.headerFieldCount) {
				setHeaderFieldCount(nextHeaderFC);
			}
			triggerSave(nextRows, nextColumns, nextHeaderFC);
		},
		[triggerSave],
	);

	/** F05: stop a cell-level undo/redo from bubbling to the container handler. */
	const swallowCellUndoRedo = useCallback((event: CellKeyboardEvent) => {
		event.preventGridDefault();
		(event as unknown as { preventDefault?: () => void }).preventDefault?.();
		(event as unknown as { stopPropagation?: () => void }).stopPropagation?.();
		const nativeEvent = (event as unknown as { nativeEvent?: Event }).nativeEvent;
		nativeEvent?.preventDefault?.();
		// Event.stopPropagation exists on native events; guard for test doubles.
		(nativeEvent as unknown as { stopPropagation?: () => void } | undefined)?.stopPropagation?.();
	}, []);

	/**
	 * F04: apply a parsed TSV grid at the latest position for a captured destination.
	 * Returns false when the destination row/column vanished (paste aborted).
	 */
	const applyPasteAtLatest = useCallback(
		(destRowId: string, destColKey: string, destColIdxFallback: number, grid: string[][]): boolean => {
			const latest = stateRef.current;
			const latestSorted = latest.sortedRows;
			const visibleIdx = latestSorted.findIndex((r) => getRowId(r) === destRowId);
			if (visibleIdx === -1) return false;

			let startCol = latest.columns.findIndex((c) => c.key === destColKey);
			if (startCol === -1) {
				startCol = Math.min(Math.max(destColIdxFallback, 0), latest.columns.length);
			}

			let maxColNeeded = latest.columns.length;
			for (const pasteRow of grid) {
				const needed = startCol + pasteRow.length;
				if (needed > maxColNeeded) maxColNeeded = needed;
			}
			const expandsColumns = maxColNeeded > latest.columns.length;

			let nextColumns = latest.columns;
			if (expandsColumns) {
				nextColumns = [
					...latest.columns,
					...Array.from({ length: maxColNeeded - latest.columns.length }, (_, i) =>
						makeColumn(latest.columns.length + i, "", allowColumnResize),
					),
				];
			}

			const idToSource = new Map<string, number>();
			latest.rows.forEach((row, index) => {
				idToSource.set(getRowId(row), index);
			});

			const nextRows: Row[] = expandsColumns
				? latest.rows.map((row) => rebuildRow(row, maxColNeeded, (i) => row[`col${i}`] ?? ""))
				: [...latest.rows];

			for (let rowOffset = 0; rowOffset < grid.length; rowOffset++) {
				const targetVisibleIdx = visibleIdx + rowOffset;
				const visibleRow = latestSorted[targetVisibleIdx];
				const sourceIndex = visibleRow ? (idToSource.get(getRowId(visibleRow)) ?? -1) : -1;
				const pasteRow = grid[rowOffset]!;
				const pasteWidth = startCol + pasteRow.length;
				let targetRow: Row;

				if (sourceIndex === -1) {
					targetRow = makeEmptyRow(nextColumns.length);
					nextRows.push(targetRow);
				} else {
					targetRow = { ...nextRows[sourceIndex]! };
					nextRows[sourceIndex] = targetRow;
				}

				for (let colOffset = 0; colOffset < pasteRow.length; colOffset++) {
					const targetCol = startCol + colOffset;
					targetRow[`col${targetCol}`] = pasteRow[colOffset] ?? "";
				}
				targetRow[ROW_FIELD_COUNT_KEY] = String(Math.max(getRowFieldCount(targetRow), pasteWidth));
			}

			const nextHeaderFC =
				expandsColumns && firstRowIsHeader ? maxColNeeded : latest.headerFieldCount;
			commitLatest(nextRows, nextColumns, latest.sortColumns, nextHeaderFC);
			return true;
		},
		[allowColumnResize, commitLatest, firstRowIsHeader],
	);

	/** F08: report a clipboard write failure without clearing any cells. */
	const reportClipboardFailure = useCallback((message: string, tsv: string) => {
		pendingCutRef.current = { tsv };
		setClipboardError(message);
		console.error(message);
	}, []);

	const retryClipboardCut = useCallback(() => {
		const pending = pendingCutRef.current;
		if (!pending) {
			setClipboardError(null);
			return;
		}
		void (async () => {
			try {
				const result = (await writeClipboard(pending.tsv)) as unknown;
				if (!isClipboardWriteOk(result)) {
					reportClipboardFailure("Cut failed: clipboard write was rejected.", pending.tsv);
					return;
				}
				pendingCutRef.current = null;
				setClipboardError(null);
			} catch {
				reportClipboardFailure("Cut failed: clipboard write threw.", pending.tsv);
			}
		})();
	}, [reportClipboardFailure]);

	const handleSortColumnsChange = useCallback(
		(nextSortColumns: SortColumn[]) => {
			// A range is stored in display coordinates; sorting changes which rows
			// those coordinates address, so discard it rather than cutting/clearing
			// unintended rows after the sort.
			clearRangeSelection();
			setSortColumns(nextSortColumns);
		},
		[clearRangeSelection],
	);

	const handleCellKeyDown = useCallback(
		(args: CellKeyDownArgs<Row>, event: CellKeyboardEvent) => {
			if (args.mode === "EDIT") {
				if (event.key === "Tab") {
					event.preventGridDefault();
					event.preventDefault();
					const nextPosition = getNextTabPosition(
						sortedRows.length,
						columns.length,
						{ idx: args.column.idx, rowIdx: args.rowIdx },
						event.shiftKey,
					);
					args.onClose(true, false);
					requestAnimationFrame(() => {
						selectGridCell(nextPosition);
					});
					return;
				}

				if (event.key === "Enter") {
					event.preventGridDefault();
					const direction = event.shiftKey ? -1 : 1;
					const nextRowIdx = Math.max(0, Math.min(sortedRows.length - 1, args.rowIdx + direction));
					args.onClose(true, false);
					requestAnimationFrame(() => {
						selectGridCell({ idx: args.column.idx, rowIdx: nextRowIdx }, true);
					});
				}

				return;
			}

			const currentIdx = args.column.idx;

			if (event.key === "Tab") {
				event.preventGridDefault();
				event.preventDefault();
				clearRangeSelection();
				selectGridCell(
					getNextTabPosition(
						sortedRows.length,
						columns.length,
						{ idx: currentIdx, rowIdx: args.rowIdx },
						event.shiftKey,
					),
				);
				return;
			}

			if (event.shiftKey && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) {
				event.preventGridDefault();

				// Use the dedicated anchor ref so normalizeRange cannot flip it.
				// On the first shift+arrow, set the anchor to the current cell.
				if (!selectionAnchor.current) {
					selectionAnchor.current = { idx: currentIdx, rowIdx: args.rowIdx };
				}
				const anchor = selectionAnchor.current;

				// Track the moving "focus" end independently of the normalized range so
				// the cursor can extend past the anchor in either direction.
				// On the first shift+arrow (focus not yet set), start from the current cell.
				const prevFocus = selectionFocus.current ?? { idx: currentIdx, rowIdx: args.rowIdx };

				let endIdx = prevFocus.idx;
				let endRowIdx = prevFocus.rowIdx;

				if (event.key === "ArrowUp") endRowIdx = Math.max(0, endRowIdx - 1);
				else if (event.key === "ArrowDown") endRowIdx = Math.min(sortedRows.length - 1, endRowIdx + 1);
				else if (event.key === "ArrowLeft") endIdx = Math.max(0, endIdx - 1);
				else if (event.key === "ArrowRight") endIdx = Math.min(columns.length - 1, endIdx + 1);

				const newFocus = { idx: endIdx, rowIdx: endRowIdx };
				selectionFocus.current = newFocus;
				setSelectionRange(normalizeRange(anchor, newFocus));
				return;
			}

			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !event.shiftKey) {
				// F05: single owner — swallow here so the container handler never double-fires.
				swallowCellUndoRedo(event);
				performUndo();
				return;
			}

			if (
				(event.ctrlKey || event.metaKey) &&
				(event.key.toLowerCase() === "y" || (event.key.toLowerCase() === "z" && event.shiftKey))
			) {
				// F05: single owner — swallow here so the container handler never double-fires.
				swallowCellUndoRedo(event);
				performRedo();
				return;
			}

			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
				event.preventGridDefault();
				// F07: route single cells through the same TSV extractor as ranges.
				if (selectionRange) {
					void writeClipboard(extractRangeAsTSV(sortedRows, selectionRange));
				} else {
					const pos: Position = { idx: args.column.idx, rowIdx: args.rowIdx };
					void writeClipboard(extractRangeAsTSV(sortedRows, { start: pos, end: pos }));
				}
				return;
			}

			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "x") {
				event.preventGridDefault();

				// F08: await the write and verify cells are unchanged before clearing.
				if (selectionRange) {
					const range = selectionRange;
					const snapshot: string[] = [];
					for (let r = range.start.rowIdx; r <= range.end.rowIdx; r++) {
						for (let c = range.start.idx; c <= range.end.idx; c++) {
							snapshot.push(sortedRows[r]?.[`col${c}`] ?? "");
						}
					}
					const tsv = extractRangeAsTSV(sortedRows, range);
					void (async () => {
						let result: unknown;
						try {
							result = (await writeClipboard(tsv)) as unknown;
						} catch {
							reportClipboardFailure("Cut failed: clipboard write threw.", tsv);
							return;
						}
						if (!isClipboardWriteOk(result)) {
							reportClipboardFailure("Cut failed: clipboard write was rejected.", tsv);
							return;
						}
						const latest = stateRef.current.sortedRows;
						let i = 0;
						for (let r = range.start.rowIdx; r <= range.end.rowIdx; r++) {
							for (let c = range.start.idx; c <= range.end.idx; c++, i++) {
								if ((latest[r]?.[`col${c}`] ?? "") !== snapshot[i]) return;
							}
						}
						const latestState = stateRef.current;
						const idToSource = new Map<string, number>();
						latestState.rows.forEach((row, index) => {
							idToSource.set(getRowId(row), index);
						});
						const nextRows = [...latestState.rows];
						for (let visibleRowIdx = range.start.rowIdx; visibleRowIdx <= range.end.rowIdx; visibleRowIdx++) {
							const visibleRow = latestState.sortedRows[visibleRowIdx];
							const sourceIndex = visibleRow ? (idToSource.get(getRowId(visibleRow)) ?? -1) : -1;
							if (sourceIndex === -1) continue;
							const nextRow = { ...nextRows[sourceIndex]! };
							for (let colIdx = range.start.idx; colIdx <= range.end.idx; colIdx++) {
								nextRow[`col${colIdx}`] = "";
							}
							nextRow[ROW_FIELD_COUNT_KEY] = String(
								Math.max(getRowFieldCount(nextRow), range.end.idx + 1),
							);
							nextRows[sourceIndex] = nextRow;
						}
						commitLatest(nextRows, latestState.columns, latestState.sortColumns, latestState.headerFieldCount);
					})();
					return;
				}

				const pos: Position = { idx: args.column.idx, rowIdx: args.rowIdx };
				const snapshotValue = sortedRows[pos.rowIdx]?.[args.column.key] ?? "";
				const singleTsv = extractRangeAsTSV(sortedRows, { start: pos, end: pos });
				void (async () => {
					let result: unknown;
					try {
						result = (await writeClipboard(singleTsv)) as unknown;
					} catch {
						reportClipboardFailure("Cut failed: clipboard write threw.", singleTsv);
						return;
					}
					if (!isClipboardWriteOk(result)) {
						reportClipboardFailure("Cut failed: clipboard write was rejected.", singleTsv);
						return;
					}
					const latest = stateRef.current;
					const visibleRow = latest.sortedRows[pos.rowIdx];
					if (!visibleRow) return;
					if ((visibleRow[args.column.key] ?? "") !== snapshotValue) return;
					const sourceIndex = latest.rows.findIndex((r) => getRowId(r) === getRowId(visibleRow));
					if (sourceIndex === -1) return;
					const nextRows = [...latest.rows];
					nextRows[sourceIndex] = {
						...nextRows[sourceIndex]!,
						[args.column.key]: "",
						[ROW_FIELD_COUNT_KEY]: String(
							Math.max(getRowFieldCount(nextRows[sourceIndex]!), args.column.idx + 1),
						),
					};
					commitLatest(nextRows, latest.columns, latest.sortColumns, latest.headerFieldCount);
				})();
				return;
			}

			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") {
				event.preventGridDefault();
				event.preventDefault();

				// F04: capture destination identity BEFORE the async read.
				const destPos: Position = {
					idx: currentCellPosition.current.idx,
					rowIdx: currentCellPosition.current.rowIdx,
				};
				const destRow = sortedRows[destPos.rowIdx];
				const destRowId = destRow ? getRowId(destRow) : "";
				const destColKey = columns[destPos.idx]?.key ?? `col${destPos.idx}`;
				const sessionToken = docSessionRef.current;
				void readClipboard().then((raw: unknown) => {
					if (sessionToken !== docSessionRef.current) return;
					const text = normalizeClipboardText(raw);
					const grid = parseTSV(text);
					if (grid.length === 0) return;
					if (!destRowId) return;
					applyPasteAtLatest(destRowId, destColKey, destPos.idx, grid);
				});
			}
		},
		[applyPasteAtLatest, clearRangeSelection, columns, commitLatest, performRedo, performUndo, reportClipboardFailure, selectGridCell, selectionRange, sortedRows, swallowCellUndoRedo],
		);

	const handleCellCopy = useCallback((args: CellCopyArgs<Row>, event: ClipboardEvent<HTMLDivElement>) => {
		event.clipboardData?.setData("text/plain", args.row[args.column.key] ?? "");
	}, []);

	const handleCellPaste = useCallback(
		(args: CellPasteArgs<Row>, event: ClipboardEvent<HTMLDivElement>) => {
			const text = event.clipboardData?.getData("text/plain") ?? "";
			// F07: accept full TSV matrices instead of rejecting tabs/newlines.
			const matrix = parseTSV(text);
			if (matrix.length === 0) return args.row;

			if (matrix.length === 1 && (matrix[0]?.length ?? 0) <= 1) {
				return {
					...args.row,
					[args.column.key]: matrix[0]?.[0] ?? "",
					[ROW_FIELD_COUNT_KEY]: String(Math.max(getRowFieldCount(args.row), args.column.idx + 1)),
				};
			}

			// Multi-cell: delegate to the same expanding paste command using the
			// args row/column position; return the row unchanged to avoid double-apply.
			const visibleIdx = sortedRows.findIndex((r) => getRowId(r) === getRowId(args.row));
			if (visibleIdx === -1) return args.row;
			applyPasteAtLatest(getRowId(args.row), args.column.key, args.column.idx, matrix);
			return args.row;
		},
		[applyPasteAtLatest, sortedRows],
	);

	const insertRowAbove = useCallback(() => {
		const pos = contextMenu ?? {
			rowIdx: currentCellPosition.current.rowIdx,
			colIdx: currentCellPosition.current.idx,
			x: 0,
			y: 0,
		};

		const sourceIndex = getSourceRowIndex(pos.rowIdx);
		if (sourceIndex === -1) return;

		const nextRows = [...rows];
		nextRows.splice(sourceIndex, 0, makeEmptyRow(columns.length));

		clearRangeSelection();
		applyGridState(nextRows, columns, sortColumns.length > 0);
		setContextMenu(null);
		currentCellPosition.current = { idx: pos.colIdx, rowIdx: sourceIndex };
		requestAnimationFrame(() => {
			gridRef.current?.selectCell(
				{ idx: pos.colIdx, rowIdx: sourceIndex },
				{ shouldFocusCell: true, enableEditor: true },
			);
		});
	}, [applyGridState, clearRangeSelection, columns, contextMenu, getSourceRowIndex, rows, sortColumns.length]);

	const insertRowBelow = useCallback(() => {
		const pos = contextMenu ?? {
			rowIdx: currentCellPosition.current.rowIdx,
			colIdx: currentCellPosition.current.idx,
			x: 0,
			y: 0,
		};

		const sourceIndex = getSourceRowIndex(pos.rowIdx);
		if (sourceIndex === -1) return;

		const insertIndex = sourceIndex + 1;
		const nextRows = [...rows];
		nextRows.splice(insertIndex, 0, makeEmptyRow(columns.length));

		clearRangeSelection();
		applyGridState(nextRows, columns, sortColumns.length > 0);
		setContextMenu(null);
		currentCellPosition.current = { idx: pos.colIdx, rowIdx: insertIndex };
		requestAnimationFrame(() => {
			gridRef.current?.selectCell(
				{ idx: pos.colIdx, rowIdx: insertIndex },
				{ shouldFocusCell: true, enableEditor: true },
			);
		});
	}, [applyGridState, clearRangeSelection, columns, contextMenu, getSourceRowIndex, rows, sortColumns.length]);

	const deleteRow = useCallback(() => {
		const pos = contextMenu ?? {
			rowIdx: currentCellPosition.current.rowIdx,
			colIdx: currentCellPosition.current.idx,
			x: 0,
			y: 0,
		};

		const sourceIndex = getSourceRowIndex(pos.rowIdx);
		if (sourceIndex === -1) return;

		const nextRows = rows.filter((_, index) => index !== sourceIndex);
		// Keep the active position in bounds after the row above it is removed.
		const maxRowIdx = Math.max(0, nextRows.length - 1);
		currentCellPosition.current = {
			idx: Math.min(pos.colIdx, Math.max(0, columns.length - 1)),
			rowIdx: Math.min(pos.rowIdx, maxRowIdx),
		};
		clearRangeSelection();
		applyGridState(nextRows);
		setContextMenu(null);
	}, [applyGridState, clearRangeSelection, columns, contextMenu, getSourceRowIndex, rows]);

	const insertColumnLeft = useCallback(() => {
		const pos = contextMenu ?? {
			rowIdx: currentCellPosition.current.rowIdx,
			colIdx: currentCellPosition.current.idx,
			x: 0,
			y: 0,
		};

		const insertIdx = pos.colIdx;
		const nextColumns = Array.from({ length: columns.length + 1 }, (_, index) => {
			if (index < insertIdx) return makeCol(index, columns[index]?.headerValue ?? "");
			if (index === insertIdx) return makeCol(index);
			return makeCol(index, columns[index - 1]?.headerValue ?? "");
		});
		const nextRows = rows.map((row) =>
			rebuildRow(row, nextColumns.length, (columnIndex) => {
				if (columnIndex < insertIdx) return row[`col${columnIndex}`] ?? "";
				if (columnIndex === insertIdx) return "";
				return row[`col${columnIndex - 1}`] ?? "";
			}),
		);

		// Shift column widths: columns at insertIdx and above shift right by one.
		const nextWidths = new Map<string, { type: "resized" | "measured"; width: number }>();
		for (const [key, val] of columnWidths) {
			const match = /^col(\d+)$/.exec(key);
			if (!match) continue;
			const idx = parseInt(match[1]!, 10);
			if (idx < insertIdx) {
				nextWidths.set(key, val);
			} else {
				nextWidths.set(`col${idx + 1}`, val);
			}
		}
		setColumnWidths(nextWidths);

		// F10: insertion at or before the active cell shifts it right.
		if (insertIdx <= currentCellPosition.current.idx) {
			currentCellPosition.current = {
				idx: currentCellPosition.current.idx + 1,
				rowIdx: currentCellPosition.current.rowIdx,
			};
		}
		clearRangeSelection();
		// F09: remap sort keys instead of resetting so sorts survive column edits.
		const nextSort = remapSort(sortColumns, { type: "insert", index: insertIdx });
		commit(nextRows, nextColumns, nextSort, firstRowIsHeader ? nextColumns.length : 0, triggerSave);
		setContextMenu(null);
	}, [clearRangeSelection, columnWidths, columns, commit, contextMenu, firstRowIsHeader, makeCol, rows, sortColumns, triggerSave]);

	const insertColumnRight = useCallback(() => {
		const pos = contextMenu ?? {
			rowIdx: currentCellPosition.current.rowIdx,
			colIdx: currentCellPosition.current.idx,
			x: 0,
			y: 0,
		};

		const insertIdx = pos.colIdx + 1;
		const nextColumns = Array.from({ length: columns.length + 1 }, (_, index) => {
			if (index < insertIdx) return makeCol(index, columns[index]?.headerValue ?? "");
			if (index === insertIdx) return makeCol(index);
			return makeCol(index, columns[index - 1]?.headerValue ?? "");
		});
		const nextRows = rows.map((row) =>
			rebuildRow(row, nextColumns.length, (columnIndex) => {
				if (columnIndex < insertIdx) return row[`col${columnIndex}`] ?? "";
				if (columnIndex === insertIdx) return "";
				return row[`col${columnIndex - 1}`] ?? "";
			}),
		);

		// Shift column widths: columns at insertIdx and above shift right by one.
		const nextWidths = new Map<string, { type: "resized" | "measured"; width: number }>();
		for (const [key, val] of columnWidths) {
			const match = /^col(\d+)$/.exec(key);
			if (!match) continue;
			const idx = parseInt(match[1]!, 10);
			if (idx < insertIdx) {
				nextWidths.set(key, val);
			} else {
				nextWidths.set(`col${idx + 1}`, val);
			}
		}
		setColumnWidths(nextWidths);

		// F10: insertion at or before the active cell shifts it right.
		if (insertIdx <= currentCellPosition.current.idx) {
			currentCellPosition.current = {
				idx: currentCellPosition.current.idx + 1,
				rowIdx: currentCellPosition.current.rowIdx,
			};
		}
		clearRangeSelection();
		// F09: remap sort keys instead of resetting so sorts survive column edits.
		const nextSortRight = remapSort(sortColumns, { type: "insert", index: insertIdx });
		commit(nextRows, nextColumns, nextSortRight, firstRowIsHeader ? nextColumns.length : 0, triggerSave);
		setContextMenu(null);
	}, [clearRangeSelection, columnWidths, columns, commit, contextMenu, firstRowIsHeader, makeCol, rows, sortColumns, triggerSave]);

	const deleteColumn = useCallback(() => {
		const pos = contextMenu ?? {
			rowIdx: currentCellPosition.current.rowIdx,
			colIdx: currentCellPosition.current.idx,
			x: 0,
			y: 0,
		};
		if (columns.length <= 1) return;

		const deletedIdx = pos.colIdx;
		const nextColumns = columns
			.filter((_, index) => index !== deletedIdx)
			.map((column, index) => makeCol(index, column.headerValue));
		const nextRows = rows.map((row) =>
			rebuildRow(row, nextColumns.length, (columnIndex) => {
				const sourceColumnIdx = columnIndex < deletedIdx ? columnIndex : columnIndex + 1;
				return row[`col${sourceColumnIdx}`] ?? "";
			}),
		);

		// Shift column widths: remove the deleted column; columns above shift left.
		const nextWidths = new Map<string, { type: "resized" | "measured"; width: number }>();
		for (const [key, val] of columnWidths) {
			const match = /^col(\d+)$/.exec(key);
			if (!match) continue;
			const idx = parseInt(match[1]!, 10);
			if (idx === deletedIdx) continue;
			if (idx < deletedIdx) {
				nextWidths.set(key, val);
			} else {
				nextWidths.set(`col${idx - 1}`, val);
			}
		}
		setColumnWidths(nextWidths);

		// F10: adjust the active cell for the removed column.
		const prevActive = currentCellPosition.current;
		if (deletedIdx < prevActive.idx) {
			currentCellPosition.current = { idx: prevActive.idx - 1, rowIdx: prevActive.rowIdx };
		} else {
			currentCellPosition.current = {
				idx: Math.min(pos.colIdx, Math.max(0, nextColumns.length - 1)),
				rowIdx: Math.min(pos.rowIdx, Math.max(0, rows.length - 1)),
			};
		}
		clearRangeSelection();
		// F09: drop sorts on the deleted column, shift keys above it down.
		const nextSortAfterDelete = remapSort(sortColumns, { type: "delete", index: deletedIdx });
		commit(
			nextRows,
			nextColumns,
			nextSortAfterDelete,
			firstRowIsHeader ? Math.min(headerFieldCount, nextColumns.length) : 0,
			triggerSave,
		);
		setContextMenu(null);
	}, [clearRangeSelection, columnWidths, columns, commit, contextMenu, firstRowIsHeader, headerFieldCount, makeCol, rows, sortColumns, triggerSave]);

	const clearCell = useCallback(() => {
		const pos = contextMenu ?? {
			rowIdx: currentCellPosition.current.rowIdx,
			colIdx: currentCellPosition.current.idx,
			x: 0,
			y: 0,
		};

		const nextRows = updateVisibleRow(pos.rowIdx, (row) => ({
			...row,
			[`col${pos.colIdx}`]: "",
			[ROW_FIELD_COUNT_KEY]: String(Math.max(getRowFieldCount(row), pos.colIdx + 1)),
		}));
		if (!nextRows) return;

		applyGridState(nextRows);
		setContextMenu(null);
	}, [applyGridState, contextMenu, updateVisibleRow]);

	const contextMenuCopy = useCallback(() => {
		const pos = contextMenu ?? {
			rowIdx: currentCellPosition.current.rowIdx,
			colIdx: currentCellPosition.current.idx,
			x: 0,
			y: 0,
		};

		// F07: single cells go through the same TSV extractor as ranges.
		if (selectionRange) {
			void writeClipboard(extractRangeAsTSV(sortedRows, selectionRange));
		} else {
			const single: Position = { idx: pos.colIdx, rowIdx: pos.rowIdx };
			void writeClipboard(extractRangeAsTSV(sortedRows, { start: single, end: single }));
		}

		setContextMenu(null);
	}, [contextMenu, selectionRange, sortedRows]);

	const contextMenuCut = useCallback(() => {
		const pos = contextMenu ?? {
			rowIdx: currentCellPosition.current.rowIdx,
			colIdx: currentCellPosition.current.idx,
			x: 0,
			y: 0,
		};

		// F08: await the write and verify cells are unchanged before clearing.
		if (selectionRange) {
			const range = selectionRange;
			const snapshot: string[] = [];
			for (let r = range.start.rowIdx; r <= range.end.rowIdx; r++) {
				for (let c = range.start.idx; c <= range.end.idx; c++) {
					snapshot.push(sortedRows[r]?.[`col${c}`] ?? "");
				}
			}
			const tsv = extractRangeAsTSV(sortedRows, range);
			setContextMenu(null);
			void (async () => {
				let result: unknown;
				try {
					result = (await writeClipboard(tsv)) as unknown;
				} catch {
					reportClipboardFailure("Cut failed: clipboard write threw.", tsv);
					return;
				}
				if (!isClipboardWriteOk(result)) {
					reportClipboardFailure("Cut failed: clipboard write was rejected.", tsv);
					return;
				}
				const latest = stateRef.current;
				let i = 0;
				for (let r = range.start.rowIdx; r <= range.end.rowIdx; r++) {
					for (let c = range.start.idx; c <= range.end.idx; c++, i++) {
						if ((latest.sortedRows[r]?.[`col${c}`] ?? "") !== snapshot[i]) return;
					}
				}
				const idToSource = new Map<string, number>();
				latest.rows.forEach((row, index) => {
					idToSource.set(getRowId(row), index);
				});
				const nextRows = [...latest.rows];
				for (let visibleRowIdx = range.start.rowIdx; visibleRowIdx <= range.end.rowIdx; visibleRowIdx++) {
					const visibleRow = latest.sortedRows[visibleRowIdx];
					const sourceIndex = visibleRow ? (idToSource.get(getRowId(visibleRow)) ?? -1) : -1;
					if (sourceIndex === -1) continue;
					const nextRow = { ...nextRows[sourceIndex]! };
					for (let colIdx = range.start.idx; colIdx <= range.end.idx; colIdx++) {
						nextRow[`col${colIdx}`] = "";
					}
					nextRow[ROW_FIELD_COUNT_KEY] = String(Math.max(getRowFieldCount(nextRow), range.end.idx + 1));
					nextRows[sourceIndex] = nextRow;
				}
				commitLatest(nextRows, latest.columns, latest.sortColumns, latest.headerFieldCount);
			})();
			return;
		}

		const singlePos: Position = { idx: pos.colIdx, rowIdx: pos.rowIdx };
		const snapshotValue = sortedRows[pos.rowIdx]?.[`col${pos.colIdx}`] ?? "";
		const singleTsv = extractRangeAsTSV(sortedRows, { start: singlePos, end: singlePos });
		const colKey = `col${pos.colIdx}`;
		setContextMenu(null);
		void (async () => {
			let result: unknown;
			try {
				result = (await writeClipboard(singleTsv)) as unknown;
			} catch {
				reportClipboardFailure("Cut failed: clipboard write threw.", singleTsv);
				return;
			}
			if (!isClipboardWriteOk(result)) {
				reportClipboardFailure("Cut failed: clipboard write was rejected.", singleTsv);
				return;
			}
			const latest = stateRef.current;
			const visibleRow = latest.sortedRows[singlePos.rowIdx];
			if (!visibleRow) return;
			if ((visibleRow[colKey] ?? "") !== snapshotValue) return;
			const sourceIndex = latest.rows.findIndex((r) => getRowId(r) === getRowId(visibleRow));
			if (sourceIndex === -1) return;
			const nextRows = [...latest.rows];
			nextRows[sourceIndex] = {
				...nextRows[sourceIndex]!,
				[colKey]: "",
				[ROW_FIELD_COUNT_KEY]: String(Math.max(getRowFieldCount(nextRows[sourceIndex]!), singlePos.idx + 1)),
			};
			commitLatest(nextRows, latest.columns, latest.sortColumns, latest.headerFieldCount);
		})();
	}, [commitLatest, contextMenu, reportClipboardFailure, selectionRange, sortedRows]);

	const contextMenuPaste = useCallback(() => {
		const pos = contextMenu ?? {
			rowIdx: currentCellPosition.current.rowIdx,
			colIdx: currentCellPosition.current.idx,
			x: 0,
			y: 0,
		};

		// F04: capture destination identity BEFORE the async read.
		const destRow = sortedRows[pos.rowIdx];
		const destRowId = destRow ? getRowId(destRow) : "";
		const destColKey = columns[pos.colIdx]?.key ?? `col${pos.colIdx}`;
		const destColIdx = pos.colIdx;
		const sessionToken = docSessionRef.current;
		void readClipboard().then((raw: unknown) => {
			if (sessionToken !== docSessionRef.current) return;
			const text = normalizeClipboardText(raw);
			const grid = parseTSV(text);
			if (grid.length === 0) return;
			if (!destRowId) return;
			applyPasteAtLatest(destRowId, destColKey, destColIdx, grid);
		});
		setContextMenu(null);
	}, [applyPasteAtLatest, columns, contextMenu, sortedRows]);

	const handleCellContextMenu = useCallback(
		(args: CellMouseArgs<Row>, event: CellMouseEvent) => {
			event.preventGridDefault();
			event.preventDefault();

			isDragging.current = false;
			dragStart.current = null;

			const clickPosition: Position = { idx: args.column.idx, rowIdx: args.rowIdx };
			if (selectionRange && !isInRange(clickPosition, selectionRange)) {
				clearRangeSelection();
			}

			setContextMenu({
				rowIdx: args.rowIdx,
				colIdx: args.column.idx,
				x: event.clientX,
				y: event.clientY,
			});
		},
		[clearRangeSelection, selectionRange],
	);

	const renderers = useMemo(
		() => ({
			noRowsFallback: (
				<div className="csv-empty-state">
					{columns.length === 0
						? "Use Add row to create the first column and row."
						: "Use Add row to start editing this file."}
				</div>
			),
		}),
		[columns.length],
	);

	/**
	 * Container-level keydown handler so undo/redo works even when no cell has focus
	 * (e.g. after clicking a toolbar button). Ignores events that originate from
	 * inputs, textareas, or contentEditable elements so native undo in cell editors
	 * and the header-rename input is not intercepted.
	 */
	const handleContainerKeyDown = useCallback(
		(event: KeyboardEvent<HTMLDivElement>) => {
			const target = event.target as HTMLElement;
			// F05: grid-cell events are owned by handleCellKeyDown — never double-fire here.
			if (target?.closest?.('[data-rdg-cell], [role="gridcell"]')) {
				return;
			}
			if (
				target.tagName === "INPUT" ||
				target.tagName === "TEXTAREA" ||
				target.isContentEditable
			) {
				return;
			}

			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !event.shiftKey) {
				event.preventDefault();
				performUndo();
				return;
			}

			if (
				(event.ctrlKey || event.metaKey) &&
				(event.key.toLowerCase() === "y" || (event.key.toLowerCase() === "z" && event.shiftKey))
			) {
				event.preventDefault();
				performRedo();
			}
		},
		[performRedo, performUndo],
	);

	// F15: clamp the context menu into the owner viewport (approx 200x240).
	const menuViewport = containerRef.current?.ownerDocument?.documentElement;
	const menuViewportW = menuViewport?.clientWidth || 1024;
	const menuViewportH = menuViewport?.clientHeight || 768;
	const menuX = contextMenu ? Math.max(0, Math.min(contextMenu.x, menuViewportW - 200)) : 0;
	const menuY = contextMenu ? Math.max(0, Math.min(contextMenu.y, menuViewportH - 240)) : 0;

	return (
		<div className="csv-editor-container" ref={containerRef} onKeyDown={handleContainerKeyDown}>
			<div className="csv-editor-toolbar">
				<div className="csv-editor-actions">
					<button type="button" onClick={appendRow}>
						Add row
					</button>
					<button type="button" onClick={appendColumn}>
						Add column
					</button>
					<button
						type="button"
						onClick={renameSelectedColumn}
						disabled={!firstRowIsHeader || columns.length === 0}
					>
						Rename column
					</button>
				</div>
				<button
					type="button"
					onClick={() => {
						void saveNow();
					}}
				>
					{autoSave ? "Save now" : "Save"}
				</button>
			</div>
			{Platform.isMobile && hasCellSelected && (
				<div className="csv-mobile-toolbar">
					<button type="button" onClick={performUndo}>Undo</button>
					<button type="button" onClick={performRedo}>Redo</button>
					<button type="button" onClick={insertRowAbove}>+ Row above</button>
					<button type="button" onClick={insertRowBelow}>+ Row below</button>
					<button type="button" onClick={deleteRow} disabled={rows.length <= 1}>Del row</button>
					<button type="button" onClick={insertColumnLeft}>+ Col left</button>
					<button type="button" onClick={insertColumnRight}>+ Col right</button>
					<button type="button" onClick={deleteColumn} disabled={columns.length <= 1}>Del col</button>
					<button type="button" onClick={clearCell}>Clear</button>
					<button type="button" onClick={contextMenuCopy}>Copy</button>
					<button type="button" onClick={contextMenuCut}>Cut</button>
					<button type="button" onClick={contextMenuPaste}>Paste</button>
				</div>
			)}
			{clipboardError && (
				<div className="csv-clipboard-error" role="alert">
					<span>{clipboardError}</span>
					<button type="button" onClick={retryClipboardCut}>
						Retry
					</button>
					<button type="button" onClick={() => setClipboardError(null)}>
						Dismiss
					</button>
				</div>
			)}
			<div className="csv-editor-grid">
				<DataGrid
					ref={gridRef}
					columns={renderedColumns}
					rows={sortedRows}
					rowKeyGetter={getRowId}
					onRowsChange={handleRowsChange}
					sortColumns={sortColumns}
					onSortColumnsChange={handleSortColumnsChange}
					onCellContextMenu={handleCellContextMenu}
					onCellKeyDown={handleCellKeyDown}
					onSelectedCellChange={handleSelectedCellChange}
					onCellMouseDown={handleCellMouseDown}
					onCellClick={handleCellClick}
					onCellCopy={handleCellCopy}
					onCellPaste={handleCellPaste}
					renderers={renderers}
					{...(allowColumnResize
						? {
								columnWidths,
								onColumnWidthsChange: setColumnWidths,
							}
						: {})}
				/>
			</div>
			{contextMenu &&
				createPortal(
					<div className="csv-context-menu" role="menu" style={{ left: menuX, top: menuY }}>
						<button type="button" role="menuitem" onClick={insertRowAbove}>Insert row above</button>
						<button type="button" role="menuitem" onClick={insertRowBelow}>Insert row below</button>
						<button type="button" role="menuitem" onClick={deleteRow} disabled={rows.length <= 1}>
							Delete row
						</button>
						<hr />
						<button type="button" role="menuitem" onClick={insertColumnLeft}>Insert column left</button>
						<button type="button" role="menuitem" onClick={insertColumnRight}>Insert column right</button>
						<button type="button" role="menuitem" onClick={deleteColumn} disabled={columns.length <= 1}>
							Delete column
						</button>
						<hr />
						<button type="button" role="menuitem" onClick={clearCell}>Clear cell</button>
						<hr />
						<button type="button" role="menuitem" onClick={contextMenuCopy}>Copy</button>
						<button type="button" role="menuitem" onClick={contextMenuCut}>Cut</button>
						<button type="button" role="menuitem" onClick={contextMenuPaste}>Paste</button>
					</div>,
					getOwnerBody(),
				)}
			{headerEditor &&
				createPortal(
					<div className="csv-modal-backdrop" onClick={cancelHeaderRename}>
						<div
							className="csv-modal"
							role="dialog"
							aria-modal="true"
							aria-label="Rename column"
							onClick={(event) => {
								event.stopPropagation();
							}}
						>
							<form onSubmit={submitHeaderRename}>
								<label className="csv-modal-label">
									Column name
									<input
										autoFocus
										type="text"
										value={headerEditor.value}
										onChange={(event) => {
											setHeaderEditor((current) =>
												current
													? {
															...current,
															value: event.target.value,
														}
													: current,
											);
										}}
									/>
								</label>
								<div className="csv-modal-actions">
									<button type="button" onClick={cancelHeaderRename}>
										Cancel
									</button>
									<button type="submit">Save</button>
								</div>
							</form>
						</div>
					</div>,
					getOwnerBody(),
				)}
		</div>
	);
}
