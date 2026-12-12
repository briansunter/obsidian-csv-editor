import { Platform } from "obsidian";
import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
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
} from "react-data-grid";
import { EditorCommitContext } from "./editorCommit";
import { NormalizeConfirmDialog } from "./NormalizeConfirmDialog";
import { parseCSVWithDiagnostics, serializeCSV, type CsvDiagnostic, type CsvEol, type SerializeOptions } from "./csvParser";
import {
	createRow,
	encodeClipboardMatrix,
	extractRangeAsTSV,
	getRowFieldCount,
	getRowId,
	isInRange,
	makeEmptyRow,
	normalizeRange,
	parseTSV,
	ROW_EOL_KEY,
	ROW_FIELD_COUNT_KEY,
	type Position,
	type Row,
	type SelectionRange,
} from "./clipboardUtils";
import { compareCellValues, getCellPositionFromElement, getMaxRowLength, getNextTabPosition, objectsToRowsWithFieldCounts, rebuildRow, remapSortKeys } from "./gridUtils";
import { createHistory, pushSnapshot, undo as historyUndo, redo as historyRedo, type HistoryState, type GridSnapshot } from "./history";
import { RenameColumnDialog } from "./RenameColumnDialog";
import { CellMenu } from "./CellMenu";
import { makeColumn, type CSVColumn } from "./gridColumns";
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
	onFlushReady?: (flush: (draft?: string) => Promise<void>) => void;
	/** Called whenever the grid has unsaved changes (dirty=true) or after a successful save (dirty=false). */
	onDirtyChange?: (dirty: boolean, draftText?: string) => void;
	/** Called once on mount with a discard function that drops pending saves. */
	onDiscardReady?: (discard: () => void) => void;
	saveError?: unknown;
	conflictDiskContent?: string | null;
	recoveryNotice?: string | null;
	onRetrySave?: () => void;
	onResolveConflict?: (action: "reload" | "overwrite" | "keep") => void;
	onDismissNotices?: () => void;
	onDiscardRecovery?: () => void;
	/** Reports whether auto-save is paused for formatting warnings. */
	onHoldChange?: (held: boolean) => void;
	/** Called once on mount with actions the plugin exposes as Obsidian commands. */
	onCommandsReady?: (commands: EditorCommands) => void;
	/** Called once on mount with a function that commits an open cell editor without saving. */
	onCommitEditorReady?: (commit: () => void) => void;
	/**
	 * The content is a recovered draft of a file that had formatting warnings:
	 * keep auto-save paused until the user chooses Save anyway.
	 */
	pendingNormalization?: boolean;
}

/** Grid actions bound to Obsidian commands (no default hotkeys). */
export interface EditorCommands {
	/** Same as the toolbar save: asks once before normalizing a file with warnings. */
	save: () => void;
	/** Select every visible cell as one range. */
	selectAll: () => void;
}

interface ContextMenuState {
	rowIdx: number;
	colIdx: number;
	x: number;
	y: number;
}

/** Plain-language description of what a normalizing save rewrites. */
export function normalizeSummary(diagnostics: readonly CsvDiagnostic[]): string {
	const messages = new Set(diagnostics.map((d) => d.message));
	const effects: string[] = [];
	if (messages.has("quote inside unquoted field")) effects.push("fields with stray quotes are rewritten in quoted form");
	if (messages.has("text after closing quote before delimiter or newline")) effects.push("quotes followed by more text in the same field are removed and the text is merged");
	if (messages.has("unterminated quoted field")) effects.push("the unclosed quote is closed at the end of the file, keeping the rest of the file in that cell");
	if (effects.length === 0) return "Saving rewrites the file in standard CSV form.";
	return `Saving rewrites the file in standard CSV form: ${effects.join("; ")}.`;
}

