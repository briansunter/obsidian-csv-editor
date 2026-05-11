import { Platform } from "obsidian";
import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type SubmitEventHandler } from "react";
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
	type DataGridHandle,
	type RowsChangeData,
	type SortColumn,
	renderTextEditor,
} from "react-data-grid";
import { parseCSV, serializeCSV } from "./csvParser";
import {
	ROW_ID_KEY,
	createRow,
	extractRangeAsTSV,
	getRowId,
	isInRange,
	makeEmptyRow,
	normalizeRange,
	parseTSV,
	readClipboard,
	writeClipboard,
	type Position,
	type Row,
	type SelectionRange,
} from "./clipboardUtils";

interface CSVEditorAppProps {
	initialData: string;
	delimiter: string;
	autoSave: boolean;
	autoSaveDelay: number;
	allowColumnResize: boolean;
	onSave: (csvText: string) => Promise<void>;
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

function getCellPositionFromElement(el: Element): Position | null {
	const cell = el.closest("[role='gridcell'], [role='columnheader']");
	if (!cell) return null;

	const colIdx = Number(cell.getAttribute("aria-colindex")) - 1;
	const row = cell.closest("[aria-rowindex]");
	if (!row) return null;

	const rowIdx = Number(row.getAttribute("aria-rowindex")) - 1;
	if (Number.isNaN(colIdx) || Number.isNaN(rowIdx)) return null;

	return { idx: colIdx, rowIdx };
}

function getMaxRowLength(rows: string[][]): number {
	let maxLength = 0;

	for (const row of rows) {
		if (row.length > maxLength) {
			maxLength = row.length;
		}
	}

	return maxLength;
}

function getNextTabPosition(rowCount: number, columnCount: number, current: Position, shiftKey: boolean): Position {
	if (rowCount === 0 || columnCount === 0) {
		return current;
	}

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

function rebuildRow(row: Row, colCount: number, resolveValue: (columnIndex: number) => string): Row {
	const nextRow = { [ROW_ID_KEY]: getRowId(row) } as Row;

	for (let i = 0; i < colCount; i++) {
		nextRow[`col${i}`] = resolveValue(i);
	}

	return nextRow;
}

export default function CSVEditorApp({ initialData, delimiter, autoSave, autoSaveDelay, allowColumnResize, onSave }: CSVEditorAppProps) {
	const parsedCSV = useMemo(() => parseCSV(initialData, delimiter), [delimiter, initialData]);
	const initialColumnCount = useMemo(
		() => Math.max(parsedCSV.headers.length, getMaxRowLength(parsedCSV.rows)),
		[parsedCSV],
	);

	const makeCol = useCallback(
		(index: number, headerValue = "") => makeColumn(index, headerValue, allowColumnResize),
		[allowColumnResize],
	);

	const [columns, setColumns] = useState<CSVColumn[]>(() =>
		Array.from({ length: initialColumnCount }, (_, index) => makeColumn(index, parsedCSV.headers[index] ?? "", allowColumnResize)),
	);
	const [rows, setRows] = useState<Row[]>(() =>
		parsedCSV.rows.map((row) => createRow(row, initialColumnCount)),
	);
	const [sortColumns, setSortColumns] = useState<SortColumn[]>([]);
	const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
	const [selectionRange, setSelectionRange] = useState<SelectionRange | null>(null);
	const [headerEditor, setHeaderEditor] = useState<HeaderEditorState | null>(null);
	const [hasCellSelected, setHasCellSelected] = useState(false);

	const gridRef = useRef<DataGridHandle>(null);
	const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
	const currentCellPosition = useRef<Position>({ idx: 0, rowIdx: 0 });
	const isDragging = useRef(false);
	const dragStart = useRef<Position | null>(null);

	const sortedRows = useMemo(() => {
		if (sortColumns.length === 0) {
			return rows;
		}

		return [...rows].sort((a, b) => {
			for (const sort of sortColumns) {
				const aVal = a[sort.columnKey] ?? "";
				const bVal = b[sort.columnKey] ?? "";
				const comparison = aVal.localeCompare(bVal);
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
		(targetRows: Row[], targetColumns: CSVColumn[] = columns) =>
			serializeCSV(
				targetColumns.map((column) => column.headerValue),
				objectsToRows(targetRows, targetColumns.length),
				delimiter,
			),
		[columns, delimiter],
	);

	const saveNow = useCallback(
		async (targetRows: Row[] = rows, targetColumns: CSVColumn[] = columns) => {
			clearTimeout(saveTimer.current);

			try {
				await onSave(buildCsvText(targetRows, targetColumns));
			} catch (error) {
				console.error("CSV Editor save failed", error);
			}
		},
		[buildCsvText, columns, onSave, rows],
	);

	const triggerSave = useCallback(
		(targetRows: Row[], targetColumns: CSVColumn[] = columns) => {
			if (!autoSave) return;

			const csvText = buildCsvText(targetRows, targetColumns);
			clearTimeout(saveTimer.current);
			saveTimer.current = setTimeout(() => {
				void onSave(csvText).catch((error) => {
					console.error("CSV Editor save failed", error);
				});
			}, autoSaveDelay);
		},
		[autoSave, autoSaveDelay, buildCsvText, columns, onSave],
	);

	const applyGridState = useCallback(
		(nextRows: Row[], nextColumns: CSVColumn[] = columns, resetSort = false) => {
			if (nextColumns !== columns) {
				setColumns(nextColumns);
			}
			setRows(nextRows);
			if (resetSort) {
				setSortColumns([]);
			}
			triggerSave(nextRows, nextColumns);
		},
		[columns, triggerSave],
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
				nextRows[sourceIndex] = nextRow;
			}

			return nextRows;
		},
		[getSourceRowIndex, rows],
	);

	const pasteGridIntoRows = useCallback(
		(startVisibleRow: number, startCol: number, grid: string[][]): Row[] => {
			const nextRows = [...rows];

			for (let rowOffset = 0; rowOffset < grid.length; rowOffset++) {
				const visibleRowIdx = startVisibleRow + rowOffset;
				const sourceIndex = getSourceRowIndex(visibleRowIdx);
				let targetRow: Row;

				if (sourceIndex === -1) {
					targetRow = makeEmptyRow(columns.length);
					nextRows.push(targetRow);
				} else {
					targetRow = { ...nextRows[sourceIndex]! };
					nextRows[sourceIndex] = targetRow;
				}

				for (let colOffset = 0; colOffset < grid[rowOffset]!.length; colOffset++) {
					const targetCol = startCol + colOffset;
					if (targetCol < columns.length) {
						targetRow[`col${targetCol}`] = grid[rowOffset]![colOffset] ?? "";
					}
				}
			}

			return nextRows;
		},
		[columns.length, getSourceRowIndex, rows],
	);

	const appendRow = useCallback(() => {
		const nextColumns = columns.length > 0 ? columns : [makeCol(0)];
		const nextRows = [...rows, makeEmptyRow(nextColumns.length)];

		setSelectionRange(null);
		applyGridState(nextRows, nextColumns, sortColumns.length > 0);
		setContextMenu(null);

		const rowIdx = nextRows.length - 1;
		currentCellPosition.current = { idx: 0, rowIdx };
		requestAnimationFrame(() => {
			gridRef.current?.selectCell({ idx: 0, rowIdx }, { shouldFocusCell: true, enableEditor: true });
		});
	}, [applyGridState, columns, rows, sortColumns.length]);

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

		setSelectionRange(null);
		applyGridState(nextRows, nextColumns);
	}, [applyGridState, columns, rows]);

	const renameSelectedColumn = useCallback(() => {
		if (columns.length === 0) return;

		const selectedIdx = Math.min(currentCellPosition.current.idx, columns.length - 1);
		setHeaderEditor({
			colIdx: selectedIdx,
			value: columns[selectedIdx]?.headerValue ?? "",
		});
	}, [columns]);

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

			applyGridState(rows, nextColumns);
			setHeaderEditor(null);
		},
		[applyGridState, columns, headerEditor, rows],
	);

