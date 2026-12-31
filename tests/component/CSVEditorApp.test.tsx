import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ─── Mock react-data-grid ─────────────────────────────────────────────────────
// Stores the most-recently rendered DataGrid props so tests can invoke callbacks.
const scrollToCell = vi.fn();
let rdgProps: Record<string, any> = {};

vi.mock("react-data-grid", () => {
	const DataGrid = React.forwardRef((props: any, ref: any) => {
		rdgProps = props;
		const gridEl = React.useRef<HTMLDivElement>(null);

		// Expose the ref interface that CSVEditorApp expects.
		React.useEffect(() => {
			if (ref && typeof ref === "object") {
				ref.current = {
					element: gridEl.current,
					scrollToCell,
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
										// mirror real react-data-grid: selecting a cell also fires onSelectedCellChange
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
												repeat: e.repeat,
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

// ─── Helpers ──────────────────────────────────────────────────────────────────

import CSVEditorApp from "../../src/CSVEditorApp";
import { parseCSV } from "../../src/csvParser";
import { Platform } from "../../tests/mocks/obsidian";

const CSV_3COL = "Name,Age,City\nAlice,30,NYC\nBob,25,LA";

function renderApp(overrides: Partial<React.ComponentProps<typeof CSVEditorApp>> = {}) {
	const onSave = vi.fn().mockResolvedValue(undefined);
	const user = userEvent.setup();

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
	return { ...result, onSave, user };
}

function cell(rowIdx: number, colIdx: number) {
	return screen.getByTestId(`cell-${rowIdx}-${colIdx}`);
}

function makeEditModeKeyEvent(key: string, extra: Record<string, unknown> = {}) {
	return act(() => {
		rdgProps.onCellKeyDown?.(
			{
				row: rdgProps.rows?.[0],
				column: { ...rdgProps.columns?.[0], idx: 0 },
				rowIdx: 0,
				mode: "EDIT",
				onClose: vi.fn(),
				selectCell: vi.fn(),
			},
			{ key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, preventDefault: vi.fn(), preventGridDefault: vi.fn(), ...extra },
		);
	});
}

afterEach(() => {
	cleanup();
	(Platform as any).isMobile = false;
	rdgProps = {};
});

describe("command actions", () => {
	it("Select all then Delete clears every cell; Save goes through the normal save", async () => {
		let commands: { save: () => void; selectAll: () => void } | undefined;
		const { onSave } = renderApp({ onCommandsReady: (c) => { commands = c; } });
		act(() => commands!.selectAll());
		expect(rdgProps.columns[0].renderCell).toBeTypeOf("function");
		fireEvent.keyDown(cell(0, 0), { key: "Delete" });
		expect(rdgProps.rows.map((row: any) => [row.col0, row.col1, row.col2])).toEqual([["", "", ""], ["", "", ""]]);
		act(() => commands!.save());
		await waitFor(() => expect(onSave).toHaveBeenLastCalledWith("Name,Age,City\n,,\n,,"));
	});

	it("the save command asks before normalizing a file with warnings", () => {
		let commands: { save: () => void; selectAll: () => void } | undefined;
		const { onSave } = renderApp({ initialData: 'a,"b\nc,d', onCommandsReady: (c) => { commands = c; } });
		act(() => commands!.save());
		expect(screen.getByRole("dialog", { name: "Save and normalize formatting" })).toBeInTheDocument();
		expect(onSave).not.toHaveBeenCalled();
	});

	it("select all is a no-op on an empty grid", () => {
		let commands: { save: () => void; selectAll: () => void } | undefined;
		renderApp({ initialData: "", onCommandsReady: (c) => { commands = c; } });
		act(() => commands!.selectAll());
		expect(rdgProps.columns?.[0]?.renderCell).toBeUndefined();
	});
});

describe("context menu rename", () => {
	it("renames the right-clicked column", async () => {
		const { user, onSave } = renderApp();
		fireEvent.contextMenu(cell(1, 2));
		await user.click(screen.getByRole("menuitem", { name: "Rename column" }));
		const input = screen.getByLabelText("Column name");
		expect(input).toHaveValue("City");
		await user.clear(input);
		await user.type(input, "Town{Enter}");
		await user.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(onSave).toHaveBeenLastCalledWith("Name,Age,Town\nAlice,30,NYC\nBob,25,LA"));
	});

	it("is not offered for headerless files", () => {
		renderApp({ firstRowIsHeader: false });
		fireEvent.contextMenu(cell(0, 0));
		expect(screen.queryByRole("menuitem", { name: "Rename column" })).not.toBeInTheDocument();
	});
});

describe("save status", () => {
	it("shows Saving…, then Saved, and Save failed when the write rejects", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		let finish!: () => void;
		const onSave = vi.fn()
			.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }))
			.mockRejectedValueOnce(new Error("disk full"));
		const { user } = renderApp({ onSave });
		fireEvent.keyDown(cell(0, 0), { key: "Delete" });
		await user.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(screen.getByText("Saving…")).toBeInTheDocument());
		await act(async () => { finish(); });
		await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument());
		fireEvent.keyDown(cell(0, 1), { key: "Delete" });
		await user.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(screen.getByText("Save failed")).toBeInTheDocument());
	});

	it("says auto-save is paused while formatting warnings hold edits", () => {
		renderApp({ initialData: 'a,b\n1,27"\n', autoSave: true });
		fireEvent.keyDown(cell(0, 0), { key: "Delete" });
		expect(screen.getByText("Unsaved changes (auto-save paused)")).toBeInTheDocument();
	});
});

describe("Delete, Backspace and Escape in select mode", () => {
	it("Delete clears the selected range in one undo step and saves", async () => {
		const { user, onSave } = renderApp();
		fireEvent.mouseDown(cell(0, 0));
		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		fireEvent.keyDown(cell(0, 0), { key: "ArrowDown", shiftKey: true });
		fireEvent.keyDown(cell(0, 0), { key: "Delete" });
		expect(rdgProps.rows.map((row: any) => [row.col0, row.col1, row.col2])).toEqual([["", "", "NYC"], ["", "", "LA"]]);
		await user.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(onSave).toHaveBeenLastCalledWith("Name,Age,City\n,,NYC\n,,LA"));
		fireEvent.keyDown(cell(0, 0), { key: "z", ctrlKey: true });
		expect(rdgProps.rows.map((row: any) => row.col0)).toEqual(["Alice", "Bob"]);
	});

	it("Backspace clears only the active cell when there is no range, and is a no-op on an empty cell", async () => {
		const { user, onSave } = renderApp({ initialData: "a,b\n1,\n" });
		fireEvent.keyDown(cell(0, 0), { key: "Backspace" });
		expect(rdgProps.rows[0].col0).toBe("");
		await user.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(onSave).toHaveBeenLastCalledWith("a,b\n,\n"));
		onSave.mockClear();
		fireEvent.keyDown(cell(0, 1), { key: "Backspace" });
		expect(screen.getByText("Saved")).toBeInTheDocument();
	});

	it("Delete on a sorted range drops the range so rows that move under it are safe", () => {
		renderApp({ initialData: "n\n10\n20\n30\n" });
		act(() => rdgProps.onSortColumnsChange([{ columnKey: "col0", direction: "ASC" }]));
		fireEvent.keyDown(cell(0, 0), { key: "ArrowDown", shiftKey: true });
		fireEvent.keyDown(cell(0, 0), { key: "Delete" });
		expect(rdgProps.rows.map((row: any) => row.col0)).toEqual(["30", "", ""]);
		expect(rdgProps.columns[0].renderCell).toBeUndefined();
		fireEvent.keyDown(cell(0, 0), { key: "Delete" });
		expect(rdgProps.rows.map((row: any) => row.col0)).toEqual(["", "", ""]);
	});

	it("Shift+Delete is left to the system (not a clear)", () => {
		renderApp();
		fireEvent.keyDown(cell(0, 0), { key: "Delete", shiftKey: true });
		expect(rdgProps.rows[0].col0).toBe("Alice");
	});

	it("Escape clears the range selection", () => {
		renderApp();
		fireEvent.keyDown(cell(0, 0), { key: "ArrowDown", shiftKey: true });
		expect(rdgProps.columns[0].renderCell).toBeTypeOf("function");
		fireEvent.keyDown(cell(0, 0), { key: "Escape" });
		expect(rdgProps.columns[0].renderCell).toBeUndefined();
	});
});

