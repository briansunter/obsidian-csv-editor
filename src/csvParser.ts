export interface CSVParsed {
	headers: string[];
	rows: string[][];
}

export function parseCSV(raw: string, delimiter: string): CSVParsed {
	const lines = splitCSVLines(raw.trim());
	if (lines.length === 0) return { headers: [], rows: [] };

	const headers = parseCSVLine(lines[0]!, delimiter);
	const rows = lines.slice(1).map((line) => parseCSVLine(line, delimiter));
	return { headers, rows };
}

function splitCSVLines(text: string): string[] {
	const lines: string[] = [];
	let current = "";
	let inQuotes = false;

	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (ch === '"') {
			inQuotes = !inQuotes;
			current += ch;
		} else if ((ch === "\n" || ch === "\r") && !inQuotes) {
			if (ch === "\r" && text[i + 1] === "\n") i++;
			if (current.length > 0 || lines.length > 0) {
				lines.push(current);
				current = "";
			}
		} else {
			current += ch;
		}
	}
	if (current.length > 0 || lines.length > 0) {
		lines.push(current);
	}
	return lines;
}

function parseCSVLine(line: string, delimiter: string): string[] {
	const fields: string[] = [];
	let i = 0;

	while (i <= line.length) {
		if (i === line.length) {
			fields.push("");
			break;
		}

		if (line[i] === '"') {
			const { value, endIndex } = parseQuotedField(line, i);
			fields.push(value);
			i = endIndex;
			if (i < line.length && line[i] === delimiter) {
				i++;
			}
		} else {
			const nextDelim = line.indexOf(delimiter, i);
			if (nextDelim === -1) {
				fields.push(line.slice(i));
				break;
			} else {
				fields.push(line.slice(i, nextDelim));
				i = nextDelim + 1;
			}
		}
	}

	return fields;
}

function parseQuotedField(line: string, start: number): { value: string; endIndex: number } {
	let value = "";
	let i = start + 1; // skip opening quote

	while (i < line.length) {
		if (line[i] === '"') {
			if (i + 1 < line.length && line[i + 1] === '"') {
				value += '"';
				i += 2;
			} else {
				return { value, endIndex: i + 1 };
			}
		} else {
			value += line[i]!;
			i++;
		}
	}

	return { value, endIndex: i };
}

export function serializeCSV(headers: string[], rows: string[][], delimiter: string): string {
	const lines: string[] = [headers.map((h) => quoteField(h, delimiter)).join(delimiter)];

	for (const row of rows) {
		lines.push(row.map((cell) => quoteField(cell, delimiter)).join(delimiter));
	}

	return lines.join("\n");
}

function quoteField(field: string, delimiter: string): string {
	if (field.includes(delimiter) || field.includes('"') || field.includes("\n") || field.includes("\r")) {
		return '"' + field.replace(/"/g, '""') + '"';
	}
	return field;
}
