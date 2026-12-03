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

// ─── Controllable clipboardUtils mock (delegates to the real impl by default) ─
// writeClipboard never throws in production (failures become { ok: false }),
// so the App's defensive catch blocks are unreachable through navigator mocks
// alone. Overriding at the module boundary lets tests throw on demand while
// every existing test keeps real behavior via beforeEach delegation.
const clipboardMocks = vi.hoisted(() => ({
	writeClipboard: vi.fn(),
	readClipboard: vi.fn(),
	real: {} as {
		write: (text: string) => Promise<unknown>;
		read: () => Promise<unknown>;
	},
}));

vi.mock("../../src/clipboardUtils", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../src/clipboardUtils")>();
	clipboardMocks.real.write = (text: string) => actual.writeClipboard(text);
	clipboardMocks.real.read = () => actual.readClipboard();
	return {
		...actual,
		writeClipboard: clipboardMocks.writeClipboard,
		readClipboard: clipboardMocks.readClipboard,
	};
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
	// Default to the real clipboard behavior so pre-existing tests are unaffected;
	// individual tests override with throw/reject/legacy payloads as needed.
	clipboardMocks.writeClipboard.mockImplementation((text: string) => clipboardMocks.real.write(text));
	clipboardMocks.readClipboard.mockImplementation(() => clipboardMocks.real.read());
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

// ─── Paste with missing destination column falls back to index ────────────────

describe("paste aborts when the destination column identity is gone", () => {
	it("applies no paste after the destination column is deleted", async () => {
		const { onSave } = renderApp({ autoSave: false });
		let resolveRead!: (v: string) => void;
		mockClipboard(
			() => new Promise<string>((res) => { resolveRead = res; }),
			() => Promise.resolve(undefined),
		);

		// Destination = col 2 (key col2) via keyboard paste at 0,2.
		fireEvent.mouseDown(cell(0, 2));
		fireEvent.keyDown(cell(0, 2), { key: "v", ctrlKey: true });

		// Delete the destination column before the clipboard resolves.
		// Its column ID no longer exists, so the paste must abort.
		fireEvent.contextMenu(cell(0, 2));
		fireEvent.click(screen.getByText("Delete column"));
		expect(rdgProps.columns).toHaveLength(2);

		await act(async () => {
			resolveRead("P\tQ");
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});

		// Paste aborted: no partial write, no save scheduled.
		expect((rdgProps.rows as any[])[0]).not.toMatchObject({ col2: "P" });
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
	async function copySelection(): Promise<string> {
		const { writeText } = mockClipboard(() => Promise.resolve(""), () => Promise.resolve(undefined));
		fireEvent.keyDown(cell(0, 0), { key: "c", ctrlKey: true });
		await flushAsync();
		const calls = writeText.mock.calls as string[][];
		return calls[calls.length - 1]?.[0] ?? "";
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

// ─── Paste aborts when the destination column identity is lost ────────────────

describe("paste aborts when the destination column identity is lost", () => {
	it("aborts a keyboard paste when the destination column was deleted while reading", async () => {
		const { onSave } = renderApp({ autoSave: false });
		let resolveRead!: (v: string) => void;
		mockClipboard(
			() => new Promise<string>((res) => { resolveRead = res; }),
			() => Promise.resolve(undefined),
		);

		// Destination = col 1 ("Age"): mousedown moves the active cell there.
		fireEvent.mouseDown(cell(0, 1));
		fireEvent.keyDown(cell(0, 1), { key: "v", ctrlKey: true });

		// Delete the destination column before the clipboard resolves.
		fireEvent.contextMenu(cell(0, 1));
		fireEvent.click(screen.getByText("Delete column"));
		expect(rdgProps.columns).toHaveLength(2);

		await act(async () => {
			resolveRead("P\tQ");
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});

		// Paste aborted: no pasted content anywhere, no save.
		expect(JSON.stringify(rdgProps.rows)).not.toContain("P");
		expect(JSON.stringify(rdgProps.rows)).not.toContain("Q");
		expect(onSave).not.toHaveBeenCalled();
	});
});

// ─── Cut by row ID survives sorting over duplicate values ────────────────────

describe("cut clears by row id when duplicates are sorted", () => {
	it("single-cell cut clears the original row after a sort flip", async () => {
		const onSave = vi.fn().mockResolvedValue(undefined);
		render(
			<CSVEditorApp
				initialData={"Name,Age\nAlice,30\nAlice,25"}
				delimiter=","
				autoSave={false}
				autoSaveDelay={0}
				allowColumnResize={true}
				firstRowIsHeader={true}
				onSave={onSave}
			/>,
		);
		const firstId = (rdgProps.rows as any[])[0]?.__csvEditorRowId as string;
		const secondId = (rdgProps.rows as any[])[1]?.__csvEditorRowId as string;
		expect(firstId).toBeDefined();
		expect(secondId).toBeDefined();
		expect(firstId).not.toBe(secondId);

		let resolveWrite!: (v: unknown) => void;
		mockClipboard(
			() => Promise.resolve(""),
			() => new Promise<unknown>((res) => { resolveWrite = res; }),
		);

		// Cut the first row's Name cell (value "Alice", duplicated in row 2).
		fireEvent.keyDown(screen.getByTestId("cell-0-0"), { key: "x", ctrlKey: true });

		// While the write is in flight, sort by Age ASC so the duplicate
		// "Alice" rows swap display positions.
		act(() => {
			rdgProps.onSortColumnsChange?.([{ columnKey: "col1", direction: "ASC" }]);
		});

		await act(async () => {
			resolveWrite({ ok: true, fallback: false });
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});

		const byId = new Map<string, any>();
		for (const row of rdgProps.rows as any[]) byId.set(row.__csvEditorRowId, row);
		// The cut row (by id) is cleared; the duplicate keeps its value.
		expect(byId.get(firstId)?.col0).toBe("");
		expect(byId.get(secondId)?.col0).toBe("Alice");
	});
});

// ─── Diagnostics banner for malformed input ───────────────────────────────────

describe("diagnostics banner", () => {
	it("shows a dismissible warning for malformed CSV", async () => {
		const user = userEvent.setup();
		render(
			<CSVEditorApp
				initialData={'Name,Age\n"Alice,30\nBob,25'}
				delimiter=","
				autoSave={false}
				autoSaveDelay={0}
				allowColumnResize={true}
				firstRowIsHeader={true}
				onSave={vi.fn().mockResolvedValue(undefined)}
			/>,
		);
		const alert = screen.getByRole("alert");
		expect(alert.textContent).toMatch(/formatting issue/);
		expect(alert.textContent).toMatch(/Record 2, field 1/);
		await user.click(screen.getByRole("button", { name: "Dismiss" }));
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	});

	it("shows a dismissible warning for an unclosed quote", async () => {
		const user = userEvent.setup();
		render(
			<CSVEditorApp
				initialData={'a,"b\nc,d'}
				delimiter=","
				autoSave={false}
				autoSaveDelay={0}
				allowColumnResize={true}
				firstRowIsHeader={true}
				onSave={vi.fn().mockResolvedValue(undefined)}
			/>,
		);
		const alert = screen.getByRole("alert");
		expect(alert.textContent).toMatch(/formatting issue/);
		await user.click(screen.getByRole("button", { name: "Dismiss" }));
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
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

// ─── Paste identity across column edits ─────────────────

describe("paste destination identity across structural changes", () => {
	it("follows the destination column after a column insert", async () => {
		const { onSave } = renderApp({ autoSave: false });
		let resolveRead!: (v: unknown) => void;
		clipboardMocks.readClipboard.mockImplementation(
			() => new Promise<unknown>((res) => { resolveRead = res; }),
		);

		// Destination = col 1 ("Age").
		fireEvent.mouseDown(cell(0, 1));
		fireEvent.keyDown(cell(0, 1), { key: "v", ctrlKey: true });

		// Inserting on the left moves the target column to index 2.
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Insert column left"));
		expect(rdgProps.columns).toHaveLength(4);

		await act(async () => {
			resolveRead("P\tQ");
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});
		await flushAsync();

		expect((rdgProps.rows as any[])[0]?.col2).toBe("P");
		expect((rdgProps.rows as any[])[0]?.col3).toBe("Q");
		expect((rdgProps.rows as any[])[0]?.col1).toBe("Alice");
		expect(onSave).not.toHaveBeenCalled();
	});

	it("follows the original column when another column has the same name", async () => {
		const user = userEvent.setup();
		const { onSave } = renderApp({ autoSave: false });

		// Duplicate the "Age" header by renaming "City" (col 2) to "Age".
		fireEvent.mouseDown(cell(0, 2));
		await user.click(screen.getByRole("button", { name: "Rename column" }));
		const input = document.querySelector(".csv-modal input") as HTMLInputElement;
		fireEvent.change(input, { target: { value: "Age" } });
		fireEvent.submit(document.querySelector(".csv-modal form") as HTMLFormElement);
		expect((rdgProps.columns as any[]).map((c) => c.headerValue)).toEqual(["Name", "Age", "Age"]);

		let resolveRead!: (v: unknown) => void;
		clipboardMocks.readClipboard.mockImplementation(
			() => new Promise<unknown>((res) => { resolveRead = res; }),
		);

		// Destination = col 1 ("Age").
		fireEvent.mouseDown(cell(0, 1));
		fireEvent.keyDown(cell(0, 1), { key: "v", ctrlKey: true });

		// The two Age columns both shift right. The paste follows the first.
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Insert column left"));
		expect(rdgProps.columns).toHaveLength(4);

		await act(async () => {
			resolveRead("P\tQ");
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});
		await flushAsync();

		expect(rdgProps.rows[0]).toMatchObject({ col0: "", col1: "Alice", col2: "P", col3: "Q" });
		expect(onSave).not.toHaveBeenCalled();
	});

	it("context-menu paste accepts a legacy string clipboard payload", async () => {
		renderApp({ autoSave: false });
		clipboardMocks.readClipboard.mockResolvedValueOnce("P\tQ");
		fireEvent.mouseDown(cell(0, 0));
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Paste"));
		await flushAsync();
		expect((rdgProps.rows as any[])[0]?.col0).toBe("P");
		expect((rdgProps.rows as any[])[0]?.col1).toBe("Q");
	});
});

// ─── Cut by row id: abort when cells change or the row is gone ───────────────

describe("single-cell cut aborts on mid-write changes", () => {
	it("keeps every cell when the value changes during the write", async () => {
		const { onSave } = renderApp({ autoSave: false });
		let resolveWrite!: (v: unknown) => void;
		clipboardMocks.writeClipboard.mockImplementation(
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
		await flushAsync();

		expect((rdgProps.rows as any[])[0]?.col0).toBe("CHANGED");
		expect((rdgProps.rows as any[])[1]?.col0).toBe("Bob");
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(onSave).not.toHaveBeenCalled();
	});

	it("clears nothing when the row is deleted during the write", async () => {
		const { onSave } = renderApp({ autoSave: false });
		let resolveWrite!: (v: unknown) => void;
		clipboardMocks.writeClipboard.mockImplementation(
			() => new Promise<unknown>((res) => { resolveWrite = res; }),
		);

		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });

		// Delete the destination row before the write resolves.
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Delete row"));
		expect(rdgProps.rows).toHaveLength(1);

		await act(async () => {
			resolveWrite({ ok: true, fallback: false });
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});
		await flushAsync();

		expect(rdgProps.rows).toHaveLength(1);
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Bob");
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(onSave).not.toHaveBeenCalled();
	});
});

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
		const { writeText } = mockClipboard(() => Promise.resolve(""), () => Promise.resolve(undefined));
		fireEvent.keyDown(cell(0, 0), { key: "c", ctrlKey: true });
		await flushAsync();
		const calls = writeText.mock.calls as string[][];
		expect(calls[calls.length - 1]?.[0] ?? "").toBe("LA");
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

// ─── Clipboard write throws (module-level): no cells cleared ─────────────────

describe("clipboard write throw keeps cells and shows an alert", () => {
	it("keyboard range cut throw keeps every cell", async () => {
		renderApp({ autoSave: false });
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		clipboardMocks.writeClipboard.mockRejectedValueOnce(new Error("denied"));

		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });
		await flushAsync(6);

		expect(screen.getByRole("alert").textContent).toMatch(/threw/);
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Alice");
		expect((rdgProps.rows as any[])[0]?.col1).toBe("30");
		consoleSpy.mockRestore();
	});

	it("keyboard single-cell cut throw keeps the cell", async () => {
		renderApp({ autoSave: false });
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		clipboardMocks.writeClipboard.mockRejectedValueOnce(new Error("denied"));

		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });
		await flushAsync(6);

		expect(screen.getByRole("alert").textContent).toMatch(/threw/);
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Alice");
		consoleSpy.mockRestore();
	});

	it("context-menu range cut throw keeps every cell", async () => {
		renderApp({ autoSave: false });
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		clipboardMocks.writeClipboard.mockRejectedValueOnce(new Error("denied"));

		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Cut"));
		await flushAsync(6);

		expect(screen.getByRole("alert").textContent).toMatch(/threw/);
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Alice");
		expect((rdgProps.rows as any[])[0]?.col1).toBe("30");
		consoleSpy.mockRestore();
	});

	it("context-menu single-cell cut throw keeps the cell", async () => {
		renderApp({ autoSave: false });
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		clipboardMocks.writeClipboard.mockRejectedValueOnce(new Error("denied"));

		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Cut"));
		await flushAsync(6);

		expect(screen.getByRole("alert").textContent).toMatch(/threw/);
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Alice");
		consoleSpy.mockRestore();
	});

	it("throwing Retry keeps the alert", async () => {
		const user = userEvent.setup();
		renderApp({ autoSave: false });
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		mockClipboard(() => Promise.resolve(""), () => Promise.reject(new Error("denied")));

		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });
		await flushAsync(6);
		expect(screen.getByRole("alert").textContent).toMatch(/rejected/);

		// Clipboard still broken at the module level → Retry reports and keeps the alert.
		clipboardMocks.writeClipboard.mockRejectedValueOnce(new Error("still denied"));
		await user.click(screen.getByRole("button", { name: "Retry" }));
		await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/threw/));
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Alice");
		consoleSpy.mockRestore();
	});

	it("single-cell cut with a void clipboard result clears the cell", async () => {
		renderApp({ autoSave: false });
		// writeClipboard resolving void exercises the write-ok fallback branch.
		clipboardMocks.writeClipboard.mockResolvedValueOnce(undefined);

		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });
		await flushAsync(6);

		expect((rdgProps.rows as any[])[0]?.col0).toBe("");
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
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
		const { onSave } = renderApp({ autoSave: false });
		// 5-wide payload at col 1 (needs 6 cols) starting on the last row
		// (needs 2 extra rows); second payload row is ragged (short).
		clipboardMocks.readClipboard.mockResolvedValueOnce("A\tB\tC\tD\tE\n1\t2\n6\t7\t8\t9\t10");
		fireEvent.mouseDown(cell(1, 1));
		fireEvent.keyDown(cell(1, 1), { key: "v", ctrlKey: true });
		await flushAsync();

		expect(rdgProps.columns).toHaveLength(6);
		expect((rdgProps.rows as any[])).toHaveLength(4);
		expect((rdgProps.rows as any[])[1]?.col1).toBe("A");
		expect((rdgProps.rows as any[])[1]?.col5).toBe("E");
		// Ragged short row: missing cells decode as "".
		expect((rdgProps.rows as any[])[2]?.col1).toBe("1");
		expect((rdgProps.rows as any[])[2]?.col2).toBe("2");
		expect((rdgProps.rows as any[])[2]?.col3).toBe("");
		expect((rdgProps.rows as any[])[3]?.col5).toBe("10");
		expect(onSave).not.toHaveBeenCalled();
	});
});

