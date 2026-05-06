import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent } from "react";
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
	smartCompare,
	type Position,
	type Row,
	type SelectionRange,
} from "./clipboardUtils";
import { ContextMenu, type ContextMenuSection } from "./ContextMenu";
import { HeaderEditModal } from "./HeaderEditModal";
import { Toolbar, type SaveStatus } from "./Toolbar";

interface CSVEditorAppProps {
	initialData: string;
	delimiter: string;
	autoSave: boolean;
	autoSaveDelay: number;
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
}

type CSVColumn = Column<Row> & {
	key: string;
	name: string;
	headerValue: string;
};

type RenderHeaderProps = Parameters<NonNullable<Column<Row>["renderHeaderCell"]>>[0];

const SAVED_BADGE_DURATION_MS = 1500;
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const modKey = isMac ? "⌘" : "Ctrl";

function makeColumn(index: number, headerValue = ""): CSVColumn {
	return {
		key: `col${index}`,
		name: headerValue || `Column ${index + 1}`,
		headerValue,
		renderEditCell: renderTextEditor,
		resizable: true,
		sortable: true,
		minWidth: 60,
	};
}

function getCellPositionFromElement(el: Element): Position | null {
	const cell = el.closest("[role='gridcell']");
	if (!cell) return null;

	const colIdx = Number(cell.getAttribute("aria-colindex")) - 1;
	const row = cell.closest("[aria-rowindex]");
	if (!row) return null;

	const rowIdx = Number(row.getAttribute("aria-rowindex")) - 2;
	if (Number.isNaN(colIdx) || Number.isNaN(rowIdx) || rowIdx < 0) return null;

	return { idx: colIdx, rowIdx };
}

function getMaxRowLength(rows: string[][]): number {
	let maxLength = 0;
	for (const row of rows) {
		if (row.length > maxLength) maxLength = row.length;
	}
	return maxLength;
}