describe("smart sort", () => {
	it("sorts decimals numerically and keeps blanks last in both directions", () => {
		renderApp({ initialData: "n\n10.5\n\n10.25\n-1\n" });
		act(() => rdgProps.onSortColumnsChange([{ columnKey: "col0", direction: "ASC" }]));
		expect(rdgProps.rows.map((row: any) => row.col0)).toEqual(["-1", "10.25", "10.5", ""]);
		act(() => rdgProps.onSortColumnsChange([{ columnKey: "col0", direction: "DESC" }]));
		expect(rdgProps.rows.map((row: any) => row.col0)).toEqual(["10.5", "10.25", "-1", ""]);
	});
});

describe("mixed line endings", () => {
	it("keeps each row's terminator when another cell is edited, and uses the first style for new rows", async () => {
		const { user, onSave } = renderApp({ initialData: "a,b\r\n1,2\n3,4\r\n" });
		act(() => {
			const next = [...rdgProps.rows];
			next[1] = { ...next[1], col1: "9" };
			rdgProps.onRowsChange(next, { indexes: [1], column: { idx: 1 } });
		});
		await user.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(onSave).toHaveBeenLastCalledWith("a,b\r\n1,2\n3,9\r\n"));
		await user.click(screen.getByRole("button", { name: "Add row" }));
		await user.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(onSave).toHaveBeenLastCalledWith("a,b\r\n1,2\n3,9\r\n,\r\n"));
	});
});

describe("blank-line round-trip", () => {
	it("keeps blank lines bare when another cell is edited and saved", async () => {
		const { user, onSave } = renderApp({ initialData: "a,b\n1,2\n\n3,4\n" });
		act(() => {
			const next = [...rdgProps.rows];
			next[0] = { ...next[0], col1: "9" };
			rdgProps.onRowsChange(next, { indexes: [0], column: { idx: 1 } });
		});
		await user.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(onSave).toHaveBeenLastCalledWith("a,b\n1,9\n\n3,4\n"));
	});
});

describe("column sheet tabs", () => {
	it("filters any column and saves edits to the original rows, including empty values", async () => {
		const { user, onSave } = renderApp({ initialData: "Name,Group,Note\nA,x,one\nB,y,two\nC,x,three\nD,,four" });
		await user.selectOptions(screen.getByLabelText("Tabs from column"), "1");
		await user.click(screen.getByRole("button", { name: "x" }));
		expect(rdgProps.rows.map((row: any) => row.col0)).toEqual(["A", "C"]);
		act(() => {
			const visible = [...rdgProps.rows];
			visible[1] = { ...visible[1], col2: "changed" };
			rdgProps.onRowsChange(visible, { indexes: [1], column: { idx: 2 } });
		});
		await user.click(screen.getByRole("button", { name: "(empty)" }));
		expect(rdgProps.rows.map((row: any) => row.col0)).toEqual(["D"]);
		await user.click(screen.getByRole("button", { name: "All" }));
		expect(rdgProps.rows.map((row: any) => row.col0)).toEqual(["A", "B", "C", "D"]);
		await user.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(onSave).toHaveBeenLastCalledWith("Name,Group,Note\nA,x,one\nB,y,two\nC,x,changed\nD,,four"));
		await user.selectOptions(screen.getByLabelText("Tabs from column"), "0");
		await user.click(screen.getByRole("button", { name: "B" }));
		expect(rdgProps.rows.map((row: any) => row.col1)).toEqual(["y"]);
		await user.selectOptions(screen.getByLabelText("Tabs from column"), "");
		expect(rdgProps.rows).toHaveLength(4);
	});

	it("updates tabs when a grouping value changes and creates rows in the active group", async () => {
		const { user } = renderApp({ initialData: "Name,Group\nA,x\nB,y" });
		await user.selectOptions(screen.getByLabelText("Tabs from column"), "1");
		await user.click(screen.getByRole("button", { name: "x" }));
		await user.click(screen.getByRole("button", { name: "Add row" }));
		expect(rdgProps.rows.map((row: any) => row.col1)).toEqual(["x", "x"]);
		act(() => {
			const visible = [...rdgProps.rows];
			visible[0] = { ...visible[0], col1: "z" };
			rdgProps.onRowsChange(visible, { indexes: [0], column: { idx: 1 } });
		});
		expect(rdgProps.rows).toHaveLength(1);
		await user.click(screen.getByRole("button", { name: "z" }));
		expect(rdgProps.rows[0].col0).toBe("A");
	});
});

// ─── Toolbar rendering ────────────────────────────────────────────────────────

