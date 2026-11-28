import { useEffect, useRef, useState } from "react";

interface RenameColumnDialogProps {
	initialName: string;
	onCancel: () => void;
	onSave: (name: string) => void;
}

export function RenameColumnDialog({ initialName, onCancel, onSave }: RenameColumnDialogProps) {
	const [name, setName] = useState(initialName);
	const input = useRef<HTMLInputElement>(null);
	const submit = useRef<HTMLButtonElement>(null);

	useEffect(() => {
		const field = input.current!;
		field.focus();
		field.select();
		const owner = field.ownerDocument;
		function handleKey(event: KeyboardEvent) {
			if (event.key === "Escape") {
				event.preventDefault();
				onCancel();
			}
			if (event.key !== "Tab") return;
			if (event.shiftKey && owner.activeElement === field) {
				event.preventDefault();
				submit.current?.focus();
			} else if (!event.shiftKey && owner.activeElement === submit.current) {
				event.preventDefault();
				field.focus();
			}
		}
		owner.addEventListener("keydown", handleKey);
		return () => owner.removeEventListener("keydown", handleKey);
	}, [onCancel]);

	return (
		<div className="csv-modal-backdrop" onClick={onCancel}>
			<div className="csv-modal" role="dialog" aria-modal="true" aria-label="Rename column"
				onClick={(event) => event.stopPropagation()}>
				<form onSubmit={(event) => { event.preventDefault(); onSave(name); }}>
					<label className="csv-modal-label">
						Column name
						<input ref={input} type="text" value={name} onChange={(event) => setName(event.target.value)} />
					</label>
					<div className="csv-modal-actions">
						<button type="button" onClick={onCancel}>Cancel</button>
						<button ref={submit} type="submit" className="mod-cta">Save</button>
					</div>
				</form>
			</div>
		</div>
	);
}