function getNextTabPosition(rowCount: number, columnCount: number, current: Position, shiftKey: boolean): Position {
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

function rebuildRow(row: Row, colCount: number, resolveValue: (columnIndex: number) => string): Row {
	const nextRow = { [ROW_ID_KEY]: getRowId(row) } as Row;
	for (let i = 0; i < colCount; i++) {
		nextRow[`col${i}`] = resolveValue(i);
	}
	return nextRow;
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

function insertColumnAt(
	columns: CSVColumn[],
	rows: Row[],
	insertIdx: number,
): { columns: CSVColumn[]; rows: Row[] } {
	const nextColumns = Array.from({ length: columns.length + 1 }, (_, index) => {
		if (index < insertIdx) return makeColumn(index, columns[index]?.headerValue ?? "");
		if (index === insertIdx) return makeColumn(index, "");
		return makeColumn(index, columns[index - 1]?.headerValue ?? "");
	});

	const nextRows = rows.map((row) =>
		rebuildRow(row, nextColumns.length, (columnIndex) => {
			if (columnIndex < insertIdx) return row[`col${columnIndex}`] ?? "";
			if (columnIndex === insertIdx) return "";
			return row[`col${columnIndex - 1}`] ?? "";
		}),
	);

	return { columns: nextColumns, rows: nextRows };
}

export default function CSVEditorApp({ initialData, delimiter, autoSave, autoSaveDelay, onSave }: CSVEditorAppProps) {
	const parsedCSV = useMemo(() => parseCSV(initialData, delimiter), [delimiter, initialData]);
	const initialColumnCount = useMemo(
		() => Math.max(parsedCSV.headers.length, getMaxRowLength(parsedCSV.rows)),
		[parsedCSV],
	);

	const [columns, setColumns] = useState<CSVColumn[]>(() =>
		Array.from({ length: initialColumnCount }, (_, index) =>
			makeColumn(index, parsedCSV.headers[index] ?? ""),
		),
	);
	const [rows, setRows] = useState<Row[]>(() =>
		parsedCSV.rows.map((row) => createRow(row, initialColumnCount)),
	);
	const [sortColumns, setSortColumns] = useState<SortColumn[]>([]);
	const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
	const [selectionRange, setSelectionRange] = useState<SelectionRange | null>(null);
	const [headerEditor, setHeaderEditor] = useState<HeaderEditorState | null>(null);
	const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");

	const gridRef = useRef<DataGridHandle>(null);
	const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
	const savedBadgeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
	const currentCellPosition = useRef<Position>({ idx: 0, rowIdx: 0 });
	const isDragging = useRef(false);
	const dragStart = useRef<Position | null>(null);

	const sortedRows = useMemo(() => {
		if (sortColumns.length === 0) return rows;

		return [...rows].sort((a, b) => {
			for (const sort of sortColumns) {
				const cmp = smartCompare(a[sort.columnKey] ?? "", b[sort.columnKey] ?? "");
				if (cmp !== 0) {
					return sort.direction === "ASC" ? cmp : -cmp;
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

	const beginRenameColumn = useCallback((colIdx: number) => {
		setHeaderEditor({ colIdx });
	}, []);

	const renderHeader = useCallback(
		(props: RenderHeaderProps) => {
			const dataIdx = props.column.idx;
			return (
				<div className="csv-header-cell">
					<span className="csv-header-cell-name">{props.column.name}</span>
					<button
						type="button"
						className="csv-header-cell-edit"
						aria-label="Rename column"
						title="Rename column"
						tabIndex={-1}
						onMouseDown={(event) => {
							event.stopPropagation();
						}}
						onClick={(event) => {
							event.stopPropagation();
							beginRenameColumn(dataIdx);
						}}
					>
						<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
							<path d="M12 20h9" />
							<path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4Z" />
						</svg>
					</button>
				</div>
			);
		},
		[beginRenameColumn],
	);

	const renderedColumns = useMemo(
		() =>
			columns.map((column, columnIndex) => ({
				...column,
				renderHeaderCell: renderHeader,
				renderCell: selectionRange
					? (props: { row: Row; column: Column<Row>; rowIdx: number }) => {
							const inRange = isInRange({ idx: columnIndex, rowIdx: props.rowIdx }, selectionRange);
							const value = props.row[props.column.key] ?? "";
							if (inRange) {
								return <div className="cell-in-range">{value}</div>;
							}
							return value;
						}
					: undefined,
			})),
		[columns, renderHeader, selectionRange],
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

	const flashSaved = useCallback(() => {
		setSaveStatus("saved");
		clearTimeout(savedBadgeTimer.current);
		savedBadgeTimer.current = setTimeout(() => {
			setSaveStatus((current) => (current === "saved" ? "idle" : current));
		}, SAVED_BADGE_DURATION_MS);
	}, []);

	const performSave = useCallback(
		async (csvText: string) => {
			setSaveStatus("saving");
			try {
				await onSave(csvText);
				flashSaved();
			} catch (error) {
				console.error("CSV Editor save failed", error);
				setSaveStatus("error");
			}
		},
		[flashSaved, onSave],
	);

	const saveNow = useCallback(
		async (targetRows: Row[] = rows, targetColumns: CSVColumn[] = columns) => {
			clearTimeout(saveTimer.current);
			await performSave(buildCsvText(targetRows, targetColumns));
		},
		[buildCsvText, columns, performSave, rows],
	);

	const triggerSave = useCallback(
		(targetRows: Row[], targetColumns: CSVColumn[] = columns) => {
			if (!autoSave) {
				setSaveStatus("pending");
				return;
			}
			setSaveStatus("pending");
			const csvText = buildCsvText(targetRows, targetColumns);
			clearTimeout(saveTimer.current);
			saveTimer.current = setTimeout(() => {
				void performSave(csvText);
			}, autoSaveDelay);
		},
		[autoSave, autoSaveDelay, buildCsvText, columns, performSave],
	);

	const applyGridState = useCallback(
		(nextRows: Row[], nextColumns: CSVColumn[] = columns, resetSort = false) => {
			if (nextColumns !== columns) setColumns(nextColumns);
			setRows(nextRows);
			if (resetSort) setSortColumns([]);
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

				const gridRow = grid[rowOffset]!;
				for (let colOffset = 0; colOffset < gridRow.length; colOffset++) {
					const targetCol = startCol + colOffset;
					if (targetCol < columns.length) {
						targetRow[`col${targetCol}`] = gridRow[colOffset] ?? "";
					}
				}
			}

			return nextRows;
		},
		[columns.length, getSourceRowIndex, rows],
	);

	const selectGridCell = useCallback((position: Position, enableEditor = false) => {
		currentCellPosition.current = position;
		gridRef.current?.selectCell(position, { shouldFocusCell: true, enableEditor });
	}, []);

	const appendRow = useCallback(() => {
		const nextColumns = columns.length > 0 ? columns : [makeColumn(0)];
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

	const appendColumn = useCallback(() => {
		const insertIdx = columns.length;
		const nextColumns = [...columns, makeColumn(insertIdx)];
		const nextRows = rows.map((row) =>
			rebuildRow(row, nextColumns.length, (columnIndex) => row[`col${columnIndex}`] ?? ""),
		);

		setSelectionRange(null);
		applyGridState(nextRows, nextColumns);
	}, [applyGridState, columns, rows]);

	const renameSelectedColumn = useCallback(() => {
		if (columns.length === 0) return;
		const selectedIdx = Math.min(currentCellPosition.current.idx, columns.length - 1);
		setHeaderEditor({ colIdx: Math.max(0, selectedIdx) });
	}, [columns.length]);

	const submitHeaderRename = useCallback(
		(value: string) => {
			if (!headerEditor) return;

			const nextColumns = columns.map((column, index) =>
				index === headerEditor.colIdx
					? { ...column, headerValue: value, name: value || `Column ${index + 1}` }
					: column,
			);

			applyGridState(rows, nextColumns);
			setHeaderEditor(null);
		},
		[applyGridState, columns, headerEditor, rows],
	);

	useEffect(() => {
		return () => {
			clearTimeout(saveTimer.current);
			clearTimeout(savedBadgeTimer.current);
		};
	}, []);

	useEffect(() => {
		if (!contextMenu) return;
		const handleScroll = () => setContextMenu(null);
		window.addEventListener("scroll", handleScroll, true);
		window.addEventListener("resize", handleScroll);
		return () => {
			window.removeEventListener("scroll", handleScroll, true);
			window.removeEventListener("resize", handleScroll);
		};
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
	}, []);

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
		currentCellPosition.current = { idx: args.column.idx, rowIdx: args.rowIdx };
	}, []);

	const handleCellMouseDown = useCallback((args: CellMouseArgs<Row>, event: CellMouseEvent) => {
		if (event.button !== 0) return;
		currentCellPosition.current = { idx: args.column.idx, rowIdx: args.rowIdx };
		isDragging.current = true;
		dragStart.current = { idx: args.column.idx, rowIdx: args.rowIdx };
	}, []);

	const handleCellClick = useCallback((args: CellMouseArgs<Row>, event: CellMouseEvent) => {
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
	}, []);

	const cutAtCell = useCallback(
		(rowIdx: number, colIdx: number) => {
			const value = sortedRows[rowIdx]?.[`col${colIdx}`] ?? "";
			void navigator.clipboard.writeText(value).catch(() => undefined);

			const nextRows = updateVisibleRow(rowIdx, (row) => ({ ...row, [`col${colIdx}`]: "" }));
			if (nextRows) applyGridState(nextRows);
		},
		[applyGridState, sortedRows, updateVisibleRow],
	);

	const cutSelection = useCallback(() => {
		if (!selectionRange) return;
		void navigator.clipboard.writeText(extractRangeAsTSV(sortedRows, selectionRange)).catch(() => undefined);
		applyGridState(clearSelectedRange(selectionRange));
	}, [applyGridState, clearSelectedRange, selectionRange, sortedRows]);

	const copySelection = useCallback(() => {
		if (!selectionRange) return;
		void navigator.clipboard.writeText(extractRangeAsTSV(sortedRows, selectionRange)).catch(() => undefined);
	}, [selectionRange, sortedRows]);

	const pasteFromClipboard = useCallback(
		(rowIdx: number, colIdx: number) => {
			void navigator.clipboard
				.readText()
				.then((text) => {
					const grid = parseTSV(text);
					if (grid.length === 0) return;
					applyGridState(pasteGridIntoRows(rowIdx, colIdx, grid));
				})
				.catch(() => undefined);
		},
		[applyGridState, pasteGridIntoRows],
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
					requestAnimationFrame(() => selectGridCell(nextPosition));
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

			if (event.key === "Escape" && selectionRange) {
				event.preventGridDefault();
				setSelectionRange(null);
				return;
			}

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

			if ((event.key === "Delete" || event.key === "Backspace") && selectionRange) {
				event.preventGridDefault();
				event.preventDefault();
				applyGridState(clearSelectedRange(selectionRange));
				return;
			}

			if (event.ctrlKey || event.metaKey) {
				if (event.key === "s") {
					event.preventGridDefault();
					event.preventDefault();
					void saveNow();
					return;
				}

				if (event.key === "c" && selectionRange) {
					event.preventGridDefault();
					copySelection();
					return;
				}

				if (event.key === "x") {
					event.preventGridDefault();
					if (selectionRange) {
						cutSelection();
					} else {
						cutAtCell(args.rowIdx, args.column.idx);
					}
					return;
				}

				if (event.key === "v") {
					event.preventGridDefault();
					event.preventDefault();
					pasteFromClipboard(currentCellPosition.current.rowIdx, currentCellPosition.current.idx);
					return;
				}

				if (event.key === "a") {
					event.preventGridDefault();
					event.preventDefault();
					if (sortedRows.length > 0 && columns.length > 0) {
						setSelectionRange({
							start: { idx: 0, rowIdx: 0 },
							end: { idx: columns.length - 1, rowIdx: sortedRows.length - 1 },
						});
					}
					return;
				}
			}
		},
		[
			applyGridState,
			clearSelectedRange,
			columns.length,
			copySelection,
			cutAtCell,
			cutSelection,
			pasteFromClipboard,
			saveNow,
			selectGridCell,
			selectionRange,
			sortedRows.length,
		],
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

	const insertRowRelative = useCallback(
		(target: ContextMenuState, offset: 0 | 1) => {
			const sourceIndex = getSourceRowIndex(target.rowIdx);
			if (sourceIndex === -1) return;

			const insertIndex = sourceIndex + offset;
			const nextRows = [...rows];
			nextRows.splice(insertIndex, 0, makeEmptyRow(columns.length));

			setSelectionRange(null);
			applyGridState(nextRows, columns, sortColumns.length > 0);
			setContextMenu(null);

			currentCellPosition.current = { idx: target.colIdx, rowIdx: insertIndex };
			requestAnimationFrame(() => {
				gridRef.current?.selectCell(
					{ idx: target.colIdx, rowIdx: insertIndex },
					{ shouldFocusCell: true, enableEditor: true },
				);
			});
		},
		[applyGridState, columns, getSourceRowIndex, rows, sortColumns.length],
	);

	const insertColumnRelative = useCallback(
		(target: ContextMenuState, offset: 0 | 1) => {
			const insertIdx = target.colIdx + offset;
			const next = insertColumnAt(columns, rows, insertIdx);
			setSelectionRange(null);
			applyGridState(next.rows, next.columns);
			setContextMenu(null);
		},
		[applyGridState, columns, rows],
	);

	const deleteContextRow = useCallback(
		(target: ContextMenuState) => {
			const sourceIndex = getSourceRowIndex(target.rowIdx);
			if (sourceIndex === -1) return;

			const nextRows = rows.filter((_, index) => index !== sourceIndex);
			setSelectionRange(null);
			applyGridState(nextRows);
			setContextMenu(null);
		},
		[applyGridState, getSourceRowIndex, rows],
	);

	const deleteContextColumn = useCallback(
		(target: ContextMenuState) => {
			if (columns.length <= 1) return;

			const deletedIdx = target.colIdx;
			const nextColumns = columns
				.filter((_, index) => index !== deletedIdx)
				.map((column, index) => makeColumn(index, column.headerValue));
			const nextRows = rows.map((row) =>
				rebuildRow(row, nextColumns.length, (columnIndex) => {
					const sourceColumnIdx = columnIndex < deletedIdx ? columnIndex : columnIndex + 1;
					return row[`col${sourceColumnIdx}`] ?? "";
				}),
			);

			setSelectionRange(null);
			applyGridState(nextRows, nextColumns);
			setContextMenu(null);
		},
		[applyGridState, columns, rows],
	);

	const clearContextCell = useCallback(
		(target: ContextMenuState) => {
			const nextRows = updateVisibleRow(target.rowIdx, (row) => ({
				...row,
				[`col${target.colIdx}`]: "",
			}));
			if (!nextRows) return;
			applyGridState(nextRows);
			setContextMenu(null);
		},
		[applyGridState, updateVisibleRow],
	);

	const contextMenuCopy = useCallback(
		(target: ContextMenuState) => {
			if (selectionRange) {
				void navigator.clipboard.writeText(extractRangeAsTSV(sortedRows, selectionRange)).catch(() => undefined);
			} else {
				const value = sortedRows[target.rowIdx]?.[`col${target.colIdx}`] ?? "";
				void navigator.clipboard.writeText(value).catch(() => undefined);
			}
			setContextMenu(null);
		},
		[selectionRange, sortedRows],
	);

	const contextMenuCut = useCallback(
		(target: ContextMenuState) => {
			if (selectionRange) {
				cutSelection();
			} else {
				cutAtCell(target.rowIdx, target.colIdx);
			}
			setContextMenu(null);
		},
		[cutAtCell, cutSelection, selectionRange],
	);

	const contextMenuPaste = useCallback(
		(target: ContextMenuState) => {
			pasteFromClipboard(target.rowIdx, target.colIdx);
			setContextMenu(null);
		},
		[pasteFromClipboard],
	);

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
					<div className="csv-empty-state-title">This CSV is empty</div>
					<div className="csv-empty-state-hint">
						Use <strong>Add row</strong> or paste tab-separated data to start editing.
					</div>
				</div>
			),
		}),
		[],
	);

	const contextMenuSections = useMemo<ContextMenuSection[]>(() => {
		if (!contextMenu) return [];
		const target = contextMenu;

		return [
			[
				{ id: "row-above", label: "Insert row above", onSelect: () => insertRowRelative(target, 0) },
				{ id: "row-below", label: "Insert row below", onSelect: () => insertRowRelative(target, 1) },
				{
					id: "row-delete",
					label: "Delete row",
					disabled: rows.length <= 1,
					onSelect: () => deleteContextRow(target),
				},
			],
			[
				{ id: "col-left", label: "Insert column left", onSelect: () => insertColumnRelative(target, 0) },
				{ id: "col-right", label: "Insert column right", onSelect: () => insertColumnRelative(target, 1) },
				{
					id: "col-rename",
					label: "Rename column",
					onSelect: () => {
						beginRenameColumn(target.colIdx);
						setContextMenu(null);
					},
				},
				{
					id: "col-delete",
					label: "Delete column",
					disabled: columns.length <= 1,
					onSelect: () => deleteContextColumn(target),
				},
			],
			[
				{ id: "cell-clear", label: "Clear cell", onSelect: () => clearContextCell(target) },
			],
			[
				{ id: "copy", label: "Copy", shortcut: `${modKey}+C`, onSelect: () => contextMenuCopy(target) },
				{ id: "cut", label: "Cut", shortcut: `${modKey}+X`, onSelect: () => contextMenuCut(target) },
				{ id: "paste", label: "Paste", shortcut: `${modKey}+V`, onSelect: () => contextMenuPaste(target) },
			],
		];
	}, [
		beginRenameColumn,
		clearContextCell,
		columns.length,
		contextMenu,
		contextMenuCopy,
		contextMenuCut,
		contextMenuPaste,
		deleteContextColumn,
		deleteContextRow,
		insertColumnRelative,
		insertRowRelative,
		rows.length,
	]);

	const editingColumn = headerEditor ? columns[headerEditor.colIdx] : null;

	return (
		<div className="csv-editor-container">
			<Toolbar
				rowCount={sortedRows.length}
				columnCount={columns.length}
				autoSave={autoSave}
				saveStatus={saveStatus}
				canRenameColumn={columns.length > 0}
				saveShortcut={`${modKey}+S`}
				onAddRow={appendRow}
				onAddColumn={appendColumn}
				onRenameColumn={renameSelectedColumn}
				onSaveNow={() => {
					void saveNow();
				}}
			/>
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
			{contextMenu && (
				<ContextMenu
					position={{ x: contextMenu.x, y: contextMenu.y }}
					sections={contextMenuSections}
					onClose={() => setContextMenu(null)}
				/>
			)}
			{headerEditor && editingColumn && (
				<HeaderEditModal
					initialValue={editingColumn.headerValue}
					columnNumber={headerEditor.colIdx + 1}
					onSubmit={submitHeaderRename}
					onCancel={() => setHeaderEditor(null)}
				/>
			)}
		</div>
	);
}
