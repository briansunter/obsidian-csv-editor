import { compareCellValues } from "../../src/gridUtils";
import { describe, expect, it } from "vitest";
import { createRow, getRowFieldCount, ROW_ID_KEY } from "../../src/clipboardUtils";
import {
	getCellPositionFromElement,
	getMaxRowLength,
	getNextTabPosition,
	objectsToRows,
	objectsToRowsWithFieldCounts,
	rebuildRow,
	remapSortKeys,
} from "../../src/gridUtils";

describe("getMaxRowLength", () => {
	it("returns 0 for empty array", () => {
		expect(getMaxRowLength([])).toBe(0);
	});

	it("returns length of longest row", () => {
		expect(getMaxRowLength([["a"], ["b", "c", "d"], ["e", "f"]])).toBe(3);
	});

	it("handles all rows same length", () => {
		expect(getMaxRowLength([["a", "b"], ["c", "d"]])).toBe(2);
	});

	it("handles single row", () => {
		expect(getMaxRowLength([["a", "b", "c"]])).toBe(3);
	});

	it("handles row with zero elements", () => {
		expect(getMaxRowLength([[]])).toBe(0);
	});
});

describe("getNextTabPosition", () => {
	it("returns current when rowCount=0", () => {
		const pos = { idx: 0, rowIdx: 0 };
		expect(getNextTabPosition(0, 3, pos, false)).toEqual(pos);
	});

	it("returns current when columnCount=0", () => {
		const pos = { idx: 0, rowIdx: 0 };
		expect(getNextTabPosition(3, 0, pos, false)).toEqual(pos);
	});

	it("moves to next column in same row", () => {
		expect(getNextTabPosition(5, 3, { idx: 1, rowIdx: 0 }, false)).toEqual({ idx: 2, rowIdx: 0 });
	});

	it("wraps to next row when at last column (forward)", () => {
		expect(getNextTabPosition(5, 3, { idx: 2, rowIdx: 1 }, false)).toEqual({ idx: 0, rowIdx: 2 });
	});

	it("stays at last column when at last row and last column (forward)", () => {
		expect(getNextTabPosition(3, 3, { idx: 2, rowIdx: 2 }, false)).toEqual({ idx: 2, rowIdx: 2 });
	});

	it("moves to previous column (backward)", () => {
		expect(getNextTabPosition(5, 3, { idx: 2, rowIdx: 1 }, true)).toEqual({ idx: 1, rowIdx: 1 });
	});

	it("wraps to previous row last column (backward)", () => {
		expect(getNextTabPosition(5, 3, { idx: 0, rowIdx: 2 }, true)).toEqual({ idx: 2, rowIdx: 1 });
	});

	it("stays at first column when at first row first column (backward)", () => {
		expect(getNextTabPosition(5, 3, { idx: 0, rowIdx: 0 }, true)).toEqual({ idx: 0, rowIdx: 0 });
	});

	it("wraps forward from last col to next row first col at row boundary", () => {
		expect(getNextTabPosition(3, 4, { idx: 3, rowIdx: 0 }, false)).toEqual({ idx: 0, rowIdx: 1 });
	});
});

describe("rebuildRow", () => {
	it("rebuilds row with resolver function", () => {
		const original = createRow(["a", "b", "c"]);
		const rebuilt = rebuildRow(original, 3, (i) => `new${i}`);
		expect(rebuilt.col0).toBe("new0");
		expect(rebuilt.col1).toBe("new1");
		expect(rebuilt.col2).toBe("new2");
	});

	it("preserves the row ID", () => {
		const original = createRow(["a", "b"]);
		const rebuilt = rebuildRow(original, 2, (i) => String(i));
		expect(rebuilt[ROW_ID_KEY]).toBe(original[ROW_ID_KEY]);
	});

	it("handles zero columns", () => {
		const original = createRow(["a"]);
		const rebuilt = rebuildRow(original, 0, (_i) => "x");
		expect(rebuilt[ROW_ID_KEY]).toBe(original[ROW_ID_KEY]);
		expect(rebuilt.col0).toBeUndefined();
	});

	it("handles column count increase", () => {
		const original = createRow(["a", "b"]);
		const rebuilt = rebuildRow(original, 4, (i) => original[`col${i}`] ?? "");
		expect(rebuilt.col2).toBe("");
		expect(rebuilt.col3).toBe("");
	});
});

