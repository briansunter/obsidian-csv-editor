import { useContext, useLayoutEffect } from "react";
import type { RenderEditCellProps } from "react-data-grid";
import type { Row } from "./clipboardUtils";
import { EditorCommitContext } from "./editorCommit";

function focusInput(input: HTMLInputElement | null): void {
	input?.focus();
	input?.select();
}

export function CellEditor({ row, column, onRowChange, onClose }: RenderEditCellProps<Row>) {
	const commitRef = useContext(EditorCommitContext);
	// Expose a synchronous commit so a flush on close/quit includes the text
	// still buffered in this editor.
	useLayoutEffect(() => {
		if (!commitRef) return;
		const commit = () => onClose(true, false);
		commitRef.current = commit;
		return () => {
			if (commitRef.current === commit) commitRef.current = null;
		};
	}, [commitRef, onClose]);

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
