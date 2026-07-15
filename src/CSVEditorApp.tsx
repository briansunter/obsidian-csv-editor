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
			await coordinator.saveNow(csvText);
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

	const clearSelectedRange = useCallback(
		(range: SelectionRange): Row[] => {
			const nextRows = [...rows];

			for (let visibleRowIdx = range.start.rowIdx; visibleRowIdx <= range.end.rowIdx; visibleRowIdx++) {
				const sourceIndex = getSourceRowIndex(visibleRowIdx);
				if (sourceIndex === -1) continue;

				const nextRow = { ...nextRows[sourceIndex]! };
				for (let colIdx = range.start.idx; colIdx <= range.end.idx; colIdx++) {
					nextRow[`col${colIdx}`] = "";
				}
				nextRow[ROW_FIELD_COUNT_KEY] = String(Math.max(getRowFieldCount(nextRow), range.end.idx + 1));
				nextRows[sourceIndex] = nextRow;
			}

			return nextRows;
		},
		[getSourceRowIndex, rows],
	);

	const pasteGridIntoRows = useCallback(
		(startVisibleRow: number, startCol: number, grid: string[][]): { rows: Row[]; columns: CSVColumn[]; headerFieldCount: number } => {
			// Determine the maximum column index needed by this paste.
			let maxColNeeded = columns.length;
			for (const pasteRow of grid) {
				const needed = startCol + pasteRow.length;
				if (needed > maxColNeeded) maxColNeeded = needed;
			}
			const expandsColumns = maxColNeeded > columns.length;

			// Expand columns if required.
			let nextColumns = columns;
			if (expandsColumns) {
				nextColumns = [
					...columns,
					...Array.from({ length: maxColNeeded - columns.length }, (_, i) =>
						makeCol(columns.length + i, ""),
					),
				];
			}

			// When columns expand, rebuild every existing row to the new width (its field
			// count becomes maxColNeeded, matching the existing grid contract). Otherwise
			// keep existing rows — and their per-row field counts — untouched.
			const nextRows: Row[] = expandsColumns
				? rows.map((row) => rebuildRow(row, maxColNeeded, (i) => row[`col${i}`] ?? ""))
				: [...rows];

			for (let rowOffset = 0; rowOffset < grid.length; rowOffset++) {
				const visibleRowIdx = startVisibleRow + rowOffset;
				// When columns expanded, the source-index lookup still works against the original rows
				// length, but nextRows now contains expanded versions at the same indices.
				const sourceIndex = getSourceRowIndex(visibleRowIdx);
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
				// Extend this row's serializable field count to cover the pasted cells.
				targetRow[ROW_FIELD_COUNT_KEY] = String(Math.max(getRowFieldCount(targetRow), pasteWidth));
			}

			return {
				rows: nextRows,
				columns: nextColumns,
				headerFieldCount: expandsColumns && firstRowIsHeader ? maxColNeeded : headerFieldCount,
			};
		},
		[columns, firstRowIsHeader, getSourceRowIndex, headerFieldCount, makeCol, rows],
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

			// Editing a header cell beyond the current header width widens the header line.
			applyGridState(rows, nextColumns, false, Math.max(headerFieldCount, headerEditor.colIdx + 1));
			setHeaderEditor(null);
		},
		[applyGridState, columns, headerEditor, headerFieldCount, rows],
	);

	// Register the flush function with the parent (e.g. csvView) so it can await pending
	// saves before unmounting. Also install a fire-and-forget fallback on unmount.
	useEffect(() => {
		onFlushReady?.(() => coordinator.flush());

		return () => {
			// Fire-and-forget fallback flush on unmount (best-effort, async cannot be awaited here).
			// The awaited path is csvView's onUnloadFile, which calls the registered flush.
			void coordinator.flush();
		};
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	useEffect(() => {
		if (!contextMenu) return;

		const handleClick = () => setContextMenu(null);
		document.addEventListener("click", handleClick);
		return () => document.removeEventListener("click", handleClick);
	}, [contextMenu]);

	useEffect(() => {
		const gridEl = gridRef.current?.element;
		if (!gridEl) return;

		const handlePointerMove = (event: PointerEvent) => {
			if (!isDragging.current || !dragStart.current) return;

			const target = document.elementFromPoint(event.clientX, event.clientY);
			if (!target) return;

			const position = getCellPositionFromElement(target);
			if (!position) return;

			setSelectionRange(normalizeRange(dragStart.current, position));
		};

		const handlePointerUp = () => {
			isDragging.current = false;
		};

		gridEl.addEventListener("pointermove", handlePointerMove);
		document.addEventListener("pointerup", handlePointerUp);
		return () => {
			gridEl.removeEventListener("pointermove", handlePointerMove);
			document.removeEventListener("pointerup", handlePointerUp);
		};
	}, [renderedColumns]);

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
		currentCellPosition.current = {
			idx: args.column.idx,
			rowIdx: args.rowIdx,
		};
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
				event.preventGridDefault();
				performUndo();
				return;
			}

			if (
				(event.ctrlKey || event.metaKey) &&
				(event.key.toLowerCase() === "y" || (event.key.toLowerCase() === "z" && event.shiftKey))
			) {
				event.preventGridDefault();
				performRedo();
				return;
			}

			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
				if (selectionRange) {
					event.preventGridDefault();
					void writeClipboard(extractRangeAsTSV(sortedRows, selectionRange));
				}
				return;
			}

			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "x") {
				event.preventGridDefault();

				if (selectionRange) {
					void writeClipboard(extractRangeAsTSV(sortedRows, selectionRange));
					applyGridState(clearSelectedRange(selectionRange));
					return;
				}

				const cellValue = sortedRows[args.rowIdx]?.[args.column.key] ?? "";
				void writeClipboard(cellValue);

				const nextRows = updateVisibleRow(args.rowIdx, (row) => ({
					...row,
					[args.column.key]: "",
					[ROW_FIELD_COUNT_KEY]: String(Math.max(getRowFieldCount(row), args.column.idx + 1)),
				}));
				if (nextRows) {
					applyGridState(nextRows);
				}
				return;
			}

			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") {
				event.preventGridDefault();
				event.preventDefault();

				void readClipboard().then((text) => {
					const grid = parseTSV(text);
					if (grid.length === 0) return;

					const { rows: nextRows, columns: nextColumns, headerFieldCount: nextHeaderFC } = pasteGridIntoRows(
						currentCellPosition.current.rowIdx,
						currentCellPosition.current.idx,
						grid,
					);
					applyGridState(nextRows, nextColumns, false, nextHeaderFC);
				});
			}
		},
		[applyGridState, clearRangeSelection, clearSelectedRange, columns.length, pasteGridIntoRows, performRedo, performUndo, selectGridCell, selectionRange, sortedRows, updateVisibleRow],
		);

	const handleCellCopy = useCallback((args: CellCopyArgs<Row>, event: ClipboardEvent<HTMLDivElement>) => {
		event.clipboardData?.setData("text/plain", args.row[args.column.key] ?? "");
	}, []);

	const handleCellPaste = useCallback((args: CellPasteArgs<Row>, event: ClipboardEvent<HTMLDivElement>) => {
		const text = event.clipboardData?.getData("text/plain") ?? "";
		if (text.includes("\n") || text.includes("\t")) {
			return args.row;
		}

		return {
			...args.row,
			[args.column.key]: text,
			[ROW_FIELD_COUNT_KEY]: String(Math.max(getRowFieldCount(args.row), args.column.idx + 1)),
		};
	}, []);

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

		clearRangeSelection();
		applyGridState(nextRows, nextColumns, false, firstRowIsHeader ? nextColumns.length : 0);
		setContextMenu(null);
	}, [applyGridState, clearRangeSelection, columnWidths, columns, contextMenu, firstRowIsHeader, makeCol, rows]);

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

		clearRangeSelection();
		applyGridState(nextRows, nextColumns, false, firstRowIsHeader ? nextColumns.length : 0);
		setContextMenu(null);
	}, [applyGridState, clearRangeSelection, columnWidths, columns, contextMenu, firstRowIsHeader, makeCol, rows]);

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

		currentCellPosition.current = {
			idx: Math.min(pos.colIdx, Math.max(0, nextColumns.length - 1)),
			rowIdx: Math.min(pos.rowIdx, Math.max(0, rows.length - 1)),
		};
		clearRangeSelection();
		applyGridState(
			nextRows,
			nextColumns,
			false,
			firstRowIsHeader ? Math.min(headerFieldCount, nextColumns.length) : 0,
		);
		setContextMenu(null);
	}, [applyGridState, clearRangeSelection, columnWidths, columns, contextMenu, firstRowIsHeader, headerFieldCount, makeCol, rows]);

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

		if (selectionRange) {
			void writeClipboard(extractRangeAsTSV(sortedRows, selectionRange));
		} else {
			const value = sortedRows[pos.rowIdx]?.[`col${pos.colIdx}`] ?? "";
			void writeClipboard(value);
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

		if (selectionRange) {
			void writeClipboard(extractRangeAsTSV(sortedRows, selectionRange));
			applyGridState(clearSelectedRange(selectionRange));
			setContextMenu(null);
			return;
		}

		const value = sortedRows[pos.rowIdx]?.[`col${pos.colIdx}`] ?? "";
		void writeClipboard(value);

		const nextRows = updateVisibleRow(pos.rowIdx, (row) => ({
			...row,
			[`col${pos.colIdx}`]: "",
			[ROW_FIELD_COUNT_KEY]: String(Math.max(getRowFieldCount(row), pos.colIdx + 1)),
		}));
		if (nextRows) {
			applyGridState(nextRows);
		}
		setContextMenu(null);
	}, [applyGridState, clearSelectedRange, contextMenu, selectionRange, sortedRows, updateVisibleRow]);

	const contextMenuPaste = useCallback(() => {
		const pos = contextMenu ?? {
			rowIdx: currentCellPosition.current.rowIdx,
			colIdx: currentCellPosition.current.idx,
			x: 0,
			y: 0,
		};

		void readClipboard().then((text) => {
			const grid = parseTSV(text);
			if (grid.length === 0) return;

			const { rows: nextRows, columns: nextColumns, headerFieldCount: nextHeaderFC } = pasteGridIntoRows(pos.rowIdx, pos.colIdx, grid);
			applyGridState(nextRows, nextColumns, false, nextHeaderFC);
		});
		setContextMenu(null);
	}, [applyGridState, contextMenu, pasteGridIntoRows]);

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

	return (
		<div className="csv-editor-container" onKeyDown={handleContainerKeyDown}>
			<div className="csv-editor-toolbar">
				<div className="csv-editor-actions">
					<button type="button" onClick={appendRow} tabIndex={-1}>
						Add row
					</button>
					<button type="button" onClick={appendColumn} tabIndex={-1}>
						Add column
					</button>
					<button
						type="button"
						onClick={renameSelectedColumn}
						disabled={!firstRowIsHeader || columns.length === 0}
						tabIndex={-1}
					>
						Rename column
					</button>
				</div>
				<button
					type="button"
					tabIndex={-1}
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
					<div className="csv-context-menu" style={{ left: contextMenu.x, top: contextMenu.y }}>
						<button onClick={insertRowAbove}>Insert row above</button>
						<button onClick={insertRowBelow}>Insert row below</button>
						<button onClick={deleteRow} disabled={rows.length <= 1}>
							Delete row
						</button>
						<hr />
						<button onClick={insertColumnLeft}>Insert column left</button>
						<button onClick={insertColumnRight}>Insert column right</button>
						<button onClick={deleteColumn} disabled={columns.length <= 1}>
							Delete column
						</button>
						<hr />
						<button onClick={clearCell}>Clear cell</button>
						<hr />
						<button onClick={contextMenuCopy}>Copy</button>
						<button onClick={contextMenuCut}>Cut</button>
						<button onClick={contextMenuPaste}>Paste</button>
					</div>,
					document.body,
				)}
			{headerEditor &&
				createPortal(
					<div className="csv-modal-backdrop" onClick={() => setHeaderEditor(null)}>
						<div
							className="csv-modal"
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
									<button type="button" onClick={() => setHeaderEditor(null)}>
										Cancel
									</button>
									<button type="submit">Save</button>
								</div>
							</form>
						</div>
					</div>,
					document.body,
				)}
		</div>
	);
}
