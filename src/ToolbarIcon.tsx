const paths = {
	find: "M20 20l-5-5 M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0",
	up: "M6 15l6-6 6 6",
	down: "M6 9l6 6 6-6",
	close: "M6 6l12 12 M18 6 6 18",
	undo: "M9 4 4 9l5 5 M4 9h10a6 6 0 0 1 0 12h-2",
	redo: "m15 4 5 5-5 5 M20 9H10a6 6 0 0 0 0 12h2",
};

export function ToolbarIcon({ name }: { name: keyof typeof paths }) {
	return (
		<svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true"
			stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
			<path d={paths[name]} />
		</svg>
	);
}
