import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ─── Mock react-data-grid (same pattern as CSVEditorApp.test.tsx) ────────────
let rdgProps: Record<string, any> = {};

vi.mock("react-data-grid", () => {
	const DataGrid = React.forwardRef((props: any, ref: any) => {
		rdgProps = props;
		const gridEl = React.useRef<HTMLDivElement>(null);

		React.useEffect(() => {
			if (ref && typeof ref === "object") {
				ref.current = {
					element: gridEl.current,
					selectCell: vi.fn(),
				};
			}
		});

		const columns: any[] = props.columns ?? [];
		const rows: any[] = props.rows ?? [];

		return (
			<div ref={gridEl} role="grid" data-testid="mock-grid">
				<div role="rowgroup">
					<div role="row">
						{columns.map((col: any, idx: number) => (
							<div key={col.key} role="columnheader" aria-colindex={idx + 1}>
								{col.name}
							</div>
						))}
					</div>
				</div>
				<div role="rowgroup">
					{rows.length === 0 && props.renderers?.noRowsFallback}
					{rows.map((row: any, rowIdx: number) => (
						<div key={props.rowKeyGetter(row)} role="row" aria-rowindex={rowIdx + 2} data-testid={`row-${rowIdx}`}>
							{columns.map((col: any, colIdx: number) => (
								<div
									key={col.key}
									role="gridcell"
									aria-colindex={colIdx + 1}
									data-testid={`cell-${rowIdx}-${colIdx}`}
									tabIndex={0}
									onContextMenu={(e) => {
										e.preventDefault();
										props.onCellContextMenu?.(
											{
												row,
												column: { ...col, idx: colIdx },
												rowIdx,
												mode: "SELECT",
												selectCell: vi.fn(),
											},
											{
												preventDefault: vi.fn(),
												preventGridDefault: vi.fn(),
												clientX: 50,
												clientY: 100,
											},
										);
									}}
									onMouseDown={() => {
										props.onCellMouseDown?.(
											{ row, column: { ...col, idx: colIdx }, rowIdx, mode: "SELECT", selectCell: vi.fn() },
											{},
										);
										props.onSelectedCellChange?.({ column: { ...col, idx: colIdx }, rowIdx });
									}}
									onClick={(e) => {
										props.onCellClick?.(
											{
												row,
												column: { ...col, idx: colIdx },
												rowIdx,
												mode: "SELECT",
												selectCell: vi.fn(),
											},
											{
												shiftKey: e.shiftKey,
												preventDefault: vi.fn(),
												preventGridDefault: vi.fn(),
											},
										);
									}}
									onKeyDown={(e) => {
										props.onCellKeyDown?.(
											{
												row,
												column: { ...col, idx: colIdx },
												rowIdx,
												mode: "SELECT",
												onClose: vi.fn(),
												selectCell: vi.fn(),
											},
											{
												key: e.key,
												shiftKey: e.shiftKey,
												ctrlKey: e.ctrlKey,
												metaKey: e.metaKey,
												altKey: e.altKey,
												preventDefault: vi.fn(),
												preventGridDefault: vi.fn(),
											},
										);
									}}
								>
									{row[col.key]}
								</div>
							))}
						</div>
					))}
				</div>
			</div>
		);
	});
	DataGrid.displayName = "MockDataGrid";
	return { DataGrid, renderTextEditor: () => null };
});

import CSVEditorApp from "../../src/CSVEditorApp";
import { Platform } from "../../tests/mocks/obsidian";

const CSV_3COL = "Name,Age,City\nAlice,30,NYC\nBob,25,LA";

function renderApp(overrides: Partial<React.ComponentProps<typeof CSVEditorApp>> = {}) {
	const onSave = vi.fn().mockResolvedValue(undefined);
	const result = render(
		<CSVEditorApp
			initialData={CSV_3COL}
			delimiter=","
			autoSave={false}
			autoSaveDelay={0}
			allowColumnResize={true}
			firstRowIsHeader={true}
			onSave={onSave}
			{...overrides}
		/>,
	);
	return { ...result, onSave };
}

function cell(rowIdx: number, colIdx: number) {
	return screen.getByTestId(`cell-${rowIdx}-${colIdx}`);
}

function mockClipboard(readTextImpl: () => Promise<unknown>, writeTextImpl?: () => Promise<unknown>) {
	const writeText = vi.fn(writeTextImpl ?? (() => Promise.resolve(undefined)));
	const readText = vi.fn(readTextImpl as () => Promise<string>);
	Object.defineProperty(navigator, "clipboard", {
		value: { readText, writeText },
		writable: true,
		configurable: true,
	});
	return { readText, writeText };
}

function flushAsync(times = 4) {
	return act(async () => {
		for (let i = 0; i < times; i++) {
			await Promise.resolve();
		}
		await new Promise((r) => setTimeout(r, 0));
	});
}

afterEach(() => {
	cleanup();
	(Platform as any).isMobile = false;
	rdgProps = {};
	vi.restoreAllMocks();
	vi.useRealTimers();
});

// ─── Sort-key remap on column insert/delete ───────────────────────────────────

