import { afterEach, describe, expect, it, vi } from "vitest";
import { SaveCoordinator } from "../../src/saveCoordinator";

function deferred(): { promise: Promise<void>; resolve: () => void } {
	let resolve!: () => void;
	const promise = new Promise<void>((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("SaveCoordinator held (formatting warnings)", () => {
	it("does not auto-save or flush while held, but an explicit saveNow writes", async () => {
		vi.useFakeTimers();
		const save = vi.fn(() => Promise.resolve());
		const coordinator = new SaveCoordinator({ save, autoSave: true, autoSaveDelay: 10, held: true });
		coordinator.schedule("edit");
		vi.advanceTimersByTime(100);
		await coordinator.flush();
		expect(save).not.toHaveBeenCalled();
		expect(coordinator.isDirty()).toBe(true);
		expect(coordinator.isHeld()).toBe(true);

		await coordinator.saveNow("explicit");
		expect(save).toHaveBeenCalledWith("explicit");
		expect(coordinator.isDirty()).toBe(false);
	});

	it("an edit queued behind an in-flight save is not auto-saved after holding", async () => {
		let resolveFirst!: () => void;
		const save = vi.fn((text: string) => text === "first" ? new Promise<void>((r) => { resolveFirst = r; }) : Promise.resolve());
		const coordinator = new SaveCoordinator({ save, autoSave: true, autoSaveDelay: 0 });
		const first = coordinator.saveNow("first");
		coordinator.setHeld(true);
		coordinator.schedule("second");
		resolveFirst();
		await first.catch(() => undefined);
		await Promise.resolve();
		expect(save).toHaveBeenCalledTimes(1);
		expect(coordinator.isDirty()).toBe(true);
	});

	it("resuming schedules the pending edit", async () => {
		vi.useFakeTimers();
		const save = vi.fn(() => Promise.resolve());
		const coordinator = new SaveCoordinator({ save, autoSave: true, autoSaveDelay: 10, held: true });
		coordinator.schedule("edit");
		coordinator.setHeld(false);
		vi.advanceTimersByTime(20);
		await vi.waitFor(() => expect(save).toHaveBeenCalledWith("edit"));
		coordinator.setHeld(true);
		coordinator.schedule("later");
		vi.advanceTimersByTime(20);
		expect(save).toHaveBeenCalledTimes(1);
	});
});

describe("SaveCoordinator", () => {
	it("still writes a newer snapshot when the older in-flight save fails", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		let rejectFirst!: (error: unknown) => void;
		const save = vi.fn((text: string) =>
			text === "old"
				? new Promise<void>((_resolve, reject) => { rejectFirst = reject; })
				: Promise.resolve(),
		);
		const coordinator = new SaveCoordinator({ save, autoSave: false, autoSaveDelay: 0 });
		const oldSave = coordinator.saveNow("old");
		await vi.waitFor(() => expect(save).toHaveBeenCalledWith("old"));

		const overwrite = coordinator.saveNow("new");
		rejectFirst(new Error("conflict"));
		// Both callers wait for the latest snapshot, which now reaches disk.
		await expect(oldSave).resolves.toBeUndefined();
		await expect(overwrite).resolves.toBeUndefined();
		expect(save).toHaveBeenLastCalledWith("new");
		expect(coordinator.isDirty()).toBe(false);
	});

	it("retries a same-text request queued behind a failing save of that text", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		let calls = 0;
		let rejectFirst!: (error: unknown) => void;
		const save = vi.fn(() => {
			calls++;
			return calls === 1
				? new Promise<void>((_resolve, reject) => { rejectFirst = reject; })
				: Promise.resolve();
		});
		const coordinator = new SaveCoordinator({ save, autoSave: false, autoSaveDelay: 0 });
		const first = coordinator.saveNow("v2");
		await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
		// The user authorizes an overwrite with the same text while v2 is in flight.
		const overwrite = coordinator.saveNow("v2");
		rejectFirst(new Error("stale baseline"));
		await expect(overwrite).resolves.toBeUndefined();
		await expect(first).resolves.toBeUndefined();
		expect(save).toHaveBeenCalledTimes(2);
		expect(coordinator.isDirty()).toBe(false);
	});

	it("rethrows when the failed save was the latest snapshot", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const save = vi.fn(() => Promise.reject(new Error("disk full")));
		const coordinator = new SaveCoordinator({ save, autoSave: false, autoSaveDelay: 0 });
		await expect(coordinator.saveNow("only")).rejects.toThrow("disk full");
		expect(save).toHaveBeenCalledTimes(1);
		expect(coordinator.isDirty()).toBe(true);
	});

	it("serializes a newer edit after an in-flight save", async () => {
		const saves: string[] = [];
		const pending = new Map<string, ReturnType<typeof deferred>>();
		const save = vi.fn((text: string) => {
			saves.push(text);
			const result = deferred();
			pending.set(text, result);
			return result.promise;
		});
		const coordinator = new SaveCoordinator({ save, autoSave: false, autoSaveDelay: 0 });

		const flush = coordinator.saveNow("first");
		await vi.waitFor(() => expect(save).toHaveBeenCalledWith("first"));
		coordinator.schedule("second");

		pending.get("first")!.resolve();
		await vi.waitFor(() => expect(save).toHaveBeenCalledWith("second"));
		expect(saves).toEqual(["first", "second"]);

		pending.get("second")!.resolve();
		await flush;
		expect(coordinator.isDirty()).toBe(false);
	});

	it("debounces to the latest snapshot", async () => {
		vi.useFakeTimers();
		const save = vi.fn().mockResolvedValue(undefined);
		const coordinator = new SaveCoordinator({ save, autoSave: true, autoSaveDelay: 100 });

		coordinator.schedule("first");
		await vi.advanceTimersByTimeAsync(50);
		coordinator.schedule("second");
		await vi.advanceTimersByTimeAsync(99);
		expect(save).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
		expect(save).toHaveBeenCalledWith("second");
		await vi.waitFor(() => expect(coordinator.isDirty()).toBe(false));
	});

	it("keeps the latest snapshot dirty after a failed save", async () => {
		const error = new Error("disk full");
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const coordinator = new SaveCoordinator({
			save: vi.fn().mockRejectedValue(error),
			autoSave: false,
			autoSaveDelay: 0,
		});

		await expect(coordinator.saveNow("unsaved")).rejects.toThrow("disk full");

		expect(coordinator.isDirty()).toBe(true);
		expect(coordinator.getLastError()).toBe(error);
		await expect(coordinator.flushWithResult()).resolves.toEqual({ status: "failed", error });
		expect(consoleSpy).toHaveBeenCalledWith("CSV Sheet Editor save failed", error);
	});

	it("flushes cleanly when there is no pending snapshot", async () => {
		const coordinator = new SaveCoordinator({
			save: vi.fn().mockResolvedValue(undefined),
			autoSave: true,
			autoSaveDelay: 0,
		});

		await expect(coordinator.flush()).resolves.toBeUndefined();
	});
});
