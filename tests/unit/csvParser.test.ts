import { describe, expect, it } from "vitest";
import { parseCSV, serializeCSV } from "../../src/csvParser";

describe("parseCSV", () => {
	it("returns empty result for empty string", () => {
		expect(parseCSV("", ",")).toEqual({ headers: [], rows: [] });
	});

	it("parses headers only", () => {
		expect(parseCSV("name,age,city", ",")).toEqual({
			headers: ["name", "age", "city"],
			rows: [],
		});
	});

	it("parses headers and a single row", () => {
		expect(parseCSV("name,age\nAlice,30", ",")).toEqual({
			headers: ["name", "age"],
			rows: [["Alice", "30"]],
		});
	});

	it("parses multiple rows", () => {
		const result = parseCSV("a,b\n1,2\n3,4", ",");
		expect(result.headers).toEqual(["a", "b"]);
		expect(result.rows).toEqual([["1", "2"], ["3", "4"]]);
	});

	it("handles CRLF line endings", () => {
		const result = parseCSV("a,b\r\n1,2\r\n3,4", ",");
		expect(result.headers).toEqual(["a", "b"]);
		expect(result.rows).toEqual([["1", "2"], ["3", "4"]]);
	});

	it("handles CR-only line endings", () => {
		const result = parseCSV("a,b\r1,2", ",");
		expect(result.headers).toEqual(["a", "b"]);
		expect(result.rows).toEqual([["1", "2"]]);
	});

	it("handles quoted fields", () => {
		const result = parseCSV('"hello, world",b\n"foo",bar', ",");
		expect(result.headers).toEqual(["hello, world", "b"]);
		expect(result.rows).toEqual([["foo", "bar"]]);
	});

	it("handles escaped double quotes inside quoted fields", () => {
		const result = parseCSV('"say ""hi""",b', ",");
		expect(result.headers).toEqual(['say "hi"', "b"]);
	});

	it("handles newlines inside quoted fields", () => {
		const result = parseCSV('"line1\nline2",col2', ",");
		expect(result.headers).toEqual(["line1\nline2", "col2"]);
	});

	it("handles semicolon delimiter", () => {
		const result = parseCSV("a;b;c\n1;2;3", ";");
		expect(result.headers).toEqual(["a", "b", "c"]);
		expect(result.rows).toEqual([["1", "2", "3"]]);
	});

	it("handles tab delimiter", () => {
		const result = parseCSV("a\tb\n1\t2", "\t");
		expect(result.headers).toEqual(["a", "b"]);
		expect(result.rows).toEqual([["1", "2"]]);
	});

	it("handles pipe delimiter", () => {
		const result = parseCSV("a|b\n1|2", "|");
		expect(result.headers).toEqual(["a", "b"]);
		expect(result.rows).toEqual([["1", "2"]]);
	});

	it("handles empty fields", () => {
		const result = parseCSV("a,,c\n,b,", ",");
		expect(result.headers).toEqual(["a", "", "c"]);
		expect(result.rows).toEqual([["", "b", ""]]);
	});

	it("handles trailing newline by creating empty trailing row", () => {
		const result = parseCSV("a,b\n1,2\n", ",");
		expect(result.headers).toEqual(["a", "b"]);
		expect(result.rows).toEqual([["1", "2"], [""]]);
	});

	it("handles single column", () => {
		const result = parseCSV("name\nAlice\nBob", ",");
		expect(result.headers).toEqual(["name"]);
		expect(result.rows).toEqual([["Alice"], ["Bob"]]);
	});

	it("handles single value (no delimiter, no newline)", () => {
		const result = parseCSV("value", ",");
		expect(result.headers).toEqual(["value"]);
		expect(result.rows).toEqual([]);
	});

	it("handles unicode characters", () => {
		const result = parseCSV("名前,年齢\n太郎,30", ",");
		expect(result.headers).toEqual(["名前", "年齢"]);
		expect(result.rows).toEqual([["太郎", "30"]]);
	});
});

describe("serializeCSV", () => {
	it("serializes simple data", () => {
		const result = serializeCSV(["name", "age"], [["Alice", "30"]], ",");
		expect(result).toBe("name,age\nAlice,30");
	});

	it("serializes multiple rows", () => {
		const result = serializeCSV(["a", "b"], [["1", "2"], ["3", "4"]], ",");
		expect(result).toBe("a,b\n1,2\n3,4");
	});

	it("quotes fields containing the delimiter", () => {
		const result = serializeCSV(["a"], [["hello,world"]], ",");
		expect(result).toBe('a\n"hello,world"');
	});

	it("quotes fields containing double quotes", () => {
		const result = serializeCSV(["a"], [['say "hi"']], ",");
		expect(result).toBe('a\n"say ""hi"""');
	});

	it("quotes fields containing newlines", () => {
		const result = serializeCSV(["a"], [["line1\nline2"]], ",");
		expect(result).toBe('a\n"line1\nline2"');
	});

	it("quotes fields containing carriage returns", () => {
		const result = serializeCSV(["a"], [["line1\rline2"]], ",");
		expect(result).toBe('a\n"line1\rline2"');
	});

	it("does not quote plain fields", () => {
		const result = serializeCSV(["name"], [["Alice"]], ",");
		expect(result).toBe("name\nAlice");
	});

	it("handles empty fields without quoting", () => {
		const result = serializeCSV(["a", "b", "c"], [["", "x", ""]], ",");
		expect(result).toBe("a,b,c\n,x,");
	});

	it("handles empty rows array", () => {
		const result = serializeCSV(["a", "b"], [], ",");
		expect(result).toBe("a,b");
	});

	it("handles empty headers and rows", () => {
		const result = serializeCSV([], [], ",");
		expect(result).toBe("");
	});

	it("serializes with semicolon delimiter", () => {
		const result = serializeCSV(["a", "b"], [["1", "2"]], ";");
		expect(result).toBe("a;b\n1;2");
	});

	it("quotes header containing the delimiter", () => {
		const result = serializeCSV(["a,b"], [["x"]], ",");
		expect(result).toBe('"a,b"\nx');
	});

	it("round-trips correctly for complex data", () => {
		const headers = ["name", "bio", "score"];
		const rows = [['Alice, "the great"', "line1\nline2", "100"], ["Bob", "", "200"]];
		const csv = serializeCSV(headers, rows, ",");
		const parsed = parseCSV(csv, ",");
		expect(parsed.headers).toEqual(headers);
		expect(parsed.rows).toEqual(rows);
	});
});
