export interface CSVParsed {
	headers: string[];
	rows: string[][];
	eol: CsvEol;
	trailingNewline: boolean;
	/** True when the raw input began with a UTF-8 BOM (U+FEFF). */
	hasBOM: boolean;
}

export type CsvEol = "\n" | "\r\n" | "\r";

export interface ParseOptions {
	firstRowIsHeader?: boolean;
}

export interface SerializeOptions {
	eol?: CsvEol;
	trailingNewline?: boolean;
	/** When false the header line is omitted from the output (for headerless files). */
	firstRowIsHeader?: boolean;
	/** When true a UTF-8 BOM (U+FEFF) is prepended to the output. */
	hasBOM?: boolean;
}

/**
 * A single malformed-CSV finding. `record` is the 0-based record index in the
 * parsed matrix (header row included when `firstRowIsHeader` is true),
 * `field` is the 0-based field index within that record, and `offset` is the
 * 0-based character offset in the parser input (BOM stripped, one trailing
 * newline stripped) where the offending construct starts.
 */
export interface CsvDiagnostic {
	record: number;
	field: number;
	offset: number;
	message: string;
}

/** {@link CSVParsed} plus the malformed-CSV findings from the parse. */
export interface ParseResult extends CSVParsed {
	diagnostics: CsvDiagnostic[];
}

/**
 * Sniff the most likely delimiter for `raw` by counting candidate delimiter
 * characters that appear OUTSIDE quoted regions on the first up-to-10
 * non-empty logical records.
 *
 * Candidates: comma, semicolon, tab, pipe.
 *
 * Algorithm:
 *   1. For each candidate, count occurrences per line.
 *   2. Accept the candidate whose per-line count is most consistent
 *      (highest minimum across lines, ties broken by highest total).
 *   3. If no candidate appears on every line (or there is only one line)
 *      fall back to the candidate with the highest total count.
 *   4. If no candidate appears at all, return the fallback delimiter.
 *
 * @param raw           Raw CSV text.
 * @param fallback      Delimiter to return when detection is inconclusive.
 */
export function sniffDelimiter(raw: string, fallback = ","): string {
	const candidates = [",", ";", "	", "|"] as const;

	// Split into at most 10 non-empty logical records for sniffing. Newlines
	// inside quoted fields are part of the record and must not reset delimiter
	// detection state.
	const lines: string[] = [];
	let lineStart = 0;
	let inQuotes = false;
	for (let i = 0; i <= raw.length && lines.length < 10; i++) {
		const ch = raw[i];

		if (ch === '"') {
			if (inQuotes && raw[i + 1] === '"') {
				i++;
			} else {
				inQuotes = !inQuotes;
			}
			continue;
		}

		if (!inQuotes && (ch === "\n" || ch === "\r" || i === raw.length)) {
			// Keep the raw slice for counting so leading/trailing tabs (or
			// other whitespace) still count as delimiter evidence; only the
			// blank-line predicate trims.
			const slice = raw.slice(lineStart, i);
			if (slice.trim().length > 0) lines.push(slice);
			// Skip CRLF
			if (ch === "\r" && raw[i + 1] === "\n") i++;
			lineStart = i + 1;
		}
	}

	if (lines.length === 0) return fallback;

	// A single non-empty logical record is not enough evidence to infer a
	// delimiter — `hello;world` may simply contain a literal semicolon. Require
	// at least two non-empty lines before trusting any candidate.
	if (lines.length < 2) return fallback;

	/**
	 * Count delimiter occurrences in `line` that are outside quoted regions.
	 */
	function countOutsideQuotes(line: string, delimiter: string): number {
		let count = 0;
		let inQuotes = false;
		for (let i = 0; i < line.length; i++) {
			const ch = line[i];
			if (inQuotes) {
				if (ch === '"') {
					if (line[i + 1] === '"') {
						i++; // escaped quote
					} else {
						inQuotes = false;
					}
				}
			} else if (ch === '"') {
				inQuotes = true;
			} else if (ch === delimiter) {
				count++;
			}
		}
		return count;
	}

	// Build per-candidate per-line counts.
	type Stats = { min: number; total: number };
	const stats = new Map<string, Stats>();
	for (const cand of candidates) {
		const counts = lines.map((line) => countOutsideQuotes(line, cand));
		const total = counts.reduce((a, b) => a + b, 0);
		const min = Math.min(...counts);
		stats.set(cand, { min, total });
	}

	// Prefer the candidate with the highest consistent (min) count.
	// Ties resolved by highest total.
	let best: string = fallback;
	let bestMin = 0;
	let bestTotal = 0;

	for (const [cand, { min, total }] of stats) {
		if (total === 0) continue;
		if (
			min > bestMin ||
			(min === bestMin && total > bestTotal)
		) {
			best = cand;
			bestMin = min;
			bestTotal = total;
		}
	}

	// If bestMin is still 0, best is the candidate with the highest total only.
	// That's fine — it degrades gracefully.
	if (bestTotal === 0) return fallback;
	return best;
}