describe("objectsToRows", () => {
	it("converts rows to 2D array", () => {
		const rows = [createRow(["a", "b"]), createRow(["c", "d"])];
		expect(objectsToRows(rows, 2)).toEqual([["a", "b"], ["c", "d"]]);
	});

	it("handles empty rows array", () => {
		expect(objectsToRows([], 3)).toEqual([]);
	});

	it("pads missing columns with empty string", () => {
		const rows = [createRow(["a"])];
		expect(objectsToRows(rows, 3)).toEqual([["a", "", ""]]);
	});

	it("respects colCount to limit columns", () => {
		const rows = [createRow(["a", "b", "c"])];
		expect(objectsToRows(rows, 2)).toEqual([["a", "b"]]);
	});

	it("handles colCount=0", () => {
		const rows = [createRow(["a"])];
		expect(objectsToRows(rows, 0)).toEqual([[]]);
	});

	it("preserves jagged row field counts for serialization", () => {
		const rows = [createRow(["a", "b"]), createRow(["c", "d", "e"])];
		expect(objectsToRowsWithFieldCounts(rows, 3)).toEqual([
			["a", "b"],
			["c", "d", "e"],
		]);
	});

	it("clamps preserved field counts to the current grid width", () => {
		const rows = [createRow(["a", "b", "c"]), createRow(["d"])];
		expect(objectsToRowsWithFieldCounts(rows, 2)).toEqual([["a", "b"], ["d"]]);
	});

	it("renders an absent cell as empty when metadata still includes it", () => {
		const row = createRow(["a", "b"]);
		delete row.col1;
		expect(objectsToRowsWithFieldCounts([row], 2)).toEqual([["a", ""]]);
	});

	it("falls back to the grid width when row metadata is absent", () => {
		const row = { __csvEditorRowId: "row-1", col0: "a" } as ReturnType<typeof createRow>;
		expect(objectsToRowsWithFieldCounts([row], 2)).toEqual([["a", ""]]);
	});
});

describe("getCellPositionFromElement", () => {
	it("returns null when element has no gridcell/columnheader ancestor", () => {
		const el = document.createElement("div");
		expect(getCellPositionFromElement(el)).toBeNull();
	});

	it("returns null when gridcell has no aria-rowindex ancestor", () => {
		const cell = document.createElement("div");
		cell.setAttribute("role", "gridcell");
		cell.setAttribute("aria-colindex", "2");
		document.body.appendChild(cell);
		expect(getCellPositionFromElement(cell)).toBeNull();
		document.body.removeChild(cell);
	});

	it("returns position for a valid gridcell", () => {
		const row = document.createElement("div");
		row.setAttribute("aria-rowindex", "3");
		const cell = document.createElement("div");
		cell.setAttribute("role", "gridcell");
		cell.setAttribute("aria-colindex", "2");
		row.appendChild(cell);
		document.body.appendChild(row);

		expect(getCellPositionFromElement(cell)).toEqual({ idx: 1, rowIdx: 1 });
		document.body.removeChild(row);
	});

	it("returns null for a columnheader (header clicks are not data cells)", () => {
		const row = document.createElement("div");
		row.setAttribute("aria-rowindex", "1");
		const cell = document.createElement("div");
		cell.setAttribute("role", "columnheader");
		cell.setAttribute("aria-colindex", "1");
		row.appendChild(cell);
		document.body.appendChild(row);

		expect(getCellPositionFromElement(cell)).toBeNull();
		document.body.removeChild(row);
	});

	it("returns null for a gridcell in the header row (aria-rowindex 1)", () => {
		const row = document.createElement("div");
		row.setAttribute("aria-rowindex", "1");
		const cell = document.createElement("div");
		cell.setAttribute("role", "gridcell");
		cell.setAttribute("aria-colindex", "2");
		row.appendChild(cell);
		document.body.appendChild(row);

		expect(getCellPositionFromElement(cell)).toBeNull();
		document.body.removeChild(row);
	});

	it("finds cell from a nested child element", () => {
		const row = document.createElement("div");
		row.setAttribute("aria-rowindex", "2");
		const cell = document.createElement("div");
		cell.setAttribute("role", "gridcell");
		cell.setAttribute("aria-colindex", "3");
		const inner = document.createElement("span");
		cell.appendChild(inner);
		row.appendChild(cell);
		document.body.appendChild(row);

		expect(getCellPositionFromElement(inner)).toEqual({ idx: 2, rowIdx: 0 });
		document.body.removeChild(row);
	});

	it("returns null when aria-colindex is non-numeric", () => {
		const row = document.createElement("div");
		row.setAttribute("aria-rowindex", "2");
		const cell = document.createElement("div");
		cell.setAttribute("role", "gridcell");
		cell.setAttribute("aria-colindex", "not-a-number");
		row.appendChild(cell);
		document.body.appendChild(row);
		expect(getCellPositionFromElement(cell)).toBeNull();
		document.body.removeChild(row);
	});

	it("returns null when indices are out of data bounds", () => {
		const row = document.createElement("div");
		row.setAttribute("aria-rowindex", "0");
		const cell = document.createElement("div");
		cell.setAttribute("role", "gridcell");
		cell.setAttribute("aria-colindex", "0");
		row.appendChild(cell);
		document.body.appendChild(row);
		expect(getCellPositionFromElement(cell)).toBeNull();
		document.body.removeChild(row);
	});
});