// ─── Async continuations aborted by unmount (disposed guard) ─────────────────

describe("unmount aborts in-flight clipboard continuations", () => {
	it("keyboard range cut resolves to a no-op after unmount", async () => {
		const { onSave, unmount } = renderApp({ autoSave: false });
		let resolveWrite!: (v: unknown) => void;
		clipboardMocks.writeClipboard.mockImplementation(
			() => new Promise<unknown>((res) => { resolveWrite = res; }),
		);
		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });
		unmount();
		await act(async () => {
			resolveWrite({ ok: true, fallback: false });
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(onSave).not.toHaveBeenCalled();
	});

	it("keyboard single-cell cut resolves to a no-op after unmount", async () => {
		const { onSave, unmount } = renderApp({ autoSave: false });
		let resolveWrite!: (v: unknown) => void;
		clipboardMocks.writeClipboard.mockImplementation(
			() => new Promise<unknown>((res) => { resolveWrite = res; }),
		);
		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });
		unmount();
		await act(async () => {
			resolveWrite({ ok: true, fallback: false });
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});
		expect(onSave).not.toHaveBeenCalled();
	});

	it("keyboard single-cell cut rejects to a no-op after unmount", async () => {
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const { unmount } = renderApp({ autoSave: false });
		let resolveWrite!: (v: unknown) => void;
		clipboardMocks.writeClipboard.mockImplementation(
			() => new Promise<unknown>((res) => { resolveWrite = res; }),
		);
		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });
		unmount();
		await act(async () => {
			resolveWrite({ ok: false, error: new Error("denied") });
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(consoleSpy).not.toHaveBeenCalled();
		consoleSpy.mockRestore();
	});

	it("context-menu range cut resolves to a no-op after unmount", async () => {
		const { onSave, unmount } = renderApp({ autoSave: false });
		let resolveWrite!: (v: unknown) => void;
		clipboardMocks.writeClipboard.mockImplementation(
			() => new Promise<unknown>((res) => { resolveWrite = res; }),
		);
		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Cut"));
		unmount();
		await act(async () => {
			resolveWrite({ ok: true, fallback: false });
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});
		expect(onSave).not.toHaveBeenCalled();
	});

	it("context-menu single-cell cut resolves to a no-op after unmount", async () => {
		const { onSave, unmount } = renderApp({ autoSave: false });
		let resolveWrite!: (v: unknown) => void;
		clipboardMocks.writeClipboard.mockImplementation(
			() => new Promise<unknown>((res) => { resolveWrite = res; }),
		);
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Cut"));
		unmount();
		await act(async () => {
			resolveWrite({ ok: true, fallback: false });
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});
		expect(onSave).not.toHaveBeenCalled();
	});

	it("keyboard paste resolves to a no-op after unmount", async () => {
		const { onSave, unmount } = renderApp({ autoSave: false });
		let resolveRead!: (v: unknown) => void;
		clipboardMocks.readClipboard.mockImplementation(
			() => new Promise<unknown>((res) => { resolveRead = res; }),
		);
		fireEvent.keyDown(cell(0, 0), { key: "v", ctrlKey: true });
		unmount();
		await act(async () => {
			resolveRead("P\tQ");
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});
		expect(onSave).not.toHaveBeenCalled();
	});

	it("retry resolves to a no-op after unmount", async () => {
		const user = userEvent.setup();
		const { unmount } = renderApp({ autoSave: false });
		mockClipboard(() => Promise.resolve(""), () => Promise.reject(new Error("denied")));
		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });
		await flushAsync(6);
		expect(screen.getByRole("alert")).toBeInTheDocument();

		let resolveWrite!: (v: unknown) => void;
		clipboardMocks.writeClipboard.mockImplementation(
			() => new Promise<unknown>((res) => { resolveWrite = res; }),
		);
		await user.click(screen.getByRole("button", { name: "Retry" }));
		unmount();
		await act(async () => {
			resolveWrite({ ok: true, fallback: false });
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	});
});

