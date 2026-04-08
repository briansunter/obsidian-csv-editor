import { useState, useRef, useCallback, useMemo, useEffect } from "react";
import { createPortal } from "react-dom";
import {
	DataGrid,
	type DataGridHandle,
	type Column,
	type SortColumn,
	renderTextEditor,
	type CellMouseEvent,
	type CellMouseArgs,
} from "react-data-grid";
import { parseCSV, serializeCSV } from "./csvParser";

interface CSVEditorAppProps {
	initialData: string;
	delimiter: string;
	autoSave: boolean;
	autoSaveDelay: number;
	onSave: (csvText: string) => void;
}

interface Row {
	[key: string]: string;
}

interface ContextMenuState {
	rowIdx: number;
	colIdx: number;
	x: number;
	y: number;
}

function makeColumn(index: number, name?: string): Column<Row> {
	return {
		key: `col${index}`,
		name: name || `Column ${index + 1}`,
		renderEditCell: renderTextEditor,
		resizable: true,
		sortable: true,
	};
}

function makeEmptyRow(colCount: number): Row {
	const row: Row = {};
	for (let i = 0; i < colCount; i++) {
		row[`col${i}`] = "";
	}
	return row;
}

export default function CSVEditorApp({ initialData, delimiter, autoSave, autoSaveDelay, onSave }: CSVEditorAppProps) {
	const { headers: initialHeaders, rows: initialRows } = useMemo(() => parseCSV(initialData, delimiter), [initialData, delimiter]);

	const [columns, setColumns] = useState<Column<Row>[]>(() =>
		initialHeaders.map((header, i) => makeColumn(i, header || undefined)),
	);

	const [rows, setRows] = useState<Row[]>(() => rowsToObjects(initialRows));
	const [sortColumns, setSortColumns] = useState<SortColumn[]>([]);
	const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
	const gridRef = useRef<DataGridHandle>(null);
	const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

	const triggerSave = useCallback(
		(newRows: Row[], newColumns?: Column<Row>[]) => {
			if (!autoSave) return;
			const cols = newColumns ?? columns;
			const csvText = serializeCSV(
				cols.map((c) => c.name as string),
				objectsToRows(newRows, cols.length),
				delimiter,
			);
			clearTimeout(saveTimer.current);
			saveTimer.current = setTimeout(() => onSave(csvText), autoSaveDelay);
		},
		[autoSave, autoSaveDelay, columns, delimiter, onSave],
	);

	const handleRowsChange = useCallback(
		(newRows: Row[]) => {
			setRows(newRows);
			triggerSave(newRows);
		},
		[triggerSave],
	);

	// Close context menu on click outside
	useEffect(() => {
		if (!contextMenu) return;
		const handleClick = () => setContextMenu(null);
		document.addEventListener("click", handleClick);
		return () => document.removeEventListener("click", handleClick);
	}, [contextMenu]);

	// --- Context menu handlers ---

	const insertRowAbove = useCallback(() => {
		if (!contextMenu) return;
		const newRow = makeEmptyRow(columns.length);
		const newRows = [...rows];
		newRows.splice(contextMenu.rowIdx, 0, newRow);
		setRows(newRows);
		triggerSave(newRows);
		const { colIdx, rowIdx } = contextMenu;
		setContextMenu(null);
		requestAnimationFrame(() => gridRef.current?.selectCell({ idx: colIdx, rowIdx }, { shouldFocusCell: true, enableEditor: true }));
	}, [contextMenu, columns.length, rows, triggerSave]);

	const insertRowBelow = useCallback(() => {
		if (!contextMenu) return;
		const newRow = makeEmptyRow(columns.length);
		const newRows = [...rows];
		newRows.splice(contextMenu.rowIdx + 1, 0, newRow);
		setRows(newRows);
		triggerSave(newRows);
		const { colIdx, rowIdx } = contextMenu;
		setContextMenu(null);
		requestAnimationFrame(() => gridRef.current?.selectCell({ idx: colIdx, rowIdx: rowIdx + 1 }, { shouldFocusCell: true, enableEditor: true }));
	}, [contextMenu, columns.length, rows, triggerSave]);

	const deleteRow = useCallback(() => {
		if (!contextMenu || rows.length <= 1) return;
		const newRows = rows.filter((_, idx) => idx !== contextMenu.rowIdx);
		setRows(newRows);
		triggerSave(newRows);
		setContextMenu(null);
	}, [contextMenu, rows, triggerSave]);

	const insertColumnLeft = useCallback(() => {
		if (!contextMenu) return;
		const insertIdx = contextMenu.colIdx;
		const newColumns: Column<Row>[] = [];
		for (let i = 0; i < columns.length + 1; i++) {
			if (i < insertIdx) {
				newColumns.push(makeColumn(i, columns[i]?.name as string));
			} else if (i === insertIdx) {
				newColumns.push(makeColumn(i));
			} else {
				newColumns.push(makeColumn(i, columns[i - 1]?.name as string));
			}
		}
		const newRows = rows.map((row) => {
			const newRow: Row = {};
			for (let i = 0; i < newColumns.length; i++) {
				if (i < insertIdx) {
					newRow[`col${i}`] = row[`col${i}`] ?? "";
				} else if (i === insertIdx) {
					newRow[`col${i}`] = "";
				} else {
					newRow[`col${i}`] = row[`col${i - 1}`] ?? "";
				}
			}
			return newRow;
		});
		setColumns(newColumns);
		setRows(newRows);
		triggerSave(newRows, newColumns);
		setContextMenu(null);
	}, [contextMenu, columns, rows, triggerSave]);

	const insertColumnRight = useCallback(() => {
		if (!contextMenu) return;
		const insertIdx = contextMenu.colIdx + 1;
		const newColumns: Column<Row>[] = [];
		for (let i = 0; i < columns.length + 1; i++) {
			if (i < insertIdx) {
				newColumns.push(makeColumn(i, columns[i]?.name as string));
			} else if (i === insertIdx) {
				newColumns.push(makeColumn(i));
			} else {
				newColumns.push(makeColumn(i, columns[i - 1]?.name as string));
			}
		}
		const newRows = rows.map((row) => {
			const newRow: Row = {};
			for (let i = 0; i < newColumns.length; i++) {
				if (i < insertIdx) {
					newRow[`col${i}`] = row[`col${i}`] ?? "";
				} else if (i === insertIdx) {
					newRow[`col${i}`] = "";
				} else {
					newRow[`col${i}`] = row[`col${i - 1}`] ?? "";
				}
			}
			return newRow;
		});
		setColumns(newColumns);
		setRows(newRows);
		triggerSave(newRows, newColumns);
		setContextMenu(null);
	}, [contextMenu, columns, rows, triggerSave]);

	const deleteColumn = useCallback(() => {
		if (!contextMenu || columns.length <= 1) return;
		const delIdx = contextMenu.colIdx;
		const oldCols = columns.filter((_, idx) => idx !== delIdx);
		const newColumns = oldCols.map((col, i) => makeColumn(i, col.name as string));
		const newRows = rows.map((row) => {
			const newRow: Row = {};
			for (let i = 0; i < newColumns.length; i++) {
				const oldIdx = i < delIdx ? i : i + 1;
				newRow[`col${i}`] = row[`col${oldIdx}`] ?? "";
			}
			return newRow;
		});
		setColumns(newColumns);
		setRows(newRows);
		triggerSave(newRows, newColumns);
		setContextMenu(null);
	}, [contextMenu, columns, rows, triggerSave]);

	const clearCell = useCallback(() => {
		if (!contextMenu) return;
		const colKey = `col${contextMenu.colIdx}`;
		const newRows = rows.map((row, idx) =>
			idx === contextMenu.rowIdx ? { ...row, [colKey]: "" } : row,
		);
		setRows(newRows);
		triggerSave(newRows);
		setContextMenu(null);
	}, [contextMenu, rows, triggerSave]);

	const handleCellContextMenu = useCallback(
		(args: CellMouseArgs<Row>, event: CellMouseEvent) => {
			event.preventGridDefault();
			event.preventDefault();
			const colIdx = columns.findIndex((c) => c.key === args.column.key);
			setContextMenu({
				rowIdx: args.rowIdx,
				colIdx: colIdx >= 0 ? colIdx : 0,
				x: event.clientX,
				y: event.clientY,
			});
		},
		[columns],
	);

	const sortedRows = useMemo(() => {
		if (sortColumns.length === 0) return rows;

		return [...rows].sort((a, b) => {
			for (const sort of sortColumns) {
				const aVal = a[sort.columnKey] ?? "";
				const bVal = b[sort.columnKey] ?? "";
				const cmp = aVal.localeCompare(bVal);
				if (cmp !== 0) return sort.direction === "ASC" ? cmp : -cmp;
			}
			return 0;
		});
	}, [rows, sortColumns]);

	return (
		<div className="csv-editor-container">
			<DataGrid
				ref={gridRef}
				columns={columns}
				rows={sortedRows}
				onRowsChange={handleRowsChange}
				sortColumns={sortColumns}
				onSortColumnsChange={setSortColumns}
				onCellContextMenu={handleCellContextMenu}
				className=""
			/>
			{contextMenu && createPortal(
				<div
					className="csv-context-menu"
					style={{ left: contextMenu.x, top: contextMenu.y }}
				>
					<button onClick={insertRowAbove}>Insert Row Above</button>
					<button onClick={insertRowBelow}>Insert Row Below</button>
					<button onClick={deleteRow} disabled={rows.length <= 1}>Delete Row</button>
					<hr />
					<button onClick={insertColumnLeft}>Insert Column Left</button>
					<button onClick={insertColumnRight}>Insert Column Right</button>
					<button onClick={deleteColumn} disabled={columns.length <= 1}>Delete Column</button>
					<hr />
					<button onClick={clearCell}>Clear Cell</button>
				</div>,
				document.body,
			)}
		</div>
	);
}

function rowsToObjects(rows: string[][]): Row[] {
	return rows.map((row) => {
		const obj: Row = {};
		row.forEach((cell, i) => {
			obj[`col${i}`] = cell;
		});
		return obj;
	});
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