	useEffect(() => {
		return () => clearTimeout(saveTimer.current);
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
			if (sortColumns.length === 0) {
				setRows(nextVisibleRows);
				triggerSave(nextVisibleRows);
				return;
			}

			const nextRows = [...rows];
			for (const visibleRowIdx of data.indexes) {
				const updatedRow = nextVisibleRows[visibleRowIdx];
				if (!updatedRow) continue;

				const sourceIndex = rowSourceIndexById.get(getRowId(updatedRow));
				if (sourceIndex !== undefined) {
					nextRows[sourceIndex] = updatedRow;
				}
			}

			setRows(nextRows);
			triggerSave(nextRows);
		},
		[rowSourceIndexById, rows, sortColumns.length, triggerSave],
	);

	const handleSelectedCellChange = useCallback((args: CellSelectArgs<Row>) => {
		currentCellPosition.current = {
			idx: args.column.idx,
			rowIdx: args.rowIdx,
		};
		setHasCellSelected(true);
	}, []);

	const handleCellMouseDown = useCallback((args: CellMouseArgs<Row>) => {
		currentCellPosition.current = { idx: args.column.idx, rowIdx: args.rowIdx };
		isDragging.current = true;
		dragStart.current = { idx: args.column.idx, rowIdx: args.rowIdx };
	}, []);

