import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

interface CellMenuProps {
	x: number;
	y: number;
	children: ReactNode;
}

export function CellMenu({ x, y, children }: CellMenuProps) {
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		ref.current?.querySelector<HTMLButtonElement>("button:not([disabled])")?.focus();
	}, [x, y]);

	function navigate(event: KeyboardEvent<HTMLDivElement>) {
		const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not([disabled])"));
		const current = items.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLButtonElement);
		let next: number;
		switch (event.key) {
			case "ArrowDown": next = (current + 1) % items.length; break;
			case "ArrowUp": next = (current - 1 + items.length) % items.length; break;
			case "Home": next = 0; break;
			case "End": next = items.length - 1; break;
			default: return;
		}
		event.preventDefault();
		items[next]?.focus();
	}

	return (
		<div ref={ref} className="csv-context-menu" role="menu" aria-label="Cell actions"
			onKeyDown={navigate}
			style={{ transform: `translate(clamp(0px, ${x}px, calc(100vw - 100%)), clamp(0px, ${y}px, calc(100vh - 100%)))` }}>
			{children}
		</div>
	);
}