/**
 * Parse CSV and also report malformed-CSV diagnostics. Detects:
 * - unterminated quoted field (EOF reached while still in quotes),
 * - a quote inside an unquoted field (quote where the current field already
 *   has content, i.e. not at field start),
 * - text after a closing quote before the next delimiter/newline (e.g. `"a"x`).
 *
 * Diagnostics are observational only: the returned matrix is normalized
 * exactly as {@link parseCSV} produces (quotes toggle, stray suffixes fold
 * into the cell). A single offset may yield more than one diagnostic when
 * several rules apply (e.g. `"a""b"`).
 */
export function parseCSVWithDiagnostics(
	raw: string,
	delimiter: string,
	options?: ParseOptions,
): ParseResult {
	const firstRowIsHeader = options?.firstRowIsHeader ?? true;

	// Detect and strip a leading UTF-8 BOM so it does not corrupt the first cell.
	const hasBOM = raw.length > 0 && raw.charCodeAt(0) === 0xfeff;
	const body = hasBOM ? raw.slice(1) : raw;

	// Detect the first record separator outside quoted fields. This preserves
	// old-Mac CR files and avoids mistaking a newline embedded in a quoted cell
	// for the file's line-ending style.
	const eol = detectEol(body);

	// Detect trailing newline before stripping
	const trailingNewline = body.length > 0 && (body.endsWith("\n") || body.endsWith("\r"));

	// Strip trailing newline (LF or CRLF) for parsing — prevents phantom empty row
	let toParse = body;
	if (body.endsWith("\r\n")) {
		toParse = body.slice(0, -2);
	} else if (body.endsWith("\n") || body.endsWith("\r")) {
		toParse = body.slice(0, -1);
	}

	const { matrix, diagnostics } = parseCSVMatrixWithDiagnostics(toParse, delimiter);
	if (matrix.length === 0) {
		// Empty input → no trailing newline (nothing to trail). Non-empty but
		// contentless input (e.g. just "\n") uses the detected trailingNewline.
		return { headers: [], rows: [], eol, trailingNewline: body.length === 0 ? false : trailingNewline, hasBOM, diagnostics };
	}

	if (!firstRowIsHeader) {
		return {
			headers: [],
			rows: matrix,
			eol,
			trailingNewline,
			hasBOM,
			diagnostics,
		};
	}

	return {
		headers: matrix[0]!,
		rows: matrix.slice(1),
		eol,
		trailingNewline,
		hasBOM,
		diagnostics,
	};
}

export function parseCSV(raw: string, delimiter: string, options?: ParseOptions): CSVParsed {
	// Routed through the diagnostics parser; findings are discarded here so
	// the normalized output contract is unchanged.
	const result = parseCSVWithDiagnostics(raw, delimiter, options);
	return {
		headers: result.headers,
		rows: result.rows,
		eol: result.eol,
		trailingNewline: result.trailingNewline,
		hasBOM: result.hasBOM,
	};
}

// Preserved legacy entry point (F12): same signature/behavior as before,
// diagnostics-collecting implementation lives in parseCSVMatrixWithDiagnostics.
// Unreferenced: parseCSV() routes through parseCSVWithDiagnostics instead.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function parseCSVMatrix(raw: string, delimiter: string): string[][] {
	/* istanbul ignore next: legacy shim with no callers; kept for API history. */
	return parseCSVMatrixWithDiagnostics(raw, delimiter).matrix;
}