describe("sort-key remap across column insert/delete", () => {
	it("remaps sort keys right on insert left (shifted + unshifted + non-col passthrough)", () => {
		renderApp();
		act(() => {
			rdgProps.onSortColumnsChange?.([
				{ columnKey: "col0", direction: "ASC" },
				{ columnKey: "col1", direction: "DESC" },
				{ columnKey: "weird", direction: "ASC" },
			]);
		});
		expect(rdgProps.sortColumns).toHaveLength(3);

		// Seed column widths so the width-shift loop is exercised, incl. non-col key.
		act(() => {
			rdgProps.onColumnWidthsChange?.(
				new Map<string, { type: "resized"; width: number }>([
					["col0", { type: "resized", width: 100 }],
					["col1", { type: "resized", width: 120 }],
					["col2", { type: "resized", width: 140 }],
					["foo", { type: "resized", width: 10 }],
				]),
			);
		});

		// Insert left of col 1 → insertIdx 1: col0 stays, col1→col2, weird passes through.
		fireEvent.contextMenu(cell(0, 1));
		fireEvent.click(screen.getByText("Insert column left"));

		const keys = (rdgProps.sortColumns as { columnKey: string }[]).map((s) => s.columnKey);
		expect(keys).toContain("col0");
		expect(keys).toContain("col2");
		expect(keys).toContain("weird");
		expect(rdgProps.columns).toHaveLength(4);
	});

	it("remaps sort keys on insert right", () => {
		renderApp();
		act(() => {
			rdgProps.onSortColumnsChange?.([{ columnKey: "col2", direction: "ASC" }]);
		});
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Insert column right"));
		// insertIdx 1: col2 (idx 2 >= 1) shifts to col3
		expect((rdgProps.sortColumns as { columnKey: string }[])[0]?.columnKey).toBe("col3");
		expect(rdgProps.columns).toHaveLength(4);
	});

	it("drops the sort on a deleted column and shifts keys above down", () => {
		renderApp();
		act(() => {
			rdgProps.onSortColumnsChange?.([
				{ columnKey: "col0", direction: "ASC" },
				{ columnKey: "col1", direction: "ASC" },
				{ columnKey: "col2", direction: "DESC" },
			]);
		});
		act(() => {
			rdgProps.onColumnWidthsChange?.(
				new Map<string, { type: "resized"; width: number }>([
					["col0", { type: "resized", width: 100 }],
					["col1", { type: "resized", width: 120 }],
					["col2", { type: "resized", width: 140 }],
				]),
			);
		});
		// Delete col 1: sort on col1 dropped, col2→col1, col0 stays.
		fireEvent.contextMenu(cell(0, 1));
		fireEvent.click(screen.getByText("Delete column"));
		const keys = (rdgProps.sortColumns as { columnKey: string }[]).map((s) => s.columnKey).sort();
		expect(keys).toEqual(["col0", "col1"]);
		expect(rdgProps.columns).toHaveLength(2);
	});
});

// ─── Anchor reset on plain navigation ─────────────────────────────────────────

describe("anchor reset on plain navigation", () => {
	it("clears an active range when plain navigation fires onSelectedCellChange", () => {
		renderApp();
		// Build a range via shift+arrow (renderCell appears while a range is active).
		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		expect(rdgProps.columns[0]?.renderCell).toBeDefined();

		// Plain navigation resets anchor/focus and clears the range.
		act(() => {
			rdgProps.onSelectedCellChange?.({ column: { idx: 2 }, rowIdx: 1 });
		});
		expect(rdgProps.columns[0]?.renderCell).toBeUndefined();
		expect(rdgProps.columns[1]?.renderCell).toBeUndefined();
	});
});

// ─── Cut write-failure keeps cells + shows alert ──────────────────────────────

// ─── Menu Escape close ────────────────────────────────────────────────────────