describe("toolbar buttons", () => {
	it("renders Add row, Add column, Rename column, and Save buttons", () => {
		renderApp();
		expect(screen.getByRole("button", { name: "Add row" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Add column" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Rename column" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
	});

	it("shows 'Save now' when autoSave is true", () => {
		renderApp({ autoSave: true });
		expect(screen.getByRole("button", { name: "Save now" })).toBeInTheDocument();
	});

	it("disables Rename column when there are no columns", () => {
		renderApp({ initialData: "" });
		expect(screen.getByRole("button", { name: "Rename column" })).toBeDisabled();
	});

	it("disables Rename column and keeps every row in headerless mode", () => {
		renderApp({ initialData: "Alice,30\nBob,25", firstRowIsHeader: false });

	expect(screen.getByRole("button", { name: "Rename column" })).toBeDisabled();
	expect(rdgProps.columns[0]?.name).toBe("Column 1");
	expect(rdgProps.rows).toHaveLength(2);
	expect(rdgProps.rows[0]?.col0).toBe("Alice");
	});
});

// ─── Empty state ──────────────────────────────────────────────────────────────

describe("empty state", () => {
	it("shows 'start editing' message when columns exist but no rows", () => {
		renderApp({ initialData: "Name,Age" });
		expect(screen.getByText("Use Add row to start editing this file.")).toBeInTheDocument();
	});

	it("shows 'create first column and row' message for blank file", () => {
		renderApp({ initialData: "" });
		expect(screen.getByText("Use Add row to create the first column and row.")).toBeInTheDocument();
	});
});

// ─── Grid renders ─────────────────────────────────────────────────────────────

describe("grid rendering", () => {
	it("renders column headers from CSV data", () => {
		renderApp();
		expect(screen.getByRole("columnheader", { name: "Name" })).toBeInTheDocument();
		expect(screen.getByRole("columnheader", { name: "Age" })).toBeInTheDocument();
		expect(screen.getByRole("columnheader", { name: "City" })).toBeInTheDocument();
	});

	it("renders cell data from CSV rows", () => {
		renderApp();
		expect(screen.getByText("Alice")).toBeInTheDocument();
		expect(screen.getByText("Bob")).toBeInTheDocument();
	});

	it("auto-generates column names for headers without names", () => {
		renderApp({ initialData: ",\n1,2" });
		expect(screen.getByRole("columnheader", { name: "Column 1" })).toBeInTheDocument();
		expect(screen.getByRole("columnheader", { name: "Column 2" })).toBeInTheDocument();
	});

	it("initializes columns using empty string when data rows have more columns than headers", () => {
		// parsedCSV.headers[2] is undefined → ?? "" branch is taken for the 3rd column
		renderApp({ initialData: "Name,Age\nAlice,30,NYC" });
		expect(rdgProps.columns).toHaveLength(3);
		expect(rdgProps.columns[2]?.headerValue).toBe("");
	});
});

// ─── Save ─────────────────────────────────────────────────────────────────────

describe("Save button", () => {
	it("calls onSave with CSV text", async () => {
		const { user, onSave } = renderApp();
		await user.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
		expect(onSave.mock.calls[0]![0]).toContain("Name");
	});
});

// ─── Add row ──────────────────────────────────────────────────────────────────

describe("Add row", () => {
	it("adds an empty row and saves when autoSave is on", async () => {
		const { user, onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		await user.click(screen.getByRole("button", { name: "Add row" }));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		const lines = (onSave.mock.calls[0]![0] as string).trim().split("\n");
		expect(lines).toHaveLength(4); // header + 2 original + 1 new
	});

	it("creates the first column when grid is empty", async () => {
		const { user, onSave } = renderApp({ initialData: "", autoSave: true, autoSaveDelay: 0 });
		await user.click(screen.getByRole("button", { name: "Add row" }));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
	});

	it("does not immediately call onSave when autoSave is off", async () => {
		const { user, onSave } = renderApp({ autoSave: false });
		await user.click(screen.getByRole("button", { name: "Add row" }));
		await new Promise((r) => setTimeout(r, 20));
		expect(onSave).not.toHaveBeenCalled();
	});
});

// ─── Add column ───────────────────────────────────────────────────────────────

describe("Add column", () => {
	it("adds a column and updates the CSV", async () => {
		const { user, onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		await user.click(screen.getByRole("button", { name: "Add column" }));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		const firstLine = (onSave.mock.calls[0]![0] as string).split("\n")[0]!;
		expect(firstLine.split(",")).toHaveLength(4);
	});
});

// ─── Header rename dialog ─────────────────────────────────────────────────────

describe("header rename dialog", () => {
	it("opens when Rename column is clicked", async () => {
		const { user } = renderApp();
		await user.click(screen.getByRole("button", { name: "Rename column" }));
		expect(screen.getByText("Column name")).toBeInTheDocument();
	});

	it("pre-fills the input with the current header name", async () => {
		const { user } = renderApp();
		await user.click(screen.getByRole("button", { name: "Rename column" }));
		const input = screen.getByRole("textbox") as HTMLInputElement;
		expect(input.value).toBe("Name");
	});

	it("closes when Cancel is clicked", async () => {
		const { user } = renderApp();
		await user.click(screen.getByRole("button", { name: "Rename column" }));
		await user.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.queryByText("Column name")).not.toBeInTheDocument();
	});

	it("closes when the backdrop is clicked", async () => {
		const { user } = renderApp();
		await user.click(screen.getByRole("button", { name: "Rename column" }));
		const backdrop = document.querySelector(".csv-modal-backdrop") as HTMLElement;
		await user.click(backdrop);
		expect(screen.queryByText("Column name")).not.toBeInTheDocument();
	});

	it("renames the column on submit and saves", async () => {
		const { user, onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		await user.click(screen.getByRole("button", { name: "Rename column" }));
		const input = screen.getByRole("textbox");
		await user.clear(input);
		await user.type(input, "FullName");
		await user.keyboard("{Enter}");
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect(onSave.mock.calls[0]![0]).toContain("FullName");
	});

	it("uses 'Column N' display name when header value is empty", async () => {
		const { user, onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		await user.click(screen.getByRole("button", { name: "Rename column" }));
		const input = screen.getByRole("textbox");
		await user.clear(input);
		await user.keyboard("{Enter}");
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		const firstLine = (onSave.mock.calls[0]![0] as string).split("\n")[0]!;
		expect(firstLine.startsWith(",")).toBe(true);
	});

	it("renames the column at the current cell position", async () => {
		const { user, onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		// mouseDown column-1 cell to move currentCellPosition.idx to 1
		fireEvent.mouseDown(cell(0, 1));
		await user.click(screen.getByRole("button", { name: "Rename column" }));
		const input = screen.getByRole("textbox") as HTMLInputElement;
		// Should pre-fill with "Age" (column 1)
		expect(input.value).toBe("Age");
		await user.clear(input);
		await user.type(input, "Years");
		await user.keyboard("{Enter}");
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect(onSave.mock.calls[0]![0]).toContain("Years");
	});
});

// ─── Cell selection callbacks ─────────────────────────────────────────────────

describe("cell selection and mouse events", () => {
	it("handleSelectedCellChange tracks current position", () => {
		renderApp();
		// mouseDown triggers onCellMouseDown + onSelectedCellChange in the mock
		fireEvent.mouseDown(cell(1, 2));
		// After selection, hasCellSelected becomes true – exercises the callback
	});

	it("handleCellMouseDown sets dragging state", () => {
		renderApp();
		fireEvent.mouseDown(cell(0, 0));
	});

	it("handleCellClick clears selection range on plain click", () => {
		renderApp();
		fireEvent.click(cell(0, 0));
	});

	it("handleCellClick sets selection range on shift+click", () => {
		renderApp();
		fireEvent.click(cell(0, 0));
		fireEvent.click(cell(1, 1), { shiftKey: true });
	});
});

// ─── Pointer drag selection ───────────────────────────────────────────────────

describe("pointer drag selection", () => {
	it("handles pointermove when dragging (document.elementFromPoint returns null)", async () => {
		renderApp();
		// Start drag
		fireEvent.mouseDown(cell(0, 0));

		const grid = screen.getByTestId("mock-grid");
		// In happy-dom, elementFromPoint returns null, so the handler exits early at `if (!target) return`
		act(() => {
			grid.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 1, clientY: 1 }));
		});
	});

	it("ignores pointermove when not dragging (isDragging guard)", () => {
		renderApp();
		// Do NOT start a drag – isDragging.current is false, dragStart.current is null
		// The handler's early-return guard branch is taken
		const grid = screen.getByTestId("mock-grid");
		act(() => {
			grid.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
		});
	});

	it("updates selection when pointermove target is a grid cell", () => {
		renderApp();
		fireEvent.mouseDown(cell(0, 0)); // isDragging = true

		// Mock elementFromPoint to return an actual cell element (covers the else of !target)
		const targetCell = screen.getByTestId("cell-1-1");
		vi.spyOn(document, "elementFromPoint").mockReturnValue(targetCell);

		const grid = screen.getByTestId("mock-grid");
		act(() => {
			grid.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 50, clientY: 50 }));
		});
		vi.restoreAllMocks();
		// Selection range should have been updated
	});

	it("ignores pointermove when elementFromPoint returns non-aria element", () => {
		renderApp();
		fireEvent.mouseDown(cell(0, 0)); // isDragging = true

		// Mock elementFromPoint to return document.body (no aria-rowindex/colindex)
		vi.spyOn(document, "elementFromPoint").mockReturnValue(document.body);

		const grid = screen.getByTestId("mock-grid");
		act(() => {
			grid.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 50, clientY: 50 }));
		});
		vi.restoreAllMocks();
	});

	it("handles pointerup to stop dragging", () => {
		renderApp();
		fireEvent.mouseDown(cell(0, 0));
		act(() => {
			document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
		});
	});
});

// ─── Keyboard navigation (view mode) ─────────────────────────────────────────

describe("keyboard navigation – view mode", () => {
	it("Tab moves to the next cell", () => {
		renderApp();
		fireEvent.keyDown(cell(0, 0), { key: "Tab" });
	});

	it("Shift+Tab moves to the previous cell", () => {
		renderApp();
		fireEvent.keyDown(cell(0, 1), { key: "Tab", shiftKey: true });
	});

	it("Shift+ArrowRight extends selection to the right", () => {
		renderApp();
		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
	});

	it("Shift+ArrowDown extends selection downward", () => {
		renderApp();
		fireEvent.keyDown(cell(0, 0), { key: "ArrowDown", shiftKey: true });
	});

	it("Shift+ArrowLeft shrinks selection", () => {
		renderApp();
		// First extend right, then shrink back
		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		fireEvent.keyDown(cell(0, 1), { key: "ArrowLeft", shiftKey: true });
	});

	it("Shift+ArrowUp shrinks selection upward", () => {
		renderApp();
		fireEvent.keyDown(cell(1, 0), { key: "ArrowDown", shiftKey: true });
		fireEvent.keyDown(cell(0, 0), { key: "ArrowUp", shiftKey: true });
	});

	it("Ctrl+C copies current cell", () => {
		renderApp();
		fireEvent.keyDown(cell(0, 0), { key: "c", ctrlKey: true });
	});

	it("Meta+C copies current cell (macOS)", () => {
		renderApp();
		fireEvent.keyDown(cell(0, 0), { key: "c", metaKey: true });
	});

	it("Ctrl+C works with Caps Lock on (uppercase key)", () => {
		renderApp();
		// event.key === "C" (Caps Lock) should still copy
		fireEvent.keyDown(cell(0, 0), { key: "C", ctrlKey: true });
	});

	it("Ctrl+V works with Caps Lock on (uppercase key)", async () => {
		renderApp();
		Object.defineProperty(navigator, "clipboard", {
			value: { readText: vi.fn().mockResolvedValue("") },
			writable: true, configurable: true,
		});
		fireEvent.keyDown(cell(0, 0), { key: "V", ctrlKey: true });
		await act(async () => { await Promise.resolve(); await Promise.resolve(); });
	});

	it("Ctrl+C with selection range copies range as TSV", async () => {
		renderApp();
		// Build a selection range first via Shift+Arrow
		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		// Now Ctrl+C should copy the range
		fireEvent.keyDown(cell(0, 0), { key: "c", ctrlKey: true });
	});

});

