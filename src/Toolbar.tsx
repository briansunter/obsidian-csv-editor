import { useEffect, useState, type ReactNode } from "react";

export type SaveStatus = "idle" | "pending" | "saving" | "saved" | "error";

interface ToolbarProps {
	rowCount: number;
	columnCount: number;
	autoSave: boolean;
	saveStatus: SaveStatus;
	canRenameColumn: boolean;
	saveShortcut: string;
	onAddRow: () => void;
	onAddColumn: () => void;
	onRenameColumn: () => void;
	onSaveNow: () => void;
}

export function Toolbar({
	rowCount,
	columnCount,
	autoSave,
	saveStatus,
	canRenameColumn,
	saveShortcut,
	onAddRow,
	onAddColumn,
	onRenameColumn,
	onSaveNow,
}: ToolbarProps) {
	const saveLabel = autoSave ? "Save now" : "Save";
	return (
		<div className="csv-editor-toolbar" role="toolbar" aria-label="CSV editor actions">
			<div className="csv-editor-actions">
				<ToolbarButton onClick={onAddRow} icon={<PlusIcon />} label="Add row" />
				<ToolbarButton onClick={onAddColumn} icon={<ColumnIcon />} label="Add column" />
				<ToolbarButton
					onClick={onRenameColumn}
					icon={<PencilIcon />}
					label="Rename column"
					disabled={!canRenameColumn}
				/>
			</div>
			<div className="csv-editor-toolbar-meta">
				<SaveStatusBadge status={saveStatus} autoSave={autoSave} />
				<span className="csv-editor-stats" aria-label={`${rowCount} rows by ${columnCount} columns`}>
					{rowCount.toLocaleString()} × {columnCount.toLocaleString()}
				</span>
				<ToolbarButton
					onClick={onSaveNow}
					icon={<SaveIcon />}
					label={saveLabel}
					title={`${saveLabel} (${saveShortcut})`}
					primary
				/>
			</div>
		</div>
	);
}

interface ToolbarButtonProps {
	onClick: () => void;
	icon: ReactNode;
	label: string;
	title?: string;
	disabled?: boolean;
	primary?: boolean;
}

function ToolbarButton({ onClick, icon, label, title, disabled, primary }: ToolbarButtonProps) {
	const className = ["csv-toolbar-button"];
	if (primary) className.push("is-primary");
	return (
		<button
			type="button"
			className={className.join(" ")}
			onClick={onClick}
			disabled={disabled}
			tabIndex={-1}
			aria-label={label}
			title={title ?? label}
		>
			<span className="csv-toolbar-button-icon" aria-hidden="true">
				{icon}
			</span>
			<span className="csv-toolbar-button-label">{label}</span>
		</button>
	);
}

interface SaveStatusBadgeProps {
	status: SaveStatus;
	autoSave: boolean;
}

function SaveStatusBadge({ status, autoSave }: SaveStatusBadgeProps) {
	const [savedAt, setSavedAt] = useState<number | null>(null);

	useEffect(() => {
		if (status === "saved") {
			setSavedAt(Date.now());
		}
	}, [status]);

	const { tone, label } = describeStatus(status, autoSave);
	const title = status === "saved" && savedAt ? `Last saved at ${formatTime(savedAt)}` : label;

	return (
		<span className={`csv-save-status csv-save-status-${tone}`} role="status" title={title}>
			<span className="csv-save-status-dot" aria-hidden="true" />
			<span className="csv-save-status-label">{label}</span>
		</span>
	);
}

function describeStatus(status: SaveStatus, autoSave: boolean): { tone: string; label: string } {
	switch (status) {
		case "saving":
			return { tone: "active", label: "Saving…" };
		case "saved":
			return { tone: "success", label: "Saved" };
		case "pending":
			return { tone: "pending", label: autoSave ? "Auto-saving…" : "Unsaved changes" };
		case "error":
			return { tone: "error", label: "Save failed" };
		case "idle":
		default:
			return { tone: "idle", label: autoSave ? "Auto-save on" : "Manual save" };
	}
}

function formatTime(ts: number): string {
	const d = new Date(ts);
	return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function PlusIcon() {
	return (
		<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
			<line x1="12" y1="5" x2="12" y2="19" />
			<line x1="5" y1="12" x2="19" y2="12" />
		</svg>
	);
}

function ColumnIcon() {
	return (
		<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
			<rect x="4" y="3" width="6" height="18" rx="1" />
			<rect x="14" y="3" width="6" height="18" rx="1" />
		</svg>
	);
}

function PencilIcon() {
	return (
		<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
			<path d="M12 20h9" />
			<path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4Z" />
		</svg>
	);
}

function SaveIcon() {
	return (
		<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
			<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z" />
			<polyline points="17 21 17 13 7 13 7 21" />
			<polyline points="7 3 7 8 15 8" />
		</svg>
	);
}
