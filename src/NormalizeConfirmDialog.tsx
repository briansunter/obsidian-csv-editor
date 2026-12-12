import { useEffect, useRef } from "react";

interface NormalizeConfirmDialogProps {
	summary: string;
	onCancel: () => void;
	onConfirm: () => void;
}

/** One-time confirmation before a manual save rewrites malformed CSV. */
export function NormalizeConfirmDialog({ summary, onCancel, onConfirm }: NormalizeConfirmDialogProps) {
	const confirm = useRef<HTMLButtonElement>(null);

	useEffect(() => {
		const button = confirm.current!;
		button.focus();
		const owner = button.ownerDocument;
		function handleKey(event: KeyboardEvent) {
			if (event.key === "Escape") {
				event.preventDefault();
				onCancel();
			}
		}
		owner.addEventListener("keydown", handleKey);
		return () => owner.removeEventListener("keydown", handleKey);
	}, [onCancel]);

	return (
		<div className="csv-modal-backdrop" onClick={onCancel}>
			<div className="csv-modal" role="dialog" aria-modal="true" aria-label="Save and normalize formatting"
				onClick={(event) => event.stopPropagation()}>
				<p>{summary}</p>
				<div className="csv-modal-actions">
					<button type="button" onClick={onCancel}>Cancel</button>
					<button ref={confirm} type="button" className="mod-cta" onClick={onConfirm}>Save anyway</button>
				</div>
			</div>
		</div>
	);
}
