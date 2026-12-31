import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { DataGridHandle } from "react-data-grid";
import { getRowFieldCount, type Row } from "./clipboardUtils";
import { ToolbarIcon } from "./ToolbarIcon";

/** Use display order and include virtualized cells. Store one number per hit. */
function matchingCells(rows: Row[], width: number, needle: string) {
	const hits: number[] = [];
	if (needle === "") return hits;
	for (let r = 0; r < rows.length; r++) {
		const row = rows[r]!;
		const count = getRowFieldCount(row);
		for (let c = 0; c < count; c++) {
			if (row[`col${c}`]!.toLowerCase().includes(needle)) hits.push(r * width + c);
		}
	}
	return hits;
}

function revealMatch(grid: DataGridHandle | null, hit: number | undefined, width: number) {
	if (hit === undefined) return;
	const position = { rowIdx: Math.floor(hit / width), idx: hit % width };
	grid?.selectCell(position, { shouldFocusCell: false });
	grid?.scrollToCell(position);
}

// Run layout effects on the grid's parent. The grid refreshes its imperative
// handle on each render, so an earlier sibling cannot safely read it here.
export function useSheetFind(grid: RefObject<DataGridHandle | null>, rows: Row[], width: number) {
	const [query, setQuery] = useState<string | null>(null);
	const [cursor, setCursor] = useState(0);
	const needle = query?.toLowerCase() ?? "";
	const hits = useMemo(() => matchingCells(rows, width, needle), [rows, width, needle]);
	const index = Math.min(cursor, hits.length - 1);
	const hit = hits[index];
	const input = useRef<HTMLInputElement>(null);
	const button = useRef<HTMLButtonElement>(null);
	const isOpen = query !== null;

	const open = useCallback(() => {
		setQuery((current) => current ?? "");
		input.current?.focus();
		input.current?.select();
	}, []);

	function close() {
		setQuery(null);
		setCursor(0);
		const active = grid.current?.element?.querySelector<HTMLElement>('[role="gridcell"][aria-selected="true"]');
		(active ?? button.current)?.focus();
	}

	useLayoutEffect(() => {
		if (isOpen) input.current?.focus();
	}, [isOpen]);

	useLayoutEffect(() => {
		// Changes outside the bar must never steal focus or commit the editor.
		const field = input.current;
		if (field && field.ownerDocument.activeElement === field) revealMatch(grid.current, hit, width);
	}, [grid, hit, width, needle]);

	function move(delta: number) {
		input.current?.focus();
		if (!hits.length) return;
		const next = (index + delta + hits.length) % hits.length;
		if (next === index) revealMatch(grid.current, hit, width);
		else setCursor(next);
	}

	const bar = isOpen && (
		<div role="search" aria-label="Find in sheet" className="csv-find" onKeyDown={(event) => {
			if (event.key === "Escape" && !event.nativeEvent.isComposing) {
				event.preventDefault();
				event.stopPropagation();
				close();
			}
		}}>
			<input type="search" ref={input} aria-label="Find in sheet" placeholder="Find in sheet"
				value={query} spellCheck={false} onFocus={() => revealMatch(grid.current, hit, width)} onChange={(event) => {
					setCursor(0);
					setQuery(event.currentTarget.value);
				}}
				onKeyDown={(event) => {
					if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
					event.preventDefault();
					move(event.shiftKey ? -1 : 1);
				}} />
			<span className="csv-find-count" aria-live="polite">
				{needle && (hits.length ? `${index + 1} of ${hits.length}` : "No matches")}
			</span>
			<button type="button" className="csv-icon-button" title="Previous match (Shift+Enter)" aria-label="Previous match"
				disabled={!hits.length} onClick={() => move(-1)}><ToolbarIcon name="up" /></button>
			<button type="button" className="csv-icon-button" title="Next match (Enter)" aria-label="Next match"
				disabled={!hits.length} onClick={() => move(1)}><ToolbarIcon name="down" /></button>
			<button type="button" className="csv-icon-button" title="Close find (Esc)" aria-label="Close find"
				onClick={close}><ToolbarIcon name="close" /></button>
		</div>
	);

	return { needle, isOpen, open, close, button, bar };
}
