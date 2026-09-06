import { afterEach, describe, expect, it, vi } from "vitest";
import { SaveCoordinator } from "../../src/saveCoordinator";

/**
 * File-session invariants for the save path used by CSVEditorView.
 *
 * CSVEditorView itself needs a live Obsidian leaf (FileView, contentEl,
 * workspace events), which the unit environment cannot construct faithfully.
 * These tests therefore drive the real SaveCoordinator — the component that
 * owns every file-session guarantee (serialized saves, dirty tracking,
 * failure retention) — against a fake vault with deferred promises, one
 * coordinator per open pane/session, mirroring how the view wires one
 * coordinator per loaded file.
 */

interface Deferred {
	promise: Promise<void>;
	resolve: () => void;
	reject: (error: unknown) => void;
}

function deferred(): Deferred {
	let resolve!: () => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<void>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

/** Minimal vault stub: versioned files plus controllable async modify gates. */
function makeVault() {
	const files = new Map<string, { content: string; rev: number }>();
	const writes: { path: string; content: string; rev: number }[] = [];
	return {
		writes,
		seed(path: string, content: string) {
			files.set(path, { content, rev: 0 });
		},
		read(path: string): { content: string; rev: number } {
			const file = files.get(path);
			if (!file) throw new Error(`file not found: ${path}`);
			return { ...file };
		},
		/** Optimistic-concurrency write: rejects when baseRev is stale. */
		modify(path: string, content: string, baseRev: number, gate?: Deferred): Promise<void> {
			const file = files.get(path);
			if (!file) return Promise.reject(new Error(`file not found: ${path}`));
			const apply = () => {
				const current = files.get(path)!;
				if (baseRev !== current.rev) {
					throw new Error(`stale revision: base ${baseRev}, current ${current.rev}`);
				}
				files.set(path, { content, rev: current.rev + 1 });
				writes.push({ path, content, rev: current.rev + 1 });
			};
			if (gate) {
				return gate.promise.then(apply);
			}
			try {
				apply();
				return Promise.resolve();
			} catch (error) {
				return Promise.reject(error instanceof Error ? error : new Error(String(error)));
			}
		},
		content(path: string): string {
			return files.get(path)?.content ?? "";
		},
	};
}

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("file sessions over SaveCoordinator + fake vault", () => {
	it("save-fails-during-close keeps the draft recoverable", async () => {
		const vault = makeVault();
		vault.seed("a.csv", "h\n1\n");
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

		const gate = deferred();
		let gateOpen = true;
		const coordinator = new SaveCoordinator({
			save: (text) => vault.modify("a.csv", text, 0, gateOpen ? gate : undefined),
			autoSave: false,
			autoSaveDelay: 0,
		});

		// Close begins: flush the pending draft, but the disk write fails.
		// The flush rejects, the draft stays dirty, and the failure is recorded.
		const close = coordinator.saveNow("h\n1\ndraft\n");
		gate.reject(new Error("disk full"));
		await expect(close).rejects.toThrow("disk full");

		expect(coordinator.isDirty()).toBe(true);
		expect(coordinator.getLastError()).toMatchObject({ message: "disk full" });
		expect(vault.content("a.csv")).toBe("h\n1\n");

		// Retry after the failure: the retained draft is written verbatim.
		gateOpen = false;
		await coordinator.saveNow("h\n1\ndraft\n");
		expect(coordinator.isDirty()).toBe(false);
		expect(coordinator.getLastError()).toBe(null);
		expect(vault.content("a.csv")).toBe("h\n1\ndraft\n");
		expect(consoleSpy).toHaveBeenCalledWith("CSV Editor save failed", expect.any(Error));
	});

	it("edit-during-refresh-read preserves the newer revision", async () => {
		const vault = makeVault();
		vault.seed("a.csv", "h\n1\n");
		const inFlight = deferred();
		let gate: Deferred | null = inFlight;
		const coordinator = new SaveCoordinator({
			// First write hangs (refresh read in progress); later writes pass through.
			save: (text) => {
				const current = gate;
				gate = null;
				return vault.modify("a.csv", text, vault.read("a.csv").rev, current ?? undefined);
			},
			autoSave: false,
			autoSaveDelay: 0,
		});

		const flush = coordinator.saveNow("h\n1\n");
		await Promise.resolve();
		// A newer edit lands while the first save is still in flight.
		coordinator.schedule("h\n1\nnewer\n");
		inFlight.resolve();
		await flush;

		expect(vault.content("a.csv")).toBe("h\n1\nnewer\n");
		expect(coordinator.isDirty()).toBe(false);
	});

	it("two-pane stale save conflicts: loser stays dirty, winner content survives", async () => {
		const vault = makeVault();
		vault.seed("shared.csv", "h\nbase\n");
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

		// Both panes read rev 0.
		const baseA = vault.read("shared.csv");
		const baseB = vault.read("shared.csv");

		const paneA = new SaveCoordinator({
			save: (text) => vault.modify("shared.csv", text, baseA.rev),
			autoSave: false,
			autoSaveDelay: 0,
		});
		const paneB = new SaveCoordinator({
			save: (text) => vault.modify("shared.csv", text, baseB.rev),
			autoSave: false,
			autoSaveDelay: 0,
		});

		await paneA.saveNow("h\nfrom-a\n");
		expect(vault.content("shared.csv")).toBe("h\nfrom-a\n");

		// Pane B is stale: its write is rejected and its draft stays dirty.
		await expect(paneB.saveNow("h\nfrom-stale-b\n")).rejects.toThrow("stale revision");
		expect(paneB.isDirty()).toBe(true);
		expect(vault.content("shared.csv")).toBe("h\nfrom-a\n");
	});

	it("old session completion after file switch leaves the new file untouched", async () => {
		const vault = makeVault();
		vault.seed("old.csv", "h\nold\n");
		vault.seed("new.csv", "h\nnew\n");

		const oldGate = deferred();
		const oldSession = new SaveCoordinator({
			save: (text) => vault.modify("old.csv", text, 0, oldGate),
			autoSave: false,
			autoSaveDelay: 0,
		});
		const newSession = new SaveCoordinator({
			save: (text) => vault.modify("new.csv", text, 0),
			autoSave: false,
			autoSaveDelay: 0,
		});

		// Switch files while the old session still has a save in flight.
		const oldFlush = oldSession.saveNow("h\nold-edit\n");
		await newSession.saveNow("h\nnew-edit\n");
		expect(vault.content("new.csv")).toBe("h\nnew-edit\n");

		// The old session completes late: it must land on the old file only.
		oldGate.resolve();
		await oldFlush;
		expect(vault.content("old.csv")).toBe("h\nold-edit\n");
		expect(vault.content("new.csv")).toBe("h\nnew-edit\n");
		expect(newSession.isDirty()).toBe(false);
	});
});
