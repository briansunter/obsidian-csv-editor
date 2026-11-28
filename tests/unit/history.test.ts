import { describe, expect, it } from "vitest";
import {
	HISTORY_CAP,
	createHistory,
	pushSnapshot,
	undo,
	redo,
	type GridSnapshot,
} from "../../src/history";
import { createRow } from "../../src/clipboardUtils";

function makeSnapshot(label: string): GridSnapshot {
	return {
		rows: [createRow([label])],
		columns: [{ id: Symbol(), key: "col0", name: label, headerValue: label }],
		sortColumns: [],
	};
}

function makeSnapshotWithWidths(label: string, widths: Map<string, { type: "resized" | "measured"; width: number }>): GridSnapshot {
	return {
		rows: [createRow([label])],
		columns: [{ id: Symbol(), key: "col0", name: label, headerValue: label }],
		sortColumns: [],
		columnWidths: widths,
	};
}

describe("createHistory", () => {
	it("creates empty undo and redo stacks", () => {
		const h = createHistory();
		expect(h.undoStack).toHaveLength(0);
		expect(h.redoStack).toHaveLength(0);
	});
});

describe("pushSnapshot", () => {
	it("adds a snapshot to the undo stack", () => {
		let h = createHistory();
		h = pushSnapshot(h, makeSnapshot("a"));
		expect(h.undoStack).toHaveLength(1);
		expect(h.undoStack[0]!.columns[0]!.headerValue).toBe("a");
	});

	it("clears the redo stack on push", () => {
		let h = createHistory();
		h = pushSnapshot(h, makeSnapshot("a"));
		// Simulate undo to populate redo stack
		const current = makeSnapshot("b");
		const undoResult = undo(h, current);
		expect(undoResult).not.toBeNull();
		h = undoResult!.next;
		expect(h.redoStack).toHaveLength(1);

		// Push a new snapshot — redo stack should be cleared
		h = pushSnapshot(h, makeSnapshot("c"));
		expect(h.redoStack).toHaveLength(0);
	});

	it("caps the undo stack at HISTORY_CAP entries (drops oldest)", () => {
		let h = createHistory();
		for (let i = 0; i < HISTORY_CAP + 10; i++) {
			h = pushSnapshot(h, makeSnapshot(`item-${i}`));
		}
		expect(h.undoStack).toHaveLength(HISTORY_CAP);
		// The oldest entries (0..9) were dropped; the first remaining is item-10
		expect(h.undoStack[0]!.columns[0]!.headerValue).toBe("item-10");
	});

	it("accumulates multiple snapshots in order", () => {
		let h = createHistory();
		h = pushSnapshot(h, makeSnapshot("first"));
		h = pushSnapshot(h, makeSnapshot("second"));
		h = pushSnapshot(h, makeSnapshot("third"));
		expect(h.undoStack).toHaveLength(3);
		expect(h.undoStack[2]!.columns[0]!.headerValue).toBe("third");
	});
});

describe("undo", () => {
	it("returns null when undo stack is empty", () => {
		const h = createHistory();
		const result = undo(h, makeSnapshot("current"));
		expect(result).toBeNull();
	});

	it("pops the top of the undo stack and returns the snapshot", () => {
		let h = createHistory();
		h = pushSnapshot(h, makeSnapshot("state-a"));
		h = pushSnapshot(h, makeSnapshot("state-b"));

		const current = makeSnapshot("state-c");
		const result = undo(h, current);

		expect(result).not.toBeNull();
		expect(result!.snapshot.columns[0]!.headerValue).toBe("state-b");
		expect(result!.next.undoStack).toHaveLength(1);
		expect(result!.next.undoStack[0]!.columns[0]!.headerValue).toBe("state-a");
	});

	it("pushes the current state onto the redo stack", () => {
		let h = createHistory();
		h = pushSnapshot(h, makeSnapshot("state-a"));

		const current = makeSnapshot("current");
		const result = undo(h, current);

		expect(result).not.toBeNull();
		expect(result!.next.redoStack).toHaveLength(1);
		expect(result!.next.redoStack[0]!.columns[0]!.headerValue).toBe("current");
	});

	it("does not mutate the original history state", () => {
		let h = createHistory();
		h = pushSnapshot(h, makeSnapshot("state-a"));
		const originalUndoLength = h.undoStack.length;

		undo(h, makeSnapshot("current"));

		// Original state unchanged
		expect(h.undoStack).toHaveLength(originalUndoLength);
	});
});

describe("redo", () => {
	it("returns null when redo stack is empty", () => {
		const h = createHistory();
		const result = redo(h, makeSnapshot("current"));
		expect(result).toBeNull();
	});

	it("pops the top of the redo stack and returns the snapshot", () => {
		let h = createHistory();
		h = pushSnapshot(h, makeSnapshot("state-a"));

		const current = makeSnapshot("state-b");
		const undoResult = undo(h, current);
		expect(undoResult).not.toBeNull();
		h = undoResult!.next;
		// h.redoStack has "state-b" at top

		const redoResult = redo(h, undoResult!.snapshot);
		expect(redoResult).not.toBeNull();
		expect(redoResult!.snapshot.columns[0]!.headerValue).toBe("state-b");
	});

	it("pushes the current state onto the undo stack", () => {
		let h = createHistory();
		h = pushSnapshot(h, makeSnapshot("state-a"));

		const current = makeSnapshot("state-b");
		const undoResult = undo(h, current);
		h = undoResult!.next;

		const redoResult = redo(h, makeSnapshot("state-a-restored"));
		expect(redoResult).not.toBeNull();
		expect(redoResult!.next.undoStack).toHaveLength(1);
		expect(redoResult!.next.undoStack[0]!.columns[0]!.headerValue).toBe("state-a-restored");
	});

	it("does not mutate the original history state", () => {
		let h = createHistory();
		h = pushSnapshot(h, makeSnapshot("state-a"));
		const undoResult = undo(h, makeSnapshot("current"));
		h = undoResult!.next;
		const originalRedoLength = h.redoStack.length;

		redo(h, makeSnapshot("after-undo"));

		// Original state unchanged
		expect(h.redoStack).toHaveLength(originalRedoLength);
	});

	it("new push after undo clears redo stack", () => {
		let h = createHistory();
		h = pushSnapshot(h, makeSnapshot("state-a"));
		h = pushSnapshot(h, makeSnapshot("state-b"));

		const undoResult = undo(h, makeSnapshot("current"));
		expect(undoResult).not.toBeNull();
		h = undoResult!.next;
		expect(h.redoStack).toHaveLength(1);

		// New mutation — clears redo
		h = pushSnapshot(h, makeSnapshot("new-state"));
		expect(h.redoStack).toHaveLength(0);
	});
});

