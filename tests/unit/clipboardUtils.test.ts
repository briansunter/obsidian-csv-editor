import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ROW_ID_KEY,
	createRow,
	decodeClipboardMatrix,
	encodeClipboardMatrix,
	extractRangeAsTSV,
	getRowFieldCount,
	getRowId,
	isInRange,
	makeEmptyRow,
	normalizeRange,
	parseTSV,
	quoteTSVCell,
	readClipboard,
	readClipboardText,
	writeClipboard,
	type Position,
	type SelectionRange,
} from "../../src/clipboardUtils";

describe("createRow", () => {
	it("creates a row with given cells", () => {
		const row = createRow(["a", "b", "c"]);
		expect(row.col0).toBe("a");
		expect(row.col1).toBe("b");
		expect(row.col2).toBe("c");
		expect(row[ROW_ID_KEY]).toBeDefined();
	});

	it("pads missing cells with empty strings when colCount > cells.length", () => {
		const row = createRow(["a"], 3);
		expect(row.col0).toBe("a");
		expect(row.col1).toBe("");
		expect(row.col2).toBe("");
	});

	it("assigns unique IDs to each row", () => {
		const row1 = createRow(["x"]);
		const row2 = createRow(["x"]);
		expect(row1[ROW_ID_KEY]).not.toBe(row2[ROW_ID_KEY]);
	});

	it("creates row with empty cells when given empty array", () => {
		const row = createRow([], 2);
		expect(row.col0).toBe("");
		expect(row.col1).toBe("");
	});
});

describe("getRowId", () => {
	it("returns the row ID", () => {
		const row = createRow(["a"]);
		expect(getRowId(row)).toBe(row[ROW_ID_KEY]);
	});
});

describe("getRowFieldCount", () => {
	it("returns zero for rows without serialization metadata", () => {
		const row = { [ROW_ID_KEY]: "row-1" } as ReturnType<typeof createRow>;
		expect(getRowFieldCount(row)).toBe(0);
	});
});

describe("normalizeRange", () => {
	it("normalizes when start > end", () => {
		const a: Position = { idx: 3, rowIdx: 5 };
		const b: Position = { idx: 1, rowIdx: 2 };
		const range = normalizeRange(a, b);
		expect(range.start).toEqual({ idx: 1, rowIdx: 2 });
		expect(range.end).toEqual({ idx: 3, rowIdx: 5 });
	});

	it("normalizes when start < end", () => {
		const a: Position = { idx: 1, rowIdx: 2 };
		const b: Position = { idx: 3, rowIdx: 5 };
		const range = normalizeRange(a, b);
		expect(range.start).toEqual({ idx: 1, rowIdx: 2 });
		expect(range.end).toEqual({ idx: 3, rowIdx: 5 });
	});

	it("handles equal positions", () => {
		const a: Position = { idx: 2, rowIdx: 3 };
		const b: Position = { idx: 2, rowIdx: 3 };
		const range = normalizeRange(a, b);
		expect(range.start).toEqual({ idx: 2, rowIdx: 3 });
		expect(range.end).toEqual({ idx: 2, rowIdx: 3 });
	});

	it("handles mixed direction (row forward, col backward)", () => {
		const a: Position = { idx: 5, rowIdx: 1 };
		const b: Position = { idx: 2, rowIdx: 4 };
		const range = normalizeRange(a, b);
		expect(range.start).toEqual({ idx: 2, rowIdx: 1 });
		expect(range.end).toEqual({ idx: 5, rowIdx: 4 });
	});
});

