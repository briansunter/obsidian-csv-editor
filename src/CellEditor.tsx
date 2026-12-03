import type { RenderEditCellProps } from "react-data-grid";
import type { Row } from "./clipboardUtils";

function focusInput(input: HTMLInputElement | null): void {
	input?.focus();
	input?.select();
}

export function CellEditor({ row, column, onRowChange, onClose }: RenderEditCellProps<Row>) {
	return (
		<input
			className="rdg-text-editor csv-cell-input"
			ref={focusInput}
			value={String(row[column.key] ?? "")}
			onChange={(event) => onRowChange({ ...row, [column.key]: event.currentTarget.value })}
			onBlur={(event) => {
				const input = event.currentTarget;
				// A keyboard commit also blurs the input while the grid is removing it.
				// Only a blur that left the editor mounted needs its own commit.
				queueMicrotask(() => {
					if (input.isConnected && input.ownerDocument.activeElement !== input) onClose(true, false);
				});
			}}
		/>
	);
}
