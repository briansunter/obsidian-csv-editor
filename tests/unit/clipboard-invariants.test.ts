import { describe, expect, it } from "vitest";
import { createRow, extractRangeAsTSV, parseTSV, type Row } from "../../src/clipboardUtils";

/** Build grid rows from a string matrix, then extract + re-parse the full range. */
function roundTrip(cells: string[][]): string[][] {
	const rows: Row[] = cells.map((row) => createRow(row));
	const range = {
		start: { idx: 0, rowIdx: 0 },
		end: { idx: Math.max(...cells.map((row) => row.length)) - 1, rowIdx: cells.length - 1 },
	};
	return parseTSV(extractRangeAsTSV(rows, range));
}

const TRICKY_CELLS = [
	"plain",
	"with\ttab",
	"with\nnewline",
	"with\rcarriage-return",
	'with "quotes"',
	'a\t"b"\nc\rd',
	"",
	" ",
	"trailing-space ",
	" leading-space",
	"comma,inside",
	"semicolon;inside",
	'""already-quoted""',
	'"',
	'"""',
	"unicode-名前-🎉",
];

describe("clipboard TSV invariants", () => {
	it("round-trips a single cell for every tricky value", () => {
		for (const value of TRICKY_CELLS) {
			expect(roundTrip([[value]]), `single cell ${JSON.stringify(value)}`).toEqual([[value]]);
		}
	});

	it("round-trips a single row of tricky values", () => {
		const row = TRICKY_CELLS.slice(0, 8);
		expect(roundTrip([row])).toEqual([row]);
	});

	it("round-trips a single column of tricky values", () => {
		const column = TRICKY_CELLS.slice(0, 6).map((value) => [value]);
		expect(roundTrip(column)).toEqual(column);
	});

	it("round-trips a rectangle mixing every tricky shape", () => {
		const matrix = [
			["a\t1", 'b"2', "c\n3"],
			["", "mid dle", "trail\t"],
			["\n", '"q"', "plain"],
		];
		expect(roundTrip(matrix)).toEqual(matrix);
	});

	it("preserves trailing blank cells inside a row", () => {
		expect(roundTrip([["a", "", ""]])).toEqual([["a", "", ""]]);
		expect(roundTrip([["", "", ""]])).toEqual([["", "", ""]]);
	});

	it("preserves leading blank cells inside a row", () => {
		expect(roundTrip([["", "", "a"]])).toEqual([["", "", "a"]]);
	});

	it("encodes an all-empty rectangle without collapsing structure", () => {
		expect(roundTrip([["", ""], ["", ""]])).toEqual([["", ""], ["", ""]]);
	});

	it("encodes plain values as bare tab-joined lines", () => {
		const rows = [createRow(["a", "b"]), createRow(["c", "d"])];
		const tsv = extractRangeAsTSV(rows, {
			start: { idx: 0, rowIdx: 0 },
			end: { idx: 1, rowIdx: 1 },
		});
		expect(tsv).toBe("a\tb\nc\td");
	});

	it("decode is stable: decode(encode(m)) re-encodes to the same TSV", () => {
		const matrix = [["x\ty", "z"], ["", 'q"q']];
		const rows = matrix.map((row) => createRow(row));
		const range = { start: { idx: 0, rowIdx: 0 }, end: { idx: 1, rowIdx: 1 } };
		const first = extractRangeAsTSV(rows, range);
		const decoded = parseTSV(first);
		const second = extractRangeAsTSV(
			decoded.map((row) => createRow(row)),
			range,
		);
		expect(second).toBe(first);
	});
});
