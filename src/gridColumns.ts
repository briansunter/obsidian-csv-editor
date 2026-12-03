import { CellEditor } from "./CellEditor";
import type { Column } from "react-data-grid";
import type { Row } from "./clipboardUtils";

export type CSVColumn = Column<Row> & {
	key: string;
	name: string;
	headerValue: string;
	/** Stable during this session, including column moves and undo. Never serialized. */
	id: symbol;
};

export function makeColumn(index: number, headerValue = "", resizable = true, id = Symbol()): CSVColumn {
	return {
		id,
		key: `col${index}`,
		name: headerValue || `Column ${index + 1}`,
		headerValue,
		renderEditCell: CellEditor,
		resizable,
		sortable: true,
	};
}