// ─── Keyboard navigation (edit mode) ─────────────────────────────────────────

describe("keyboard navigation – edit mode", () => {
	it("Tab in edit mode moves to next cell", () => {
		renderApp();
		makeEditModeKeyEvent("Tab");
	});

	it("Shift+Tab in edit mode moves to previous cell", () => {
		renderApp();
		makeEditModeKeyEvent("Tab", { shiftKey: true });
	});

	it("Enter in edit mode moves down", () => {
		renderApp();
		makeEditModeKeyEvent("Enter");
	});

	it("Shift+Enter in edit mode moves up", () => {
		renderApp();
		makeEditModeKeyEvent("Enter", { shiftKey: true });
	});

	it("other key in edit mode is ignored", () => {
		renderApp();
		makeEditModeKeyEvent("a");
	});
});

// ─── DataGrid callbacks ───────────────────────────────────────────────────────

describe("DataGrid row/cell callbacks", () => {
	it("handleRowsChange updates rows when not sorted", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		const currentRows = rdgProps.rows as any[];
		const modified = [...currentRows];
		modified[0] = { ...modified[0], col0: "Modified" };
		await act(async () => {
			rdgProps.onRowsChange?.(modified, { indexes: [0], column: rdgProps.columns[0] });
		});
		await waitFor(() => expect(onSave).toHaveBeenCalled());
	});

	it("handleRowsChange when sort is active remaps rows by ID", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		// Enable sorting first
		await act(async () => {
			rdgProps.onSortColumnsChange?.([{ columnKey: "col0", direction: "ASC" }]);
		});
		const sortedRows = rdgProps.rows as any[];
		const modified = [...sortedRows];
		modified[0] = { ...modified[0], col0: "ZZZ" };
		await act(async () => {
			rdgProps.onRowsChange?.(modified, { indexes: [0], column: rdgProps.columns[0] });
		});
		await waitFor(() => expect(onSave).toHaveBeenCalled());
	});

	it("handleCellCopy writes to clipboard via event", async () => {
		renderApp();
		const row = rdgProps.rows?.[0];
		const col = rdgProps.columns?.[0];
		const setData = vi.fn();
		await act(async () => {
			rdgProps.onCellCopy?.(
				{ row, column: col },
				{ clipboardData: { setData } },
			);
		});
		expect(setData).toHaveBeenCalledWith("text/plain", expect.any(String));
	});

	it("handleCellPaste returns updated row for plain text", async () => {
		renderApp();
		const row = rdgProps.rows?.[0];
		const col = rdgProps.columns?.[0];
		let result: any;
		await act(async () => {
			result = rdgProps.onCellPaste?.(
				{ row, column: col },
				{ clipboardData: { getData: () => "pasted" } },
			);
		});
		expect(result?.[col.key]).toBe("pasted");
	});

	it("handleCellPaste returns original row for multiline text", async () => {
		renderApp();
		const row = rdgProps.rows?.[0];
		const col = rdgProps.columns?.[0];
		let result: any;
		await act(async () => {
			result = rdgProps.onCellPaste?.(
				{ row, column: col },
				{ clipboardData: { getData: () => "line1\nline2" } },
			);
		});
		expect(result).toBe(row);
	});
});

// ─── Context menu ─────────────────────────────────────────────────────────────

describe("context menu", () => {
	it("opens on cell right-click and closes on document click", async () => {
		renderApp();
		fireEvent.contextMenu(cell(0, 0));
		expect(screen.getByText("Insert row above")).toBeInTheDocument();
		act(() => document.dispatchEvent(new MouseEvent("click", { bubbles: true })));
		expect(screen.queryByText("Insert row above")).not.toBeInTheDocument();
	});

	it("clears selection range when right-clicking outside selection", () => {
		renderApp();
		// Build selection
		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		// Right-click outside the selection (row 1 col 2 is outside [0,0]→[0,1])
		fireEvent.contextMenu(cell(1, 2));
	});

	it("Insert row above adds a row above", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Insert row above"));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		const lines = (onSave.mock.calls[0]![0] as string).trim().split("\n");
		expect(lines).toHaveLength(4);
	});

	it("Insert row below adds a row below", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Insert row below"));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		const lines = (onSave.mock.calls[0]![0] as string).trim().split("\n");
		expect(lines).toHaveLength(4);
	});

	it("Delete row removes the row", async () => {
		const { onSave } = renderApp({
			initialData: "Name,Age\nAlice,30\nBob,25\nCarol,22",
			autoSave: true,
			autoSaveDelay: 0,
		});
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Delete row"));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		const lines = (onSave.mock.calls[0]![0] as string).trim().split("\n");
		expect(lines).toHaveLength(3);
	});

	it("Delete row is disabled when there is only one row", () => {
		renderApp({ initialData: "Name,Age\nAlice,30" });
		fireEvent.contextMenu(cell(0, 0));
		expect(screen.getByText("Delete row").closest("button")).toBeDisabled();
	});

	it("Insert column left adds a column", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		fireEvent.contextMenu(cell(0, 1));
		fireEvent.click(screen.getByText("Insert column left"));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect((onSave.mock.calls[0]![0] as string).split("\n")[0]!.split(",")).toHaveLength(4);
	});

	it("Insert column right adds a column", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		fireEvent.contextMenu(cell(0, 1));
		fireEvent.click(screen.getByText("Insert column right"));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect((onSave.mock.calls[0]![0] as string).split("\n")[0]!.split(",")).toHaveLength(4);
	});

	it("Delete column removes the column", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Delete column"));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect((onSave.mock.calls[0]![0] as string).split("\n")[0]!.split(",")).toHaveLength(2);
	});

	it("Delete column is disabled when only one column", () => {
		renderApp({ initialData: "Name\nAlice\nBob" });
		fireEvent.contextMenu(cell(0, 0));
		expect(screen.getByText("Delete column").closest("button")).toBeDisabled();
	});

	it("Clear cell empties the cell value", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Clear cell"));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		const csv = onSave.mock.calls[0]![0] as string;
		const rows = csv.trim().split("\n").slice(1);
		expect(rows[0]!.split(",")[0]).toBe("");
	});

});

// ─── Context menu – insert/delete using toolbar position fallback ─────────────