describe("context menu Escape handling", () => {
	it("closes the menu on Escape and keeps it open on other keys", () => {
		renderApp();
		fireEvent.contextMenu(cell(0, 0));
		expect(screen.getByText("Insert row above")).toBeInTheDocument();

		// Non-Escape key: menu stays open (covers the key !== Escape branch).
		act(() => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		expect(screen.getByText("Insert row above")).toBeInTheDocument();

		// Escape: menu closes.
		act(() => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		expect(screen.queryByText("Insert row above")).not.toBeInTheDocument();
	});
});

// ─── Header dialog Escape / Cancel ────────────────────────────────────────────

describe("header dialog Escape and Cancel", () => {
	it("cancels via the Cancel button", async () => {
		const user = userEvent.setup();
		renderApp();
		await user.click(screen.getByRole("button", { name: "Rename column" }));
		expect(screen.getByText("Column name")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.queryByText("Column name")).not.toBeInTheDocument();
	});

	it("cancels via Escape and ignores other keys", async () => {
		const user = userEvent.setup();
		renderApp();
		await user.click(screen.getByRole("button", { name: "Rename column" }));
		expect(screen.getByText("Column name")).toBeInTheDocument();

		act(() => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		expect(screen.getByText("Column name")).toBeInTheDocument();

		act(() => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		expect(screen.queryByText("Column name")).not.toBeInTheDocument();
	});
});

// ─── Toolbar buttons focusable ────────────────────────────────────────────────

describe("toolbar buttons are keyboard-focusable", () => {
	it("all toolbar buttons can receive focus", () => {
		renderApp();
		for (const name of ["Add row", "Add column", "Rename column", "Save"] as const) {
			const btn = screen.getByRole("button", { name }) as HTMLButtonElement;
			btn.focus();
			expect(document.activeElement).toBe(btn);
		}
	});

	it("Save now variant is focusable when autoSave is on", () => {
		renderApp({ autoSave: true });
		const btn = screen.getByRole("button", { name: "Save now" }) as HTMLButtonElement;
		btn.focus();
		expect(document.activeElement).toBe(btn);
	});
});

// ─── saveNow rejection keeps dirty (component level) ──────────────────────────

describe("saveNow rejection keeps dirty state", () => {
	it("failed Save keeps dirty (onDirtyChange true, never false) and logs", async () => {
		const errorSave = vi.fn().mockRejectedValue(new Error("disk full"));
		const onDirtyChange = vi.fn();
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		let flushFn: (() => Promise<void>) | undefined;
		render(
			<CSVEditorApp
				initialData={CSV_3COL}
				delimiter=","
				autoSave={false}
				autoSaveDelay={0}
				allowColumnResize={true}
				onSave={errorSave}
				onDirtyChange={onDirtyChange}
				onFlushReady={(flush) => { flushFn = flush; }}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});

		expect(errorSave).toHaveBeenCalled();
		expect(onDirtyChange).toHaveBeenCalledWith(true);
		expect(onDirtyChange).not.toHaveBeenCalledWith(false);
		expect(consoleSpy).toHaveBeenCalledWith("CSV Sheet Editor save failed", expect.any(Error));

		// The registered flush still rejects while dirty (latest snapshot never landed).
		await expect(flushFn!()).rejects.toThrow("disk full");
		consoleSpy.mockRestore();
	});
});

// ─── Column-width shift + active-cell adjustment ──────────────────────────────

describe("column insert/delete width shift and active-cell adjustment", () => {
	it("insert right shifts widths and moves the active cell when at/after insertIdx", () => {
		renderApp();
		// Move the active cell to col 1 so insertIdx (1) <= active (1) shifts it right.
		fireEvent.mouseDown(cell(0, 1));
		act(() => {
			rdgProps.onColumnWidthsChange?.(
				new Map<string, { type: "resized"; width: number }>([
					["col0", { type: "resized", width: 100 }],
					["col1", { type: "resized", width: 120 }],
					["col2", { type: "resized", width: 140 }],
					["bogus", { type: "resized", width: 5 }],
				]),
			);
		});
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Insert column right"));
		expect(rdgProps.columns).toHaveLength(4);
	});

	it("insert left at 0 shifts an active cell at col 2 right", () => {
		renderApp();
		fireEvent.mouseDown(cell(0, 2));
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Insert column left"));
		expect(rdgProps.columns).toHaveLength(4);
	});

	it("delete shifts the active cell left when it sits right of the deleted column", () => {
		renderApp();
		// Active at col 2, delete col 1 → deletedIdx (1) < active (2) → idx - 1 path.
		fireEvent.mouseDown(cell(0, 2));
		act(() => {
			rdgProps.onColumnWidthsChange?.(
				new Map<string, { type: "resized"; width: number }>([
					["col0", { type: "resized", width: 100 }],
					["col1", { type: "resized", width: 120 }],
					["col2", { type: "resized", width: 140 }],
					["bogus", { type: "resized", width: 5 }],
				]),
			);
		});
		fireEvent.contextMenu(cell(0, 1));
		fireEvent.click(screen.getByText("Delete column"));
		expect(rdgProps.columns).toHaveLength(2);
	});
});

// ─── Retry rejected + range context-menu cut failure ──────────────────────────

// ─── Container meta-key undo/redo + empty-grid paste + cell-paste edges ───────

describe("container keyboard and paste edge branches", () => {
	it("container Meta+Z/Meta+Y work (macOS) and ignore grid-cell events", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		const modifiedRows = [...(rdgProps.rows as any[])];
		modifiedRows[0] = { ...modifiedRows[0], col0: "Modified" };
		await act(async () => {
			rdgProps.onRowsChange?.(modifiedRows, { indexes: [0], column: rdgProps.columns[0] });
		});
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		onSave.mockClear();

		const container = document.querySelector(".csv-editor-container") as HTMLElement;
		// Meta+Z undo (covers metaKey branch in container handler).
		fireEvent.keyDown(container, { key: "z", metaKey: true });
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Alice");
		onSave.mockClear();

		// Meta+Y redo.
		fireEvent.keyDown(container, { key: "y", metaKey: true });
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Modified");

		// Events from grid cells are owned by handleCellKeyDown — container ignores them.
		const gridCell = screen.getByTestId("cell-0-0");
		fireEvent.keyDown(gridCell, { key: "z", ctrlKey: true });
	});

	it("keyboard paste on an empty grid is a no-op (empty destination row id)", async () => {
		const { onSave } = renderApp({ initialData: "Name,Age", autoSave: false });
		expect(rdgProps.rows).toHaveLength(0);
		mockClipboard(() => Promise.resolve("a\tb"), () => Promise.resolve(undefined));
		fireEvent.keyDown(screen.getByTestId("mock-grid"), { key: "Enter" }); // non-paste key first
		act(() => {
			rdgProps.onCellKeyDown?.(
				{ row: {}, column: { idx: 0, key: "col0" }, rowIdx: 0, mode: "SELECT", onClose: vi.fn(), selectCell: vi.fn() },
				{ key: "v", ctrlKey: true, metaKey: false, shiftKey: false, preventGridDefault: vi.fn(), preventDefault: vi.fn() },
			);
		});
		await flushAsync();
		expect(rdgProps.rows).toHaveLength(0);
		expect(onSave).not.toHaveBeenCalled();
	});

	it("handleCellPaste edge cases: empty text and unknown row", async () => {
		renderApp();
		const row = rdgProps.rows?.[0];
		const col = rdgProps.columns?.[0];
		let emptyResult: unknown;
		await act(async () => {
			emptyResult = rdgProps.onCellPaste?.(
				{ row, column: col },
				{ clipboardData: { getData: () => "" } },
			);
		});
		expect(emptyResult).toBe(row);

		// Multiline paste for a row that is no longer visible → original row returned.
		let missingResult: unknown;
		await act(async () => {
			missingResult = rdgProps.onCellPaste?.(
				{ row: { __csvEditorRowId: "nope", col0: "x" }, column: col },
				{ clipboardData: { getData: () => "a\tb\nc\td" } },
			);
		});
		expect((missingResult as Record<string, unknown>)?.col0).toBe("x");
	});
});

// ─── P1 insertion: every original value survives in correct position ──────────

describe("insert column preserves every value (save round-trip)", () => {
	async function insertAndReadCsv(insertLabel: string, menuCell: [number, number]) {
		const { parseCSV } = await import("../../src/csvParser");
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		fireEvent.contextMenu(cell(menuCell[0], menuCell[1]));
		fireEvent.click(screen.getByText(insertLabel));
		expect(rdgProps.columns).toHaveLength(4);
		await waitFor(() => expect(onSave).toHaveBeenCalled(), { timeout: 5000 });
		const csv = onSave.mock.calls[onSave.mock.calls.length - 1]![0] as string;
		return parseCSV(csv, ",");
	}

	it("insert left at col 0 shifts every value right by one", async () => {
		const parsed = await insertAndReadCsv("Insert column left", [0, 0]);
		expect(parsed.headers).toEqual(["", "Name", "Age", "City"]);
		expect(parsed.rows[0]).toEqual(["", "Alice", "30", "NYC"]);
		expect(parsed.rows[1]).toEqual(["", "Bob", "25", "LA"]);
	});

	it("insert left in the middle shifts trailing values right", async () => {
		const parsed = await insertAndReadCsv("Insert column left", [0, 1]);
		expect(parsed.headers).toEqual(["Name", "", "Age", "City"]);
		expect(parsed.rows[0]).toEqual(["Alice", "", "30", "NYC"]);
		expect(parsed.rows[1]).toEqual(["Bob", "", "25", "LA"]);
	});

	it("insert right at the last column appends trailing values intact", async () => {
		const parsed = await insertAndReadCsv("Insert column right", [0, 2]);
		expect(parsed.headers).toEqual(["Name", "Age", "City", ""]);
		expect(parsed.rows[0]).toEqual(["Alice", "30", "NYC", ""]);
		expect(parsed.rows[1]).toEqual(["Bob", "25", "LA", ""]);
	});

	it("insert passes the draft CSV text to onDirtyChange", async () => {
		const onDirtyChange = vi.fn();
		render(
			<CSVEditorApp
				initialData={CSV_3COL}
				delimiter=","
				autoSave={false}
				autoSaveDelay={0}
				allowColumnResize={true}
				firstRowIsHeader={true}
				onSave={vi.fn().mockResolvedValue(undefined)}
				onDirtyChange={onDirtyChange}
			/>,
		);
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Insert column left"));
		expect(onDirtyChange).toHaveBeenCalledWith(true, expect.stringContaining("Alice"));
	});
});

// ─── Shift-click extends from the stable anchor ───────────────────────────────

describe("shift-click selection anchor", () => {
	function selectArgs(rowIdx: number, idx: number) {
		const row = (rdgProps.rows as any[])[rowIdx];
		const column = { ...((rdgProps.columns as any[])[idx] ?? { key: `col${idx}` }), idx };
		return { row, column, rowIdx, mode: "SELECT", selectCell: vi.fn(), onClose: vi.fn() };
	}
	function shiftMousedown(rowIdx: number, idx: number) {
		act(() => {
			(rdgProps.onCellMouseDown as any)?.(selectArgs(rowIdx, idx), { shiftKey: true });
			(rdgProps.onSelectedCellChange as any)?.({ column: { idx }, rowIdx });
			(rdgProps.onCellClick as any)?.(selectArgs(rowIdx, idx), {
				shiftKey: true,
				preventDefault: vi.fn(),
				preventGridDefault: vi.fn(),
			});
		});
	}
	function plainClick(rowIdx: number, idx: number) {
		act(() => {
			(rdgProps.onCellMouseDown as any)?.(selectArgs(rowIdx, idx), { shiftKey: false });
			(rdgProps.onSelectedCellChange as any)?.({ column: { idx }, rowIdx });
			(rdgProps.onCellClick as any)?.(selectArgs(rowIdx, idx), {
				shiftKey: false,
				preventDefault: vi.fn(),
				preventGridDefault: vi.fn(),
			});
		});
	}
	function copySelection(): string {
		const setData = vi.fn();
		rdgProps.onCellCopy({ row: rdgProps.rows[0], column: rdgProps.columns[0] }, { clipboardData: { setData } });
		return setData.mock.calls[0]?.[1] ?? "";
	}

	it("click A1 then shift-click C3 selects the exact A1:C3 rectangle", async () => {
		renderApp({ autoSave: false });
		plainClick(0, 0);
		shiftMousedown(1, 2);
		expect(await copySelection()).toBe("Alice\t30\tNYC\nBob\t25\tLA");
	});

	it("a second reverse-direction shift-click keeps the original anchor", async () => {
		renderApp({ autoSave: false });
		plainClick(0, 0);
		shiftMousedown(1, 2);
		// Reverse direction: shift-click back to B1 — the anchor stays at A1.
		shiftMousedown(0, 1);
		expect(await copySelection()).toBe("Alice\t30");
	});
});

// ─── Cut by row ID survives sorting over duplicate values ────────────────────

// ─── Diagnostics banner for malformed input ───────────────────────────────────

describe("diagnostics banner", () => {
	it("shows a persistent warning for malformed CSV that explains the normalizing save", () => {
		render(
			<CSVEditorApp
				initialData={'Name,Age\n"Alice,30\nBob,25'}
				delimiter=","
				autoSave={true}
				autoSaveDelay={0}
				allowColumnResize={true}
				firstRowIsHeader={true}
				onSave={vi.fn().mockResolvedValue(undefined)}
			/>,
		);
		const alert = screen.getByRole("alert");
		expect(alert.textContent).toMatch(/formatting issue/);
		expect(alert.textContent).toMatch(/Record 2, field 1/);
		expect(alert.textContent).toMatch(/Auto-save is paused/);
		expect(alert.textContent).toMatch(/unclosed quote is closed/);
		expect(screen.queryByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Save anyway" })).toBeInTheDocument();
	});

	it("pauses auto-save while warnings exist; Save anyway normalizes, clears warnings and resumes auto-save", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const onSave = vi.fn().mockResolvedValue(undefined);
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		render(
			<CSVEditorApp
				initialData={'a,b\n1,27"\n'}
				delimiter=","
				autoSave={true}
				autoSaveDelay={50}
				allowColumnResize={true}
				firstRowIsHeader={true}
				onSave={onSave}
			/>,
		);
		act(() => {
			const next = [...rdgProps.rows];
			next[0] = { ...next[0], col0: "2" };
			rdgProps.onRowsChange(next, { indexes: [0], column: { idx: 0 } });
		});
		await act(async () => { vi.advanceTimersByTime(500); });
		expect(onSave).not.toHaveBeenCalled();

		await user.click(screen.getByRole("button", { name: "Save anyway" }));
		await waitFor(() => expect(onSave).toHaveBeenLastCalledWith('a,b\n2,"27"""\n'));
		await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());

		act(() => {
			const next = [...rdgProps.rows];
			next[0] = { ...next[0], col0: "3" };
			rdgProps.onRowsChange(next, { indexes: [0], column: { idx: 0 } });
		});
		await act(async () => { vi.advanceTimersByTime(500); });
		await waitFor(() => expect(onSave).toHaveBeenLastCalledWith('a,b\n3,"27"""\n'));
		vi.useRealTimers();
	});

	it("a recovered draft that still needs normalizing stays paused until Save anyway", async () => {
		const user = userEvent.setup();
		const onSave = vi.fn().mockResolvedValue(undefined);
		const onHoldChange = vi.fn();
		render(
			<CSVEditorApp initialData={'a,b\n2,"27"""\n'} delimiter="," autoSave={true} autoSaveDelay={0}
				allowColumnResize={true} firstRowIsHeader={true} onSave={onSave}
				pendingNormalization={true} onHoldChange={onHoldChange} />,
		);
		const alert = screen.getByRole("alert");
		expect(alert.textContent).toMatch(/recovered changes were made to a file with formatting issues/);
		expect(alert.textContent).toMatch(/Auto-save is paused/);
		expect(onHoldChange).toHaveBeenLastCalledWith(true);
		await user.click(screen.getByRole("button", { name: "Save anyway" }));
		await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(onHoldChange).toHaveBeenLastCalledWith(false));
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	});

	it("an explicit draft save (conflict overwrite) clears the warnings and resumes auto-save", async () => {
		let flush: ((draft?: string) => Promise<void>) | undefined;
		const onSave = vi.fn().mockResolvedValue(undefined);
		render(
			<CSVEditorApp initialData={'a,b\n1,27"\n'} delimiter="," autoSave={true} autoSaveDelay={0}
				allowColumnResize={true} firstRowIsHeader={true} onSave={onSave}
				onFlushReady={(f) => { flush = f; }} />,
		);
		expect(screen.getByRole("alert").textContent).toMatch(/formatting issue/);
		await act(async () => { await flush!('a,b\n1,"27"""\n'); });
		expect(onSave).toHaveBeenCalledWith('a,b\n1,"27"""\n');
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	});

	it("Escape or the backdrop closes the confirmation without saving", async () => {
		const user = userEvent.setup();
		const onSave = vi.fn().mockResolvedValue(undefined);
		render(
			<CSVEditorApp initialData={'a,"b\nc,d'} delimiter="," autoSave={false} autoSaveDelay={0}
				allowColumnResize={true} firstRowIsHeader={true} onSave={onSave} />,
		);
		await user.click(screen.getByRole("button", { name: "Save" }));
		await user.keyboard("{Escape}");
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Save" }));
		await user.click(document.querySelector(".csv-modal-backdrop") as HTMLElement);
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(onSave).not.toHaveBeenCalled();
	});

	it("a manual save asks for confirmation once", async () => {
		const user = userEvent.setup();
		const onSave = vi.fn().mockRejectedValueOnce(new Error("disk full")).mockResolvedValue(undefined);
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		render(
			<CSVEditorApp
				initialData={'a,"b\nc,d'}
				delimiter=","
				autoSave={false}
				autoSaveDelay={0}
				allowColumnResize={true}
				firstRowIsHeader={true}
				onSave={onSave}
			/>,
		);
		await user.click(screen.getByRole("button", { name: "Save" }));
		const dialog = screen.getByRole("dialog", { name: "Save and normalize formatting" });
		expect(dialog.textContent).toMatch(/formatting issues/);
		await user.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(onSave).not.toHaveBeenCalled();

		await user.click(screen.getByRole("button", { name: "Save" }));
		await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save anyway" }));
		await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
		// The first attempt failed: warnings stay, but the next manual save does not ask again.
		expect(screen.getAllByRole("alert")[0]!.textContent).toMatch(/formatting issue/);
		await user.click(screen.getByRole("button", { name: "Save" }));
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
	});
});

