import { fireEvent, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { RenderEditCellProps } from "react-data-grid";
import { CellEditor } from "../../src/CellEditor";
import { EditorCommitContext } from "../../src/editorCommit";
import type { Row } from "../../src/clipboardUtils";

it("commits when focus leaves and skips a duplicate commit after unmount", async () => {
	const onClose = vi.fn();
	const onRowChange = vi.fn();
	const props = { row: {}, column: { key: "lot" }, onClose, onRowChange } as unknown as RenderEditCellProps<Row>;
	const page = render(<CellEditor {...props} />);
	const input = page.getByRole("textbox") as HTMLTextAreaElement;
	expect(input.value).toBe("");
	fireEvent.change(input, { target: { value: "Gedeb" } });
	expect(onRowChange).toHaveBeenCalledWith({ lot: "Gedeb" });
	input.blur();
	await Promise.resolve();
	expect(onClose).toHaveBeenCalledWith(true, false);
	input.focus();
	input.blur();
	page.unmount();
	await Promise.resolve();
	expect(onClose).toHaveBeenCalledTimes(1);
});

it("exposes a synchronous commit for the open editor and clears it on unmount", () => {
	const onClose = vi.fn();
	const props = { row: {}, column: { key: "lot" }, onClose, onRowChange: vi.fn() } as unknown as RenderEditCellProps<Row>;
	const commitRef = { current: null as (() => void) | null };
	const page = render(
		<EditorCommitContext.Provider value={commitRef}>
			<CellEditor {...props} />
		</EditorCommitContext.Provider>,
	);
	expect(commitRef.current).toBeTypeOf("function");
	commitRef.current!();
	expect(onClose).toHaveBeenCalledWith(true, false);
	page.unmount();
	expect(commitRef.current).toBeNull();
});

it("keeps embedded line breaks, inserts new ones and lets composition finish", () => {
	const onRowChange = vi.fn();
	const onKeyDown = vi.fn();
	const props = {
		row: { name: "a\r\nb\rc" }, column: { idx: 2, key: "name" }, rowIdx: 1, onRowChange, onClose: vi.fn(),
	} as unknown as RenderEditCellProps<Row>;
	const page = render(<div onKeyDown={onKeyDown}><CellEditor {...props} /></div>);
	const input = page.getByRole("textbox", { name: "Edit row 2, column 3" }) as HTMLTextAreaElement;
	expect(input.value).toBe("a\nb\nc");
	fireEvent.keyDown(input, { key: "Enter", isComposing: true });
	expect(onKeyDown).not.toHaveBeenCalled();
	input.setSelectionRange(5, 5);
	fireEvent.keyDown(input, { key: "Enter", altKey: true });
	expect(onRowChange).toHaveBeenCalledWith({ name: "a\r\nb\rc\r\n" });
	fireEvent.keyDown(input, { key: "Enter" });
	expect(onKeyDown).toHaveBeenCalledOnce();
	page.unmount();
});

it("preserves the suffix when deleting a break with different line endings", () => {
	const onRowChange = vi.fn();
	const props = {
		row: { name: "a\r\nb\nc" }, column: { idx: 2, key: "name" }, rowIdx: 1, onRowChange, onClose: vi.fn(),
	} as unknown as RenderEditCellProps<Row>;
	const page = render(<CellEditor {...props} />);
	const input = page.getByRole("textbox") as HTMLTextAreaElement;
	fireEvent.change(input, { target: { value: "ab\nc", selectionStart: 1 } });
	expect(onRowChange).toHaveBeenCalledWith({ name: "ab\nc" });
	page.unmount();
});