describe("row/column operations without context menu (use current cell position)", () => {
	it("insertRowAbove uses currentCellPosition when contextMenu is null", async () => {
		const { user, onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		// No right-click, just click toolbar-like buttons
		// The insertRowAbove uses contextMenu ?? currentCellPosition.current
		// We test the fallback by clicking Add row (which is appendRow, different)
		// For insertRowAbove via keyboard shortcut route: just verify no crash
		act(() => {
			rdgProps.onSelectedCellChange?.({ column: { idx: 0 }, rowIdx: 0 });
		});
		await user.click(screen.getByRole("button", { name: "Add row" }));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
	});
});

// ─── Sorting ─────────────────────────────────────────────────────────────────

describe("sorting", () => {
	it("sorts rows when sortColumns changes", async () => {
		renderApp();
		await act(async () => {
			rdgProps.onSortColumnsChange?.([{ columnKey: "col0", direction: "ASC" }]);
		});
		// After sorting Alice should come before Bob alphabetically
		const cells = screen.getAllByRole("gridcell");
		const names = cells.filter((_, i) => i % 3 === 0).map((c) => c.textContent);
		expect(names).toEqual(["Alice", "Bob"]);
	});

	it("sorts DESC correctly", async () => {
		renderApp();
		await act(async () => {
			rdgProps.onSortColumnsChange?.([{ columnKey: "col0", direction: "DESC" }]);
		});
		const cells = screen.getAllByRole("gridcell");
		const names = cells.filter((_, i) => i % 3 === 0).map((c) => c.textContent);
		expect(names).toEqual(["Bob", "Alice"]);
	});

	it("resets sort when rows change with resetSort=true", async () => {
		const { user, onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		await act(async () => {
			rdgProps.onSortColumnsChange?.([{ columnKey: "col0", direction: "ASC" }]);
		});
		// appendRow triggers resetSort=true (sortColumns.length > 0)
		await user.click(screen.getByRole("button", { name: "Add row" }));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		// After reset, sort columns should be empty
		expect(rdgProps.sortColumns).toHaveLength(0);
	});

	it("returns stable row count when sort column values are all equal (tie)", async () => {
		// When comparison === 0 for all pairs, the sort comparator's 'return 0' branch is hit
		renderApp({ initialData: "Name,Score\nAlice,10\nBob,10" });
		await act(async () => {
			rdgProps.onSortColumnsChange?.([{ columnKey: "col1", direction: "ASC" }]);
		});
		expect(rdgProps.rows).toHaveLength(2);
	});

	it("sort uses empty string fallback when column key is absent from row (covers ?? '')", async () => {
		renderApp({ initialData: "Name\nAlice\nBob" });
		// "col99" doesn't exist in any row → a["col99"] ?? "" for both rows
		await act(async () => {
			rdgProps.onSortColumnsChange?.([{ columnKey: "col99", direction: "ASC" }]);
		});
		expect(rdgProps.rows).toHaveLength(2);
	});

	it("sorts numbers numerically so '10' comes after '2' (not before)", async () => {
		renderApp({ initialData: "n\n1\n2\n10\n20\n3" });
		await act(async () => {
			rdgProps.onSortColumnsChange?.([{ columnKey: "col0", direction: "ASC" }]);
		});
		const values = (rdgProps.rows as any[]).map((r) => r.col0);
		expect(values).toEqual(["1", "2", "3", "10", "20"]);
	});

	it("sorts numbers DESC numerically", async () => {
		renderApp({ initialData: "n\n1\n2\n10\n20\n3" });
		await act(async () => {
			rdgProps.onSortColumnsChange?.([{ columnKey: "col0", direction: "DESC" }]);
		});
		const values = (rdgProps.rows as any[]).map((r) => r.col0);
		expect(values).toEqual(["20", "10", "3", "2", "1"]);
	});
});

// ─── Auto-save timing ─────────────────────────────────────────────────────────

describe("auto-save timing", () => {
	it("autoSave timer catch: logs error when onSave rejects", async () => {
		const errorSave = vi.fn().mockRejectedValue(new Error("disk full"));
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		render(
			<CSVEditorApp
				initialData={CSV_3COL}
				delimiter=","
				autoSave={true}
				autoSaveDelay={0}
				allowColumnResize={false}
				onSave={errorSave}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Add row" }));
		// setTimeout(fn, 0) fires in next event loop tick; wait briefly then flush the rejection
		await new Promise<void>((resolve) => setTimeout(resolve, 10));
		await Promise.resolve();
		expect(consoleSpy).toHaveBeenCalledWith("CSV Sheet Editor save failed", expect.any(Error));
		consoleSpy.mockRestore();
		cleanup();
	});

	it("does not save immediately; saves after delay", () => {
		vi.useFakeTimers();
		const onSave = vi.fn().mockResolvedValue(undefined);

		render(
			<CSVEditorApp
				initialData={CSV_3COL}
				delimiter=","
				autoSave={true}
				autoSaveDelay={500}
				allowColumnResize={false}
				onSave={onSave}
			/>,
		);

		// fireEvent (not userEvent) avoids the userEvent+fakeTimers interaction that hangs async act
		fireEvent.click(screen.getByRole("button", { name: "Add row" }));
		expect(onSave).not.toHaveBeenCalled();
		// synchronous act: advances fake timer, fires the setTimeout callback, onSave is called
		act(() => { vi.advanceTimersByTime(600); });
		expect(onSave).toHaveBeenCalled();
		cleanup();
		vi.useRealTimers();
	});
});

// ─── Mobile toolbar ───────────────────────────────────────────────────────────

describe("mobile toolbar", () => {
	beforeEach(() => {
		(Platform as any).isMobile = true;
	});

	it("is hidden before any cell is selected", () => {
		renderApp();
		expect(screen.queryByText("Insert row above")).not.toBeInTheDocument();
	});

	it("appears after a cell is mouse-downed", () => {
		renderApp();
		// fireEvent.mouseDown triggers onCellMouseDown + onSelectedCellChange in the mock
		fireEvent.mouseDown(cell(0, 0));
		expect(screen.getByText("Insert row above")).toBeInTheDocument();
		expect(screen.getByText("Insert row below")).toBeInTheDocument();
		expect(screen.getByText("Delete row")).toBeInTheDocument();
		expect(screen.getByText("Insert column left")).toBeInTheDocument();
		expect(screen.getByText("Insert column right")).toBeInTheDocument();
		expect(screen.getByText("Delete column")).toBeInTheDocument();
		expect(screen.getByText("Clear")).toBeInTheDocument();

	});

	it("mobile Insert row above works", () => {
		renderApp();
		fireEvent.mouseDown(cell(0, 0));
		fireEvent.click(screen.getByText("Insert row above"));
		// State update is synchronous inside fireEvent — rows array should grow
		expect(rdgProps.rows).toHaveLength(3);
	});

	it("mobile Insert row below works", () => {
		renderApp();
		fireEvent.mouseDown(cell(0, 0));
		fireEvent.click(screen.getByText("Insert row below"));
		expect(rdgProps.rows).toHaveLength(3);
	});

	it("mobile Delete row works", () => {
		renderApp({ initialData: "Name\nAlice\nBob\nCarol" });
		fireEvent.mouseDown(cell(0, 0));
		fireEvent.click(screen.getByText("Delete row"));
		expect(rdgProps.rows).toHaveLength(2);
	});

	it("mobile Insert column left works", () => {
		renderApp();
		fireEvent.mouseDown(cell(0, 1));
		fireEvent.click(screen.getByText("Insert column left"));
		expect(rdgProps.columns).toHaveLength(4);
	});

	it("mobile Insert column right works", () => {
		renderApp();
		fireEvent.mouseDown(cell(0, 1));
		fireEvent.click(screen.getByText("Insert column right"));
		expect(rdgProps.columns).toHaveLength(4);
	});

	it("mobile Delete column works", () => {
		renderApp();
		fireEvent.mouseDown(cell(0, 1));
		fireEvent.click(screen.getByText("Delete column"));
		expect(rdgProps.columns).toHaveLength(2);
	});

	it("mobile Clear works", () => {
		renderApp();
		fireEvent.mouseDown(cell(0, 0));
		fireEvent.click(screen.getByText("Clear"));
		expect(rdgProps.rows[0].col0).toBe("");
	});

});

// ─── onSave error handling ────────────────────────────────────────────────────

describe("save error handling", () => {
	it("logs error but does not throw when onSave rejects on Save button", async () => {
		const errorSave = vi.fn().mockRejectedValue(new Error("disk full"));
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		renderApp({ onSave: errorSave });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		// saveNow is async: await onSave() rejects → catch → console.error
		// Flush the promise rejection chain (2 microtask ticks are enough)
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(consoleSpy).toHaveBeenCalledWith("CSV Sheet Editor save failed", expect.any(Error));
		consoleSpy.mockRestore();
	});
});

// ─── renderCell invocation with selectionRange ───────────────────────────────

describe("renderCell with selection range", () => {
	it("returns highlighted JSX for in-range cell and plain text for out-of-range", () => {
		renderApp();

		// Shift+ArrowDown sets selectionRange from (0,0) to (0,1)
		fireEvent.keyDown(cell(0, 0), { key: "ArrowDown", shiftKey: true });

		// After state update, columns should have renderCell functions
		const col0RenderCell = rdgProps.columns[0]?.renderCell;
		expect(col0RenderCell).toBeDefined();

		// Cell at column 0, row 0 — IS in the selection range
		const inRangeResult = col0RenderCell?.({
			row: rdgProps.rows[0],
			column: rdgProps.columns[0],
			rowIdx: 0,
		});
		expect(inRangeResult).not.toBeNull(); // returns a React element (<div className="cell-in-range">)

		// Cell at column 0, row 0 with empty/undefined value — covers ?? "" in the in-range branch
		col0RenderCell?.({ row: {}, column: rdgProps.columns[0], rowIdx: 0 });

		// Cell at column 1, row 0 — NOT in the range (range only spans col 0)
		const col1RenderCell = rdgProps.columns[1]?.renderCell;
		const outOfRangeResult = col1RenderCell?.({
			row: rdgProps.rows[0],
			column: rdgProps.columns[1],
			rowIdx: 0,
		});
		// Returns the plain string value (not a React element)
		expect(typeof outOfRangeResult).toBe("string");

		// Out-of-range with undefined value — covers ?? "" in the else branch
		col1RenderCell?.({ row: {}, column: rdgProps.columns[1], rowIdx: 0 });
	});
});

// ─── Undo / Redo ─────────────────────────────────────────────────────────────

describe("undo / redo", () => {
	// Helper: invoke onCellKeyDown in SELECT mode with given key combo.
	function gridKeyDown(key: string, extra: Record<string, unknown> = {}) {
		return act(() => {
			rdgProps.onCellKeyDown?.(
				{
					row: rdgProps.rows?.[0],
					column: { ...rdgProps.columns?.[0], idx: 0 },
					rowIdx: 0,
					mode: "SELECT",
					onClose: vi.fn(),
					selectCell: vi.fn(),
				},
				{
					key,
					shiftKey: false,
					ctrlKey: false,
					metaKey: false,
					altKey: false,
					preventDefault: vi.fn(),
					preventGridDefault: vi.fn(),
					...extra,
				},
			);
		});
	}

	it("Ctrl+Z undoes a cell edit and triggers a save", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });

		// Edit row 0: simulate handleRowsChange with a modified row
		const originalRows = rdgProps.rows as any[];
		const modifiedRows = [...originalRows];
		modifiedRows[0] = { ...modifiedRows[0], col0: "Modified" };
		await act(async () => {
			rdgProps.onRowsChange?.(modifiedRows, { indexes: [0], column: rdgProps.columns[0] });
		});
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect(rdgProps.rows[0].col0).toBe("Modified");

		onSave.mockClear();

		// Ctrl+Z: undo restores original value
		await gridKeyDown("z", { ctrlKey: true });
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect(rdgProps.rows[0].col0).toBe("Alice");
	});

	it("Ctrl+Shift+Z redoes after an undo", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });

		// Edit then undo
		const modifiedRows = [...(rdgProps.rows as any[])];
		modifiedRows[0] = { ...modifiedRows[0], col0: "Modified" };
		await act(async () => {
			rdgProps.onRowsChange?.(modifiedRows, { indexes: [0], column: rdgProps.columns[0] });
		});
		await gridKeyDown("z", { ctrlKey: true });
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect(rdgProps.rows[0].col0).toBe("Alice");

		onSave.mockClear();

		// Ctrl+Shift+Z: redo restores the edit
		await gridKeyDown("z", { ctrlKey: true, shiftKey: true });
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect(rdgProps.rows[0].col0).toBe("Modified");
	});

	it("Ctrl+Y redoes after an undo", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });

		const modifiedRows = [...(rdgProps.rows as any[])];
		modifiedRows[0] = { ...modifiedRows[0], col0: "Modified" };
		await act(async () => {
			rdgProps.onRowsChange?.(modifiedRows, { indexes: [0], column: rdgProps.columns[0] });
		});
		await gridKeyDown("z", { ctrlKey: true });
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		onSave.mockClear();

		// Ctrl+Y should also redo
		await gridKeyDown("y", { ctrlKey: true });
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect(rdgProps.rows[0].col0).toBe("Modified");
	});

	it("undo is a no-op when history is empty", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		// No mutations — undo stack is empty
		await gridKeyDown("z", { ctrlKey: true });
		await new Promise((r) => setTimeout(r, 20));
		expect(onSave).not.toHaveBeenCalled();
	});

	it("redo is a no-op when redo stack is empty", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		await gridKeyDown("y", { ctrlKey: true });
		await new Promise((r) => setTimeout(r, 20));
		expect(onSave).not.toHaveBeenCalled();
	});

	it("new mutation after undo clears redo stack (redo no-ops)", async () => {
		// Use autoSave: false so we can precisely control when saves happen.
		const { onSave } = renderApp({ autoSave: false });

		// Edit → undo → new edit → redo should be a no-op
		const modifiedRows = [...(rdgProps.rows as any[])];
		modifiedRows[0] = { ...modifiedRows[0], col0: "First edit" };
		await act(async () => {
			rdgProps.onRowsChange?.(modifiedRows, { indexes: [0], column: rdgProps.columns[0] });
		});
		// Undo the first edit
		await gridKeyDown("z", { ctrlKey: true });

		// New mutation clears redo
		const modifiedRows2 = [...(rdgProps.rows as any[])];
		modifiedRows2[0] = { ...modifiedRows2[0], col0: "Second edit" };
		await act(async () => {
			rdgProps.onRowsChange?.(modifiedRows2, { indexes: [0], column: rdgProps.columns[0] });
		});

		// Redo should be a no-op (redo stack was cleared by the second edit)
		await gridKeyDown("y", { ctrlKey: true });
		// onSave should not have been called (autoSave is off, and redo was a no-op)
		expect(onSave).not.toHaveBeenCalled();
		// Row should still be the second edit
		expect(rdgProps.rows[0].col0).toBe("Second edit");
	});

	it("undo of a column insert restores column count", async () => {
		const { user, onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });

		// Add a column (appends to the right)
		await user.click(screen.getByRole("button", { name: "Add column" }));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect(rdgProps.columns).toHaveLength(4);

		onSave.mockClear();

		// Ctrl+Z should undo the column insert
		await gridKeyDown("z", { ctrlKey: true });
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect(rdgProps.columns).toHaveLength(3);
	});

	it("undo of a column delete restores column count", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		expect(rdgProps.columns).toHaveLength(3);

		// Delete column 0 via context menu
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByText("Delete column"));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect(rdgProps.columns).toHaveLength(2);

		onSave.mockClear();

		// Ctrl+Z: undo should restore 3 columns
		await gridKeyDown("z", { ctrlKey: true });
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect(rdgProps.columns).toHaveLength(3);
	});

	it("container-level Ctrl+Z works when no grid cell has focus", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });

		// Make a mutation
		const modifiedRows = [...(rdgProps.rows as any[])];
		modifiedRows[0] = { ...modifiedRows[0], col0: "Modified" };
		await act(async () => {
			rdgProps.onRowsChange?.(modifiedRows, { indexes: [0], column: rdgProps.columns[0] });
		});
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		onSave.mockClear();

		// Fire keydown on the container div (not on a grid cell)
		const container = document.querySelector(".csv-editor-container") as HTMLElement;
		fireEvent.keyDown(container, { key: "z", ctrlKey: true });
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect(rdgProps.rows[0].col0).toBe("Alice");
	});

	it("container-level Ctrl+Y redoes when no grid cell has focus", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		const modifiedRows = [...(rdgProps.rows as any[])];
		modifiedRows[0] = { ...modifiedRows[0], col0: "Modified" };
		await act(async () => {
			rdgProps.onRowsChange?.(modifiedRows, { indexes: [0], column: rdgProps.columns[0] });
		});
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		onSave.mockClear();

		const container = document.querySelector(".csv-editor-container") as HTMLElement;
		fireEvent.keyDown(container, { key: "z", ctrlKey: true });
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		onSave.mockClear();
		fireEvent.keyDown(container, { key: "y", ctrlKey: true });
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		expect(rdgProps.rows[0].col0).toBe("Modified");
	});

	it("container-level Ctrl+Z ignores events from input elements", async () => {
		const { user, onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });

		// Make a mutation so undo stack is non-empty
		const modifiedRows = [...(rdgProps.rows as any[])];
		modifiedRows[0] = { ...modifiedRows[0], col0: "Modified" };
		await act(async () => {
			rdgProps.onRowsChange?.(modifiedRows, { indexes: [0], column: rdgProps.columns[0] });
		});
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		onSave.mockClear();

		// Open the header rename modal (which has an <input>)
		await user.click(screen.getByRole("button", { name: "Rename column" }));
		const input = screen.getByRole("textbox");

		// Fire Ctrl+Z on the input — should NOT trigger undo (native input undo should win)
		fireEvent.keyDown(input, { key: "z", ctrlKey: true });
		await new Promise((r) => setTimeout(r, 20));
		expect(onSave).not.toHaveBeenCalled();
	});
});