describe("undo/redo round-trip", () => {
	it("undo then redo restores the original state", () => {
		let h = createHistory();
		h = pushSnapshot(h, makeSnapshot("state-a"));

		const current = makeSnapshot("state-b");
		const undoResult = undo(h, current);
		expect(undoResult).not.toBeNull();
		expect(undoResult!.snapshot.columns[0]!.headerValue).toBe("state-a");

		h = undoResult!.next;

		const redoResult = redo(h, undoResult!.snapshot);
		expect(redoResult).not.toBeNull();
		expect(redoResult!.snapshot.columns[0]!.headerValue).toBe("state-b");
	});

	it("multiple undos followed by multiple redos cycle correctly", () => {
		let h = createHistory();
		const snapA = makeSnapshot("state-a");
		const snapB = makeSnapshot("state-b");
		const snapC = makeSnapshot("state-c");

		h = pushSnapshot(h, snapA);
		h = pushSnapshot(h, snapB);

		// current is state-c, undo twice
		const u1 = undo(h, snapC);
		expect(u1!.snapshot.columns[0]!.headerValue).toBe("state-b");
		h = u1!.next;

		const u2 = undo(h, u1!.snapshot);
		expect(u2!.snapshot.columns[0]!.headerValue).toBe("state-a");
		h = u2!.next;

		// redo twice to get back
		const r1 = redo(h, u2!.snapshot);
		expect(r1!.snapshot.columns[0]!.headerValue).toBe("state-b");
		h = r1!.next;

		const r2 = redo(h, r1!.snapshot);
		expect(r2!.snapshot.columns[0]!.headerValue).toBe("state-c");
	});
});

// ─── columnWidths in snapshots (BUG 4) ───────────────────────────────────────

describe("columnWidths in GridSnapshot", () => {
	it("snapshot can carry columnWidths", () => {
		const widths = new Map([
			["col0", { type: "resized" as const, width: 120 }],
			["col1", { type: "measured" as const, width: 80 }],
		]);
		const snap = makeSnapshotWithWidths("label", widths);
		expect(snap.columnWidths).toBe(widths);
		expect(snap.columnWidths?.get("col0")?.width).toBe(120);
	});

	it("pushSnapshot preserves columnWidths on the undo stack", () => {
		const widths = new Map([["col0", { type: "resized" as const, width: 150 }]]);
		let h = createHistory();
		h = pushSnapshot(h, makeSnapshotWithWidths("a", widths));
		expect(h.undoStack[0]!.columnWidths?.get("col0")?.width).toBe(150);
	});

	it("undo returns a snapshot with the original columnWidths", () => {
		const widthsBefore = new Map([["col0", { type: "resized" as const, width: 100 }]]);
		const widthsAfter = new Map([["col0", { type: "resized" as const, width: 200 }]]);

		let h = createHistory();
		// Push the "before" state (with widthsBefore)
		h = pushSnapshot(h, makeSnapshotWithWidths("before", widthsBefore));

		// "Current" state has widthsAfter (e.g. after a column was inserted)
		const current = makeSnapshotWithWidths("after", widthsAfter);
		const result = undo(h, current);

		expect(result).not.toBeNull();
		// The restored snapshot should have the original widths
		expect(result!.snapshot.columnWidths?.get("col0")?.width).toBe(100);
		// The redo stack entry (current) should carry widthsAfter
		expect(result!.next.redoStack[0]!.columnWidths?.get("col0")?.width).toBe(200);
	});

	it("redo returns a snapshot with columnWidths from the redo stack", () => {
		const widthsV1 = new Map([["col0", { type: "resized" as const, width: 100 }]]);
		const widthsV2 = new Map([["col0", { type: "resized" as const, width: 200 }]]);

		let h = createHistory();
		h = pushSnapshot(h, makeSnapshotWithWidths("v1", widthsV1));

		// Undo to get v1 back; current is v2
		const undoResult = undo(h, makeSnapshotWithWidths("v2", widthsV2));
		expect(undoResult).not.toBeNull();
		h = undoResult!.next;

		// Redo from v1 should get v2 back (with widthsV2)
		const redoResult = redo(h, undoResult!.snapshot);
		expect(redoResult).not.toBeNull();
		expect(redoResult!.snapshot.columnWidths?.get("col0")?.width).toBe(200);
	});

	it("snapshot without columnWidths is valid (field is optional)", () => {
		const snap = makeSnapshot("no-widths");
		expect(snap.columnWidths).toBeUndefined();
		// Push/pop must not throw when columnWidths is absent
		let h = createHistory();
		h = pushSnapshot(h, snap);
		const result = undo(h, makeSnapshot("current"));
		expect(result).not.toBeNull();
		expect(result!.snapshot.columnWidths).toBeUndefined();
	});
});