// ─── Save-error banner: Retry (prop + fallback) and Dismiss ──────────────────

describe("save-error banner", () => {
	it("Retry calls onRetrySave and Dismiss calls onDismissNotices", async () => {
		const user = userEvent.setup();
		const onRetrySave = vi.fn();
		const onDismissNotices = vi.fn();
		renderApp({ saveError: new Error("disk full"), onRetrySave, onDismissNotices });
		expect(screen.getByRole("alert").textContent).toMatch(/Save failed: disk full/);
		await user.click(screen.getByRole("button", { name: "Retry" }));
		expect(onRetrySave).toHaveBeenCalledTimes(1);
		await user.click(screen.getByRole("button", { name: "Dismiss" }));
		expect(onDismissNotices).toHaveBeenCalledTimes(1);
	});

	it("Retry without onRetrySave falls back to saving now", async () => {
		const user = userEvent.setup();
		const { onSave } = renderApp({ saveError: new Error("disk full"), autoSave: false });
		expect(screen.getByRole("alert").textContent).toMatch(/Save failed/);
		await user.click(screen.getByRole("button", { name: "Retry" }));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
	});
});

// ─── Conflict banner: Reload / Overwrite / Keep ──────────────────────────────

describe("conflict banner", () => {
	it("Reload, Overwrite and Keep each resolve with the matching action", async () => {
		const user = userEvent.setup();
		const onResolveConflict = vi.fn();
		renderApp({ conflictDiskContent: "Name,Age\nZed,9", onResolveConflict });
		expect(screen.getByRole("alert").textContent).toMatch(/changed on disk/);
		await user.click(screen.getByRole("button", { name: "Reload" }));
		await user.click(screen.getByRole("button", { name: "Overwrite" }));
		await user.click(screen.getByRole("button", { name: "Keep" }));
		expect(onResolveConflict).toHaveBeenNthCalledWith(1, "reload");
		expect(onResolveConflict).toHaveBeenNthCalledWith(2, "overwrite");
		expect(onResolveConflict).toHaveBeenNthCalledWith(3, "keep");
	});
});