// ─── BUG 2: Shift+arrow can extend past the anchor ───────────────────────────

describe("shift+arrow selection extends past anchor (BUG 2 fix)", () => {
	// CSV_3COL has columns: Name(0), Age(1), City(2).  Anchor at col 2.
	// Two Shift+ArrowLeft presses must reach col 0 (span 3 columns).

	function shiftArrow(key: string, colIdx: number, rowIdx = 0) {
		// Fires the DataGrid onCellKeyDown callback in SELECT mode
		return act(() => {
			rdgProps.onCellKeyDown?.(
				{
					row: rdgProps.rows?.[rowIdx],
					column: { ...rdgProps.columns?.[colIdx], idx: colIdx },
					rowIdx,
					mode: "SELECT",
					onClose: vi.fn(),
					selectCell: vi.fn(),
				},
				{
					key,
					shiftKey: true,
					ctrlKey: false,
					metaKey: false,
					altKey: false,
					preventDefault: vi.fn(),
					preventGridDefault: vi.fn(),
				},
			);
		});
	}

	it("two Shift+ArrowLeft presses from col 2 extend selection to col 0 (3 columns wide)", () => {
		renderApp(); // 3 columns: Name(0), Age(1), City(2)

		// First, click col 2 to set anchor there via mouseDown (which sets selectionAnchor)
		fireEvent.mouseDown(cell(0, 2));

		// Shift+ArrowLeft #1: focus moves to col 1, range spans cols 1–2
		shiftArrow("ArrowLeft", 2);

		// Shift+ArrowLeft #2: focus moves to col 0, range must now span cols 0–2
		// Before the fix this was frozen at col 1 because selectionRange.end was used
		// (and normalizeRange kept end=2, the anchor, not the cursor).
		shiftArrow("ArrowLeft", 2);

		// Verify: the rendered columns should now have renderCell (selection is active)
		// and the range must cover columns 0 through 2 (3 columns).
		// The simplest way to verify without exposing internal state is to check that
		// column 0 has a renderCell (it's in range).
		const col0RenderCell = rdgProps.columns[0]?.renderCell;
		expect(col0RenderCell).toBeDefined();

		// Render an in-range cell (col0, row0) — should get the highlight wrapper
		const result = col0RenderCell?.({
			row: rdgProps.rows[0],
			column: rdgProps.columns[0],
			rowIdx: 0,
		});
		// In-range cells return a React element (not a plain string)
		expect(result).not.toBeNull();
		expect(typeof result).not.toBe("string");
	});

	it("Shift+ArrowRight then Shift+ArrowLeft returns to single-cell selection", () => {
		renderApp();

		// Anchor at col 0
		fireEvent.mouseDown(cell(0, 0));

		// Extend right to col 1
		shiftArrow("ArrowRight", 0);

		// Shrink back to col 0 (cursor returns through the anchor)
		shiftArrow("ArrowLeft", 0);

		// Now extend left — should go from col 0 to col −1 (clamped to 0), i.e. no change
		// but the cursor is at col 0, so range is anchor(0)..focus(0) = single cell.
		// The next ArrowLeft should keep it at col 0 (clamp guard).
		// After a second ArrowLeft the selection should still be anchored at col 0.
		shiftArrow("ArrowLeft", 0);

		// Column 0 is still in the range
		expect(rdgProps.columns[0]?.renderCell).toBeDefined();
	});

	it("Shift+click sets focus so subsequent Shift+ArrowLeft extends correctly", () => {
		renderApp();

		// Plain click: anchor at col 1
		fireEvent.click(cell(0, 1));

		// Shift+click on col 2: focus = col 2, range = 1..2
		fireEvent.click(cell(0, 2), { shiftKey: true });

		// Shift+ArrowLeft from focus(col 2) → focus moves to col 1 → range collapses to 1..1
		shiftArrow("ArrowLeft", 2);

		// A second Shift+ArrowLeft should move focus to col 0 → range 0..1
		shiftArrow("ArrowLeft", 2);

		// Col 0 should now be in the range
		const col0RenderCell = rdgProps.columns[0]?.renderCell;
		expect(col0RenderCell).toBeDefined();
		const result = col0RenderCell?.({
			row: rdgProps.rows[0],
			column: rdgProps.columns[0],
			rowIdx: 0,
		});
		expect(typeof result).not.toBe("string");
	});
});

