import "../../styles.css";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CSVEditorApp from "../../src/CSVEditorApp";

const CSV_3COL = "Name,Age,City\nAlice,30,NYC\nBob,25,LA";

function renderApp(overrides: Partial<React.ComponentProps<typeof CSVEditorApp>> = {}) {
	const onSave = vi.fn().mockResolvedValue(undefined);
	const user = userEvent.setup();

	const result = render(
		<div style={{ height: "600px", width: "1000px" }}>
			<CSVEditorApp
				initialData={CSV_3COL}
				delimiter=","
				autoSave={false}
				autoSaveDelay={0}
				allowColumnResize={true}
				onSave={onSave}
				{...overrides}
			/>
		</div>,
	);

	return { ...result, onSave, user };
}

afterEach(() => {
	cleanup();
});

it("filters the real grid using bottom sheet tabs", async () => {
	const { user, container } = renderApp({ initialData: "Name,Group\nAlice,x\nBob,y\nCarol,x" });
	await user.selectOptions(screen.getByLabelText("Tabs from column"), "1");
	const strip = screen.getByRole("group", { name: "Sheet tabs" });
	expect(container.querySelector(".csv-editor-grid")?.nextElementSibling).toBe(strip);
	await user.click(screen.getByRole("button", { name: "y" }));
	await waitFor(() => expect(screen.queryByText("Alice")).not.toBeInTheDocument());
	expect(screen.getByText("Bob")).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "y" })).toHaveAttribute("aria-pressed", "true");
	await user.click(screen.getByRole("button", { name: "All" }));
	await waitFor(() => expect(screen.getByText("Alice")).toBeInTheDocument());
});

it("Delete clears the selected cell in the real grid without opening an editor", async () => {
	const { user, onSave } = renderApp();
	await user.click(screen.getByText("Alice"));
	await user.keyboard("{Delete}");
	await waitFor(() => expect(screen.queryByText("Alice")).not.toBeInTheDocument());
	expect(document.querySelector("textarea.csv-cell-input")).toBeNull();
	await user.click(screen.getByRole("button", { name: "Save" }));
	await waitFor(() => expect(onSave).toHaveBeenLastCalledWith("Name,Age,City\n,30,NYC\nBob,25,LA"));
});

it("the save command includes text still open in a cell editor", async () => {
	let commands: { save: () => void; selectAll: () => void } | undefined;
	const { user, onSave } = renderApp({ onCommandsReady: (c) => { commands = c; } });
	await user.dblClick(screen.getByText("Alice"));
	const input = await waitFor(() => {
		const el = document.querySelector<HTMLTextAreaElement>("textarea.csv-cell-input");
		expect(el).not.toBeNull();
		return el!;
	});
	await user.clear(input);
	await user.type(input, "Alicia");
	await act(async () => commands!.save());
	await waitFor(() => expect(onSave).toHaveBeenLastCalledWith("Name,Age,City\nAlicia,30,NYC\nBob,25,LA"));
});

it("select all focuses the real grid so Delete clears every cell", async () => {
	let commands: { save: () => void; selectAll: () => void } | undefined;
	const { user, onSave } = renderApp({ onCommandsReady: (c) => { commands = c; } });
	act(() => commands!.selectAll());
	await waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("gridcell"));
	expect(document.querySelectorAll(".cell-in-range").length).toBe(6);
	await user.keyboard("{Delete}");
	await waitFor(() => expect(screen.queryByText("Alice")).not.toBeInTheDocument());
	expect(screen.queryByText("LA")).not.toBeInTheDocument();
	await user.click(screen.getByRole("button", { name: "Save" }));
	await waitFor(() => expect(onSave).toHaveBeenLastCalledWith("Name,Age,City\n,,\n,,"));
});

it("flush commits text still open in a cell editor", async () => {
	let flush: ((draft?: string) => Promise<void>) | undefined;
	const { user, onSave } = renderApp({ onFlushReady: (f) => { flush = f; } });
	await user.dblClick(screen.getByText("Alice"));
	const input = await waitFor(() => {
		const el = document.querySelector<HTMLTextAreaElement>("textarea.csv-cell-input");
		expect(el).not.toBeNull();
		return el!;
	});
	await user.clear(input);
	await user.type(input, "Zoe");
	// No Enter, Tab or blur: the file closes while the editor is still open.
	expect(onSave).not.toHaveBeenCalled();
	await act(async () => {
		await flush!();
	});
	expect(onSave).toHaveBeenLastCalledWith("Name,Age,City\nZoe,30,NYC\nBob,25,LA");
});

