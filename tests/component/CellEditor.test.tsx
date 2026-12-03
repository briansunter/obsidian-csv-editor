import { fireEvent, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { RenderEditCellProps } from "react-data-grid";
import { CellEditor } from "../../src/CellEditor";
import type { Row } from "../../src/clipboardUtils";

it("commits when focus leaves and skips a duplicate commit after unmount", async () => {
	const onClose = vi.fn();
	const onRowChange = vi.fn();
	const props = { row: {}, column: { key: "lot" }, onClose, onRowChange } as unknown as RenderEditCellProps<Row>;
	const page = render(<CellEditor {...props} />);
	const input = page.getByRole("textbox") as HTMLInputElement;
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