describe("isInRange", () => {
	const range: SelectionRange = {
		start: { idx: 1, rowIdx: 1 },
		end: { idx: 3, rowIdx: 3 },
	};

	it("returns true for position inside range", () => {
		expect(isInRange({ idx: 2, rowIdx: 2 }, range)).toBe(true);
	});

	it("returns true for position at range start", () => {
		expect(isInRange({ idx: 1, rowIdx: 1 }, range)).toBe(true);
	});

	it("returns true for position at range end", () => {
		expect(isInRange({ idx: 3, rowIdx: 3 }, range)).toBe(true);
	});

	it("returns false for position outside column range", () => {
		expect(isInRange({ idx: 0, rowIdx: 2 }, range)).toBe(false);
		expect(isInRange({ idx: 4, rowIdx: 2 }, range)).toBe(false);
	});

	it("returns false for position outside row range", () => {
		expect(isInRange({ idx: 2, rowIdx: 0 }, range)).toBe(false);
		expect(isInRange({ idx: 2, rowIdx: 4 }, range)).toBe(false);
	});
});

describe("extractRangeAsTSV", () => {
	const rows = [
		createRow(["a", "b", "c"]),
		createRow(["d", "e", "f"]),
		createRow(["g", "h", "i"]),
	];

	it("extracts a single cell", () => {
		const range: SelectionRange = {
			start: { idx: 0, rowIdx: 0 },
			end: { idx: 0, rowIdx: 0 },
		};
		expect(extractRangeAsTSV(rows, range)).toBe("a");
	});

	it("extracts a single row", () => {
		const range: SelectionRange = {
			start: { idx: 0, rowIdx: 0 },
			end: { idx: 2, rowIdx: 0 },
		};
		expect(extractRangeAsTSV(rows, range)).toBe("a\tb\tc");
	});

	it("extracts a single column", () => {
		const range: SelectionRange = {
			start: { idx: 1, rowIdx: 0 },
			end: { idx: 1, rowIdx: 2 },
		};
		expect(extractRangeAsTSV(rows, range)).toBe("b\ne\nh");
	});

	it("extracts a rectangular block", () => {
		const range: SelectionRange = {
			start: { idx: 0, rowIdx: 0 },
			end: { idx: 1, rowIdx: 1 },
		};
		expect(extractRangeAsTSV(rows, range)).toBe("a\tb\nd\te");
	});

	it("returns quoted empty string for out-of-bounds access (single empty cell encodes as `\"\"`)", () => {
		const range: SelectionRange = {
			start: { idx: 5, rowIdx: 0 },
			end: { idx: 5, rowIdx: 0 },
		};
		expect(extractRangeAsTSV(rows, range)).toBe('""');
	});
});

describe("parseTSV", () => {
	it("returns empty array for empty string", () => {
		expect(parseTSV("")).toEqual([]);
	});

	it("parses a single cell", () => {
		expect(parseTSV("hello")).toEqual([["hello"]]);
	});

	it("parses a single row", () => {
		expect(parseTSV("a\tb\tc")).toEqual([["a", "b", "c"]]);
	});

	it("parses multiple rows", () => {
		expect(parseTSV("a\tb\nc\td")).toEqual([["a", "b"], ["c", "d"]]);
	});

	it("handles CRLF line endings", () => {
		expect(parseTSV("a\tb\r\nc\td")).toEqual([["a", "b"], ["c", "d"]]);
	});

	it("handles CR line endings", () => {
		expect(parseTSV("a\tb\rc\td")).toEqual([["a", "b"], ["c", "d"]]);
	});

	it("preserves a trailing empty row (lossless: trailing newline is data)", () => {
		expect(parseTSV("a\tb\n")).toEqual([["a", "b"], [""]]);
	});

	it("handles empty cells", () => {
		expect(parseTSV("a\t\tc")).toEqual([["a", "", "c"]]);
	});

	it("parses a quoted cell containing a tab", () => {
		expect(parseTSV('"hello\tworld"\tfoo')).toEqual([["hello\tworld", "foo"]]);
	});

	it("parses a quoted cell containing a newline", () => {
		expect(parseTSV('"line1\nline2"\tfoo')).toEqual([["line1\nline2", "foo"]]);
	});

	it("parses a quoted cell containing escaped double quotes", () => {
		expect(parseTSV('"say ""hi"""\tfoo')).toEqual([['say "hi"', "foo"]]);
	});

	it("parses quoted cell at end of row with trailing newline", () => {
		expect(parseTSV('"a"\t"b"\n"c"\t"d"')).toEqual([["a", "b"], ["c", "d"]]);
	});

	it("makes progress on malformed quoted clipboard data", () => {
		expect(parseTSV('"a"x\tb')).toEqual([["ax", "b"]]);
		expect(parseTSV('"a"x\nb')).toEqual([["ax"], ["b"]]);
	});
});