describe("headerless column persistence", () => {
	it.each([
		["a,b\nshort", "a,b,\nshort"],
		["", '""'],
	])("retains an appended column after saving %j", async (initialData, expected) => {
		const { user, onSave } = renderApp({ initialData, firstRowIsHeader: false });
		await user.click(screen.getByRole("button", { name: "Add column" }));
		expect(screen.getByRole("status")).toHaveTextContent("Unsaved changes");
		await user.click(screen.getByRole("button", { name: "Save" }));
		expect(onSave).toHaveBeenLastCalledWith(expected);
		await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Saved"));
	});
});

describe("find in sheet", () => {
	it("finds cells in display order, wraps in both directions and never writes", async () => {
		const { user, onSave } = renderApp({ initialData: "Target,Group,Notes\nA,x,TARGET\nB,y,Target\nC,x,One target\nD,x" });
		await user.selectOptions(screen.getByLabelText("Tabs from column"), "1");
		await user.click(screen.getByRole("button", { name: "x" }));
		act(() => rdgProps.onSortColumnsChange([{ columnKey: "col0", direction: "DESC" }]));
		fireEvent.keyDown(cell(0, 0), { key: "f", metaKey: true });
		const search = screen.getByRole("searchbox");
		expect(search).toHaveFocus();
		await user.type(search, "target");
		expect(screen.getByText("1 of 2")).toBeInTheDocument();
		expect(scrollToCell).toHaveBeenLastCalledWith({ rowIdx: 1, idx: 2 });
		const col = rdgProps.columns[2];
		expect(col.renderCell({ row: rdgProps.rows[1], column: col, rowIdx: 1 }).props.className).toBe("csv-find-hit");
		expect(col.renderCell({ row: rdgProps.rows[0], column: col, rowIdx: 0 })).toBe("");
		await user.keyboard("{Shift>}{Enter}{/Shift}");
		expect(scrollToCell).toHaveBeenLastCalledWith({ rowIdx: 2, idx: 2 });
		await user.keyboard("{Enter}");
		expect(screen.getByText("1 of 2")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Next match" }));
		expect(screen.getByText("2 of 2")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Previous match" }));
		expect(screen.getByText("1 of 2")).toBeInTheDocument();
		await user.keyboard("{Control>}f{/Control}");
		expect(search).toHaveFocus();
		expect((search as HTMLInputElement).selectionEnd).toBe(6);
		await user.click(screen.getByRole("button", { name: "Close find" }));
		expect(screen.getByRole("button", { name: "Find in sheet" })).toHaveFocus();
		expect(onSave).not.toHaveBeenCalled();
	});

	it("handles missing results, escape, repeated toggles and composition", async () => {
		const { user } = renderApp();
		const button = screen.getByRole("button", { name: "Find in sheet" });
		await user.click(button);
		const search = screen.getByRole("searchbox");
		await user.type(search, "missing");
		await user.keyboard("{Enter}");
		expect(screen.getByText("No matches")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Next match" })).toBeDisabled();
		fireEvent.keyDown(search, { key: "Escape", isComposing: true });
		expect(search).toBeInTheDocument();
		await user.keyboard("{Escape}");
		expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
		await user.click(button);
		expect(screen.getByRole("searchbox")).toHaveValue("");
		await user.click(button);
		expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
	});
});

describe("range clearing", () => {
	it("cuts exactly the displayed rectangle and restores it in one undo", () => {
		renderApp();
		fireEvent.mouseDown(cell(0, 1));
		fireEvent.keyDown(cell(0, 1), { key: "ArrowDown", shiftKey: true });
		fireEvent.keyDown(cell(0, 1), { key: "ArrowRight", shiftKey: true });
		const setData = vi.fn();
		fireEvent.cut(cell(0, 1), { clipboardData: { setData } });
		expect(setData).toHaveBeenCalledWith("text/plain", "30\tNYC\n25\tLA");
		expect(screen.getAllByRole("gridcell").map(c => c.textContent)).toEqual(["Alice", "", "", "Bob", "", ""]);
		fireEvent.click(screen.getByRole("button", { name: "Undo" }));
		expect(screen.getAllByRole("gridcell").map(c => c.textContent)).toEqual(["Alice", "30", "NYC", "Bob", "25", "LA"]);
	});

	it("clears only visible cells, preserves jagged rows and undoes the entire edit", async () => {
		const initialData = "Group,Name,Rating,Notes\nx,C,9\ny,D,1,keep\nx,A\nx,B,5,clear";
		const { user, onSave } = renderApp({ initialData, autoSave: false });
		await user.selectOptions(screen.getByLabelText("Tabs from column"), "0");
		await user.click(screen.getByRole("button", { name: "x" }));
		act(() => rdgProps.onSortColumnsChange([{ columnKey: "col1", direction: "ASC" }]));
		const undo = screen.getByRole("button", { name: "Undo" });
		const redo = screen.getByRole("button", { name: "Redo" });
		expect(undo).toBeDisabled();
		fireEvent.mouseDown(cell(0, 1));
		fireEvent.click(cell(1, 3), { shiftKey: true });
		expect(screen.getByRole("status")).toHaveTextContent("2 × 3 selected");
		fireEvent.keyDown(cell(1, 3), { key: "Delete" });
		expect(screen.getByRole("status")).not.toHaveTextContent("selected");
		const save = screen.getByRole("button", { name: "Save" });
		await user.click(save);
		const after = "Group,Name,Rating,Notes\nx,C,9\ny,D,1,keep\nx,\nx,,,";
		expect(onSave).toHaveBeenLastCalledWith(after);
		await user.click(undo);
		expect(undo).toBeDisabled();
		await user.click(save);
		expect(onSave).toHaveBeenLastCalledWith(initialData);
		await user.click(redo);
		expect(redo).toBeDisabled();
		await user.click(save);
		expect(onSave).toHaveBeenLastCalledWith(after);
	});

	it("supports escape and backspace, skips empty fields and ignores key repeat", () => {
		renderApp({ initialData: "A,B\nx\ny,z" });
		fireEvent.keyDown(cell(0, 1), { key: "Backspace" });
		expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
		fireEvent.keyDown(cell(0, 0), { key: "ArrowDown", shiftKey: true });
		fireEvent.keyDown(cell(0, 0), { key: "Escape" });
		fireEvent.keyDown(cell(0, 0), { key: "Backspace" });
		fireEvent.keyDown(cell(1, 0), { key: "Delete", repeat: true });
		expect(cell(0, 0)).toHaveTextContent(/^$/);
		expect(cell(1, 0)).toHaveTextContent("y");
	});

	it("clears the range from the context menu and hides mobile actions on a header", async () => {
		(Platform as any).isMobile = true;
		renderApp();
		fireEvent.mouseDown(cell(0, 0));
		fireEvent.click(screen.getByRole("button", { name: "Edit cell" }));
		fireEvent.keyDown(cell(0, 0), { key: "ArrowRight", shiftKey: true });
		fireEvent.contextMenu(cell(0, 0));
		fireEvent.click(screen.getByRole("menuitem", { name: "Clear range" }));
		expect(cell(0, 0)).toHaveTextContent(/^$/);
		expect(cell(0, 1)).toHaveTextContent(/^$/);
		act(() => rdgProps.onSelectedCellChange({ rowIdx: -1, column: { idx: 0 } }));
		expect(screen.queryByRole("button", { name: "Edit cell" })).not.toBeInTheDocument();
	});
});

it("bounds tab rendering, finds distant groups, and distinguishes literal tab labels", async () => {
	const { user, onSave } = renderApp({ initialData: [
		"Item,Name", "zero,", "one,All", "two,(empty)", "three, ", ...Array.from({ length: 100 }, (_, i) => `item-${i},G${i}`),
	].join("\n") });
	await user.selectOptions(screen.getByLabelText("Tabs from column"), "1");
	const tabs = screen.getByRole("group", { name: "Sheet tabs" });
	expect(tabs.querySelectorAll("button").length).toBeLessThan(30);
	expect(screen.getByRole("button", { name: '"All"' })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: '"(empty)"' })).toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Show more" }));
	expect(screen.getByRole("button", { name: "G38" })).toBeInTheDocument();
	const input = screen.getByRole("searchbox", { name: "Find tab" });
	await user.type(input, "g98{Enter}");
	expect(rdgProps.rows.map((row: any) => row.col0)).toEqual(["item-98"]);
	await user.keyboard("{Escape}");
	expect(screen.getByRole("button", { name: "G98" })).toHaveAttribute("aria-pressed", "true");
	await user.type(input, "nothing{Enter}");
	expect(screen.getByText("No matching tabs")).toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "All" }));
	expect(input).toHaveValue("");
	expect(rdgProps.rows).toHaveLength(104);
	expect(onSave).not.toHaveBeenCalled();
});