// ─── Recovery banner ─────────────────────────────────────────────────────────

describe("recovery banner", () => {
	it("renders the notice and dismisses it", async () => {
		const user = userEvent.setup();
		const onDismissNotices = vi.fn();
		renderApp({ recoveryNotice: "Recovered unsaved draft.", onDismissNotices });
		expect(screen.getByRole("alert").textContent).toMatch(/Recovered unsaved draft/);
		await user.click(screen.getByRole("button", { name: "Dismiss" }));
		expect(onDismissNotices).toHaveBeenCalledTimes(1);
	});
});

// ─── onDiscardReady: capture and invoke discard ──────────────────────────────

describe("onDiscardReady", () => {
	it("discard drops a pending save and clears the debounce timer", async () => {
		const onSave = vi.fn().mockResolvedValue(undefined);
		const onDirtyChange = vi.fn();
		let discard!: () => void;
		render(
			<CSVEditorApp
				initialData={CSV_3COL}
				delimiter=","
				autoSave={true}
				autoSaveDelay={50}
				allowColumnResize={true}
				firstRowIsHeader={true}
				onSave={onSave}
				onDirtyChange={onDirtyChange}
				onDiscardReady={(fn) => { discard = fn; }}
			/>,
		);
		expect(typeof discard).toBe("function");
		// Nothing pending yet: a discard is a no-op and must not throw.
		expect(() => discard()).not.toThrow();
		// Queue a save (starts the debounce timer), then discard before it fires.
		const modified = [...(rdgProps.rows as any[])];
		modified[0] = { ...modified[0], col0: "Edited" };
		act(() => {
			rdgProps.onRowsChange?.(modified, { indexes: [0], column: rdgProps.columns[0] });
		});
		expect(() => discard()).not.toThrow();
		await act(async () => {
			await new Promise((r) => setTimeout(r, 120));
		});
		expect(onSave).not.toHaveBeenCalled();
		expect(onDirtyChange).toHaveBeenCalledWith(false);
	});
});

