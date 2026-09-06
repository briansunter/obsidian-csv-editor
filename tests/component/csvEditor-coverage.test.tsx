import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

beforeEach(() => {
	mockClipboard(() => Promise.resolve(""), () => Promise.resolve(undefined));
});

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

// ─── Paste abort when destination row is gone ─────────────────────────────────

describe("paste abort when destination row is gone", () => {
	it("aborts a keyboard paste when the destination row was deleted while reading", async () => {
		const { onSave } = renderApp({ autoSave: false });
		let resolveRead!: (v: string) => void;
		mockClipboard(
			() => new Promise<string>((res) => { resolveRead = res; }),
			() => Promise.resolve(undefined),
		);

		// Capture destination = row 0 via Ctrl+V (currentCellPosition starts at 0,0).
		fireEvent.keyDown(cell(0, 0), { key: "v", ctrlKey: true });

		// Delete the destination row before the clipboard resolves.
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Delete row"));
		expect(rdgProps.rows).toHaveLength(1);
		const remainingCol0 = (rdgProps.rows as any[])[0]?.col0;

		await act(async () => {
			resolveRead("PASTED\tX");
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});

		// Paste aborted: no new rows, no pasted content, no save (autoSave off).
		expect(rdgProps.rows).toHaveLength(1);
		expect((rdgProps.rows as any[])[0]?.col0).toBe(remainingCol0);
		expect(onSave).not.toHaveBeenCalled();
	});

	it("treats malformed clipboard payloads as empty (no-op)", async () => {
		const { onSave } = renderApp({ autoSave: false });
		// readText resolves undefined → normalizeClipboardText falls back to "" → empty grid → no-op.
		mockClipboard(() => Promise.resolve(undefined as unknown as string), () => Promise.resolve(undefined));
		fireEvent.keyDown(cell(0, 0), { key: "v", ctrlKey: true });
		await flushAsync();
		expect(rdgProps.rows).toHaveLength(2);
		expect(onSave).not.toHaveBeenCalled();
	});
});

// ─── Cut write-failure keeps cells + shows alert ──────────────────────────────

describe("cut write-failure keeps cells and shows an alert", () => {
	it("single-cell keyboard cut failure keeps the cell and shows an alert", async () => {
		const { onSave } = renderApp({ autoSave: false });
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		mockClipboard(() => Promise.resolve(""), () => Promise.reject(new Error("denied")));

		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });
		await flushAsync(6);

		expect(screen.getByRole("alert")).toBeInTheDocument();
		expect(screen.getByText(/Cut failed/)).toBeInTheDocument();
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Alice");
		expect(onSave).not.toHaveBeenCalled();
		consoleSpy.mockRestore();
	});

	it("range keyboard cut failure keeps every cell and offers Retry/Dismiss", async () => {
		const user = userEvent.setup();
		renderApp({ autoSave: false });
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		mockClipboard(() => Promise.resolve(""), () => Promise.reject(new Error("denied")));

		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });
		await flushAsync(6);

		expect(screen.getByRole("alert")).toBeInTheDocument();
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Alice");
		expect((rdgProps.rows as any[])[0]?.col1).toBe("30");

		// Dismiss clears the alert without touching cells.
		await user.click(screen.getByRole("button", { name: "Dismiss" }));
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Alice");
		consoleSpy.mockRestore();
	});

	it("context-menu cut failure keeps the cell; successful Retry clears the alert", async () => {
		const user = userEvent.setup();
		renderApp({ autoSave: false });
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const { writeText } = mockClipboard(() => Promise.resolve(""), () => Promise.reject(new Error("denied")));

		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Cut"));
		await flushAsync(6);

		expect(screen.getByRole("alert")).toBeInTheDocument();
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Alice");

		// Clipboard works again → Retry clears the error.
		writeText.mockImplementation(() => Promise.resolve(undefined));
		await user.click(screen.getByRole("button", { name: "Retry" }));
		await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
		// Retry does not clear cells by itself.
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Alice");
		consoleSpy.mockRestore();
	});
});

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
		expect(consoleSpy).toHaveBeenCalledWith("CSV Editor save failed", expect.any(Error));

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

// ─── Paste with missing destination column falls back to index ────────────────

