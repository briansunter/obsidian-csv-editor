import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface ContextMenuPosition {
	x: number;
	y: number;
}

export interface ContextMenuAction {
	id: string;
	label: string;
	shortcut?: string;
	disabled?: boolean;
	onSelect: () => void;
}

export type ContextMenuSection = ContextMenuAction[];

interface ContextMenuProps {
	position: ContextMenuPosition;
	sections: ContextMenuSection[];
	onClose: () => void;
}

export function ContextMenu({ position, sections, onClose }: ContextMenuProps) {
	const ref = useRef<HTMLDivElement>(null);
	const [adjusted, setAdjusted] = useState<ContextMenuPosition>(position);

	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;

		const rect = el.getBoundingClientRect();
		const margin = 8;
		let { x, y } = position;

		if (x + rect.width + margin > window.innerWidth) {
			x = Math.max(margin, window.innerWidth - rect.width - margin);
		}
		if (y + rect.height + margin > window.innerHeight) {
			y = Math.max(margin, window.innerHeight - rect.height - margin);
		}

		setAdjusted({ x, y });
	}, [position]);

	useEffect(() => {
		const handleKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") onClose();
		};
		const handleClick = (event: MouseEvent) => {
			if (!ref.current?.contains(event.target as Node)) onClose();
		};
		document.addEventListener("keydown", handleKey);
		document.addEventListener("mousedown", handleClick);
		return () => {
			document.removeEventListener("keydown", handleKey);
			document.removeEventListener("mousedown", handleClick);
		};
	}, [onClose]);

	const visibleSections = sections.filter((section) => section.length > 0);

	return createPortal(
		<div
			ref={ref}
			role="menu"
			className="csv-context-menu"
			style={{ left: adjusted.x, top: adjusted.y }}
		>
			{visibleSections.map((section, sectionIdx) => (
				<div key={sectionIdx} className="csv-context-menu-section">
					{sectionIdx > 0 && <div className="csv-context-menu-separator" role="separator" />}
					{section.map((action) => (
						<button
							key={action.id}
							type="button"
							role="menuitem"
							className="csv-context-menu-item"
							disabled={action.disabled}
							onClick={() => {
								if (action.disabled) return;
								action.onSelect();
							}}
						>
							<span className="csv-context-menu-label">{action.label}</span>
							{action.shortcut && (
								<span className="csv-context-menu-shortcut">{action.shortcut}</span>
							)}
						</button>
					))}
				</div>
			))}
		</div>,
		document.body,
	);
}