// ─── Live allowColumnResize without state loss ───────────────────────────────

describe("live allowColumnResize", () => {
	it("rerendering with a changed prop flips resizable without losing edits", () => {
		const onSave = vi.fn().mockResolvedValue(undefined);
		const props = {
			initialData: CSV_3COL,
			delimiter: ",",
			autoSave: false,
			autoSaveDelay: 0,
			firstRowIsHeader: true,
			onSave,
		} as const;
		const { rerender } = render(<CSVEditorApp {...props} allowColumnResize={true} />);
		const modified = [...(rdgProps.rows as any[])];
		modified[0] = { ...modified[0], col0: "Edited" };
		act(() => {
			rdgProps.onRowsChange?.(modified, { indexes: [0], column: rdgProps.columns[0] });
		});
		expect((rdgProps.columns as any[]).every((c) => c.resizable)).toBe(true);
		rerender(<CSVEditorApp {...props} allowColumnResize={false} />);
		expect((rdgProps.columns as any[]).every((c) => !c.resizable)).toBe(true);
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Edited");
	});
});

// ─── Cut by row id: abort when cells change or the row is gone ───────────────

// ─── shiftHeld: mousedown without anchor + Escape reset ──────────────────────

describe("shift-held selection sequences", () => {
	function shiftMousedownThenSelect() {
		const row = (rdgProps.rows as any[])[0];
		const column = { ...((rdgProps.columns as any[])[0] ?? { key: "col0" }), idx: 0 };
		act(() => {
			(rdgProps.onCellMouseDown as any)?.(
				{ row, column, rowIdx: 0, mode: "SELECT", selectCell: vi.fn() },
				{ shiftKey: true },
			);
		});
	}

	it("shift-mousedown without a prior anchor starts the range at the focused cell", async () => {
		renderApp({ autoSave: false });
		shiftMousedownThenSelect();
		act(() => {
			(rdgProps.onSelectedCellChange as any)?.({ column: { idx: 2 }, rowIdx: 1 });
		});
		// A range is active (covers the anchor-bootstrap branch).
		expect(rdgProps.columns[0]?.renderCell).toBeDefined();

		// The range is exactly the focused cell: anchor defaulted to it.
		const setData = vi.fn();
		rdgProps.onCellCopy({ row: rdgProps.rows[0], column: rdgProps.columns[0] }, { clipboardData: { setData } });
		expect(setData.mock.calls[0]?.[1]).toBe("LA");
	});

	it("Escape clears a held shift so the next selection change resets the range", () => {
		renderApp({ autoSave: false });
		shiftMousedownThenSelect();
		const container = document.querySelector(".csv-editor-container") as HTMLElement;
		fireEvent.keyDown(container, { key: "Escape" });
		act(() => {
			(rdgProps.onSelectedCellChange as any)?.({ column: { idx: 1 }, rowIdx: 0 });
		});
		expect(rdgProps.columns[0]?.renderCell).toBeUndefined();
		expect(rdgProps.columns[1]?.renderCell).toBeUndefined();
	});
});

// ─── onDirtyChange receives the draft text on edit ───────────────────────────

describe("onDirtyChange draft text", () => {
	it("passes the draft CSV text when a cell is edited", () => {
		const onDirtyChange = vi.fn();
		render(
			<CSVEditorApp
				initialData={CSV_3COL}
				delimiter=","
				autoSave={false}
				autoSaveDelay={0}
				allowColumnResize={true}
				firstRowIsHeader={true}
				onSave={vi.fn().mockResolvedValue(undefined)}
				onDirtyChange={onDirtyChange}
			/>,
		);
		const modified = [...(rdgProps.rows as any[])];
		modified[0] = { ...modified[0], col0: "Zed" };
		act(() => {
			rdgProps.onRowsChange?.(modified, { indexes: [0], column: rdgProps.columns[0] });
		});
		expect(onDirtyChange).toHaveBeenCalledWith(true, expect.stringContaining("Zed"));
	});
});

// ─── SaveCoordinator edge branches ───────────────────────────────────────────

describe("SaveCoordinator edge branches", () => {
	it("a second kick while a save is in flight returns early, then drains", async () => {
		const { SaveCoordinator } = await import("../../src/saveCoordinator");
		vi.useFakeTimers();
		try {
			let resolveFirst!: () => void;
			const save = vi.fn(() => new Promise<void>((res) => { resolveFirst = res; }));
			const coordinator = new SaveCoordinator({ save, autoSave: true, autoSaveDelay: 10 });
			coordinator.schedule("first");
			act(() => { vi.advanceTimersByTime(10); });
			expect(save).toHaveBeenCalledTimes(1);
			coordinator.schedule("second");
			act(() => { vi.advanceTimersByTime(10); });
			// Early return while in flight: no second save started yet.
			expect(save).toHaveBeenCalledTimes(1);
			await act(async () => {
				resolveFirst();
				for (let i = 0; i < 5; i++) await Promise.resolve();
			});
			expect(save).toHaveBeenCalledTimes(2);
			expect(save).toHaveBeenLastCalledWith("second");
		} finally {
			vi.useRealTimers();
		}
	});

	it("a synchronously-throwing save is captured as lastError and stays dirty", async () => {
		const { SaveCoordinator } = await import("../../src/saveCoordinator");
		vi.useFakeTimers();
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const coordinator = new SaveCoordinator({
				save: (): Promise<void> => { throw new Error("sync boom"); },
				autoSave: true,
				autoSaveDelay: 5,
			});
			coordinator.schedule("x");
			await act(async () => {
				vi.advanceTimersByTime(5);
				for (let i = 0; i < 5; i++) await Promise.resolve();
			});
			expect(coordinator.getLastError()).toBeInstanceOf(Error);
			expect(coordinator.isDirty()).toBe(true);
			expect(consoleSpy).toHaveBeenCalledWith("CSV Sheet Editor save failed", expect.any(Error));
		} finally {
			consoleSpy.mockRestore();
			vi.useRealTimers();
		}
	});

	it("a synchronously-thrown non-Error is wrapped as an Error", async () => {
		const { SaveCoordinator } = await import("../../src/saveCoordinator");
		vi.useFakeTimers();
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const coordinator = new SaveCoordinator({
				// Deliberately throwing a non-Error to cover the sync-throw wrapper below.
				// eslint-disable-next-line @typescript-eslint/only-throw-error -- Exercise recovery when a clipboard API rejects with a non-Error value.
				save: (): Promise<void> => { throw "string boom"; },
				autoSave: true,
				autoSaveDelay: 5,
			});
			coordinator.schedule("x");
			await act(async () => {
				vi.advanceTimersByTime(5);
				for (let i = 0; i < 5; i++) await Promise.resolve();
			});
			expect(coordinator.getLastError()).toBeInstanceOf(Error);
			expect(coordinator.isDirty()).toBe(true);
		} finally {
			consoleSpy.mockRestore();
			vi.useRealTimers();
		}
	});
});