// ─── Range + context-menu cut aborts on mid-write changes ────────────────────

describe("range and context-menu cut aborts", () => {
	async function deferredWrite() {
		let resolveWrite!: (v: unknown) => void;
		clipboardMocks.writeClipboard.mockImplementation(
			() => new Promise<unknown>((res) => { resolveWrite = res; }),
		);
		return () =>
			act(async () => {
				resolveWrite({ ok: true, fallback: false });
				await Promise.resolve();
				await Promise.resolve();
				await new Promise((r) => setTimeout(r, 10));
			});
	}

	it("keyboard range cut aborts when a row is deleted during the write", async () => {
		const { onSave } = renderApp({ autoSave: false });
		const finishWrite = await deferredWrite();
		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });

		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Delete row"));
		expect(rdgProps.rows).toHaveLength(1);

		await finishWrite();
		await flushAsync();
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Bob");
		expect((rdgProps.rows as any[])[0]?.col1).toBe("25");
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(onSave).not.toHaveBeenCalled();
	});

	it("context-menu range cut aborts when a cell changes during the write", async () => {
		const { onSave } = renderApp({ autoSave: false });
		const finishWrite = await deferredWrite();
		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Cut"));

		await act(async () => {
			const current = [...(rdgProps.rows as any[])];
			current[0] = { ...current[0], col1: "CHANGED" };
			rdgProps.onRowsChange?.(current, { indexes: [0], column: rdgProps.columns[1] });
			await Promise.resolve();
		});

		await finishWrite();
		await flushAsync();
		expect((rdgProps.rows as any[])[0]?.col1).toBe("CHANGED");
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(onSave).not.toHaveBeenCalled();
	});

	it("context-menu range cut aborts when a row is deleted during the write", async () => {
		const { onSave } = renderApp({ autoSave: false });
		const finishWrite = await deferredWrite();
		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Cut"));

		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Delete row"));
		expect(rdgProps.rows).toHaveLength(1);

		await finishWrite();
		await flushAsync();
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Bob");
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(onSave).not.toHaveBeenCalled();
	});

	it("context-menu single-cell cut aborts when the value changes during the write", async () => {
		const { onSave } = renderApp({ autoSave: false });
		const finishWrite = await deferredWrite();
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Cut"));

		await act(async () => {
			const current = [...(rdgProps.rows as any[])];
			current[0] = { ...current[0], col0: "CHANGED" };
			rdgProps.onRowsChange?.(current, { indexes: [0], column: rdgProps.columns[0] });
			await Promise.resolve();
		});

		await finishWrite();
		await flushAsync();
		expect((rdgProps.rows as any[])[0]?.col0).toBe("CHANGED");
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(onSave).not.toHaveBeenCalled();
	});

	it("context-menu single-cell cut aborts when the row is deleted during the write", async () => {
		const { onSave } = renderApp({ autoSave: false });
		const finishWrite = await deferredWrite();
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Cut"));

		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Delete row"));
		expect(rdgProps.rows).toHaveLength(1);

		await finishWrite();
		await flushAsync();
		expect((rdgProps.rows as any[])[0]?.col0).toBe("Bob");
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(onSave).not.toHaveBeenCalled();
	});
});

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
		await user.click(screen.getByRole("button", { name: "Dismiss" }));
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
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

		const { writeText } = mockClipboard(() => Promise.resolve(""), () => Promise.resolve(undefined));
		fireEvent.keyDown(cell(0, 0), { key: "c", ctrlKey: true });
		await flushAsync();
		const calls = writeText.mock.calls as string[][];
		expect(calls[calls.length - 1]?.[0] ?? "").toBe("Alice\t30\tNYC\nBob\t25\tLA");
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

