import { describe, expect, it } from "vitest";
import { parseCSV, parseCSVWithDiagnostics, serializeCSV, sniffDelimiter } from "../../src/csvParser";

describe("parseCSV", () => {
	it("returns empty result for empty string", () => {
		const result = parseCSV("", ",");
		expect(result.headers).toEqual([]);
		expect(result.rows).toEqual([]);
		expect(result.eol).toBe("\n");
		// Empty string has no trailing newline — BUG 1 fix: was incorrectly hard-coded to true.
		expect(result.trailingNewline).toBe(false);
	});

	it("parses headers only", () => {
		const result = parseCSV("name,age,city", ",");
		expect(result.headers).toEqual(["name", "age", "city"]);
		expect(result.rows).toEqual([]);
	});

	it("parses headers and a single row", () => {
		const result = parseCSV("name,age\nAlice,30", ",");
		expect(result.headers).toEqual(["name", "age"]);
		expect(result.rows).toEqual([["Alice", "30"]]);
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
		expect(result.eol).toBe("\r\n");
	});

	it("handles CR-only line endings", () => {
		const raw = "a,b\r1,2\r";
		const result = parseCSV(raw, ",");
		expect(result.headers).toEqual(["a", "b"]);
		expect(result.rows).toEqual([["1", "2"]]);
		expect(result.eol).toBe("\r");
		expect(
			serializeCSV(result.headers, result.rows, ",", {
				eol: result.eol,
				trailingNewline: result.trailingNewline,
			}),
		).toBe(raw);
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

	it("drops the phantom empty row when input ends with a trailing newline", () => {
		const result = parseCSV("a,b\n1,2\n", ",");
		expect(result.headers).toEqual(["a", "b"]);
		// Trailing newline must NOT produce a spurious empty row
		expect(result.rows).toEqual([["1", "2"]]);
		expect(result.trailingNewline).toBe(true);
	});

	it("detects no trailing newline when absent", () => {
		const result = parseCSV("a,b\n1,2", ",");
		expect(result.rows).toEqual([["1", "2"]]);
		expect(result.trailingNewline).toBe(false);
	});

	it("detects CRLF trailing newline", () => {
		const result = parseCSV("a,b\r\n1,2\r\n", ",");
		expect(result.rows).toEqual([["1", "2"]]);
		expect(result.eol).toBe("\r\n");
		expect(result.trailingNewline).toBe(true);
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

	it("strips and restores a UTF-8 BOM", () => {
		const raw = "\uFEFFname,age\nAlice,30\n";
		const parsed = parseCSV(raw, ",");

		expect(parsed.hasBOM).toBe(true);
		expect(parsed.headers).toEqual(["name", "age"]);
		expect(
			serializeCSV(parsed.headers, parsed.rows, ",", {
				eol: parsed.eol,
				trailingNewline: parsed.trailingNewline,
				hasBOM: parsed.hasBOM,
			}),
		).toBe(raw);
	});

	it("defaults EOL to LF when no newlines present", () => {
		const result = parseCSV("a,b,c", ",");
		expect(result.eol).toBe("\n");
	});

	it("detects LF when both CRLF and LF appear but LF comes first", () => {
		// "\n" at position 3, "\r\n" at position 6 — LF wins
		const result = parseCSV("a,b\n1,2\r\n3,4", ",");
		expect(result.eol).toBe("\n");
	});

	it("detects CRLF when it appears before any bare LF", () => {
		const result = parseCSV("a,b\r\n1,2\n3,4", ",");
		expect(result.eol).toBe("\r\n");
	});
});

describe("serializeCSV", () => {
	it("serializes simple data with trailing newline by default", () => {
		const result = serializeCSV(["name", "age"], [["Alice", "30"]], ",");
		expect(result).toBe("name,age\nAlice,30\n");
	});

	it("serializes without trailing newline when option is false", () => {
		const result = serializeCSV(["name", "age"], [["Alice", "30"]], ",", { trailingNewline: false });
		expect(result).toBe("name,age\nAlice,30");
	});

	it("serializes multiple rows", () => {
		const result = serializeCSV(["a", "b"], [["1", "2"], ["3", "4"]], ",", { trailingNewline: false });
		expect(result).toBe("a,b\n1,2\n3,4");
	});

	it("uses CRLF when eol option is CRLF", () => {
		const result = serializeCSV(["a", "b"], [["1", "2"]], ",", { eol: "\r\n", trailingNewline: false });
		expect(result).toBe("a,b\r\n1,2");
	});

	it("uses CRLF with trailing newline", () => {
		const result = serializeCSV(["a", "b"], [["1", "2"]], ",", { eol: "\r\n", trailingNewline: true });
		expect(result).toBe("a,b\r\n1,2\r\n");
	});

	it("quotes fields containing the delimiter", () => {
		const result = serializeCSV(["a"], [["hello,world"]], ",", { trailingNewline: false });
		expect(result).toBe('a\n"hello,world"');
	});

	it("quotes fields containing double quotes", () => {
		const result = serializeCSV(["a"], [['say "hi"']], ",", { trailingNewline: false });
		expect(result).toBe('a\n"say ""hi"""');
	});

	it("quotes fields containing newlines", () => {
		const result = serializeCSV(["a"], [["line1\nline2"]], ",", { trailingNewline: false });
		expect(result).toBe('a\n"line1\nline2"');
	});

	it("quotes fields containing carriage returns", () => {
		const result = serializeCSV(["a"], [["line1\rline2"]], ",", { trailingNewline: false });
		expect(result).toBe('a\n"line1\rline2"');
	});

	it("does not quote plain fields", () => {
		const result = serializeCSV(["name"], [["Alice"]], ",", { trailingNewline: false });
		expect(result).toBe("name\nAlice");
	});

	it("handles empty fields without quoting", () => {
		const result = serializeCSV(["a", "b", "c"], [["", "x", ""]], ",", { trailingNewline: false });
		expect(result).toBe("a,b,c\n,x,");
	});

	it("handles empty rows array", () => {
		const result = serializeCSV(["a", "b"], [], ",", { trailingNewline: false });
		expect(result).toBe("a,b");
	});

	it("handles empty headers and rows", () => {
		const result = serializeCSV([], [], ",", { trailingNewline: false });
		expect(result).toBe("");
	});

	it("quotes a sole empty field when there is no trailing newline", () => {
		expect(serializeCSV([""], [], ",", { trailingNewline: false })).toBe('""');
		expect(serializeCSV([], [[""]], ",", { firstRowIsHeader: false, trailingNewline: false })).toBe('""');
		// Only the last record would vanish; the blank header line stays bare.
		expect(serializeCSV([""], [[""]], ",", { trailingNewline: false })).toBe('\n""');
	});

	it("keeps blank lines between records bare", () => {
		expect(serializeCSV(["a"], [["1"], [""], ["2"]], ",")).toBe("a\n1\n\n2\n");
		expect(serializeCSV(["a"], [["1"], [""]], ",", { trailingNewline: true })).toBe("a\n1\n\n");
		expect(serializeCSV(["a"], [["1"], [""]], ",", { trailingNewline: false })).toBe('a\n1\n""');
	});

	it("quotes a sole empty field when there is a trailing newline", () => {
		expect(serializeCSV([""], [], ",", { trailingNewline: true })).toBe('""\n');
		expect(serializeCSV([], [[""]], ",", { firstRowIsHeader: false, trailingNewline: true })).toBe('""\n');
	});

	it("serializes with semicolon delimiter", () => {
		const result = serializeCSV(["a", "b"], [["1", "2"]], ";", { trailingNewline: false });
		expect(result).toBe("a;b\n1;2");
	});

	it("quotes header containing the delimiter", () => {
		const result = serializeCSV(["a,b"], [["x"]], ",", { trailingNewline: false });
		expect(result).toBe('"a,b"\nx');
	});

	it("round-trips correctly for complex data", () => {
		const headers = ["name", "bio", "score"];
		const rows = [['Alice, "the great"', "line1\nline2", "100"], ["Bob", "", "200"]];
		const csv = serializeCSV(headers, rows, ",", { trailingNewline: false });
		const parsed = parseCSV(csv, ",");
		expect(parsed.headers).toEqual(headers);
		expect(parsed.rows).toEqual(rows);
	});
});

// ─── Round-trip tests: parse→serialize must be byte-identical ────────────────

describe("parse → serialize round-trip (byte-identical)", () => {
	it("LF with trailing newline", () => {
		const raw = "a,b\n1,2\n3,4\n";
		const parsed = parseCSV(raw, ",");
		const out = serializeCSV(parsed.headers, parsed.rows, ",", {
			eol: parsed.eol,
			trailingNewline: parsed.trailingNewline,
		});
		expect(out).toBe(raw);
	});

	it("LF without trailing newline", () => {
		const raw = "a,b\n1,2\n3,4";
		const parsed = parseCSV(raw, ",");
		const out = serializeCSV(parsed.headers, parsed.rows, ",", {
			eol: parsed.eol,
			trailingNewline: parsed.trailingNewline,
		});
		expect(out).toBe(raw);
	});

	it("CRLF with trailing newline", () => {
		const raw = "a,b\r\n1,2\r\n3,4\r\n";
		const parsed = parseCSV(raw, ",");
		const out = serializeCSV(parsed.headers, parsed.rows, ",", {
			eol: parsed.eol,
			trailingNewline: parsed.trailingNewline,
		});
		expect(out).toBe(raw);
	});

	it("CRLF without trailing newline", () => {
		const raw = "a,b\r\n1,2\r\n3,4";
		const parsed = parseCSV(raw, ",");
		const out = serializeCSV(parsed.headers, parsed.rows, ",", {
			eol: parsed.eol,
			trailingNewline: parsed.trailingNewline,
		});
		expect(out).toBe(raw);
	});

	it("quoted-field file with trailing newline", () => {
		const raw = 'name,bio\n"Alice, ""the great""","line1\nline2"\n';
		const parsed = parseCSV(raw, ",");
		const out = serializeCSV(parsed.headers, parsed.rows, ",", {
			eol: parsed.eol,
			trailingNewline: parsed.trailingNewline,
		});
		expect(out).toBe(raw);
	});

	it.each([
		["blank line between rows (LF)", "a,b\n1,2\n\n3,4\n", true],
		["blank line between rows (CRLF)", "a,b\r\n1,2\r\n\r\n3,4\r\n", true],
		["trailing blank line", "a,b\n1,2\n\n", true],
		["blank first line", "\na,b\n1,2\n", true],
		["headerless blank lines", "x\n\ny\n\n", false],
		["quoted blank last line without trailing newline", 'a\n1\n""', true],
	])("%s", (_name, raw, firstRowIsHeader) => {
		const parsed = parseCSV(raw, ",", { firstRowIsHeader });
		const out = serializeCSV(parsed.headers, parsed.rows, ",", {
			eol: parsed.eol,
			trailingNewline: parsed.trailingNewline,
			firstRowIsHeader,
		});
		expect(out).toBe(raw);
	});

	it.each([
		["CRLF header, LF rows", "a,b\r\n1,2\n3,4\n", true],
		["LF then CRLF, no trailing newline", "a,b\n1,2\r\n3,4", true],
		["CR, LF and CRLF mixed with a trailing CRLF", "a\r1\n2\r\n", true],
		["headerless mixed", "x\r\ny\nz\r\n", false],
		["mixed with a quoted newline", 'a,b\r\n"x\ny",2\n3,4\r\n', true],
	])("mixed line endings: %s", (_name, raw, firstRowIsHeader) => {
		const parsed = parseCSV(raw, ",", { firstRowIsHeader });
		expect(parsed.lineEndings).toBeDefined();
		const recordEols = parsed.lineEndings;
		const out = serializeCSV(parsed.headers, parsed.rows, ",", {
			eol: parsed.eol,
			trailingNewline: parsed.trailingNewline,
			firstRowIsHeader,
			recordEols,
		});
		expect(out).toBe(raw);
	});

	it("round-trips a custom delimiter and quotes fields that contain it", () => {
		const raw = 'a:b\n"x:y":2\n';
		const parsed = parseCSV(raw, ":");
		expect(parsed.rows).toEqual([["x:y", "2"]]);
		expect(serializeCSV(parsed.headers, parsed.rows, ":", parsed)).toBe(raw);
	});

	it("does not report line endings for a uniform file", () => {
		expect(parseCSV("a\r\nb\r\n", ",").lineEndings).toBeUndefined();
	});

	it("headers-only file without trailing newline", () => {
		const raw = "name,age,city";
		const parsed = parseCSV(raw, ",");
		const out = serializeCSV(parsed.headers, parsed.rows, ",", {
			eol: parsed.eol,
			trailingNewline: parsed.trailingNewline,
		});
		expect(out).toBe(raw);
	});
});

// ─── sniffDelimiter ───────────────────────────────────────────────────────────

describe("sniffDelimiter", () => {
	it("detects comma in a standard CSV", () => {
		const raw = "name,age,city\nAlice,30,NYC\nBob,25,LA\n";
		expect(sniffDelimiter(raw)).toBe(",");
	});

	it("detects semicolon", () => {
		const raw = "name;age;city\nAlice;30;NYC\nBob;25;LA\n";
		expect(sniffDelimiter(raw)).toBe(";");
	});

	it("detects tab", () => {
		const raw = "name\tage\tcity\nAlice\t30\tNYC\nBob\t25\tLA\n";
		expect(sniffDelimiter(raw)).toBe("\t");
	});

	it("detects pipe", () => {
		const raw = "name|age|city\nAlice|30|NYC\nBob|25|LA\n";
		expect(sniffDelimiter(raw)).toBe("|");
	});

	it("ignores delimiters inside quoted fields", () => {
		const raw = '"Alice, the great";30;NYC\n"Bob, junior";25;LA\n';
		expect(sniffDelimiter(raw)).toBe(";");
	});

	it("ignores escaped quotes while sniffing", () => {
		const raw = '"Alice ""the great""";30\n"Bob";25\n';
		expect(sniffDelimiter(raw)).toBe(";");
	});

	it("keeps quoted newlines from corrupting delimiter detection", () => {
		const raw = '"one, two\nthree, four";value\n"five, six";other\n';
		expect(sniffDelimiter(raw)).toBe(";");
	});

	it("falls back to the fallback delimiter when no candidate matches", () => {
		const raw = "abc\ndef\nghi\n";
		expect(sniffDelimiter(raw, ",")).toBe(",");
	});

	it("uses supplied fallback when no candidate matches", () => {
		const raw = "abc\ndef\nghi\n";
		expect(sniffDelimiter(raw, ";")).toBe(";");
	});

	it("returns fallback for empty string", () => {
		expect(sniffDelimiter("", ",")).toBe(",");
	});

	it("returns fallback for single-column file", () => {
		const raw = "name\nAlice\nBob\nCarol\n";
		expect(sniffDelimiter(raw, ",")).toBe(",");
	});

	it("prefers the most consistent delimiter across lines", () => {
		const raw = "a,b,c,d\n1,2,3,4\n5,6,7,8\n";
		expect(sniffDelimiter(raw)).toBe(",");
	});

	it("handles CRLF line endings", () => {
		const raw = "name;age\r\nAlice;30\r\nBob;25\r\n";
		expect(sniffDelimiter(raw)).toBe(";");
	});

	it("counts leading/trailing tabs as delimiter evidence", () => {
		const raw = "\ta\tb\n\t1\t2\n";
		expect(sniffDelimiter(raw)).toBe("	");
	});

	it("still skips blank lines when sniffing", () => {
		const raw = "a;b\n\n1;2\n";
		expect(sniffDelimiter(raw)).toBe(";");
	});
});

// ─── parseCSV with firstRowIsHeader = false ───────────────────────────────────

describe("parseCSV with firstRowIsHeader=false", () => {
	it("returns all rows as data rows when firstRowIsHeader is false", () => {
		const result = parseCSV("Alice,30\nBob,25", ",", { firstRowIsHeader: false });
		expect(result.headers).toEqual([]);
		expect(result.rows).toEqual([["Alice", "30"], ["Bob", "25"]]);
	});

	it("returns empty headers even when data looks like headers", () => {
		const result = parseCSV("name,age\nAlice,30", ",", { firstRowIsHeader: false });
		expect(result.headers).toEqual([]);
		expect(result.rows).toEqual([["name", "age"], ["Alice", "30"]]);
	});

	it("handles trailing newline correctly with firstRowIsHeader=false", () => {
		const result = parseCSV("Alice,30\nBob,25\n", ",", { firstRowIsHeader: false });
		expect(result.rows).toEqual([["Alice", "30"], ["Bob", "25"]]);
		expect(result.trailingNewline).toBe(true);
	});

	it("defaults to firstRowIsHeader=true when option is omitted", () => {
		const result = parseCSV("name,age\nAlice,30", ",");
		expect(result.headers).toEqual(["name", "age"]);
		expect(result.rows).toEqual([["Alice", "30"]]);
	});
});

// ─── serializeCSV with firstRowIsHeader = false ───────────────────────────────

describe("serializeCSV with firstRowIsHeader=false", () => {
	it("omits the header line when firstRowIsHeader is false", () => {
		const result = serializeCSV(["name", "age"], [["Alice", "30"]], ",", {
			firstRowIsHeader: false,
			trailingNewline: false,
		});
		expect(result).toBe("Alice,30");
	});

	it("omits the header line even when headers are non-empty", () => {
		const result = serializeCSV(["col1", "col2"], [["a", "b"], ["c", "d"]], ",", {
			firstRowIsHeader: false,
			trailingNewline: true,
		});
		expect(result).toBe("a,b\nc,d\n");
	});

	it("defaults to firstRowIsHeader=true when option is omitted", () => {
		const result = serializeCSV(["name", "age"], [["Alice", "30"]], ",", { trailingNewline: false });
		expect(result).toBe("name,age\nAlice,30");
	});

	it("round-trips headerless file byte-identical", () => {
		const raw = "Alice,30\nBob,25\n";
		const parsed = parseCSV(raw, ",", { firstRowIsHeader: false });
		const out = serializeCSV(parsed.headers, parsed.rows, ",", {
			eol: parsed.eol,
			trailingNewline: parsed.trailingNewline,
			firstRowIsHeader: false,
		});
		expect(out).toBe(raw);
	});

	it("round-trips headerless file without trailing newline", () => {
		const raw = "Alice,30\nBob,25";
		const parsed = parseCSV(raw, ",", { firstRowIsHeader: false });
		const out = serializeCSV(parsed.headers, parsed.rows, ",", {
			eol: parsed.eol,
			trailingNewline: parsed.trailingNewline,
			firstRowIsHeader: false,
		});
		expect(out).toBe(raw);
	});
});

// ─── BUG 1 + BUG 5 — empty/newline-only round-trips ─────────────────────────

describe("empty and newline-only round-trips (BUG 1 + BUG 5)", () => {
	// BUG 1: empty file must survive a save cycle as exactly "" in both header modes.
	it('parse("") → serialize === "" with firstRowIsHeader=true', () => {
		const parsed = parseCSV("", ",");
		expect(parsed.trailingNewline).toBe(false);
		const out = serializeCSV(parsed.headers, parsed.rows, ",", {
			eol: parsed.eol,
			trailingNewline: parsed.trailingNewline,
			firstRowIsHeader: true,
		});
		expect(out).toBe("");
	});

	it('parse("") → serialize === "" with firstRowIsHeader=false', () => {
		const parsed = parseCSV("", ",", { firstRowIsHeader: false });
		expect(parsed.trailingNewline).toBe(false);
		const out = serializeCSV(parsed.headers, parsed.rows, ",", {
			eol: parsed.eol,
			trailingNewline: parsed.trailingNewline,
			firstRowIsHeader: false,
		});
		expect(out).toBe("");
	});

	// BUG 5: headerless "\n" file must round-trip to "\n" (not "").
	it('parse("\\n") → serialize === "\\n" with firstRowIsHeader=false', () => {
		const parsed = parseCSV("\n", ",", { firstRowIsHeader: false });
		expect(parsed.headers).toEqual([]);
		expect(parsed.rows).toEqual([]);
		expect(parsed.trailingNewline).toBe(true);
		const out = serializeCSV(parsed.headers, parsed.rows, ",", {
			eol: parsed.eol,
			trailingNewline: parsed.trailingNewline,
			firstRowIsHeader: false,
		});
		expect(out).toBe("\n");
	});

	// With firstRowIsHeader=true, the line ending is still observable file content
	// and must not be discarded when the grid has no parsed fields.
	it('parse("\\n") → serialize === "\\n" with firstRowIsHeader=true', () => {
		const parsed = parseCSV("\n", ",");
		expect(parsed.headers).toEqual([]);
		expect(parsed.rows).toEqual([]);
		const out = serializeCSV(parsed.headers, parsed.rows, ",", {
			eol: parsed.eol,
			trailingNewline: parsed.trailingNewline,
			firstRowIsHeader: true,
		});
		expect(out).toBe("\n");
	});

	it("serializeCSV preserves an empty trailing line in both header modes", () => {
		expect(serializeCSV([], [], ",", { trailingNewline: true, firstRowIsHeader: true })).toBe("\n");
		expect(serializeCSV([], [], ",", { trailingNewline: true, firstRowIsHeader: false })).toBe("\n");
	});
});

// ─── sniffDelimiter tie-breaking ─────────────────────────────────────────────

describe("sniffDelimiter tie-breaking", () => {
	it("returns the fallback for a single physical line", () => {
		// A punctuation mark in one line is data just as likely as it is a delimiter.
		// Auto-detection requires at least two non-empty lines of evidence.
		const raw = "a,b;c";
		const result = sniffDelimiter(raw, "|");
		expect(result).toBe("|");
	});

	it("resolves equal multi-line candidates deterministically", () => {
		const raw = "a,b;c\nx,y;z";
		expect(sniffDelimiter(raw, "|")).toBe(",");
	});

	it("returns fallback when all candidates have equal zero counts (no delimiter found)", () => {
		// A file with no delimiter candidates at all — all counts are 0 → bestTotal stays 0
		// → function returns the fallback.
		const raw = "abc\ndef\n";
		expect(sniffDelimiter(raw, "\t")).toBe("\t");
	});

	it("tie on min resolves by highest total across all lines", () => {
		// Two lines: comma appears 2× per line (total 4, min 2).
		// Semicolon appears 1× per line (total 2, min 1).
		// Comma should win on both min AND total.
		const raw = "a,b,c\n1,2,3";
		expect(sniffDelimiter(raw)).toBe(",");
	});
});

// ─── parseCSVWithDiagnostics ─────────────────────────────────────────────────

describe("parseCSVWithDiagnostics", () => {
	it("reports no diagnostics for clean input", () => {
		const result = parseCSVWithDiagnostics("a,b\n1,2", ",");
		expect(result.headers).toEqual(["a", "b"]);
		expect(result.rows).toEqual([["1", "2"]]);
		expect(result.diagnostics).toEqual([]);
	});

	it.each(["\n", "\r\n", "\r"])("resets closing-quote state at each field and record boundary (%j)", (eol) => {
		const raw = ['"Name",Group,"Note"', 'Alice,"x","two ""words"""', '"Bob",y,ok'].join(eol);
		expect(parseCSVWithDiagnostics(raw, ",").diagnostics).toEqual([]);
	});

	it("detects an unterminated quoted field", () => {
		const result = parseCSVWithDiagnostics('"abc,def', ",");
		expect(result.headers).toEqual(["abc,def"]);
		expect(result.diagnostics).toEqual([
			{ record: 0, field: 0, offset: 0, message: "unterminated quoted field" },
		]);
	});

	it("keeps mid-field quotes literal instead of swallowing later rows", () => {
		const raw = 'item,size\nMonitor,27"\nDesk,60\n';
		const parsed = parseCSV(raw, ",");
		expect(parsed.rows).toEqual([["Monitor", '27"'], ["Desk", "60"]]);
		expect(parseCSV('a,b\n1,a"b"c\n', ",").rows).toEqual([["1", 'a"b"c']]);
		// The value survives a save (quoted per RFC 4180) and reopens unchanged.
		const saved = serializeCSV(parsed.headers, parsed.rows, ",", parsed);
		expect(saved).toBe('item,size\nMonitor,"27"""\nDesk,60\n');
		expect(parseCSV(saved, ",").rows).toEqual(parsed.rows);
	});

	it("detects CRLF past a mid-field quote", () => {
		expect(parseCSV('item,27" tv\r\nother,10\r\n', ",").eol).toBe("\r\n");
	});

	it("sniffs the delimiter past a mid-field quote and after a BOM", () => {
		expect(sniffDelimiter('a;27" tv;x\nb;10;y\n')).toBe(";");
		expect(sniffDelimiter('\uFEFF"a,b";c\n"d,e";f\n')).toBe(";");
	});

	it("sniffs ; and tab files whose fields contain a comma before a quote", () => {
		expect(sniffDelimiter('item;note\ntv;foo,"bar\ndesk;60\n')).toBe(";");
		expect(sniffDelimiter('id\tquote\n1\the said,"hi\n2\tok\n')).toBe("\t");
	});

	it("splits a quote after a space following the delimiter (RFC 4180, as Excel and Python csv)", () => {
		// Spaces are field content, so the quote is not at the field start.
		const parsed = parseCSV('name, note\nAlice, "hello, world"\n', ",");
		expect(parsed.rows).toEqual([["Alice", ' "hello', ' world"']]);
	});

	it("detects a quote inside an unquoted field", () => {
		const result = parseCSVWithDiagnostics('a"b,c', ",");
		expect(result.headers).toEqual(['a"b', "c"]);
		expect(result.diagnostics).toContainEqual({
			record: 0,
			field: 0,
			offset: 1,
			message: "quote inside unquoted field",
		});
	});

	it("detects text after a closing quote before the delimiter", () => {
		const result = parseCSVWithDiagnostics('"a"x,b', ",");
		expect(result.headers).toEqual(["ax", "b"]);
		expect(result.diagnostics).toContainEqual({
			record: 0,
			field: 0,
			offset: 3,
			message: "text after closing quote before delimiter or newline",
		});
	});

	it("keeps parseCSV output identical to the diagnostics matrix", () => {
		const raw = '"a"x\nb"c\nd';
		const plain = parseCSV(raw, ",");
		const withDiagnostics = parseCSVWithDiagnostics(raw, ",");
		expect(plain.headers).toEqual(withDiagnostics.headers);
		expect(plain.rows).toEqual(withDiagnostics.rows);
	});
});