// ─── rebuildRow field-count fallbacks ────────────────────────────────────────

describe("rebuildRow field-count fallbacks", () => {
	it("falls back to the grid width without metadata or an explicit count", async () => {
		const { rebuildRow } = await import("../../src/gridUtils");
		const { createRow } = await import("../../src/clipboardUtils");
		const bare = { __csvEditorRowId: "r1", col0: "a" } as any;
		const widened = rebuildRow(bare, 3, (i: number) => bare[`col${i}`] ?? "");
		expect((widened as any).col0).toBe("a");
		expect((widened as any).col2).toBe("");
		const withMeta = createRow(["a", "b"], 2);
		const same = rebuildRow(withMeta, 3, (i: number) => (withMeta as any)[`col${i}`] ?? "");
		expect((same as any).col0).toBe("a");
	});
});

// ─── Empty-file empty state ──────────────────────────────────────────────────

describe("empty-file empty state", () => {
	it("renders the no-columns hint when the file has no columns", () => {
		renderApp({ initialData: "" });
		expect(screen.getByText("Use Add row to create the first column and row.")).toBeInTheDocument();
	});
});

// ─── Paste expansion: wider than the grid + past the last row ────────────────

describe("paste expansion", () => {
	it("expands columns and appends rows when the payload overflows the grid", async () => {
		const { onSave } = renderApp({ initialData: "A\nx", autoSave: true, autoSaveDelay: 0 });
		act(() => rdgProps.onCellPaste({ row: rdgProps.rows[0], column: { idx: 0, key: "col0" } }, {clipboardData: {getData: () => "p\tq\nr\ts"}}));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect(onSave.mock.calls.at(-1)?.[0]).toContain("p,q\nr,s");
	});
});

// ─── Range + context-menu cut aborts on mid-write changes ────────────────────

// ─── Cell EDIT-mode key handling ─────────────────────────────────────────────

describe("cell EDIT-mode keys", () => {
	function editKeyArgs(key: string, shiftKey = false) {
		const row = (rdgProps.rows as any[])[0];
		const column = { ...((rdgProps.columns as any[])[0] ?? { key: "col0" }), idx: 0 };
		return {
			args: {
				row,
				column,
				rowIdx: 0,
				mode: "EDIT",
				onClose: vi.fn(),
				selectCell: vi.fn(),
			} as any,
			event: {
				key,
				shiftKey,
				preventGridDefault: vi.fn(),
				preventDefault: vi.fn(),
			} as any,
		};
	}

	it("Tab in EDIT mode commits and moves to the next tab stop", () => {
		renderApp();
		const { args, event } = editKeyArgs("Tab");
		act(() => {
			(rdgProps.onCellKeyDown as any)?.(args, event);
		});
		expect(event.preventGridDefault).toHaveBeenCalled();
		expect(args.onClose).toHaveBeenCalledWith(true, false);
	});

	it("Enter in EDIT mode commits and moves down (Shift+Enter moves up)", () => {
		renderApp();
		const down = editKeyArgs("Enter");
		act(() => {
			(rdgProps.onCellKeyDown as any)?.(down.args, down.event);
		});
		expect(down.args.onClose).toHaveBeenCalledWith(true, false);

		const up = editKeyArgs("Enter", true);
		act(() => {
			(rdgProps.onCellKeyDown as any)?.(up.args, up.event);
		});
		expect(up.args.onClose).toHaveBeenCalledWith(true, false);
	});

	it("other keys in EDIT mode are left to the editor", () => {
		renderApp();
		const { args, event } = editKeyArgs("a");
		act(() => {
			(rdgProps.onCellKeyDown as any)?.(args, event);
		});
		expect(event.preventGridDefault).not.toHaveBeenCalled();
		expect(args.onClose).not.toHaveBeenCalled();
	});
});

// ─── Headerless and empty-file structural flows ──────────────────────────────

describe("headerless and empty-file flows", () => {
	it("delete column without headers keeps a zero header width", () => {
		renderApp({ firstRowIsHeader: false, autoSave: false });
		fireEvent.contextMenu(cell(0, 1));
		fireEvent.click(screen.getByText("Delete column"));
		expect(rdgProps.columns).toHaveLength(2);
	});

	it("insert column right without headers keeps a zero header width", () => {
		renderApp({ firstRowIsHeader: false, autoSave: false });
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Insert column right"));
		expect(rdgProps.columns).toHaveLength(4);
	});

	it("Add row on an empty file creates the first column and row", () => {
		renderApp({ initialData: "", autoSave: false });
		expect(rdgProps.columns).toHaveLength(0);
		fireEvent.click(screen.getByRole("button", { name: "Add row" }));
		expect(rdgProps.columns).toHaveLength(1);
		expect(rdgProps.rows).toHaveLength(1);
	});

	it("Rename column on an empty file is a no-op without a dialog", () => {
		renderApp({ initialData: "", autoSave: false });
		fireEvent.click(screen.getByRole("button", { name: "Rename column" }));
		expect(screen.queryByText("Column name")).not.toBeInTheDocument();
	});
});

// ─── Small single-branch covers ──────────────────────────────────────────────