export default function CSVEditorApp({ initialData, delimiter, autoSave, autoSaveDelay, allowColumnResize, firstRowIsHeader = true, onSave, onFlushReady, onDirtyChange, onDiscardReady, saveError, conflictDiskContent, recoveryNotice, onRetrySave, onResolveConflict, onDismissNotices, onDiscardRecovery, onHoldChange, onCommitEditorReady, onCommandsReady, pendingNormalization = false }: CSVEditorAppProps) {
	const parsedCSV = useMemo(() => parseCSVWithDiagnostics(initialData, delimiter, { firstRowIsHeader }), [delimiter, initialData, firstRowIsHeader]);
	// Preserve the original file's encoding and line-structure metadata on save.
	const serializeOptions = useMemo<SerializeOptions>(
		() => ({ eol: parsedCSV.eol, trailingNewline: parsedCSV.trailingNewline, hasBOM: parsedCSV.hasBOM }),
		// eslint-disable-next-line react-hooks/exhaustive-deps -- Preserve the file format detected when this editing session opened.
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
	// Mixed line endings: each row keeps the terminator that followed it.
	const lineEndings = parsedCSV.lineEndings;
	const rowEolOffset = firstRowIsHeader && parsedCSV.headers.length > 0 ? 1 : 0;
	const [headerEol] = useState<CsvEol | undefined>(() => (rowEolOffset === 1 ? lineEndings?.[0] : undefined));
	const [mixedEol] = useState(() => lineEndings !== undefined);
	const [rows, setRows] = useState<Row[]>(() =>
		parsedCSV.rows.map((row, index) => createRow(row, initialColumnCount, lineEndings?.[index + rowEolOffset])),
	);
	const [sortColumns, setSortColumns] = useState<SortColumn[]>([]);
	const [groupColumnId, setGroupColumnId] = useState<symbol | null>(null);
	const groupIndex = columns.findIndex((column) => column.id === groupColumnId);
	const tabColumn = groupIndex < 0 ? null : groupIndex;
	// null means All; the empty string remains a distinct, selectable value.
	const [tabValue, setTabValue] = useState<string | null>(null);
	const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
	const [selectionRange, setSelectionRange] = useState<SelectionRange | null>(null);
	const [renamingColumn, setRenamingColumn] = useState<CSVColumn | null>(null);
	const renameButton = useRef<HTMLButtonElement>(null);
	const [hasCellSelected, setHasCellSelected] = useState(false);

	// Column widths: controlled state so widths survive column insert/delete/rename.
	const [columnWidths, setColumnWidths] = useState<ColumnWidths>(() => new Map());
	// Number of header fields to serialize. Tracked separately from `columns`
	// (which is padded to the grid width) so jagged files preserve their widths.
	const [headerFieldCount, setHeaderFieldCount] = useState<number>(() => (firstRowIsHeader ? parsedCSV.headers.length : 0));

	const gridRef = useRef<DataGridHandle>(null);
	const containerRef = useRef<HTMLDivElement | null>(null);
	const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);
	const attachContainer = useCallback((element: HTMLDivElement | null) => {
		containerRef.current = element;
		if (element) setPortalHost(element.ownerDocument.body);
	}, []);
	const currentCellPosition = useRef<Position>({ idx: 0, rowIdx: 0 });
	// Stable anchor for shift+click / shift+arrow selection (set on plain click only).
	const selectionAnchor = useRef<Position | null>(null);
	/** Range to keep when select all's own cell selection is reported. */
	const pendingSelectAllRef = useRef<SelectionRange | null>(null);
	// The moving "focus" end of a shift+arrow selection — tracked independently of
	// normalizeRange so the cursor can move through the anchor in either direction.
	const selectionFocus = useRef<Position | null>(null);
	// True while the shift key is held during a mouse-driven selection sequence.
	// The grid fires onSelectedCellChange after mousedown and BEFORE click, so a
	// shift-click destination would otherwise overwrite the anchor before the
	// click handler can extend from it.
	const shiftHeldRef = useRef(false);
	const isDragging = useRef(false);
	const dragStart = useRef<Position | null>(null);
	// Undo/redo history: mutable ref so pushes don't trigger re-renders.
	const historyRef = useRef<HistoryState>(createHistory());
	// Malformed-CSV findings from the initial parse (observational only).
	const [csvDiagnostics, setCsvDiagnostics] = useState<CsvDiagnostic[]>(() => parsedCSV.diagnostics);
	// A manual save of a file with warnings asks once; the banner's
	// "Save anyway" is itself the confirmation.
	const [normalizeConfirmed, setNormalizeConfirmed] = useState(false);
	const [confirmingNormalize, setConfirmingNormalize] = useState(false);

	const clearRangeSelection = useCallback(() => {
		selectionAnchor.current = null;
		selectionFocus.current = null;
		setSelectionRange(null);
	}, []);

	const editorCommitRef = useRef<(() => void) | null>(null);

	// Save coordinator: serializes onSave calls so the latest edit always wins.
	// Settings and callbacks are fixed for the lifetime of this file view; the
	// view is remounted when settings are refreshed, so the coordinator must not
	// be recreated during ordinary React renders.
	const [saveStatus, setSaveStatus] = useState(recoveryNotice ? "Unsaved changes" : "");
	const [coordinator] = useState(
		() =>
			new SaveCoordinator({
				save: async (text) => {
					setSaveStatus("Saving…");
					try {
						await onSave(text);
					} catch (error) {
						setSaveStatus("Save failed");
						throw error;
					}
				},
				autoSave,
				autoSaveDelay,
				held: parsedCSV.diagnostics.length > 0,
				onDirtyChange: (dirty) => {
					setSaveStatus(dirty ? "Unsaved changes" : "Saved");
					onDirtyChange?.(dirty);
				},
			}),
	);

	const tabValues = useMemo(() => tabColumn === null ? [] :
		Array.from(new Set(rows.map((row) => row[`col${tabColumn}`] ?? ""))), [rows, tabColumn]);
	const activeTabValue = tabColumn !== null && tabValue !== null && tabValues.includes(tabValue) ? tabValue : null;
	useEffect(() => {
		if (tabColumn !== null && tabValue !== null && activeTabValue === null) {
			// eslint-disable-next-line react-hooks/set-state-in-effect -- Discard a selected sheet when the last row in its group is removed.
			setTabValue(null);
			// The range addressed rows of the vanished tab.
			clearRangeSelection();
		}
	}, [activeTabValue, clearRangeSelection, tabColumn, tabValue]);

	const sortedRows = useMemo(() => {
		const visibleRows = tabColumn !== null && activeTabValue !== null
			? rows.filter((row) => (row[`col${tabColumn}`] ?? "") === activeTabValue)
			: rows;
		if (sortColumns.length === 0) {
			return visibleRows;
		}

		return [...visibleRows].sort((a, b) => {
			for (const sort of sortColumns) {
				const aVal = a[sort.columnKey] ?? "";
				const bVal = b[sort.columnKey] ?? "";
				// Empty cells sort last in both directions.
				if ((aVal === "") !== (bVal === "")) return aVal === "" ? 1 : -1;
				const comparison = compareCellValues(aVal, bVal);
				if (comparison !== 0) {
					return sort.direction === "ASC" ? comparison : -comparison;
				}
			}

			return 0;
		});
	}, [rows, sortColumns, tabColumn, activeTabValue]);

	const changeTab = useCallback((value: string | null) => {
		clearRangeSelection();
		setContextMenu(null);
		setHasCellSelected(false);
		currentCellPosition.current = { idx: 0, rowIdx: 0 };
		setTabValue(value);
	}, [clearRangeSelection]);

	const makeTabRow = useCallback((columnCount: number) => {
		const row = makeEmptyRow(columnCount);
		if (tabColumn !== null && activeTabValue !== null) row[`col${tabColumn}`] = activeTabValue;
		return row;
	}, [tabColumn, activeTabValue]);

	const rowSourceIndexById = useMemo(() => {
		const indexById = new Map<string, number>();
		rows.forEach((row, index) => {
			indexById.set(getRowId(row), index);
		});
		return indexById;
	}, [rows]);

	const stateRef = useRef({ rows, columns, headerFieldCount, sortColumns, sortedRows, columnWidths, tabColumn, activeTabValue });
	// Native clipboard handlers read the current selection and grid state.
	useEffect(() => {
		stateRef.current = { rows, columns, headerFieldCount, sortColumns, sortedRows, columnWidths, tabColumn, activeTabValue };
	});

	const getOwnerDoc = useCallback(
		(): Document => containerRef.current?.ownerDocument ?? window.document,
		[],
	);

	// Live presentation settings: apply allowColumnResize without remount.
	useEffect(() => {
		// eslint-disable-next-line react-hooks/set-state-in-effect -- Existing grid columns must reflect a settings change without reloading the file.
		setColumns((cols) => cols.map((c) => ({ ...c, resizable: allowColumnResize })));
	}, [allowColumnResize]);

	// Keep diagnostics in sync with the parsed input; re-show on new input.
	useEffect(() => {
		// eslint-disable-next-line react-hooks/set-state-in-effect -- An externally reloaded document has a new set of parser diagnostics.
		setCsvDiagnostics(parsedCSV.diagnostics);
	}, [parsedCSV]);

	// Pause auto-save while the file has formatting warnings, so a save never
	// normalizes it without the user asking.
	const [normalizationPending, setNormalizationPending] = useState(pendingNormalization);
	const hasFormattingWarnings = csvDiagnostics.length > 0 || normalizationPending;
	useEffect(() => {
		coordinator.setHeld(hasFormattingWarnings);
		onHoldChange?.(hasFormattingWarnings);
	// eslint-disable-next-line react-hooks/exhaustive-deps -- Report hold transitions only; the callback identity changes on every parent render.
	}, [coordinator, hasFormattingWarnings]);
	/** A file normalized by an explicit save no longer has warnings: resume auto-save. */
	const markNormalized = useCallback(() => {
		setCsvDiagnostics([]);
		setNormalizationPending(false);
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
		(targetRows: Row[], targetColumns: CSVColumn[] = columns, targetHeaderFC: number = headerFieldCount) => {
			const headers = targetColumns.slice(0, Math.max(targetHeaderFC, 0)).map((column) => column.headerValue);
			const recordEols = mixedEol
				? [
					...(firstRowIsHeader && headers.length > 0 ? [headerEol] : []),
					...targetRows.map((row) => row[ROW_EOL_KEY] as CsvEol | undefined),
				]
				: undefined;
			return serializeCSV(
				headers,
				objectsToRowsWithFieldCounts(targetRows, targetColumns.length),
				delimiter,
				{ ...serializeOptions, firstRowIsHeader, ...(recordEols ? { recordEols } : {}) },
			);
		},
		[columns, delimiter, firstRowIsHeader, headerEol, headerFieldCount, mixedEol, serializeOptions],
	);

	/** Text from the latest scheduled edit; lets a save include an editor commit made in the same tick. */
	const lastScheduledTextRef = useRef<string | null>(null);

	const saveNow = useCallback(
		async (targetRows: Row[] = rows, targetColumns: CSVColumn[] = columns, targetHeaderFC: number = headerFieldCount, text?: string) => {
			const csvText = text ?? buildCsvText(targetRows, targetColumns, targetHeaderFC);
			onDirtyChange?.(true, csvText);
			try {
				await coordinator.saveNow(csvText);
				return true;
			} catch {
				// Already logged by SaveCoordinator; rejection signals dirty-not-saved.
				return false;
			}
		},
		[buildCsvText, columns, coordinator, headerFieldCount, onDirtyChange, rows],
	);

	const triggerSave = useCallback(
		(targetRows: Row[], targetColumns: CSVColumn[] = columns, targetHeaderFC: number = headerFieldCount) => {
			const csvText = buildCsvText(targetRows, targetColumns, targetHeaderFC);
			lastScheduledTextRef.current = csvText;
			onDirtyChange?.(true, csvText);
			coordinator.schedule(csvText);
		},
		[buildCsvText, columns, coordinator, headerFieldCount, onDirtyChange],
	);

	/** Explicit save; once it succeeds the file is normalized and auto-save resumes. */
	const saveAnyway = useCallback(async () => {
		setConfirmingNormalize(false);
		setNormalizeConfirmed(true);
		// Commit text still open in a cell editor (e.g. a save hotkey while
		// typing). The commit schedules synchronously, so its text is the
		// latest; the rows closure here would still be the pre-edit state.
		lastScheduledTextRef.current = null;
		try {
			editorCommitRef.current?.();
		} catch (error) {
			console.error("CSV Sheet Editor could not commit the open cell editor", error);
		}
		const committedText = lastScheduledTextRef.current ?? undefined;
		if (await saveNow(rows, columns, headerFieldCount, committedText)) markNormalized();
	}, [columns, headerFieldCount, markNormalized, rows, saveNow]);

	const cancelNormalize = useCallback(() => setConfirmingNormalize(false), []);

	/** Toolbar / retry save: confirms once before normalizing a file with warnings. */
	const requestManualSave = useCallback(() => {
		if (hasFormattingWarnings && !normalizeConfirmed) {
			setConfirmingNormalize(true);
			return;
		}
		void saveAnyway();
	}, [hasFormattingWarnings, normalizeConfirmed, saveAnyway]);

	const selectAllCells = useCallback(() => {
		if (sortedRows.length === 0 || columns.length === 0) return;
		const start = { idx: 0, rowIdx: 0 };
		const end = { idx: columns.length - 1, rowIdx: sortedRows.length - 1 };
		// Select and focus a real cell first so Delete, Escape and copy reach
		// the grid; that selection resets the range, so set the range after.
		const range = normalizeRange(start, end);
		pendingSelectAllRef.current = range;
		gridRef.current?.selectCell(start, { shouldFocusCell: true });
		currentCellPosition.current = start;
		selectionAnchor.current = start;
		selectionFocus.current = end;
		setHasCellSelected(true);
		setSelectionRange(range);
	}, [columns.length, sortedRows.length]);

	// Commands call through a ref so the registered wrappers stay stable while
	// always reaching the latest grid state.
	const commandsRef = useRef<EditorCommands>({ save: () => undefined, selectAll: () => undefined });
	useEffect(() => {
		commandsRef.current = { save: requestManualSave, selectAll: selectAllCells };
	});
	useEffect(() => {
		onCommandsReady?.({
			save: () => commandsRef.current.save(),
			selectAll: () => commandsRef.current.selectAll(),
		});
	// eslint-disable-next-line react-hooks/exhaustive-deps -- Register stable command wrappers once per mounted session.
	}, []);

	const handleRetrySave = useCallback(() => {
		if (onRetrySave) {
			onRetrySave();
			return;
		}
		requestManualSave();
	}, [onRetrySave, requestManualSave]);

	/**
	 * Capture the current grid state as a snapshot for the undo stack.
	 * Used by commit() and handleRowsChange.
	 */
	const captureSnapshot = useCallback(
		(prevRows: Row[], prevColumns: CSVColumn[], prevSortColumns: SortColumn[]): GridSnapshot => ({
			rows: prevRows,
			columns: prevColumns,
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
		const nextRows = [...rows, makeTabRow(nextColumns.length)];
		// Creating the first column on an empty header-mode file starts the header line.
		const nextHeaderFC = creatingFirstColumn && firstRowIsHeader ? nextColumns.length : headerFieldCount;

		clearRangeSelection();
		applyGridState(nextRows, nextColumns, sortColumns.length > 0, nextHeaderFC);
		setContextMenu(null);

		const rowIdx = sortedRows.length;
		currentCellPosition.current = { idx: 0, rowIdx };
		(containerRef.current?.ownerDocument.defaultView ?? window).requestAnimationFrame(() => {
			gridRef.current?.selectCell({ idx: 0, rowIdx }, { shouldFocusCell: true, enableEditor: true });
		});
	}, [applyGridState, clearRangeSelection, columns, firstRowIsHeader, headerFieldCount, makeCol, makeTabRow, rows, sortColumns.length, sortedRows.length]);

	const selectGridCell = useCallback((position: Position, enableEditor = false) => {
		currentCellPosition.current = position;
		gridRef.current?.selectCell(position, { shouldFocusCell: true, enableEditor });
	}, []);

	const appendColumn = useCallback(() => {
		const insertIdx = columns.length;
		const nextColumns = [...columns, makeCol(insertIdx)];
		const nextRows = rows.map((row) => rebuildRow(
			row, nextColumns.length, (i) => row[`col${i}`] ?? "",
			!firstRowIsHeader && getRowFieldCount(row) === insertIdx ? { fieldCount: nextColumns.length } : undefined,
		));
		if (!firstRowIsHeader && nextRows.length === 0) nextRows.push(makeEmptyRow(nextColumns.length));

		clearRangeSelection();
		applyGridState(nextRows, nextColumns, false, firstRowIsHeader ? nextColumns.length : 0);
	}, [applyGridState, clearRangeSelection, columns, firstRowIsHeader, makeCol, rows]);

	const renameSelectedColumn = useCallback(() => {
		// Headers are intentionally omitted from serialization when firstRowIsHeader is
		// false, so renaming would have no effect on disk — disable it entirely.
		if (!firstRowIsHeader || columns.length === 0) return;

		const selectedIdx = Math.min(currentCellPosition.current.idx, columns.length - 1);
		setRenamingColumn(columns[selectedIdx]!);
	}, [columns, firstRowIsHeader]);

	/** Cell to refocus after a rename started from the context menu. */
	const renameReturnCell = useRef<Position | null>(null);
	const closeRenameDialog = useCallback(() => {
		setRenamingColumn(null);
		const returnCell = renameReturnCell.current;
		renameReturnCell.current = null;
		if (returnCell) gridRef.current?.selectCell(returnCell, { shouldFocusCell: true });
		else renameButton.current?.focus();
	}, []);

	const submitHeaderRename = (name: string) => {
		const index = columns.findIndex((column) => column.id === renamingColumn?.id);
		if (index >= 0) {
			const next = [...columns];
			next[index] = { ...columns[index]!, headerValue: name, name: name || `Column ${index + 1}` };
			applyGridState(rows, next, false, Math.max(headerFieldCount, index + 1));
		}
		closeRenameDialog();
	};

	// Register the flush function with the parent (e.g. csvView) so it can await pending
	// saves before unmounting. Also install a fire-and-forget fallback on unmount.
	useEffect(() => {
		onCommitEditorReady?.(() => {
			try {
				editorCommitRef.current?.();
			} catch (error) {
				console.error("CSV Sheet Editor could not commit the open cell editor", error);
			}
		});
		onFlushReady?.((draft) => {
			// An explicit save of the draft (conflict overwrite, Save and
			// switch) normalizes the file like Save anyway does.
			if (draft !== undefined) return coordinator.saveNow(draft).then(markNormalized);
			// Commit text still buffered in an open cell editor so closing the
			// file (or quitting) mid-edit does not drop it. The grid applies the
			// commit synchronously through handleRowsChange, which schedules it.
			try {
				editorCommitRef.current?.();
			} catch (error) {
				console.error("CSV Sheet Editor could not commit the open cell editor", error);
			}
			return coordinator.flush();
		});
		onDiscardReady?.(() => {
			coordinator.discardPending();
		});

		return () => {
			// Fire-and-forget fallback flush on unmount (best-effort, async cannot be awaited here).
			// The awaited path is csvView's onUnloadFile, which calls the registered flush.
			// Swallow rejection here — failure is already logged and dirty state retained.
			coordinator.flush().catch(() => {});
		};
	// eslint-disable-next-line react-hooks/exhaustive-deps -- Register one flush handler per mounted file session and flush it on teardown.
	}, []);

	useEffect(() => {
		if (!contextMenu) return;

		const ownerDoc = getOwnerDoc();
		const handleClick = () => setContextMenu(null);
		const handleKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				shiftHeldRef.current = false;
				setContextMenu(null);
				try {
					gridRef.current?.selectCell(
						{ idx: contextMenu.colIdx, rowIdx: contextMenu.rowIdx },
						{ shouldFocusCell: true },
					);
					// selectCell can be a no-op when the menu originated from the active cell.
					gridRef.current?.element?.querySelector<HTMLElement>(
						`[aria-rowindex="${contextMenu.rowIdx + 2}"] [role="gridcell"][aria-colindex="${contextMenu.colIdx + 1}"]`,
					)?.focus();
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
			shiftHeldRef.current = false;
		};

		gridEl.addEventListener("pointermove", handlePointerMove);
		ownerDoc.addEventListener("pointerup", handlePointerUp);
		return () => {
			gridEl.removeEventListener("pointermove", handlePointerMove);
			ownerDoc.removeEventListener("pointerup", handlePointerUp);
		};
	}, [renderedColumns, getOwnerDoc]);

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
		const newPos: Position = {
			idx: args.column.idx,
			rowIdx: args.rowIdx,
		};
		currentCellPosition.current = newPos;
		// Select all moved the cursor to the first cell; keep its range.
		const selectAllRange = pendingSelectAllRef.current;
		pendingSelectAllRef.current = null;
		if (selectAllRange && newPos.idx === selectAllRange.start.idx && newPos.rowIdx === selectAllRange.start.rowIdx) {
			selectionAnchor.current = selectAllRange.start;
			selectionFocus.current = selectAllRange.end;
			setSelectionRange(selectAllRange);
			setHasCellSelected(true);
			return;
		}
		// Shift-held sequences (mousedown with shiftKey → select change → click)
		// extend from the existing anchor instead of resetting it. The grid
		// fires onSelectedCellChange after mousedown and BEFORE click, so an
		// unconditional reset here would clobber the anchor with the destination.
		if (shiftHeldRef.current) {
			const anchor = selectionAnchor.current ?? selectionFocus.current ?? newPos;
			if (!selectionAnchor.current) {
				selectionAnchor.current = anchor;
			}
			selectionFocus.current = newPos;
			setSelectionRange(normalizeRange(anchor, newPos));
			setHasCellSelected(true);
			return;
		}
		// F10: plain navigation resets the selection anchor/focus and clears any range.
		// Shift+arrow and shift+click manage selectionAnchor/Focus themselves and do not
		// route through selectCell, so reaching here means plain navigation.
		selectionAnchor.current = newPos;
		selectionFocus.current = newPos;
		setSelectionRange(null);
		setHasCellSelected(true);
	}, []);

	const handleCellMouseDown = useCallback((args: CellMouseArgs<Row>, event?: CellMouseEvent) => {
		const pos = { idx: args.column.idx, rowIdx: args.rowIdx };
		currentCellPosition.current = pos;
		// Track shift so the subsequent onSelectedCellChange can extend rather
		// than reset. Cleared on mouseup/click/Escape.
		shiftHeldRef.current = (event?.nativeEvent ?? event)?.shiftKey === true;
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

			if ((event.nativeEvent ?? event).shiftKey) {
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
				shiftHeldRef.current = false;
				return;
			}

			// Plain click: reset anchor, focus, and selection.
			selectionAnchor.current = clickPosition;
			selectionFocus.current = null;
			setSelectionRange(null);
			args.selectCell(false);
			currentCellPosition.current = clickPosition;
			shiftHeldRef.current = false;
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
				makeColumn(index, sc.headerValue, allowColumnResize, sc.id),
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

	/** Capture the current state for undo before a clipboard edit. */
	const commitLatest = useCallback(
		(nextRows: Row[], nextColumns: CSVColumn[], nextSortColumns: SortColumn[], nextHeaderFC: number) => {
			const prev = stateRef.current;
			historyRef.current = pushSnapshot(historyRef.current, {
				rows: prev.rows,
				columns: prev.columns,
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
		const input = event.nativeEvent ?? event;
		input.preventDefault?.();
		input.stopPropagation?.();
	}, []);

	/**
	 * Apply a parsed TSV grid at the latest position for a captured destination.
	 * The destination column is re-resolved by its stable ID;
	 * when the identity is lost the paste aborts with no partial write.
	 * Returns false when the destination row/column vanished (paste aborted).
	 */
	const applyPasteAtLatest = useCallback(
		(destRowId: string, columnId: symbol, grid: string[][]): boolean => {
			const latest = stateRef.current;
			const latestSorted = latest.sortedRows;
			const visibleIdx = latestSorted.findIndex((r) => getRowId(r) === destRowId);
			if (visibleIdx === -1) return false;

			const startCol = latest.columns.findIndex((column) => column.id === columnId);
			if (startCol === -1) return false;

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
					if (latest.tabColumn !== null && latest.activeTabValue !== null) {
						targetRow[`col${latest.tabColumn}`] = latest.activeTabValue;
					}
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

	const handleGridCut = useCallback((event: ClipboardEvent<HTMLDivElement>) => {
		if ((event.target as HTMLElement).closest("input, textarea, [contenteditable=true]")) return;
		const pos = currentCellPosition.current;
		const range = selectionRange ?? { start: pos, end: pos };
		if (!event.clipboardData || !sortedRows[pos.rowIdx]) return;
		try {
			event.clipboardData.setData("text/plain", extractRangeAsTSV(sortedRows, range));
			event.preventDefault();
		} catch {
			// A rejected OS clipboard event must leave the selection intact.
			return;
		}
		const selectedIds = new Set(sortedRows.slice(range.start.rowIdx, range.end.rowIdx + 1).map(getRowId));
		const selectedColumns = columns.slice(range.start.idx, range.end.idx + 1);
		const nextRows = rows.map(row => {
			if (!selectedIds.has(getRowId(row))) return row;
			const cleared = { ...row };
			for (const column of selectedColumns) cleared[column.key] = "";
			cleared[ROW_FIELD_COUNT_KEY] = String(Math.max(getRowFieldCount(row), range.end.idx + 1));
			return cleared;
		});
		commitLatest(nextRows, columns, sortColumns, headerFieldCount);
	}, [columns, commitLatest, headerFieldCount, rows, selectionRange, sortColumns, sortedRows]);

	/**
	 * Delete/Backspace: clear the selected range (or the active cell) as one
	 * undo step. Field counts are untouched (cells past a short row's end are
	 * already empty), and nothing is committed when every cell is already
	 * empty, so the file is not marked dirty for a no-op.
	 */
	const clearSelectedCells = useCallback((range: SelectionRange) => {
		const selectedIds = new Set(sortedRows.slice(range.start.rowIdx, range.end.rowIdx + 1).map(getRowId));
		const selectedColumns = columns.slice(range.start.idx, range.end.idx + 1);
		let changed = false;
		const nextRows = rows.map((row) => {
			if (!selectedIds.has(getRowId(row))) return row;
			if (!selectedColumns.some((column) => (row[column.key] ?? "") !== "")) return row;
			changed = true;
			const cleared = { ...row };
			for (const column of selectedColumns) cleared[column.key] = "";
			return cleared;
		});
		if (changed) commitLatest(nextRows, columns, sortColumns, headerFieldCount);
	}, [columns, commitLatest, headerFieldCount, rows, sortColumns, sortedRows]);

	const handleCellKeyDown = useCallback(
		(args: CellKeyDownArgs<Row>, event: CellKeyboardEvent) => {
			const input = event.nativeEvent ?? event;
			if (args.mode === "EDIT") {
				if (input.key === "Tab") {
					event.preventGridDefault();
					input.preventDefault();
					const nextPosition = getNextTabPosition(
						sortedRows.length,
						columns.length,
						{ idx: args.column.idx, rowIdx: args.rowIdx },
						input.shiftKey,
					);
					args.onClose(true, false);
					(containerRef.current?.ownerDocument.defaultView ?? window).requestAnimationFrame(() => {
						selectGridCell(nextPosition);
					});
					return;
				}

				if (input.key === "Enter") {
					event.preventGridDefault();
					const direction = input.shiftKey ? -1 : 1;
					const nextRowIdx = Math.max(0, Math.min(sortedRows.length - 1, args.rowIdx + direction));
					args.onClose(true, false);
					(containerRef.current?.ownerDocument.defaultView ?? window).requestAnimationFrame(() => {
						selectGridCell({ idx: args.column.idx, rowIdx: nextRowIdx }, true);
					});
				}

				return;
			}

			const currentIdx = args.column.idx;
			if (input.key === "ContextMenu" || (input.shiftKey && input.key === "F10")) {
				event.preventGridDefault();
				input.preventDefault();
				const cell = gridRef.current?.element?.ownerDocument.activeElement;
				const bounds = cell?.getBoundingClientRect();
				const position = { rowIdx: args.rowIdx, idx: currentIdx };
				if (selectionRange && !isInRange(position, selectionRange)) clearRangeSelection();
				setContextMenu({ rowIdx: args.rowIdx, colIdx: currentIdx, x: bounds?.left ?? 0, y: bounds?.bottom ?? 0 });
				return;
			}

			if ((input.key === "Delete" || input.key === "Backspace") && !input.ctrlKey && !input.metaKey && !input.altKey && !input.shiftKey) {
				event.preventGridDefault();
				input.preventDefault();
				const position = { idx: currentIdx, rowIdx: args.rowIdx };
				clearSelectedCells(selectionRange && isInRange(position, selectionRange) ? selectionRange : { start: position, end: position });
				// Clearing can re-sort rows or empty a sheet tab, so the range's
				// display coordinates may now address other rows: drop it.
				if (selectionRange) clearRangeSelection();
				return;
			}

			if (input.key === "Escape" && selectionRange) {
				event.preventGridDefault();
				input.preventDefault();
				input.stopPropagation?.();
				clearRangeSelection();
				return;
			}

			if (input.key === "Tab") {
				event.preventGridDefault();
				input.preventDefault();
				clearRangeSelection();
				selectGridCell(
					getNextTabPosition(
						sortedRows.length,
						columns.length,
						{ idx: currentIdx, rowIdx: args.rowIdx },
						input.shiftKey,
					),
				);
				return;
			}

			if (input.shiftKey && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(input.key)) {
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

				if (input.key === "ArrowUp") endRowIdx = Math.max(0, endRowIdx - 1);
				else if (input.key === "ArrowDown") endRowIdx = Math.min(sortedRows.length - 1, endRowIdx + 1);
				else if (input.key === "ArrowLeft") endIdx = Math.max(0, endIdx - 1);
				else if (input.key === "ArrowRight") endIdx = Math.min(columns.length - 1, endIdx + 1);

				const newFocus = { idx: endIdx, rowIdx: endRowIdx };
				selectionFocus.current = newFocus;
				setSelectionRange(normalizeRange(anchor, newFocus));
				return;
			}

			if ((input.ctrlKey || input.metaKey) && input.key.toLowerCase() === "z" && !input.shiftKey) {
				// F05: single owner — swallow here so the container handler never double-fires.
				swallowCellUndoRedo(event);
				performUndo();
				return;
			}

			if (
				(input.ctrlKey || input.metaKey) &&
				(input.key.toLowerCase() === "y" || (input.key.toLowerCase() === "z" && input.shiftKey))
			) {
				// F05: single owner — swallow here so the container handler never double-fires.
				swallowCellUndoRedo(event);
				performRedo();
				return;
			}

		},
		[clearRangeSelection, clearSelectedCells, columns, performRedo, performUndo, selectGridCell, selectionRange, sortedRows, swallowCellUndoRedo],
		);

	const handleCellCopy = useCallback((args: CellCopyArgs<Row>, event: ClipboardEvent<HTMLDivElement>) => {
		if ((event.target as HTMLElement | undefined)?.closest("input, textarea, [contenteditable=true]")) return;
		const text = selectionRange ? extractRangeAsTSV(sortedRows, selectionRange) : encodeClipboardMatrix([[args.row[args.column.key] ?? ""]]);
		if (event.clipboardData) {
			event.clipboardData.setData("text/plain", text);
			event.preventDefault?.();
		}
	}, [selectionRange, sortedRows]);

	const handleCellPaste = useCallback(
		(args: CellPasteArgs<Row>, event: ClipboardEvent<HTMLDivElement>) => {
			if ((event.target as HTMLElement | undefined)?.closest("input, textarea, [contenteditable=true]")) return args.row;
			const text = event.clipboardData?.getData("text/plain") ?? "";
			// F07: accept full TSV matrices instead of rejecting tabs/newlines.
			const matrix = parseTSV(text);
			if (matrix.length === 0) return args.row;
			event.preventDefault?.();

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
			const destCol = columns[args.column.idx];
			if (destCol) applyPasteAtLatest(getRowId(args.row), destCol.id, matrix);
			return args.row;
		},
		[applyPasteAtLatest, columns, sortedRows],
	);

	const insertRow = useCallback((side: "above" | "below") => {
		const position = contextMenu
			? { idx: contextMenu.colIdx, rowIdx: contextMenu.rowIdx }
			: currentCellPosition.current;
		const sourceIndex = getSourceRowIndex(position.rowIdx);
		if (sourceIndex === -1) return;
		const at = sourceIndex + (side === "below" ? 1 : 0);
		const nextRows = [...rows];
		nextRows.splice(at, 0, makeTabRow(columns.length));

		clearRangeSelection();
		applyGridState(nextRows, columns, sortColumns.length > 0);
		setContextMenu(null);
		// Insertion returns the sheet to file order. Focus the new row in that order.
		let rowIdx = at;
		if (tabColumn !== null && activeTabValue !== null) {
			rowIdx = rows.slice(0, at).filter((row) => (row[`col${tabColumn}`] ?? "") === activeTabValue).length;
		}
		(containerRef.current?.ownerDocument.defaultView ?? window).requestAnimationFrame(() => selectGridCell({ idx: position.idx, rowIdx }, true));
	}, [activeTabValue, applyGridState, clearRangeSelection, columns, contextMenu, getSourceRowIndex, makeTabRow, rows, selectGridCell, sortColumns.length, tabColumn]);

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
		const maxRowIdx = Math.max(0, sortedRows.length - 2);
		currentCellPosition.current = {
			idx: Math.min(pos.colIdx, Math.max(0, columns.length - 1)),
			rowIdx: Math.min(pos.rowIdx, maxRowIdx),
		};
		clearRangeSelection();
		applyGridState(nextRows);
		setContextMenu(null);
	}, [applyGridState, clearRangeSelection, columns, contextMenu, getSourceRowIndex, rows, sortedRows.length]);

	const insertColumn = useCallback((side: "left" | "right") => {
		const pos = contextMenu ?? {
			rowIdx: currentCellPosition.current.rowIdx,
			colIdx: currentCellPosition.current.idx,
			x: 0,
			y: 0,
		};

		const insertIdx = pos.colIdx + (side === "right" ? 1 : 0);
		const nextColumns = [...columns];
		nextColumns.splice(insertIdx, 0, makeCol(insertIdx));
		for (let index = insertIdx + 1; index < nextColumns.length; index++) {
			const previous = nextColumns[index]!;
			nextColumns[index] = makeColumn(index, previous.headerValue, allowColumnResize, previous.id);
		}
		const oldColCount = columns.length;
		const nextRows = rows.map((row) => {
			const hasFC = Object.prototype.hasOwnProperty.call(row, ROW_FIELD_COUNT_KEY);
			const declared = hasFC ? getRowFieldCount(row) : oldColCount;
			const fieldCount = Math.min(declared + 1, nextColumns.length);
			return rebuildRow(
				row,
				nextColumns.length,
				(columnIndex) => {
					if (columnIndex < insertIdx) return row[`col${columnIndex}`] ?? "";
					if (columnIndex === insertIdx) return "";
					return row[`col${columnIndex - 1}`] ?? "";
				},
				{ fieldCount },
			);
		});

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
		const nextSort = remapSortKeys(sortColumns, { type: "insert", index: insertIdx });
		commit(nextRows, nextColumns, nextSort, firstRowIsHeader ? headerFieldCount + 1 : 0, triggerSave);
		setContextMenu(null);
	}, [allowColumnResize, clearRangeSelection, columnWidths, columns, commit, contextMenu, firstRowIsHeader, headerFieldCount, makeCol, rows, sortColumns, triggerSave]);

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
			.map((column, index) => makeColumn(index, column.headerValue, allowColumnResize, column.id));
		const nextRows = rows.map((row) => {
			const hasFC = Object.prototype.hasOwnProperty.call(row, ROW_FIELD_COUNT_KEY);
			const declared = hasFC ? getRowFieldCount(row) : columns.length;
			const fieldCount = Math.max(deletedIdx < declared ? declared - 1 : declared, 0);
			return rebuildRow(
				row,
				nextColumns.length,
				(columnIndex) => {
					const sourceColumnIdx = columnIndex < deletedIdx ? columnIndex : columnIndex + 1;
					return row[`col${sourceColumnIdx}`] ?? "";
				},
				{ fieldCount },
			);
		});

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
		const nextSortAfterDelete = remapSortKeys(sortColumns, { type: "delete", index: deletedIdx });
		commit(
			nextRows,
			nextColumns,
			nextSortAfterDelete,
			firstRowIsHeader ? (deletedIdx < headerFieldCount ? headerFieldCount - 1 : headerFieldCount) : 0,
			triggerSave,
		);
		setContextMenu(null);
	}, [clearRangeSelection, columnWidths, columns, commit, contextMenu, firstRowIsHeader, headerFieldCount, allowColumnResize, rows, sortColumns, triggerSave]);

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

	const handleCellContextMenu = useCallback(
		(args: CellMouseArgs<Row>, event: CellMouseEvent) => {
			const input = event.nativeEvent ?? event;
			event.preventGridDefault();
			input.preventDefault();

			isDragging.current = false;
			dragStart.current = null;

			const clickPosition: Position = { idx: args.column.idx, rowIdx: args.rowIdx };
			if (selectionRange && !isInRange(clickPosition, selectionRange)) {
				clearRangeSelection();
			}

			setContextMenu({
				rowIdx: args.rowIdx,
				colIdx: args.column.idx,
				x: input.clientX,
				y: input.clientY,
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
		(event: ReactKeyboardEvent<HTMLDivElement>) => {
			const target = event.target as HTMLElement;
			if (event.key === "Escape") {
				shiftHeldRef.current = false;
			}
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


	return (
		<EditorCommitContext.Provider value={editorCommitRef}>
		<div className="csv-editor-container" ref={attachContainer} onKeyDown={handleContainerKeyDown}>
			<div className="csv-editor-toolbar" role="group" aria-label="Table actions">
				<div className="csv-editor-actions">
					<button type="button" onClick={appendRow}>
						Add row
					</button>
					<button type="button" onClick={appendColumn}>
						Add column
					</button>
					<button
						type="button"
						ref={renameButton}
						onClick={renameSelectedColumn}
						disabled={!firstRowIsHeader || columns.length === 0}
					>
						Rename column
					</button>
					<label className="csv-group-control">
						Tabs from column{" "}
						<select aria-label="Tabs from column" value={tabColumn === null ? "" : String(tabColumn)} disabled={columns.length === 0} onChange={(event) => {
							setGroupColumnId(event.target.value === "" ? null : columns[Number(event.target.value)]!.id);
							changeTab(null);
						}}>
							<option value="">Off</option>
							{columns.map((column, index) => <option key={column.key} value={index}>{column.name} ({index + 1})</option>)}
						</select>
					</label>
				</div>
				<button
					type="button" className="mod-cta csv-save-button"
					onClick={requestManualSave}
				>
					{autoSave ? "Save now" : "Save"}
				</button>
			</div>
			{Platform.isMobile && hasCellSelected && (
				<div className="csv-mobile-toolbar">
					<button type="button" onClick={performUndo}>Undo</button>
					<button type="button" onClick={performRedo}>Redo</button>
					<button type="button" onClick={() => insertRow("above")}>+ Row above</button>
					<button type="button" onClick={() => insertRow("below")}>+ Row below</button>
					<button type="button" onClick={deleteRow} disabled={rows.length <= 1}>Del row</button>
					<button type="button" onClick={() => insertColumn("left")}>+ Col left</button>
					<button type="button" onClick={() => insertColumn("right")}>+ Col right</button>
					<button type="button" onClick={deleteColumn} disabled={columns.length <= 1}>Del col</button>
					<button type="button" onClick={clearCell}>Clear</button>
				</div>
			)}
			{hasFormattingWarnings && (
				<div className="csv-diagnostics-warning" role="alert">
					<span>
						{csvDiagnostics.length > 0
							? `Found ${csvDiagnostics.length} formatting ${csvDiagnostics.length === 1 ? "issue" : "issues"} in this file.`
							: "These recovered changes were made to a file with formatting issues."}
						{autoSave ? " Auto-save is paused for this file." : ""} {normalizeSummary(csvDiagnostics)}
						{csvDiagnostics.slice(0, 3).map((d, i) => (
							<span key={i}>
								{" "}
								Record {d.record + 1}, field {d.field + 1}: {d.message}.
							</span>
						))}
					</span>
					<button type="button" onClick={() => void saveAnyway()}>
						Save anyway
					</button>
				</div>
			)}
			{saveError !== null && saveError !== undefined && (
				<div className="csv-save-error" role="alert">
					<span>Save failed{saveError instanceof Error && saveError.message ? `: ${saveError.message}` : ""}</span>
					<button type="button" onClick={handleRetrySave}>
						Retry
					</button>
					<button type="button" onClick={() => onDismissNotices?.()}>
						Dismiss
					</button>
				</div>
			)}
			{conflictDiskContent !== null && conflictDiskContent !== undefined && (
				<div className="csv-conflict-notice" role="alert">
					<span>The file changed on disk. Choose how to resolve the conflict.</span>
					<button type="button" onClick={() => onResolveConflict?.("reload")}>
						Reload
					</button>
					<button type="button" onClick={() => onResolveConflict?.("overwrite")}>
						Overwrite
					</button>
					<button type="button" onClick={() => onResolveConflict?.("keep")}>
						Keep
					</button>
				</div>
			)}
			{recoveryNotice !== null && recoveryNotice !== undefined && (
				<div className="csv-recovery-notice" role="alert">
					<span>{recoveryNotice}</span>
					{onDiscardRecovery && <button type="button" onClick={onDiscardRecovery}>Discard draft</button>}
					<button type="button" onClick={() => onDismissNotices?.()}>
						Dismiss
					</button>
				</div>
			)}
			<div className="csv-editor-grid" onCut={handleGridCut}>
				<DataGrid
					ref={gridRef}
					aria-label="CSV table"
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
			{tabColumn !== null && (
				<div className="csv-sheet-tabs" role="group" aria-label="Sheet tabs">
					<button type="button" className={activeTabValue === null ? "is-active" : ""} aria-pressed={activeTabValue === null} onClick={() => changeTab(null)}>All</button>
					{tabValues.map((value) => (
						<button key={value} type="button" title={value || "(empty)"} className={activeTabValue === value ? "is-active" : ""} aria-pressed={activeTabValue === value} onClick={() => changeTab(value)}>{value === "" ? "(empty)" : value}</button>
					))}
				</div>
			)}
			<div className="csv-grid-summary" role="status">
				<span>{activeTabValue !== null ? `${sortedRows.length} of ` : ""}{rows.length} {rows.length === 1 ? "row" : "rows"}</span>
				<span>{columns.length} {columns.length === 1 ? "column" : "columns"}</span>
				<span className="csv-save-status">
					{hasFormattingWarnings && autoSave && saveStatus === "Unsaved changes" ? "Unsaved changes (auto-save paused)" : saveStatus}
				</span>
			</div>
			{portalHost && contextMenu &&
				createPortal(
					<CellMenu x={contextMenu.x} y={contextMenu.y}>
						<button type="button" role="menuitem" onClick={() => insertRow("above")}>Insert row above</button>
						<button type="button" role="menuitem" onClick={() => insertRow("below")}>Insert row below</button>
						<button type="button" role="menuitem" onClick={deleteRow} disabled={rows.length <= 1}>
							Delete row
						</button>
						<hr />
						<button type="button" role="menuitem" onClick={() => insertColumn("left")}>Insert column left</button>
						<button type="button" role="menuitem" onClick={() => insertColumn("right")}>Insert column right</button>
						{firstRowIsHeader && (
							<button type="button" role="menuitem" onClick={() => {
								const column = columns[contextMenu.colIdx];
								renameReturnCell.current = { idx: contextMenu.colIdx, rowIdx: contextMenu.rowIdx };
								setContextMenu(null);
								if (column) setRenamingColumn(column);
							}}>Rename column</button>
						)}
						<button type="button" role="menuitem" onClick={deleteColumn} disabled={columns.length <= 1}>
							Delete column
						</button>
						<hr />
						<button type="button" role="menuitem" onClick={clearCell}>Clear cell</button>
					</CellMenu>,
					portalHost,
				)}
			{portalHost && confirmingNormalize && createPortal(
				<NormalizeConfirmDialog
					summary={`This file has formatting issues. ${normalizeSummary(csvDiagnostics)}`}
					onCancel={cancelNormalize}
					onConfirm={() => void saveAnyway()}
				/>,
				portalHost,
			)}
			{portalHost && renamingColumn && createPortal(
				<RenameColumnDialog initialName={renamingColumn.headerValue} onCancel={closeRenameDialog} onSave={submitHeaderRename} />,
				portalHost,
			)}
		</div>
		</EditorCommitContext.Provider>
	);
}