	const handleCellClick = useCallback(
		(args: CellMouseArgs<Row>, event: CellMouseEvent) => {
			const clickPosition: Position = { idx: args.column.idx, rowIdx: args.rowIdx };

			if (event.shiftKey) {
				setSelectionRange(normalizeRange(currentCellPosition.current, clickPosition));
				args.selectCell(false);
				currentCellPosition.current = clickPosition;
				return;
			}

			setSelectionRange(null);
			args.selectCell(false);
			currentCellPosition.current = clickPosition;
		},
		[],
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
				setSelectionRange(null);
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

				const anchor = selectionRange ?? {
					start: { idx: currentIdx, rowIdx: args.rowIdx },
					end: { idx: currentIdx, rowIdx: args.rowIdx },
				};
				let endIdx = anchor.end.idx;
				let endRowIdx = anchor.end.rowIdx;

				if (event.key === "ArrowUp") endRowIdx = Math.max(0, endRowIdx - 1);
				else if (event.key === "ArrowDown") endRowIdx = Math.min(sortedRows.length - 1, endRowIdx + 1);
				else if (event.key === "ArrowLeft") endIdx = Math.max(0, endIdx - 1);
				else if (event.key === "ArrowRight") endIdx = Math.min(columns.length - 1, endIdx + 1);

				setSelectionRange(normalizeRange(anchor.start, { idx: endIdx, rowIdx: endRowIdx }));
				return;
			}

			if ((event.ctrlKey || event.metaKey) && event.key === "c") {
				if (selectionRange) {
					event.preventGridDefault();
					void writeClipboard(extractRangeAsTSV(sortedRows, selectionRange));
				}
				return;
			}

