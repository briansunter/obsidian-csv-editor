import { useContext, useLayoutEffect } from "react";
import type { RenderEditCellProps } from "react-data-grid";
import type { Row } from "./clipboardUtils";
import { EditorCommitContext } from "./editorCommit";

function focusInput(input: HTMLTextAreaElement | null): void {
	input?.focus();
	input?.select();
}

// Textareas always expose LF. Keep the cell's existing line separators when
// editing its text, including CRLF inside an otherwise LF-delimited file.
function restoreLineBreaks(input: HTMLTextAreaElement, previous: string): string {
	const text = input.value;
	if (!previous.includes("\r")) return text;
	const before = previous.replace(/\r\n?/g, "\n");
	// Compare around the caret so deleting a break doesn't renumber the
	// separators in the unchanged suffix, even across repeated blank lines.
	let left = 0;
	while (left < input.selectionStart && text[left] === before[left]) left++;
	let right = 0;
	while (right < text.length - left && right < before.length - left &&
		text[text.length - 1 - right] === before[before.length - 1 - right]) right++;
	const endings = previous.match(/\r\n?|\n/g)!;
	const newEnd = text.length - right;
	const firstUnchanged = endings.length - (text.slice(newEnd).match(/\n/g)?.length ?? 0);
	let suffix = firstUnchanged;
	let prefix = 0;
	return text.replace(/\n/g, (_, offset: number) => {
		if (offset >= newEnd) return endings[suffix++]!;
		return prefix < firstUnchanged ? endings[prefix++]! : endings[0];
	});
}

export function CellEditor({ row, column, rowIdx, onRowChange, onClose }: RenderEditCellProps<Row>) {
	const value = row[column.key] ?? "";
	function update(input: HTMLTextAreaElement) {
		onRowChange({ ...row, [column.key]: restoreLineBreaks(input, value) });
	}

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
		<textarea
			className="rdg-text-editor csv-cell-input"
			aria-label={`Edit row ${rowIdx + 1}, column ${column.idx + 1}`}
			title="Alt+Enter for a new line"
			rows={1}
			ref={focusInput}
			value={value.replace(/\r\n?/g, "\n")}
			onChange={(event) => update(event.currentTarget)}
			onKeyDown={(event) => {
				// Let the IME finish composing before interpreting navigation keys.
				if (event.nativeEvent.isComposing) {
					event.stopPropagation();
				} else if (event.key === "Enter" && event.altKey) {
					event.preventDefault();
					event.stopPropagation();
					const input = event.currentTarget;
					input.setRangeText("\n", input.selectionStart, input.selectionEnd, "end");
					update(input);
				}
			}}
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