describe("extractRangeAsTSV – quoting", () => {
	it("does not quote a plain cell value", () => {
		const rows = [createRow(["hello", "world"])];
		const range: SelectionRange = { start: { idx: 0, rowIdx: 0 }, end: { idx: 1, rowIdx: 0 } };
		expect(extractRangeAsTSV(rows, range)).toBe("hello\tworld");
	});

	it("quotes a cell containing a tab character", () => {
		const rows = [createRow(["hello\tworld"])];
		const range: SelectionRange = { start: { idx: 0, rowIdx: 0 }, end: { idx: 0, rowIdx: 0 } };
		expect(extractRangeAsTSV(rows, range)).toBe('"hello\tworld"');
	});

	it("quotes a cell containing a newline", () => {
		const rows = [createRow(["line1\nline2"])];
		const range: SelectionRange = { start: { idx: 0, rowIdx: 0 }, end: { idx: 0, rowIdx: 0 } };
		expect(extractRangeAsTSV(rows, range)).toBe('"line1\nline2"');
	});

	it("quotes a cell containing a double-quote and escapes it", () => {
		const rows = [createRow(['say "hi"'])];
		const range: SelectionRange = { start: { idx: 0, rowIdx: 0 }, end: { idx: 0, rowIdx: 0 } };
		expect(extractRangeAsTSV(rows, range)).toBe('"say ""hi"""');
	});

	it("quotes a cell containing a carriage return", () => {
		const rows = [createRow(["a\rb"])];
		const range: SelectionRange = { start: { idx: 0, rowIdx: 0 }, end: { idx: 0, rowIdx: 0 } };
		expect(extractRangeAsTSV(rows, range)).toBe('"a\rb"');
	});
});

describe("extractRangeAsTSV → parseTSV round-trip", () => {
	function roundTrip(cells: string[][]): string[][] {
		const rows = cells.map((row) => createRow(row));
		const range: SelectionRange = {
			start: { idx: 0, rowIdx: 0 },
			end: { idx: cells[0]!.length - 1, rowIdx: cells.length - 1 },
		};
		const tsv = extractRangeAsTSV(rows, range);
		return parseTSV(tsv);
	}

	it("round-trips plain values unchanged", () => {
		expect(roundTrip([["a", "b"], ["c", "d"]])).toEqual([["a", "b"], ["c", "d"]]);
	});

	it("round-trips a cell containing a tab", () => {
		expect(roundTrip([["hello\tworld", "foo"]])).toEqual([["hello\tworld", "foo"]]);
	});

	it("round-trips a cell containing a newline", () => {
		expect(roundTrip([["line1\nline2"]])).toEqual([["line1\nline2"]]);
	});

	it("round-trips a cell containing double quotes", () => {
		expect(roundTrip([['say "hi"']])).toEqual([['say "hi"']]);
	});

	it("round-trips a cell containing tab, newline, and quotes together", () => {
		const complex = 'a\t"b"\nc';
		expect(roundTrip([[complex]])).toEqual([[complex]]);
	});

	it("round-trips a single empty cell distinctly from missing content", () => {
		expect(roundTrip([[""]])).toEqual([[""]]);
	});
});

describe("makeEmptyRow", () => {
	it("creates a row with given column count", () => {
		const row = makeEmptyRow(3);
		expect(row.col0).toBe("");
		expect(row.col1).toBe("");
		expect(row.col2).toBe("");
		expect(row[ROW_ID_KEY]).toBeDefined();
	});

	it("creates row with zero columns", () => {
		const row = makeEmptyRow(0);
		expect(row[ROW_ID_KEY]).toBeDefined();
	});
});

