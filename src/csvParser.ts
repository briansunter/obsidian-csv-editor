export interface CSVParsed {
	headers: string[];
	rows: string[][];
}

export function parseCSV(raw: string, delimiter: string): CSVParsed {
	const matrix = parseCSVMatrix(raw, delimiter);
	if (matrix.length === 0) {
		return { headers: [], rows: [] };
	}

	return {
		headers: matrix[0] ?? [],
		rows: matrix.slice(1),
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

export function serializeCSV(headers: string[], rows: string[][], delimiter: string): string {
	const lines: string[] = [headers.map((header) => quoteField(header, delimiter)).join(delimiter)];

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