			if ((event.ctrlKey || event.metaKey) && event.key === "x") {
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
				}));
				if (nextRows) {
					applyGridState(nextRows);
				}
				return;
			}

			if ((event.ctrlKey || event.metaKey) && event.key === "v") {
				event.preventGridDefault();
				event.preventDefault();

				void readClipboard().then((text) => {
					const grid = parseTSV(text);
					if (grid.length === 0) return;

					const nextRows = pasteGridIntoRows(
						currentCellPosition.current.rowIdx,
						currentCellPosition.current.idx,
						grid,
					);
					applyGridState(nextRows);
				});
			}
			},
			[applyGridState, clearSelectedRange, columns.length, pasteGridIntoRows, selectGridCell, selectionRange, sortedRows, updateVisibleRow],
		);

	const handleCellCopy = useCallback((args: CellCopyArgs<Row>, event: ClipboardEvent<HTMLDivElement>) => {
		event.clipboardData?.setData("text/plain", args.row[args.column.key] ?? "");
	}, []);

	const handleCellPaste = useCallback((args: CellPasteArgs<Row>, event: ClipboardEvent<HTMLDivElement>) => {
		const text = event.clipboardData?.getData("text/plain") ?? "";
		if (text.includes("\n") || text.includes("\t")) {
			return args.row;
		}

		return { ...args.row, [args.column.key]: text };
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

		setSelectionRange(null);
		applyGridState(nextRows, columns, sortColumns.length > 0);
		setContextMenu(null);
		currentCellPosition.current = { idx: pos.colIdx, rowIdx: sourceIndex };
		requestAnimationFrame(() => {
			gridRef.current?.selectCell(
				{ idx: pos.colIdx, rowIdx: sourceIndex },
				{ shouldFocusCell: true, enableEditor: true },
			);
		});
	}, [applyGridState, columns, contextMenu, getSourceRowIndex, rows, sortColumns.length]);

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

		setSelectionRange(null);
		applyGridState(nextRows, columns, sortColumns.length > 0);
		setContextMenu(null);
		currentCellPosition.current = { idx: pos.colIdx, rowIdx: insertIndex };
		requestAnimationFrame(() => {
			gridRef.current?.selectCell(
				{ idx: pos.colIdx, rowIdx: insertIndex },
				{ shouldFocusCell: true, enableEditor: true },
			);
		});
	}, [applyGridState, columns, contextMenu, getSourceRowIndex, rows, sortColumns.length]);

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
		setSelectionRange(null);
		applyGridState(nextRows);
		setContextMenu(null);
	}, [applyGridState, contextMenu, getSourceRowIndex, rows]);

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

		setSelectionRange(null);
		applyGridState(nextRows, nextColumns);
		setContextMenu(null);
	}, [applyGridState, columns, contextMenu, makeCol, rows]);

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

		setSelectionRange(null);
		applyGridState(nextRows, nextColumns);
		setContextMenu(null);
	}, [applyGridState, columns, contextMenu, makeCol, rows]);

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

		setSelectionRange(null);
		applyGridState(nextRows, nextColumns);
		setContextMenu(null);
	}, [applyGridState, columns, contextMenu, makeCol, rows]);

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

			const nextRows = pasteGridIntoRows(pos.rowIdx, pos.colIdx, grid);
			applyGridState(nextRows);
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
				setSelectionRange(null);
			}

			setContextMenu({
				rowIdx: args.rowIdx,
				colIdx: args.column.idx,
				x: event.clientX,
				y: event.clientY,
			});
		},
		[selectionRange],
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

		return (
			<div className="csv-editor-container">
				<div className="csv-editor-toolbar">
					<div className="csv-editor-actions">
						<button type="button" onClick={appendRow} tabIndex={-1}>
							Add row
						</button>
						<button type="button" onClick={appendColumn} tabIndex={-1}>
							Add column
						</button>
						<button type="button" onClick={renameSelectedColumn} disabled={columns.length === 0} tabIndex={-1}>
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
					onSortColumnsChange={setSortColumns}
					onCellContextMenu={handleCellContextMenu}
					onCellKeyDown={handleCellKeyDown}
					onSelectedCellChange={handleSelectedCellChange}
					onCellMouseDown={handleCellMouseDown}
					onCellClick={handleCellClick}
					onCellCopy={handleCellCopy}
					onCellPaste={handleCellPaste}
					renderers={renderers}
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

function objectsToRows(objs: Row[], colCount: number): string[][] {
	return objs.map((obj) => {
		const row: string[] = [];
		for (let i = 0; i < colCount; i++) {
			row.push(obj[`col${i}`] ?? "");
		}
		return row;
	});
}