describe("writeClipboard / readClipboard", () => {
	let clipboardText = "";

	beforeEach(() => {
		clipboardText = "";
		Object.defineProperty(globalThis, "navigator", {
			value: {
				clipboard: {
					writeText: vi.fn(async (text: string) => { clipboardText = text; }),
					readText: vi.fn(async () => clipboardText),
				},
			},
			writable: true,
			configurable: true,
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("writes and reads from clipboard", async () => {
		const result = await writeClipboard("hello");
		expect(result).toEqual({ ok: true, fallback: false });
		const read = await readClipboard();
		expect(read).toEqual({ text: "hello", fromFallback: false });
	});

	it("falls back to in-memory buffer when clipboard.writeText fails", async () => {
		navigator.clipboard.writeText = vi.fn().mockRejectedValue(new Error("denied"));
		const result = await writeClipboard("fallback-value");
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toBeInstanceOf(Error);
		navigator.clipboard.readText = vi.fn().mockRejectedValue(new Error("denied"));
		const read = await readClipboard();
		expect(read).toEqual({ text: "fallback-value", fromFallback: true });
	});

	it("updates in-memory buffer when reading from clipboard succeeds", async () => {
		await writeClipboard("value1");
		clipboardText = "value2";
		const read = await readClipboard();
		expect(read).toEqual({ text: "value2", fromFallback: false });
	});

	it("readClipboardText returns just the text (legacy wrapper)", async () => {
		await writeClipboard("hello");
		await expect(readClipboardText()).resolves.toBe("hello");
	});
});

describe("quoteTSVCell", () => {
	it("quotes the empty string so it round-trips distinctly", () => {
		expect(quoteTSVCell("")).toBe('""');
	});

	it("leaves plain values bare", () => {
		expect(quoteTSVCell("hello")).toBe("hello");
	});
});

describe("encodeClipboardMatrix", () => {
	it("encodes an empty matrix as an empty string", () => {
		expect(encodeClipboardMatrix([])).toBe("");
	});

	it("encodes a single empty cell as quoted empty", () => {
		expect(encodeClipboardMatrix([[""]])).toBe('""');
	});

	it("joins cells with tabs and rows with LF", () => {
		expect(encodeClipboardMatrix([["a", "b"], ["c", "d"]])).toBe("a\tb\nc\td");
	});

	it("encodes a trailing empty row via quoted empties", () => {
		expect(encodeClipboardMatrix([["a"], [""]])).toBe('a\n""');
	});
});

describe("decodeClipboardMatrix", () => {
	it("decodes empty input as a single empty cell (lossless)", () => {
		expect(decodeClipboardMatrix("")).toEqual([[""]]);
	});

	it("preserves a trailing empty row", () => {
		expect(decodeClipboardMatrix("a\n")).toEqual([["a"], [""]]);
	});

	it("decodes a quoted empty cell", () => {
		expect(decodeClipboardMatrix('""')).toEqual([[""]]);
	});

	it("round-trips a matrix ending in an empty row", () => {
		const matrix = [["a"], [""]];
		expect(decodeClipboardMatrix(encodeClipboardMatrix(matrix))).toEqual(matrix);
	});

	it("round-trips trailing empty columns", () => {
		const matrix = [["a", "", ""]];
		expect(decodeClipboardMatrix(encodeClipboardMatrix(matrix))).toEqual(matrix);
	});
});

describe("parseTSV result-object bridge", () => {
	it("accepts a { text } clipboard result object", () => {
		expect(parseTSV({ text: "a\tb" })).toEqual([["a", "b"]]);
	});

	it("maps an empty-text result to [] (paste no-op guard)", () => {
		expect(parseTSV({ text: "" })).toEqual([]);
	});
});