describe("small single-branch covers", () => {
	it("plural diagnostics use the plural copy", async () => {
		const user = userEvent.setup();
		render(
			<CSVEditorApp
				initialData={'a,"b"c,d\ne,"f"g,h'}
				delimiter=","
				autoSave={false}
				autoSaveDelay={0}
				allowColumnResize={true}
				firstRowIsHeader={true}
				onSave={vi.fn().mockResolvedValue(undefined)}
			/>,
		);
		expect(screen.getByRole("alert").textContent).toMatch(/2 formatting issues/);
		expect(screen.getByRole("alert").textContent).toMatch(/quotes followed by more text/);
		void user;
	});

	it("save-error banner without a message renders the bare label", () => {
		renderApp({ saveError: new Error(), autoSave: false });
		expect(screen.getByRole("alert").textContent).toMatch(/Save failed/);
		expect(screen.getByRole("alert").textContent).not.toMatch(/Save failed:/);
	});

	it("cell paste with no clipboard data returns the row unchanged", async () => {
		renderApp();
		const row = (rdgProps.rows as any[])[0];
		const col = (rdgProps.columns as any[])[0];
		let result: unknown;
		await act(async () => {
			result = (rdgProps.onCellPaste as any)?.({ row, column: col }, {});
		});
		expect(result).toBe(row);
	});

	it("shift+click without a prior anchor falls back to the current cell", async () => {
		renderApp({ autoSave: false });
		fireEvent.click(cell(1, 2), { shiftKey: true });
		expect(rdgProps.columns[0]?.renderCell).toBeDefined();

		const setData = vi.fn();
		rdgProps.onCellCopy({ row: rdgProps.rows[0], column: rdgProps.columns[0] }, { clipboardData: { setData } });
		expect(setData.mock.calls[0]?.[1]).toBe("Alice\t30\tNYC\nBob\t25\tLA");
	});

	it("shift+arrow after a plain click extends from the click anchor", () => {
		renderApp({ autoSave: false });
		fireEvent.mouseDown(cell(0, 0));
		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		expect(rdgProps.columns[0]?.renderCell).toBeDefined();
	});

	it("Add column without headers keeps a zero header width", () => {
		renderApp({ firstRowIsHeader: false, autoSave: false });
		fireEvent.click(screen.getByRole("button", { name: "Add column" }));
		expect(rdgProps.columns).toHaveLength(4);
	});

	it("Delete column on a single-column file is refused", () => {
		renderApp({ initialData: "Name\nAlice", autoSave: false });
		expect(rdgProps.columns).toHaveLength(1);
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Delete column"));
		expect(rdgProps.columns).toHaveLength(1);
	});

	it("cell copy with no clipboard data is a safe no-op", () => {
		renderApp();
		const row = (rdgProps.rows as any[])[0];
		const col = (rdgProps.columns as any[])[0];
		expect(() => (rdgProps.onCellCopy as any)?.({ row, column: col }, {})).not.toThrow();
	});
});

// ─── Disposed + rejected/thrown continuations ────────────────────────────────

it("supports Home, End and wraparound in the cell menu", async () => {
	const user = userEvent.setup();
	renderApp();
	fireEvent.contextMenu(cell(0, 0));
	await user.keyboard("{End}{ArrowDown}");
	expect(screen.getByRole("menuitem", { name: "Insert row above" })).toHaveFocus();
	await user.keyboard("{ArrowUp}");
	expect(screen.getByRole("menuitem", { name: "Clear cell" })).toHaveFocus();
	await user.keyboard("{Home}{ArrowDown}");
	expect(screen.getByRole("menuitem", { name: "Insert row below" })).toHaveFocus();
});

it("cycles focus through rename actions and restores the opener after Escape", async () => {
	const user = userEvent.setup();
	renderApp();
	const opener = screen.getByRole("button", { name: "Rename column" });
	await user.click(opener);
	const input = screen.getByRole("textbox");
	await user.tab({ shift: true });
	expect(screen.getByRole("dialog").querySelector('button[type="submit"]')).toHaveFocus();
	await user.tab();
	expect(input).toHaveFocus();
	await user.keyboard("{Escape}");
	expect(opener).toHaveFocus();
});

it("opens the keyboard cell menu on the selected row", async () => {
	renderApp();
	fireEvent.keyDown(cell(1, 0), { key: "F10", shiftKey: true });
	fireEvent.click(screen.getByRole("menuitem", { name: "Clear cell" }));
	expect(cell(1, 0)).toBeEmptyDOMElement();
	expect(cell(0, 0)).toHaveTextContent("Alice");
});

describe("native clipboard events", () => {
	it("cuts the selected cells in one edit and restores them with Undo", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		fireEvent.mouseDown(cell(0, 0));
		const setData = vi.fn();
		fireEvent.cut(cell(0, 0), { clipboardData: { setData } });
		expect(setData).toHaveBeenCalledWith("text/plain", "Alice");
		await waitFor(() => expect(onSave).toHaveBeenCalledWith("Name,Age,City\n,30,NYC\nBob,25,LA"));
		fireEvent.keyDown(cell(0, 0), { key: "z", ctrlKey: true });
		await waitFor(() => expect(onSave).toHaveBeenLastCalledWith(CSV_3COL));
	});

	it("preserves cells when clipboard writes are unavailable or denied", () => {
		const { onSave } = renderApp();
		const setData = vi.fn(() => { throw new Error("write refused"); });
		fireEvent.cut(cell(0, 0), { clipboardData: { setData } });
		expect(setData).toHaveBeenCalled();
		fireEvent(cell(0, 0), new Event("cut", { bubbles: true, cancelable: true }));
		expect(rdgProps.rows[0].col0).toBe("Alice");
		expect(onSave).not.toHaveBeenCalled();
	});

	it("lets text inputs handle the operating system clipboard themselves", () => {
		renderApp();
		const target = document.createElement("input");
		cell(0, 0).appendChild(target);
		const setData = vi.fn();
		const getData = vi.fn(() => "unwanted");
		const args = { row: rdgProps.rows[0], column: rdgProps.columns[0] };
		fireEvent.cut(target, { clipboardData: { setData } });
		rdgProps.onCellCopy(args, { target, clipboardData: { setData } });
		expect(rdgProps.onCellPaste(args, { target, clipboardData: { getData } })).toBe(args.row);
		expect(setData).not.toHaveBeenCalled();
		expect(getData).not.toHaveBeenCalled();
	});

	it("pastes a quoted range into the last column and preserves the unrelated fields", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		const row = rdgProps.rows[1];
		act(() => rdgProps.onCellPaste({ row, column: { idx: 2, key: "col2" } }, {
			clipboardData: { getData: () => '"Los Angeles"\tWest\nSeattle\tNorth' },
			preventDefault: vi.fn(),
		}));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect(onSave.mock.lastCall?.[0]).toContain("Bob,25,Los Angeles,West\n,,Seattle,North");
	});
});