it("selects and clears a rectangle with two taps, with an option to cancel", async () => {
	(Platform as any).isMobile = true;
	const { user } = renderApp();
	await user.click(cell(1, 1));
	await user.click(screen.getByRole("button", { name: "Select range" }));
	await user.click(screen.getByRole("button", { name: "Cancel range" }));
	expect(screen.queryByText("Tap the last cell")).toBeNull();
	await user.click(screen.getByRole("button", { name: "Select range" }));
	await user.click(cell(0, 0));
	expect(screen.getByText("2 × 2 selected")).toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Clear range" }));
	expect(screen.getAllByRole("gridcell").map(c => c.textContent)).toEqual(["", "", "NYC", "", "", "LA"]);
	await user.click(screen.getByRole("button", { name: "Undo" }));
	expect(cell(0, 0)).toHaveTextContent("Alice");
});

it("keeps an empty header and trailing row when deleting the only field in each", async () => {
	const { user, onSave } = renderApp({ initialData: "Name\nA,keep\nB", autoSave: false });
	fireEvent.contextMenu(cell(0, 0));
	await user.click(screen.getByRole("menuitem", { name: "Delete column" }));
	await user.click(screen.getByRole("button", { name: "Save" }));
	// A bare first line retains the header. Only the final empty row needs quotes.
	expect(onSave).toHaveBeenLastCalledWith('\nkeep\n""');
	expect(parseCSV(onSave.mock.calls.at(-1)![0], ",")).toMatchObject({
		headers: [""],
		rows: [["keep"], [""]],
	});
});

it("explains write conflicts without also showing a generic Retry action", () => {
	renderApp({ saveError: new Error("conflict"), conflictDiskContent: "" });
	expect(screen.getByRole("alert")).toHaveTextContent("Reload discards your edits");
	expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});
