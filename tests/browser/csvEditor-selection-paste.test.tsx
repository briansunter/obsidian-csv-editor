import "../../styles.css";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CSVEditorApp from "../../src/CSVEditorApp";

/**
 * Strengthened assertions for selection + clipboard flows (additive).
 * The base browser suite fires these keys without asserting outcomes;
 * these tests pin the observable results: the selected rectangle, the
 * clipboard payload, and the exact cells a paste/cut affects.
 */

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

function mockClipboard(readTextValue = "") {
	const writeText = vi.fn().mockResolvedValue(undefined);
	Object.defineProperty(navigator, "clipboard", {
		value: { writeText, readText: vi.fn().mockResolvedValue(readTextValue) },
		writable: true,
		configurable: true,
	});
	return writeText;
}

afterEach(() => {
	cleanup();
});

describe("selection rectangle + clipboard (strengthened)", () => {
	it("Shift+ArrowRight then Shift+ArrowDown selects a 2x2 rectangle and Ctrl+C copies exactly those cells", async () => {
		const { user } = renderApp();
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		const writeText = mockClipboard();

		const cells = await screen.findAllByRole("gridcell");
		await user.click(cells[0]!);
		const grid = screen.getByRole("grid");
		fireEvent.keyDown(grid, { key: "ArrowRight", shiftKey: true });
		fireEvent.keyDown(grid, { key: "ArrowDown", shiftKey: true });

		// The rectangle covers Alice, 30, Bob, 25 — exactly 4 marked cells.
		await waitFor(() => expect(document.querySelectorAll(".cell-in-range")).toHaveLength(4));
		const marked = Array.from(document.querySelectorAll(".cell-in-range"), (el) => el.textContent).sort();
		expect(marked).toEqual(["25", "30", "Alice", "Bob"]);

		fireEvent.keyDown(grid, { key: "c", ctrlKey: true });
		await waitFor(() => expect(writeText).toHaveBeenCalledWith("Alice\t30\nBob\t25"));
	});

	it("Ctrl+V pastes clipboard TSV at the focused cell and saves the affected cells", async () => {
		const { user, onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		mockClipboard("PASTED1\tPASTED2");

		const cells = await screen.findAllByRole("gridcell");
		await user.click(cells[0]!);
		fireEvent.keyDown(screen.getByRole("grid"), { key: "v", ctrlKey: true });

		await waitFor(() => expect(onSave).toHaveBeenCalled(), { timeout: 5000 });
		const csv = onSave.mock.calls[onSave.mock.calls.length - 1]![0] as string;
		const lines = csv.trim().split("\n");
		expect(lines[0]).toBe("Name,Age,City");
		// Only the two focused columns of the first data row change.
		expect(lines[1]).toBe("PASTED1,PASTED2,NYC");
		expect(lines[2]).toBe("Bob,25,LA");
	});

	it("Ctrl+X cuts the focused cell: clipboard holds the value and the save clears that cell", async () => {
		const { user, onSave } = renderApp({ autoSave: true, autoSaveDelay: 0 });
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());
		const writeText = mockClipboard();

		const cells = await screen.findAllByRole("gridcell");
		await user.click(cells[0]!);
		fireEvent.keyDown(screen.getByRole("grid"), { key: "x", ctrlKey: true });

		await waitFor(() => expect(writeText).toHaveBeenCalledWith("Alice"), { timeout: 5000 });
		await waitFor(() => expect(onSave).toHaveBeenCalled(), { timeout: 5000 });
		const csv = onSave.mock.calls[onSave.mock.calls.length - 1]![0] as string;
		expect(csv).not.toContain("Alice");
		expect(csv.trim().split("\n")[1]).toBe(",30,NYC");
	});

	it("aborts a paste when the destination column identity is lost before the clipboard resolves", async () => {
		const { user, onSave } = renderApp({ autoSave: false });
		await waitFor(() => expect(screen.getByRole("grid")).toBeInTheDocument());

		let resolveRead!: (v: string) => void;
		Object.defineProperty(navigator, "clipboard", {
			value: {
				writeText: vi.fn().mockResolvedValue(undefined),
				readText: vi.fn(() => new Promise<string>((res) => { resolveRead = res; })),
			},
			writable: true,
			configurable: true,
		});

		// Focus the NYC cell (row 0, col 2 "City") and start a paste.
		const cells = await screen.findAllByRole("gridcell");
		await user.click(cells[2]!);
		fireEvent.keyDown(screen.getByRole("grid"), { key: "v", ctrlKey: true });

		// Delete the destination column before the clipboard resolves.
		fireEvent.contextMenu(cells[2]!);
		await user.click(screen.getByRole("menuitem", { name: "Delete column" }));

		resolveRead("P\tQ");
		await new Promise((r) => setTimeout(r, 50));

		// Paste aborted: two columns remain, no pasted content, nothing saved.
		const after = await screen.findAllByRole("gridcell");
		expect(after).toHaveLength(4);
		expect(document.body.textContent).not.toContain("P");
		expect(onSave).not.toHaveBeenCalled();
	});
});

it("extends the active sheet on paste and preserves its filter across undo and redo", async () => {
	const { user, onSave } = renderApp({ initialData: "Group,Name\nx,A\ny,B" });
	await user.selectOptions(screen.getByLabelText("Tabs from column"), "0");
	await user.click(screen.getByRole("button", { name: "x" }));
	mockClipboard("first\nsecond");
	await user.click(screen.getByRole("gridcell", { name: "A" }));
	const grid = screen.getByRole("grid", { name: "CSV table" });
	fireEvent.keyDown(grid, { key: "v", ctrlKey: true });
	await screen.findByRole("gridcell", { name: "second" });
	expect(screen.getByRole("status")).toHaveTextContent("2 of 3 rows");
	fireEvent.keyDown(grid, { key: "z", ctrlKey: true });
	expect(screen.getByRole("status")).toHaveTextContent("1 of 2 rows");
	fireEvent.keyDown(grid, { key: "z", ctrlKey: true, shiftKey: true });
	expect(screen.getByRole("button", { name: "x" })).toHaveAttribute("aria-pressed", "true");
	await user.click(screen.getByRole("button", { name: "Save" }));
	expect(onSave).toHaveBeenLastCalledWith("Group,Name\nx,first\ny,B\nx,second");
});