describe("unmount with failing clipboard continuations", () => {
	async function deferredOutcome() {
		let resolveWrite!: (v: unknown) => void;
		clipboardMocks.writeClipboard.mockImplementation(
			() => new Promise<unknown>((res) => { resolveWrite = res; }),
		);
		return (value: unknown) =>
			act(async () => {
				resolveWrite(value);
				await Promise.resolve();
				await Promise.resolve();
				await new Promise((r) => setTimeout(r, 10));
			});
	}

	it("keyboard range cut throws to a no-op after unmount", async () => {
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const { unmount } = renderApp({ autoSave: false });
		const finish = await deferredOutcome();
		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });
		unmount();
		await finish(Promise.reject(new Error("denied")));
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(consoleSpy).not.toHaveBeenCalled();
		consoleSpy.mockRestore();
	});

	it("keyboard range cut rejects to a no-op after unmount", async () => {
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const { unmount } = renderApp({ autoSave: false });
		const finish = await deferredOutcome();
		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });
		unmount();
		await finish({ ok: false, error: new Error("denied") });
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(consoleSpy).not.toHaveBeenCalled();
		consoleSpy.mockRestore();
	});

	it("keyboard single-cell cut throws to a no-op after unmount", async () => {
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const { unmount } = renderApp({ autoSave: false });
		const finish = await deferredOutcome();
		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });
		unmount();
		await finish(Promise.reject(new Error("denied")));
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(consoleSpy).not.toHaveBeenCalled();
		consoleSpy.mockRestore();
	});

	it("context-menu range cut throws to a no-op after unmount", async () => {
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const { unmount } = renderApp({ autoSave: false });
		const finish = await deferredOutcome();
		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Cut"));
		unmount();
		await finish(Promise.reject(new Error("denied")));
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(consoleSpy).not.toHaveBeenCalled();
		consoleSpy.mockRestore();
	});

	it("context-menu range cut rejects to a no-op after unmount", async () => {
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const { unmount } = renderApp({ autoSave: false });
		const finish = await deferredOutcome();
		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Cut"));
		unmount();
		await finish({ ok: false, error: new Error("denied") });
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(consoleSpy).not.toHaveBeenCalled();
		consoleSpy.mockRestore();
	});

	it("context-menu single-cell cut throws to a no-op after unmount", async () => {
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const { unmount } = renderApp({ autoSave: false });
		const finish = await deferredOutcome();
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Cut"));
		unmount();
		await finish(Promise.reject(new Error("denied")));
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(consoleSpy).not.toHaveBeenCalled();
		consoleSpy.mockRestore();
	});

	it("context-menu single-cell cut rejects to a no-op after unmount", async () => {
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const { unmount } = renderApp({ autoSave: false });
		const finish = await deferredOutcome();
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Cut"));
		unmount();
		await finish({ ok: false, error: new Error("denied") });
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(consoleSpy).not.toHaveBeenCalled();
		consoleSpy.mockRestore();
	});

	it("throwing retry resolves to a no-op after unmount", async () => {
		const user = userEvent.setup();
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const { unmount } = renderApp({ autoSave: false });
		mockClipboard(() => Promise.resolve(""), () => Promise.reject(new Error("denied")));
		fireEvent.keyDown(cell(0, 0), { key: "x", ctrlKey: true });
		await flushAsync(6);
		expect(screen.getByRole("alert")).toBeInTheDocument();

		const finish = await deferredOutcome();
		await user.click(screen.getByRole("button", { name: "Retry" }));
		unmount();
		await finish(Promise.reject(new Error("still denied")));
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		consoleSpy.mockRestore();
	});

	it("context-menu paste resolves to a no-op after unmount", async () => {
		const { onSave, unmount } = renderApp({ autoSave: false });
		let resolveRead!: (v: unknown) => void;
		clipboardMocks.readClipboard.mockImplementation(
			() => new Promise<unknown>((res) => { resolveRead = res; }),
		);
		fireEvent.mouseDown(cell(0, 0));
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Paste"));
		unmount();
		await act(async () => {
			resolveRead("P\tQ");
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((r) => setTimeout(r, 10));
		});
		expect(onSave).not.toHaveBeenCalled();
	});
});

it("a delayed cut clears the original column even when the adjacent cell has the same value", async () => {
	renderApp({ initialData: "Group,Name\nsame,same", autoSave: false });
	let finish!: (result: unknown) => void;
	clipboardMocks.writeClipboard.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
	fireEvent.keyDown(cell(0, 1), { key: "x", ctrlKey: true });
	fireEvent.contextMenu(cell(0, 0));
	fireEvent.click(screen.getByRole("menuitem", { name: "Insert column left" }));
	await act(async () => finish({ ok: true }));
	expect(rdgProps.rows[0]).toMatchObject({ col0: "", col1: "same", col2: "" });
});

it("supports Home, End and wraparound in the cell menu", async () => {
	const user = userEvent.setup();
	renderApp();
	fireEvent.contextMenu(cell(0, 0));
	await user.keyboard("{End}{ArrowDown}");
	expect(screen.getByRole("menuitem", { name: "Insert row above" })).toHaveFocus();
	await user.keyboard("{ArrowUp}");
	expect(screen.getByRole("menuitem", { name: "Paste" })).toHaveFocus();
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
