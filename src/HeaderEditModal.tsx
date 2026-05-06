import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";

interface HeaderEditModalProps {
	initialValue: string;
	columnNumber: number;
	onSubmit: (value: string) => void;
	onCancel: () => void;
}

export function HeaderEditModal({ initialValue, columnNumber, onSubmit, onCancel }: HeaderEditModalProps) {
	const [value, setValue] = useState(initialValue);
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		const id = requestAnimationFrame(() => {
			inputRef.current?.focus();
			inputRef.current?.select();
		});
		return () => cancelAnimationFrame(id);
	}, []);

	useEffect(() => {
		const handleKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") onCancel();
		};
		document.addEventListener("keydown", handleKey);
		return () => document.removeEventListener("keydown", handleKey);
	}, [onCancel]);

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		onSubmit(value);
	};

	return createPortal(
		<div className="csv-modal-backdrop" onMouseDown={onCancel}>
			<div
				className="csv-modal"
				role="dialog"
				aria-modal="true"
				aria-label="Rename column"
				onMouseDown={(event) => event.stopPropagation()}
			>
				<form onSubmit={handleSubmit}>
					<div className="csv-modal-header">
						<h2 className="csv-modal-title">Rename column</h2>
						<p className="csv-modal-hint">Column {columnNumber}</p>
					</div>
					<label className="csv-modal-label">
						Column name
						<input
							ref={inputRef}
							type="text"
							value={value}
							placeholder={`Column ${columnNumber}`}
							onChange={(event) => setValue(event.target.value)}
						/>
					</label>
					<div className="csv-modal-actions">
						<button type="button" className="csv-modal-button" onClick={onCancel}>
							Cancel
						</button>
						<button type="submit" className="csv-modal-button is-primary">
							Save
						</button>
					</div>
				</form>
			</div>
		</div>,
		document.body,
	);
}
