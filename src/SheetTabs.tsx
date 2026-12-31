import { memo, useMemo, useState } from "react";

// A high-cardinality column (a timestamp, for example) can have one tab per
// record. Keep the initial DOM small and make any group reachable by name.
const PAGE_SIZE = 24;

function tabLabel(value: string): string {
	if (value === "") return "(empty)";
	if (value === "All" || value === "(empty)" || !value.trim()) return JSON.stringify(value);
	return value;
}

interface SheetTabsProps {
	counts: ReadonlyMap<string, number>;
	total: number;
	active: string | null;
	onChange: (value: string | null) => void;
}

export const SheetTabs = memo(function SheetTabs({ counts, total, active, onChange }: SheetTabsProps) {
	const [query, setQuery] = useState("");
	const [limit, setLimit] = useState(PAGE_SIZE);
	const matches = useMemo(() => {
		const values = Array.from(counts.keys());
		const needle = query.toLowerCase();
		return needle ? values.filter((value) => tabLabel(value).toLowerCase().includes(needle)) : values;
	}, [counts, query]);
	const visible = matches.slice(0, limit);
	if (active !== null && !visible.includes(active)) visible.unshift(active);

	function filter(text: string) {
		setQuery(text);
		setLimit(PAGE_SIZE);
	}

	return (
		<div className="csv-sheet-tabs" role="group" aria-label="Sheet tabs">
			<button type="button" className={active === null ? "is-active" : ""} aria-pressed={active === null}
				onClick={() => { filter(""); onChange(null); }}>
				All<span aria-hidden="true">{total}</span>
			</button>
			{(counts.size > PAGE_SIZE || query) && (
				<input type="search" aria-label="Find tab" placeholder="Find tab" value={query}
					onChange={(event) => filter(event.currentTarget.value)}
					onKeyDown={(event) => {
						if (event.nativeEvent.isComposing) return;
						if (event.key === "Escape") {
							event.preventDefault();
							filter("");
						} else if (event.key === "Enter" && matches.length) {
							event.preventDefault();
							onChange(matches[0]!);
						}
					}} />
			)}
			<div className="csv-tab-list">
				{visible.map((value) => (
					<button key={value} type="button" title={tabLabel(value)} className={active === value ? "is-active" : ""}
						aria-pressed={active === value} onClick={() => onChange(value)}>
						{tabLabel(value)}<span aria-hidden="true">{counts.get(value)}</span>
					</button>
				))}
				{!matches.length && query && <span aria-live="polite">No matching tabs</span>}
				{matches.length > limit && (
					<button type="button" onClick={() => setLimit(limit + PAGE_SIZE)}>Show more</button>
				)}
			</div>
		</div>
	);
});