describe("rebuildRow field-count preservation", () => {
	it("preserves a narrower declared field count instead of forcing colCount", () => {
		const original = createRow(["a", "b"]);
		const rebuilt = rebuildRow(original, 4, (i) => original[`col${i}`] ?? "");
		expect(getRowFieldCount(rebuilt)).toBe(2);
		expect(rebuilt.col2).toBe("");
		expect(rebuilt.col3).toBe("");
	});

	it("uses opts.fieldCount for an explicit expand", () => {
		const original = createRow(["a", "b"]);
		const rebuilt = rebuildRow(original, 4, (i) => original[`col${i}`] ?? "", { fieldCount: 4 });
		expect(getRowFieldCount(rebuilt)).toBe(4);
	});

	it("clamps preserved counts to colCount", () => {
		const original = createRow(["a", "b", "c"]);
		const rebuilt = rebuildRow(original, 2, (i) => original[`col${i}`] ?? "");
		expect(getRowFieldCount(rebuilt)).toBe(2);
	});
});

describe("remapSortKeys", () => {
	it("shifts keys at/after an insert index up by one", () => {
		expect(
			remapSortKeys(
				[{ columnKey: "col1", direction: "ASC" }, { columnKey: "col0", direction: "DESC" }],
				{ type: "insert", index: 1 },
			),
		).toEqual([
			{ columnKey: "col2", direction: "ASC" },
			{ columnKey: "col0", direction: "DESC" },
		]);
	});

	it("drops the sort on a deleted column and shifts later keys down", () => {
		expect(
			remapSortKeys(
				[
					{ columnKey: "col0", direction: "ASC" },
					{ columnKey: "col1", direction: "DESC" },
					{ columnKey: "col2", direction: "ASC" },
				],
				{ type: "delete", index: 1 },
			),
		).toEqual([
			{ columnKey: "col0", direction: "ASC" },
			{ columnKey: "col1", direction: "ASC" },
		]);
	});

	it("passes non-colN keys through untouched", () => {
		expect(remapSortKeys([{ columnKey: "name", direction: "ASC" }], { type: "insert", index: 0 })).toEqual([
			{ columnKey: "name", direction: "ASC" },
		]);
	});
});

describe("compareCellValues", () => {
	const sorted = (values: string[]) => [...values].sort(compareCellValues);
	it("sorts decimals, negatives and exponents numerically", () => {
		expect(sorted(["10.25", "10.5", "-3", "2", "1e3", ".5"])).toEqual(["-3", ".5", "2", "10.25", "10.5", "1e3"]);
	});
	it("is transitive for columns that mix numbers and text, numbers first", () => {
		for (const values of [["-10", "-2", "-5a"], ["10.25", "10.5", "10.9a"]]) {
			const forward = sorted(values);
			expect(sorted([...values].reverse())).toEqual(forward);
		}
		expect(sorted(["b", "2", "a", "10"])).toEqual(["2", "10", "a", "b"]);
	});

	it("treats overflowing numbers as text so the order stays antisymmetric", () => {
		expect(Math.sign(compareCellValues("1e309", "1e310"))).toBe(-Math.sign(compareCellValues("1e310", "1e309")));
	});

	it("sorts text naturally and case-insensitively, with a stable tie-break", () => {
		expect(sorted(["item10", "Item2", "item1"])).toEqual(["item1", "Item2", "item10"]);
		expect(compareCellValues("a", "A")).not.toBe(0);
		expect(compareCellValues("x", "x")).toBe(0);
	});
});