// ─── Toolbar rendering ────────────────────────────────────────────────────────

describe("toolbar", () => {
	it("renders Add row, Add column, Rename column, and Save buttons", () => {
		renderApp();
		expect(screen.getByRole("button", { name: "Add row" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Add column" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Rename column" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
	});

	it("shows 'Save now' label when autoSave is true", () => {
		renderApp({ autoSave: true });
		expect(screen.getByRole("button", { name: "Save now" })).toBeInTheDocument();
	});

	it("Rename column button is disabled when initialData is empty", () => {
		renderApp({ initialData: "" });
		expect(screen.getByRole("button", { name: "Rename column" })).toBeDisabled();
	});
});

// ─── Empty states ─────────────────────────────────────────────────────────────

describe("empty state", () => {
	it("shows 'start editing' message when there are columns but no rows", () => {
		renderApp({ initialData: "Name,Age" });
		expect(screen.getByText("Use Add row to start editing this file.")).toBeInTheDocument();
	});

	it("shows 'create first column and row' message when the file is blank", () => {
		renderApp({ initialData: "" });
		expect(screen.getByText("Use Add row to create the first column and row.")).toBeInTheDocument();
	});
});

// ─── Grid renders ─────────────────────────────────────────────────────────────

describe("grid rendering", () => {
	it("renders a grid element", async () => {
		renderApp();
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
	});

	it("renders column headers from CSV data", async () => {
		renderApp();
		// Check first two headers — react-data-grid may virtualize later columns in narrow viewports
		await screen.findByText("Name");
		await screen.findByText("Age");
	});

	it("renders cell data from CSV rows", async () => {
		renderApp();
		await waitFor(() => {
			expect(screen.getByText("Alice")).toBeInTheDocument();
		});
	});

	it("renders with no column resize when allowColumnResize is false", async () => {
		renderApp({ allowColumnResize: false });
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
	});
});

// ─── Save button ─────────────────────────────────────────────────────────────

describe("Save button", () => {
	it("calls onSave with CSV text when Save is clicked", async () => {
		const { user, onSave } = renderApp();
		await user.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
		const csv = onSave.mock.calls[0]![0] as string;
		expect(csv).toContain("Name");
		expect(csv).toContain("Alice");
	});

	it("calls onSave with Save now button when autoSave is true", async () => {
		const { user, onSave } = renderApp({ autoSave: true });
		await user.click(screen.getByRole("button", { name: "Save now" }));
		await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
	});
});

// ─── Add row ──────────────────────────────────────────────────────────────────

describe("Add row", () => {
	it("calls onSave with an extra empty row when autoSave is enabled", async () => {
		const { user, onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		await user.click(screen.getByRole("button", { name: "Add row" }));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		const csv = onSave.mock.calls[onSave.mock.calls.length - 1]![0] as string;
		const dataLines = csv.trim().split("\n");
		expect(dataLines).toHaveLength(4); // header + 2 original + 1 new
	});

	it("adds a row when grid is empty", async () => {
		const { user, onSave } = renderApp({ initialData: "", autoSave: true, autoSaveDelay: 0 });
		await user.click(screen.getByRole("button", { name: "Add row" }));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
	});

	it("does not call onSave from Add row when autoSave is off", async () => {
		const { user, onSave } = renderApp({ autoSave: false });
		await user.click(screen.getByRole("button", { name: "Add row" }));
		// No auto-save should fire
		await new Promise((r) => setTimeout(r, 50));
		expect(onSave).not.toHaveBeenCalled();
	});
});

// ─── Add column ───────────────────────────────────────────────────────────────

describe("Add column", () => {
	it("adds a column and saves when autoSave is enabled", async () => {
		const { user, onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		await user.click(screen.getByRole("button", { name: "Add column" }));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		const csv = onSave.mock.calls[onSave.mock.calls.length - 1]![0] as string;
		const firstLine = csv.split("\n")[0]!;
		expect(firstLine.split(",")).toHaveLength(4); // 3 original + 1 new
	});
});

// ─── Header rename dialog ─────────────────────────────────────────────────────

describe("header rename dialog", () => {
	it("opens the dialog when Rename column is clicked", async () => {
		const { user } = renderApp();
		await user.click(screen.getByRole("button", { name: "Rename column" }));
		await waitFor(() => expect(screen.getByText("Column name")).toBeInTheDocument());
	});

	it("pre-fills the input with the current header value", async () => {
		const { user } = renderApp();
		await user.click(screen.getByRole("button", { name: "Rename column" }));
		await waitFor(() => {
			const input = screen.getByRole("textbox") as HTMLInputElement;
			expect(input.value).toBe("Name");
		});
	});

	it("updates input as user types", async () => {
		const { user } = renderApp();
		await user.click(screen.getByRole("button", { name: "Rename column" }));
		await waitFor(() => expect(screen.getByRole("textbox")).toBeInTheDocument());
		const input = screen.getByRole("textbox") as HTMLInputElement;
		await user.clear(input);
		await user.type(input, "FullName");
		expect(input.value).toBe("FullName");
	});

	it("closes dialog when Cancel button is clicked", async () => {
		const { user } = renderApp();
		await user.click(screen.getByRole("button", { name: "Rename column" }));
		await waitFor(() => expect(screen.getByText("Column name")).toBeInTheDocument());
		await user.click(screen.getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(screen.queryByText("Column name")).not.toBeInTheDocument());
	});

	it("closes dialog when backdrop is clicked", async () => {
		const { user } = renderApp();
		await user.click(screen.getByRole("button", { name: "Rename column" }));
		await waitFor(() => expect(screen.getByText("Column name")).toBeInTheDocument());
		const backdrop = document.querySelector(".csv-modal-backdrop") as HTMLElement;
		await user.click(backdrop);
		await waitFor(() => expect(screen.queryByText("Column name")).not.toBeInTheDocument());
	});

	it("renames column and saves when form is submitted", async () => {
		const { user, onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		await user.click(screen.getByRole("button", { name: "Rename column" }));
		await waitFor(() => expect(screen.getByRole("textbox")).toBeInTheDocument());
		const input = screen.getByRole("textbox");
		await user.clear(input);
		await user.type(input, "FullName");
		await user.keyboard("{Enter}");
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		const csv = onSave.mock.calls[onSave.mock.calls.length - 1]![0] as string;
		expect(csv).toContain("FullName");
		expect(csv).not.toContain(",Name,");
	});

	it("allows empty column name (uses Column N fallback in display)", async () => {
		const { user, onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		await user.click(screen.getByRole("button", { name: "Rename column" }));
		await waitFor(() => expect(screen.getByRole("textbox")).toBeInTheDocument());
		const input = screen.getByRole("textbox");
		await user.clear(input);
		await user.keyboard("{Enter}");
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		const csv = onSave.mock.calls[onSave.mock.calls.length - 1]![0] as string;
		const firstLine = csv.split("\n")[0]!;
		expect(firstLine.startsWith(",")).toBe(true);
	});
});

// ─── Context menu ─────────────────────────────────────────────────────────────

describe("context menu", () => {
	async function openContextMenu() {
		const cells = await screen.findAllByRole("gridcell");
		const cell = cells[0]!;
		fireEvent.contextMenu(cell);
	}

	it("shows context menu items after right-clicking a cell", async () => {
		renderApp();
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		await openContextMenu();
		await waitFor(() => expect(screen.getByText("Insert row above")).toBeInTheDocument());
		expect(screen.getByText("Insert row below")).toBeInTheDocument();
		expect(screen.getByText("Delete row")).toBeInTheDocument();
		expect(screen.getByText("Insert column left")).toBeInTheDocument();
		expect(screen.getByText("Insert column right")).toBeInTheDocument();
		expect(screen.getByText("Clear cell")).toBeInTheDocument();

	});

	it("hides context menu after clicking elsewhere", async () => {
		renderApp();
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		await openContextMenu();
		await waitFor(() => expect(screen.getByText("Insert row above")).toBeInTheDocument());
		fireEvent.click(document.body);
		await waitFor(() => expect(screen.queryByText("Insert row above")).not.toBeInTheDocument());
	});

	it("inserts a row above via context menu", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		await openContextMenu();
		await waitFor(() => expect(screen.getByText("Insert row above")).toBeInTheDocument());
		fireEvent.click(screen.getByText("Insert row above"));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		const csv = onSave.mock.calls[onSave.mock.calls.length - 1]![0] as string;
		const lines = csv.trim().split("\n");
		expect(lines).toHaveLength(4); // header + 3 rows (2 original + 1 new)
	});

	it("inserts a row below via context menu", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		await openContextMenu();
		await waitFor(() => expect(screen.getByText("Insert row below")).toBeInTheDocument());
		fireEvent.click(screen.getByText("Insert row below"));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		const csv = onSave.mock.calls[onSave.mock.calls.length - 1]![0] as string;
		expect(csv.trim().split("\n")).toHaveLength(4);
	});

	it("deletes a row via context menu", async () => {
		const { onSave } = renderApp({
			initialData: "Name,Age\nAlice,30\nBob,25\nCarol,22",
			autoSave: true,
			autoSaveDelay: 0,
		});
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		await openContextMenu();
		await waitFor(() => expect(screen.getByText("Delete row")).toBeInTheDocument());
		fireEvent.click(screen.getByText("Delete row"));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		const csv = onSave.mock.calls[onSave.mock.calls.length - 1]![0] as string;
		expect(csv.trim().split("\n")).toHaveLength(3); // header + 2 remaining
	});

	it("Delete row is disabled when only one row exists", async () => {
		renderApp({ initialData: "Name,Age\nAlice,30" });
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		await openContextMenu();
		await waitFor(() => expect(screen.getByText("Delete row")).toBeInTheDocument());
		expect(screen.getByText("Delete row").closest("button")).toBeDisabled();
	});

	it("inserts a column left via context menu", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		await openContextMenu();
		await waitFor(() => expect(screen.getByText("Insert column left")).toBeInTheDocument());
		fireEvent.click(screen.getByText("Insert column left"));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		const csv = onSave.mock.calls[onSave.mock.calls.length - 1]![0] as string;
		expect(csv.split("\n")[0]!.split(",")).toHaveLength(4);
	});

	it("inserts a column right via context menu", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		await openContextMenu();
		await waitFor(() => expect(screen.getByText("Insert column right")).toBeInTheDocument());
		fireEvent.click(screen.getByText("Insert column right"));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		const csv = onSave.mock.calls[onSave.mock.calls.length - 1]![0] as string;
		expect(csv.split("\n")[0]!.split(",")).toHaveLength(4);
	});

	it("deletes a column via context menu", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		await openContextMenu();
		await waitFor(() => expect(screen.getByText("Delete column")).toBeInTheDocument());
		fireEvent.click(screen.getByText("Delete column"));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		const csv = onSave.mock.calls[onSave.mock.calls.length - 1]![0] as string;
		expect(csv.split("\n")[0]!.split(",")).toHaveLength(2);
	});

	it("Delete column is disabled when only one column exists", async () => {
		renderApp({ initialData: "Name\nAlice\nBob" });
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		await openContextMenu();
		await waitFor(() => expect(screen.getByText("Delete column")).toBeInTheDocument());
		expect(screen.getByText("Delete column").closest("button")).toBeDisabled();
	});

	it("clears a cell via context menu", async () => {
		const { onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		await openContextMenu();
		await waitFor(() => expect(screen.getByText("Clear cell")).toBeInTheDocument());
		fireEvent.click(screen.getByText("Clear cell"));
		await waitFor(() => expect(onSave).toHaveBeenCalled());
		const csv = onSave.mock.calls[onSave.mock.calls.length - 1]![0] as string;
		expect(csv).not.toContain("Alice");
	});

});

// ─── Cell interactions ────────────────────────────────────────────────────────

describe("cell interactions", () => {
	it("handles cell mouse down to start drag selection", async () => {
		renderApp();
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		const cells = await screen.findAllByRole("gridcell");
		if (cells.length > 0) {
			fireEvent.mouseDown(cells[0]!);
		}
	});

	it("handles shift-click to extend selection range", async () => {
		renderApp();
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		const cells = await screen.findAllByRole("gridcell");
		if (cells.length > 1) {
			fireEvent.click(cells[0]!);
			fireEvent.click(cells[1]!, { shiftKey: true });
		}
	});

	it("handles regular click to clear selection", async () => {
		renderApp();
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		const cells = await screen.findAllByRole("gridcell");
		if (cells.length > 0) {
			fireEvent.click(cells[0]!);
		}
	});
});

// ─── Keyboard navigation ─────────────────────────────────────────────────────

describe("keyboard navigation (view mode)", () => {
	it("handles Tab key to navigate cells", async () => {
		renderApp();
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		const cells = await screen.findAllByRole("gridcell");
		if (cells.length > 0) {
			fireEvent.keyDown(cells[0]!, { key: "Tab", code: "Tab" });
		}
	});

	it("handles Shift+Tab key to navigate backwards", async () => {
		renderApp();
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		const cells = await screen.findAllByRole("gridcell");
		if (cells.length > 0) {
			fireEvent.keyDown(cells[0]!, { key: "Tab", code: "Tab", shiftKey: true });
		}
	});

	it("handles Shift+Arrow keys for range selection", async () => {
		renderApp();
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		const cells = await screen.findAllByRole("gridcell");
		if (cells.length > 0) {
			for (const key of ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"]) {
				fireEvent.keyDown(cells[0]!, { key, shiftKey: true });
			}
		}
	});

	it("handles Ctrl+C to copy", async () => {
		renderApp();
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		const cells = await screen.findAllByRole("gridcell");
		if (cells.length > 0) {
			fireEvent.keyDown(cells[0]!, { key: "c", ctrlKey: true });
		}
	});

	it("handles Meta+C to copy", async () => {
		renderApp();
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		const cells = await screen.findAllByRole("gridcell");
		if (cells.length > 0) {
			fireEvent.keyDown(cells[0]!, { key: "c", metaKey: true });
		}
	});

	it("handles Ctrl+V to paste", async () => {
		renderApp({ autoSave: true, autoSaveDelay: 0 });
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		const cells = await screen.findAllByRole("gridcell");
		if (cells.length > 0) {
			fireEvent.keyDown(cells[0]!, { key: "v", ctrlKey: true });
		}
	});
});

// ─── Auto-save timing ─────────────────────────────────────────────────────────

describe("autoSave timing", () => {
	it("schedules save after delay when autoSave is on and a row is added", async () => {
		vi.useFakeTimers();
		const onSave = vi.fn().mockResolvedValue(undefined);

		render(
			<div style={{ height: "600px", width: "1000px" }}>
				<CSVEditorApp
					initialData={CSV_3COL}
					delimiter=","
					autoSave={true}
					autoSaveDelay={500}
					allowColumnResize={false}
					onSave={onSave}
				/>
			</div>,
		);

		// Use fireEvent (not userEvent) to avoid userEvent+fakeTimers interaction in browser mode
		fireEvent.click(screen.getByRole("button", { name: "Add row" }));
		expect(onSave).not.toHaveBeenCalled();
		// Let the debounce and the resulting save settle together.
		await act(() => vi.advanceTimersByTimeAsync(600));
		expect(onSave).toHaveBeenCalled();
		cleanup();
		vi.useRealTimers();
	});
});

it("keeps cell actions within the viewport and supports keyboard navigation", async () => {
	const { user } = renderApp({ initialData: "Name\nAlice" });
	const cell = await screen.findByRole("gridcell", { name: "Alice" });
	fireEvent.contextMenu(cell, { clientX: window.innerWidth - 1, clientY: window.innerHeight - 1 });
	const menu = screen.getByRole("menu");
	const bounds = menu.getBoundingClientRect();
	expect(bounds.right).toBeLessThanOrEqual(window.innerWidth + 1);
	expect(bounds.bottom).toBeLessThanOrEqual(window.innerHeight + 1);
	expect(screen.getByRole("menuitem", { name: "Insert row above" })).toHaveFocus();
	await user.keyboard("{ArrowUp}");
	expect(screen.getByRole("menuitem", { name: "Clear cell" })).toHaveFocus();
	await user.keyboard("{Home}{ArrowDown}{ArrowDown}");
	expect(screen.getByRole("menuitem", { name: "Insert column left" })).toHaveFocus();
	await user.keyboard("{End}{Escape}");
	expect(screen.queryByRole("menu")).toBeNull();
	expect(cell).toHaveFocus();
});

it("keeps rename focus inside the dialog and returns it to the toolbar", async () => {
	const { user } = renderApp({ initialData: "Header only" });
	const button = screen.getByRole("button", { name: "Rename column" });
	await user.click(button);
	const input = screen.getByRole("textbox");
	expect(input).toHaveFocus();
	await user.tab({ shift: true });
	expect(screen.getByRole("dialog").querySelector('button[type="submit"]')).toHaveFocus();
	await user.tab();
	expect(input).toHaveFocus();
	await user.keyboard("{Escape}");
	expect(button).toHaveFocus();
});

it("opens the cell menu with Shift+F10 at the focused cell", async () => {
	const { user } = renderApp();
	const selected = await screen.findByRole("gridcell", { name: "Alice" });
	await user.click(selected);
	await user.keyboard("{Shift>}{F10}{/Shift}");
	expect(screen.getByRole("menuitem", { name: "Insert row above" })).toHaveFocus();
	await user.keyboard("{Escape}");
	expect(selected).toHaveFocus();
});

it("edits the inserted row when inserting in a filtered and sorted sheet", async () => {
	const { user, onSave } = renderApp({ initialData: "Name,Group\nZoe,x\nHidden,y\nAmy,x" });
	await user.selectOptions(screen.getByLabelText("Tabs from column"), "1");
	await user.click(screen.getByRole("button", { name: "x" }));
	await user.click(screen.getByRole("columnheader", { name: "Name" }));
	fireEvent.contextMenu(screen.getByRole("gridcell", { name: "Amy" }));
	await user.click(screen.getByRole("menuitem", { name: "Insert row below" }));
	const input = await screen.findByRole("textbox");
	expect(input).toHaveValue("");
	await user.type(input, "New");
	await user.keyboard("{Tab}");
	await user.click(screen.getByRole("button", { name: "Save" }));
	expect(onSave).toHaveBeenLastCalledWith("Name,Group\nZoe,x\nHidden,y\nAmy,x\nNew,x");
});

it("keeps toolbar controls inside a narrow pane with long column names", async () => {
	const { container } = renderApp({ initialData: `Name,${"Long column ".repeat(20)}\nAlice,x` });
	const pane = container.firstElementChild as HTMLElement;
	pane.style.width = "280px";
	const toolbar = screen.getByRole("group", { name: "Table actions" });
	await waitFor(() => expect(toolbar.getBoundingClientRect().width).toBeLessThanOrEqual(280));
	for (const control of Array.from(toolbar.querySelectorAll("button, select"))) {
		expect(control.getBoundingClientRect().right).toBeLessThanOrEqual(pane.getBoundingClientRect().right + 1);
	}
});

it("finds virtualized matches, keeps focus while stepping, and returns to the selected cell", async () => {
	const data = Array.from({ length: 1200 }, (_, i) => `${i},${i === 1199 ? "Last match" : i === 1 ? "First MATCH" : "other"}`);
	const { user, onSave } = renderApp({ initialData: ["Number,Text", ...data].join("\n"), autoSave: true });
	await user.click(await screen.findByRole("gridcell", { name: "0" }));
	await user.keyboard("{Control>}f{/Control}");
	const search = await screen.findByRole("searchbox");
	await user.type(search, "match");
	expect(screen.getByText("1 of 2")).toBeInTheDocument();
	await user.keyboard("{Enter}");
	const last = await screen.findByRole("gridcell", { name: "Last match" });
	await waitFor(() => expect(screen.getByRole("grid").scrollTop).toBeGreaterThan(30000));
	expect(search).toHaveFocus();
	expect(last).toHaveAttribute("aria-selected", "true");
	await user.keyboard("{Escape}");
	expect(last).toHaveFocus();
	expect(screen.queryByRole("searchbox")).toBeNull();
	expect(onSave).not.toHaveBeenCalled();
});

it("clears a right-clicked range as a single undoable action", async () => {
	const { user } = renderApp();
	await user.click(await screen.findByRole("gridcell", { name: "Alice" }));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");
	const inside = screen.getByRole("gridcell", { name: "25" });
	fireEvent.mouseDown(inside, { button: 2 });
	fireEvent.contextMenu(inside);
	await user.click(screen.getByRole("menuitem", { name: "Clear range" }));
	expect(screen.getAllByRole("gridcell").map(c => c.textContent)).toEqual(["", "", "NYC", "", "", "LA"]);
	await user.click(screen.getByRole("button", { name: "Undo" }));
	expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
	expect(screen.getByText("Alice")).toBeInTheDocument();
	expect(screen.getByText("25")).toBeInTheDocument();
});

it("edits a quoted multiline cell without flattening it or changing the surrounding file", async () => {
	const { user, onSave } = renderApp({ initialData: 'Name,Notes\nAlice,"one\r\ntwo"\nBob,keep' });
	await user.dblClick(await screen.findByRole("gridcell", { name: "one two" }));
	const editor = await screen.findByRole("textbox", { name: "Edit row 1, column 2" });
	expect(editor).toHaveValue("one\ntwo");
	await user.keyboard("{Control>}{End}{/Control}{Alt>}{Enter}{/Alt}three{Tab}");
	await user.click(screen.getByRole("button", { name: "Save" }));
	expect(onSave).toHaveBeenLastCalledWith('Name,Notes\nAlice,"one\r\ntwo\r\nthree"\nBob,keep');
});

it("selects the only match before Escape or a subsequent delete", async () => {
	const { user, onSave } = renderApp();
	const alice = await screen.findByRole("gridcell", { name: "Alice" });
	await user.click(alice);
	await user.keyboard("{Control>}f{/Control}bob");
	const bob = screen.getByRole("gridcell", { name: "Bob" });
	await waitFor(() => expect(bob).toHaveAttribute("aria-selected", "true"));
	expect(screen.getByRole("searchbox")).toHaveFocus();
	await user.click(alice);
	await user.click(screen.getByRole("button", { name: "Next match" }));
	await user.keyboard("{Escape}");
	expect(bob).toHaveFocus();
	await user.keyboard("{Delete}");
	await user.click(screen.getByRole("button", { name: "Save" }));
	expect(onSave).toHaveBeenLastCalledWith("Name,Age,City\nAlice,30,NYC\n,25,LA");
});

it("restores the active cell to view on Escape after extending a long range", async () => {
	const { user } = renderApp({ initialData: ["Name", ...Array.from({ length: 125 }, (_, i) => `entry${i}`)].join("\n") });
	const first = await screen.findByRole("gridcell", { name: "entry0" });
	await user.click(first);
	const grid = screen.getByRole("grid");
	for (let i = 0; i < 31; i++) fireEvent.keyDown(grid, { key: "ArrowDown", shiftKey: true });
	await waitFor(() => expect(grid.scrollTop).toBeGreaterThan(300));
	fireEvent.keyDown(grid, { key: "Escape" });
	await waitFor(() => expect(grid.scrollTop).toBe(0));
	expect(first).toHaveAttribute("aria-selected", "true");
});

it("keeps keyboard focus when tabbing out of a corner editor", async () => {
	const { user } = renderApp();
	await user.dblClick(await screen.findByRole("gridcell", { name: "LA" }));
	await user.keyboard("Paris{Tab}");
	await waitFor(() => expect(screen.getByRole("gridcell", { name: "Paris" })).toHaveFocus());
	await user.keyboard("{ArrowUp}");
	expect(screen.getByRole("gridcell", { name: "NYC" })).toHaveFocus();
	await user.dblClick(screen.getByRole("gridcell", { name: "Alice" }));
	await user.keyboard("{Shift>}{Tab}{/Shift}");
	await waitFor(() => expect(screen.getByRole("gridcell", { name: "Alice" })).toHaveFocus());
});

it("flushes a multiline edit on close while preserving mixed record endings", async () => {
	let flush!: () => Promise<void>;
	const { user, onSave } = renderApp({
		initialData: "Name,Age,City\r\nAlice,30,NYC\nBob,25,LA",
		onFlushReady: (fn) => { flush = fn; },
	});
	await user.dblClick(await screen.findByRole("gridcell", { name: "Alice" }));
	await user.keyboard("new{Alt>}{Enter}{/Alt}name");
	expect(screen.getByRole("textbox")).toHaveFocus();
	expect(onSave).not.toHaveBeenCalled();
	await act(() => flush());
	expect(onSave).toHaveBeenCalledExactlyOnceWith('Name,Age,City\r\n"new\nname",30,NYC\nBob,25,LA');
});

it("captures a focused draft before a sync event without forcing a manual save", async () => {
	let commit!: () => void;
	const onDirtyChange = vi.fn();
	const { user, onSave } = renderApp({ onCommitEditorReady: (fn) => { commit = fn; }, onDirtyChange });
	await user.dblClick(await screen.findByRole("gridcell", { name: "Alice" }));
	await user.keyboard("draft");
	act(commit);
	expect(onDirtyChange).toHaveBeenCalledWith(true, "Name,Age,City\ndraft,30,NYC\nBob,25,LA");
	expect(onSave).not.toHaveBeenCalled();
});
