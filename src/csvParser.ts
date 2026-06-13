export interface CSVParsed {
	headers: string[];
	rows: string[][];
	eol: "\n" | "\r\n";
	trailingNewline: boolean;
}

export interface ParseOptions {
	firstRowIsHeader?: boolean;
}

export interface SerializeOptions {
	eol?: "\n" | "\r\n";
	trailingNewline?: boolean;
	/** When false the header line is omitted from the output (for headerless files). */
	firstRowIsHeader?: boolean;
}

/**
 * Sniff the most likely delimiter for `raw` by counting candidate delimiter
 * characters that appear OUTSIDE quoted regions on the first up-to-10
 * non-empty lines.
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
	const candidates = [",", ";", "\t", "|"] as const;

	// Split into at most 10 non-empty lines for sniffing.
	const lines: string[] = [];
	let lineStart = 0;
	for (let i = 0; i <= raw.length && lines.length < 10; i++) {
		const ch = raw[i];
		if (ch === "\n" || ch === "\r" || i === raw.length) {
			const line = raw.slice(lineStart, i).trim();
			if (line.length > 0) lines.push(line);
			// Skip CRLF
			if (ch === "\r" && raw[i + 1] === "\n") i++;
			lineStart = i + 1;
		}
	}

	if (lines.length === 0) return fallback;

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

export function parseCSV(raw: string, delimiter: string, options?: ParseOptions): CSVParsed {
	const firstRowIsHeader = options?.firstRowIsHeader ?? true;

	// Detect EOL style: use whichever appears first, default to "\n"
	const crlfIndex = raw.indexOf("\r\n");
	const lfIndex = raw.indexOf("\n");
	let eol: "\n" | "\r\n" = "\n";
	if (crlfIndex !== -1 && (lfIndex === -1 || crlfIndex <= lfIndex)) {
		eol = "\r\n";
	}

	// Detect trailing newline before stripping
	const trailingNewline = raw.length > 0 && (raw.endsWith("\n") || raw.endsWith("\r"));

	// Strip trailing newline (LF or CRLF) for parsing — prevents phantom empty row
	let toParse = raw;
	if (raw.endsWith("\r\n")) {
		toParse = raw.slice(0, -2);
	} else if (raw.endsWith("\n") || raw.endsWith("\r")) {
		toParse = raw.slice(0, -1);
	}

	const matrix = parseCSVMatrix(toParse, delimiter);
	if (matrix.length === 0) {
		// Empty input → no trailing newline (nothing to trail). Non-empty but
		// contentless input (e.g. just "\n") uses the detected trailingNewline.
		return { headers: [], rows: [], eol, trailingNewline: raw.length === 0 ? false : trailingNewline };
	}

	if (!firstRowIsHeader) {
		return {
			headers: [],
			rows: matrix,
			eol,
			trailingNewline,
		};
	}

	return {
		headers: matrix[0] ?? [],
		rows: matrix.slice(1),
		eol,
		trailingNewline,
	};
}

function parseCSVMatrix(raw: string, delimiter: string): string[][] {
	if (raw.length === 0) {
		return [];
	}

	const rows: string[][] = [[]];
	let currentField = "";
	let inQuotes = false;

	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];

		if (inQuotes) {
			if (ch === '"') {
				if (raw[i + 1] === '"') {
					currentField += '"';
					i++;
				} else {
					inQuotes = false;
				}
			} else {
				currentField += ch;
			}
			continue;
		}

		if (ch === '"') {
			inQuotes = true;
			continue;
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

	rows[rows.length - 1]?.push(currentField);
	return rows;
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

	const lines: string[] = [];

	// Completely empty grid (no headers, no rows) → always "".
	// This covers both the with-header and headerless cases; there is nothing to
	// serialize, and adding a trailing newline would corrupt an originally-empty file.
	if (headers.length === 0 && rows.length === 0) {
		// Headerless empty grid with a trailing newline preserves "\n" round-trip.
		if (!firstRowIsHeader && trailingNewline) return eol;
		return "";
	}

	// Only emit header line when firstRowIsHeader is true (and there are headers)
	if (firstRowIsHeader && headers.length > 0) {
		lines.push(headers.map((header) => quoteField(header, delimiter)).join(delimiter));
	}

	for (const row of rows) {
		lines.push(row.map((cell) => quoteField(cell, delimiter)).join(delimiter));
	}

	if (lines.length === 0) return "";

	const body = lines.join(eol);
	return trailingNewline ? body + eol : body;
}

function quoteField(field: string, delimiter: string): string {
	if (field.includes(delimiter) || field.includes('"') || field.includes("\n") || field.includes("\r")) {
		return '"' + field.replace(/"/g, '""') + '"';
	}

	return field;
}
