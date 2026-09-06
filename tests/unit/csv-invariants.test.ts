import { describe, expect, it } from "vitest";
import { parseCSV, serializeCSV, type CsvEol } from "../../src/csvParser";

const DELIMITERS = [",", ";", "\t", "|"];
const EOLS: CsvEol[] = ["\n", "\r\n", "\r"];

/** Full parse→serialize round-trip preserving every observable file property. */
function roundTrip(raw: string, delimiter: string, firstRowIsHeader = true): string {
	const parsed = parseCSV(raw, delimiter, { firstRowIsHeader });
	return serializeCSV(parsed.headers, parsed.rows, delimiter, {
		eol: parsed.eol,
		trailingNewline: parsed.trailingNewline,
		firstRowIsHeader,
		hasBOM: parsed.hasBOM,
	});
}

describe("csv serialize/parse invariants", () => {
	it("round-trips byte-identical across every delimiter × EOL × trailing-newline combination", () => {
		for (const delimiter of DELIMITERS) {
			for (const eol of EOLS) {
				for (const trailing of [true, false]) {
					const join = (fields: string[]) => fields.join(delimiter);
					const body = [join(["a", "b", "c"]), join(["1", "2", "3"]), join(["x", "y", "z"])].join(eol);
					const raw = trailing ? body + eol : body;
					expect(roundTrip(raw, delimiter), `${JSON.stringify(delimiter)} ${JSON.stringify(eol)} trail=${trailing}`).toBe(raw);
				}
			}
		}
	});

	it("round-trips quoted matrix cells across every delimiter", () => {
		const headers = ["name", "note", "n"];
		const rows = [
			['a"q"', "x\ny", "1;2"],
			["tab\there", "cr\rhere", "plain"],
		];
		for (const delimiter of DELIMITERS) {
			const csv = serializeCSV(headers, rows, delimiter, { trailingNewline: false });
			const parsed = parseCSV(csv, delimiter);
			expect(parsed.headers, delimiter).toEqual(headers);
			expect(parsed.rows, delimiter).toEqual(rows);
		}
	});

	it("preserves a UTF-8 BOM through the round-trip", () => {
		const raw = "\uFEFFa,b\n1,2\n";
		const parsed = parseCSV(raw, ",");
		expect(parsed.hasBOM).toBe(true);
		expect(roundTrip(raw, ",")).toBe(raw);
	});

	it("round-trips headerless files byte-identical", () => {
		for (const trailing of ["\n", ""]) {
			const raw = `a,b${"\n"}1,2${trailing}`;
			expect(roundTrip(raw, ",", false)).toBe(raw);
		}
	});

	it("preserves jagged rows (varying field counts) through parse", () => {
		const parsed = parseCSV("a,b,c\n1,2\nx,y,z,w\n", ",");
		expect(parsed.rows).toEqual([["1", "2"], ["x", "y", "z", "w"]]);
	});

	it("round-trips unicode content across delimiters", () => {
		const headers = ["名前", "Ville", "🎉"];
		const rows = [["太郎", "Zürich", "a,b"]];
		for (const delimiter of DELIMITERS) {
			const csv = serializeCSV(headers, rows, delimiter, { trailingNewline: true });
			const parsed = parseCSV(csv, delimiter);
			expect(parsed.headers).toEqual(headers);
			expect(parsed.rows).toEqual(rows);
		}
	});

	it("empty and newline-only inputs stay stable", () => {
		expect(roundTrip("", ",")).toBe("");
		expect(roundTrip("\n", ",")).toBe("\n");
		expect(roundTrip("\r\n", ",")).toBe("\r\n");
	});

	it("detects the EOL of the first record separator outside quotes", () => {
		expect(parseCSV("a,b\r\n1,2", ",").eol).toBe("\r\n");
		expect(parseCSV("a,b\r1,2", ",").eol).toBe("\r");
		expect(parseCSV('"a\nb",c\n1,2', ",").eol).toBe("\n");
	});
});

describe("malformed input diagnostics (lenient parser contract)", () => {
	it("unterminated quote: consumes the rest of input as one field without throwing", () => {
		const parsed = parseCSV('"abc,def', ",");
		expect(parsed.headers).toEqual(["abc,def"]);
		expect(parsed.rows).toEqual([]);
	});

	it("stray quote mid-field: toggles quoted mode without throwing", () => {
		const parsed = parseCSV('a"b,c', ",");
		expect(parsed.headers).toEqual(["ab,c"]);
	});

	it("text after a closing quote: merges the suffix into the same field", () => {
		const parsed = parseCSV('"a"x,b', ",");
		expect(parsed.headers).toEqual(["ax", "b"]);
	});

	it("lone carriage returns inside quoted fields survive the round-trip", () => {
		const headers = ["a"];
		const rows = [["x\ry"]];
		const csv = serializeCSV(headers, rows, ",", { trailingNewline: false });
		expect(parseCSV(csv, ",").rows).toEqual(rows);
	});
});
