import { afterEach, describe, expect, it, vi } from "vitest";
import { SaveCoordinator } from "../../src/saveCoordinator";
import { parseTSV } from "../../src/clipboardUtils";
import { getCellPositionFromElement, rebuildRow } from "../../src/gridUtils";
import { createRow } from "../../src/clipboardUtils";

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("SaveCoordinator flushWithResult + sync-throw coverage", () => {
	it("flushWithResult resolves saved when the pending snapshot lands", async () => {
		const save = vi.fn().mockResolvedValue(undefined);
		const onDirtyChange = vi.fn();
		const coordinator = new SaveCoordinator({ save, autoSave: false, autoSaveDelay: 0, onDirtyChange });

		coordinator.schedule("hello");
		expect(coordinator.isDirty()).toBe(true);

		await expect(coordinator.flushWithResult()).resolves.toEqual({ status: "saved" });
		expect(save).toHaveBeenCalledWith("hello");
		expect(coordinator.isDirty()).toBe(false);
		expect(coordinator.getLastError()).toBeNull();
		expect(onDirtyChange).toHaveBeenCalledWith(true);
		expect(onDirtyChange).toHaveBeenCalledWith(false);
	});

	it("flushWithResult maps a rejected save to failed", async () => {
		const error = new Error("nope");
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const coordinator = new SaveCoordinator({
			save: vi.fn().mockRejectedValue(error),
			autoSave: false,
			autoSaveDelay: 0,
		});

		coordinator.schedule("data");
		await expect(coordinator.flushWithResult()).resolves.toEqual({ status: "failed", error });
		expect(coordinator.isDirty()).toBe(true);
		expect(coordinator.getLastError()).toBe(error);
		consoleSpy.mockRestore();
	});

	it("handles a synchronously-throwing save without losing the pending snapshot", async () => {
		const error = new Error("sync boom");
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const coordinator = new SaveCoordinator({
			save: () => { throw error; },
			autoSave: false,
			autoSaveDelay: 0,
		});

		await expect(coordinator.saveNow("v")).rejects.toThrow("sync boom");
		expect(coordinator.isDirty()).toBe(true);
		expect(coordinator.getLastError()).toBe(error);
		await expect(coordinator.flushWithResult()).resolves.toEqual({
			status: "failed",
			error: expect.any(Error),
		});
		consoleSpy.mockRestore();
	});

	it("saveNow rejection keeps dirty at the coordinator level", async () => {
		const error = new Error("disk full");
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const coordinator = new SaveCoordinator({
			save: vi.fn().mockRejectedValue(error),
			autoSave: false,
			autoSaveDelay: 0,
		});

		await expect(coordinator.saveNow("unsaved")).rejects.toThrow("disk full");
		expect(coordinator.isDirty()).toBe(true);
		consoleSpy.mockRestore();
	});
});

describe("small-module edge coverage (keeps global thresholds green)", () => {
	it("parseTSV preserves a trailing empty cell after a tab", () => {
		expect(parseTSV("a\t")).toEqual([["a", ""]]);
	});

	it("rebuildRow falls back to colCount for non-finite field counts", () => {
		const row = createRow(["a", "b"], 2);
		const nanRow = rebuildRow(row, 2, (i) => row[`col${i}`] ?? "", { fieldCount: NaN });
		expect(nanRow.col0).toBe("a");
		const infRow = rebuildRow(row, 3, (i) => row[`col${i}`] ?? "", { fieldCount: Infinity });
		expect(infRow.col2).toBe("");
	});

	it("getCellPositionFromElement returns null when aria attributes are missing", () => {
		const wrapper = document.createElement("div");
		const rowEl = document.createElement("div");
		rowEl.setAttribute("role", "row");
		rowEl.setAttribute("aria-rowindex", "2");
		const cellEl = document.createElement("div");
		cellEl.setAttribute("role", "gridcell");
		cellEl.textContent = "x";
		rowEl.appendChild(cellEl);
		wrapper.appendChild(rowEl);
		const gridcell = wrapper.querySelector("[role='gridcell']")!;
		// No aria-colindex on the cell and no usable row attr path → null.
		expect(getCellPositionFromElement(gridcell)).toBeNull();
	});
});