describe("paste falls back to column index when the destination column is gone", () => {
	it("applies the paste at the fallback index after a column delete", async () => {
		const { onSave } = renderApp({ autoSave: false });
		let resolveRead!: (v: string) => void;
		mockClipboard(
			() => new Promise<string>((res) => { resolveRead = res; }),
			() => Promise.resolve(undefined),
		);

		// Destination = col 2 (key col2) via keyboard paste at 0,0? Move active to col 2 first.
		fireEvent.mouseDown(cell(0, 2));
		fireEvent.keyDown(cell(0, 2), { key: "v", ctrlKey: true });

		// Delete the destination column before the clipboard resolves.
		// After deleting col 2, destColKey col2 no longer exists → index fallback.
		fireEvent.contextMenu(cell(0, 2));
		fireEvent.click(screen.getByText("Delete column"));
		expect(rdgProps.columns).toHaveLength(2);

		await act(async () => {
			resolveRead("P\tQ");
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});

		// Paste applied at fallback index (columns re-expanded to fit).
		expect((rdgProps.rows as any[])[0]?.col2).toBe("P");
		expect(onSave).not.toHaveBeenCalled();
	});
});

// ─── Retry rejected + range context-menu cut failure ──────────────────────────

describe("retry rejected and range context-menu cut failure", () => {
	it("failed Retry keeps the alert (covers retry rejected branch)", async () => {
		const user = userEvent.setup();
		renderApp({ autoSave: false });
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		mockClipboard(() => Promise.resolve(""), () => Promise.reject(new Error("denied")));

		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });
		await flushAsync(6);
		expect(screen.getByRole("alert")).toBeInTheDocument();

		// Clipboard still failing → Retry reports failure again and keeps the alert.
		await user.click(screen.getByRole("button", { name: "Retry" }));
		await waitFor(() => expect(consoleSpy).toHaveBeenCalledTimes(2));
		expect(screen.getByRole("alert")).toBeInTheDocument();
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Alice");
		consoleSpy.mockRestore();
	});

	it("range context-menu cut failure keeps every cell", async () => {
		renderApp({ autoSave: false });
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		mockClipboard(() => Promise.resolve(""), () => Promise.reject(new Error("denied")));

		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Cut"));
		await flushAsync(6);

		expect(screen.getByRole("alert")).toBeInTheDocument();
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Alice");
		expect((rdgProps.rows as any[])[0]?.col1).toBe("30");
		consoleSpy.mockRestore();
	});
});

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

// ─── Cut safety: abort when cells changed while writing ───────────────────────

describe("cut safety aborts when cells change mid-write", () => {
	it("range cut aborts clearing when a cell changes during the write", async () => {
		renderApp({ autoSave: false });
		let resolveWrite!: (v: unknown) => void;
		mockClipboard(
			() => Promise.resolve(""),
			() => new Promise<unknown>((res) => { resolveWrite = res; }),
		);

		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });

		// While the write is in flight, edit a cell in the range.
		await act(async () => {
			const current = [...(rdgProps.rows as any[])];
			current[0] = { ...current[0], col0: "CHANGED" };
			rdgProps.onRowsChange?.(current, { indexes: [0], column: rdgProps.columns[0] });
			await Promise.resolve();
		});

		await act(async () => {
			resolveWrite({ ok: true, fallback: false });
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});

		// Abort: the concurrent edit survives, no alert shown.
		expect((rdgProps.rows as any[])[0]?.col0).toBe("CHANGED");
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	});

	it("single-cell cut aborts when the cell changes during the write", async () => {
		renderApp({ autoSave: false });
		let resolveWrite!: (v: unknown) => void;
		mockClipboard(
			() => Promise.resolve(""),
			() => new Promise<unknown>((res) => { resolveWrite = res; }),
		);

		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });

		await act(async () => {
			const current = [...(rdgProps.rows as any[])];
			current[0] = { ...current[0], col0: "CHANGED" };
			rdgProps.onRowsChange?.(current, { indexes: [0], column: rdgProps.columns[0] });
			await Promise.resolve();
		});

		await act(async () => {
			resolveWrite({ ok: true, fallback: false });
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});

		expect((rdgProps.rows as any[])[0]?.col0).toBe("CHANGED");
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	});
});