function parseCSVMatrixWithDiagnostics(
	raw: string,
	delimiter: string,
): { matrix: string[][]; diagnostics: CsvDiagnostic[] } {
	if (raw.length === 0) {
		return { matrix: [], diagnostics: [] };
	}

	const rows: string[][] = [[]];
	const diagnostics: CsvDiagnostic[] = [];
	let currentField = "";
	let inQuotes = false;
	/** Offset of the opening quote of the currently open quoted field. */
	let quoteOpenOffset = -1;
	/** Set after a closing quote; the next non-delimiter/non-newline char is stray text. */
	let afterClosingQuote = false;

	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];

		if (inQuotes) {
			if (ch === '"') {
				if (raw[i + 1] === '"') {
					currentField += '"';
					i++;
				} else {
					inQuotes = false;
					afterClosingQuote = true;
				}
			} else {
				currentField += ch;
			}
			continue;
		}

		if (ch === '"') {
			if (afterClosingQuote) {
				// A quote opening right after a close (e.g. `"a""b"`) is both
				// stray text after the close and a mid-field quote; report the
				// former here and the latter below.
				diagnostics.push({
					record: rows.length - 1,
					field: rows[rows.length - 1]!.length,
					offset: i,
					message: "text after closing quote before delimiter or newline",
				});
				afterClosingQuote = false;
			}
			if (currentField.length > 0) {
				diagnostics.push({
					record: rows.length - 1,
					field: rows[rows.length - 1]!.length,
					offset: i,
					message: "quote inside unquoted field",
				});
			}
			inQuotes = true;
			quoteOpenOffset = i;
			continue;
		}

		if (afterClosingQuote && ch !== delimiter && ch !== "\n" && ch !== "\r") {
			diagnostics.push({
				record: rows.length - 1,
				field: rows[rows.length - 1]!.length,
				offset: i,
				message: "text after closing quote before delimiter or newline",
			});
			afterClosingQuote = false;
		}

		if (ch === delimiter) {
			rows[rows.length - 1]?.push(currentField);
			currentField = "";
			continue;
		}

		if (ch === "\n" || ch === "\r") {
			rows[rows.length - 1]?.push(currentField);
			currentField = "";

			if (ch === "\r" && raw[i + 1] === "\n") {
				i++;
			}

			rows.push([]);
			continue;
		}

		currentField += ch;
	}

	if (inQuotes) {
		diagnostics.push({
			record: rows.length - 1,
			field: rows[rows.length - 1]!.length,
			offset: quoteOpenOffset,
			message: "unterminated quoted field",
		});
	}

	rows[rows.length - 1]?.push(currentField);
	return { matrix: rows, diagnostics };
}

export function serializeCSV(
	headers: string[],
	rows: string[][],
	delimiter: string,
	options?: SerializeOptions,
): string {
	const eol = options?.eol ?? "\n";
	// Default trailing newline to true (most text editors add one)
	const trailingNewline = options?.trailingNewline ?? true;
	const firstRowIsHeader = options?.firstRowIsHeader ?? true;
	const hasBOM = options?.hasBOM ?? false;
	const bom = hasBOM ? "\uFEFF" : "";

	const lines: string[] = [];

	// Completely empty grid (no headers, no rows) preserves the BOM and the
	// observable trailing-line flag captured during parsing.
	if (headers.length === 0 && rows.length === 0) {
		// An empty-content file that consists of a line ending is still distinct
		// from an empty file. Preserve it in both header modes.
		if (trailingNewline) return bom + eol;
		return bom;
	}

	// Only emit header line when firstRowIsHeader is true (and there are headers)
	const serializeLine = (fields: string[]): string => {
		const line = fields.map((field) => quoteField(field, delimiter)).join(delimiter);
		// A bare empty line is indistinguishable from no record after the parser
		// removes a trailing separator. Quote a sole empty field so blank
		// rows/headers created in the grid survive a save and reopen.
		return fields.length === 1 && line === "" ? '""' : line;
	};

	if (firstRowIsHeader && headers.length > 0) {
		lines.push(serializeLine(headers));
	}

	for (const row of rows) {
		lines.push(serializeLine(row));
	}

	const body = lines.join(eol);
	return bom + (trailingNewline ? body + eol : body);
}

function detectEol(raw: string): CsvEol {
	let inQuotes = false;

	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];
		if (ch === '"') {
			if (inQuotes && raw[i + 1] === '"') {
				i++;
			} else {
				inQuotes = !inQuotes;
			}
			continue;
		}

		if (inQuotes) continue;
		if (ch === "\r") return raw[i + 1] === "\n" ? "\r\n" : "\r";
		if (ch === "\n") return "\n";
	}

	return "\n";
}

function quoteField(field: string, delimiter: string): string {
	if (field.includes(delimiter) || field.includes('"') || field.includes("\n") || field.includes("\r")) {
		return '"' + field.replace(/"/g, '""') + '"';
	}

	return field;
}
