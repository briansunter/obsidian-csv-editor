import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import { noticeMessages } from "../mocks/obsidian";
import { CSVEditorView, MAX_PERSISTED_RECOVERY_CHARS, readPersistedRecovery, recoveryStorageKey } from "../../src/csvView";
import CSVEditorPlugin from "../../src/main";
import type { SaveCoordinator } from "../../src/saveCoordinator";

/**
 * File-session invariants exercised against the REAL CSVEditorView.
 *
 * The App layer is stubbed at the module boundary (vi.mock below): the stub
 * honors the exact view↔App contract — one SaveCoordinator per mount, flush /
 * discard callbacks via onFlushReady / onDiscardReady, onDirtyChange(dirty,
 * draftText) with the CSV text — without pulling react-data-grid into the
 * unit environment. The vault is fake with deferred reads and failing writes,
 * and its process() is a dumb recorder: it applies whatever the view's
 * saveToDisk callback returns and never resolves conflicts itself.
 */

interface StubStore {
	props: any;
	coordinator: SaveCoordinator | null;
	mounts: number;
	unmounts: number;
}

function stubStore(): StubStore {
	return (globalThis as unknown as { __csvAppStub: StubStore }).__csvAppStub;
}

vi.mock("../../src/CSVEditorApp", async () => {
	const React = await import("react");
	const { SaveCoordinator } = await import("../../src/saveCoordinator");
	const store: StubStore = { props: null, coordinator: null, mounts: 0, unmounts: 0 };
	(globalThis as unknown as { __csvAppStub?: StubStore }).__csvAppStub = store;
	function StubCSVEditorApp(props: any): any {
		const [coordinator] = React.useState(
			() =>
				new SaveCoordinator({
					save: (text: string) => props.onSave(text),
					autoSave: props.autoSave,
					autoSaveDelay: props.autoSaveDelay,
					onDirtyChange: (dirty) => props.onDirtyChange(dirty),
				}),
		);
		store.props = props;
		store.coordinator = coordinator;
		props.onFlushReady?.((draft?: string) => draft === undefined ? coordinator.flush() : coordinator.saveNow(draft));
		props.onDiscardReady?.(() => coordinator.discardPending());
		React.useLayoutEffect(() => {
			store.mounts += 1;
			return () => {
				store.unmounts += 1;
				// Best-effort unmount flush, mirroring the real App.
				coordinator.flush().catch(() => {});
			};
		}, []);
		return React.createElement("div", { "data-testid": "stub-app" }, props.initialData);
	}
	return { default: StubCSVEditorApp };
});

interface Deferred<T> {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

/** Fake vault: versioned in-memory files, deferred reads, failing writes. */
function makeFakeVault() {
	const files = new Map<string, string>();
	const writes: { path: string; content: string }[] = [];
	const processCalls: { path: string }[] = [];
	const modifyHandlers: ((file: TFile) => void)[] = [];
	let readGate: Deferred<string> | null = null;
	let modifyImpl: ((path: string, content: string) => Promise<void>) | null = null;
	return {
		drafts: new Map<string, unknown>(),
		writes,
		processCalls,
		seed(path: string, content: string): void {
			files.set(path, content);
		},
		content(path: string): string | undefined {
			return files.get(path);
		},
		setReadGate(gate: Deferred<string> | null): void {
			readGate = gate;
		},
		setModifyImpl(impl: ((path: string, content: string) => Promise<void>) | null): void {
			modifyImpl = impl;
		},
		async read(file: TFile): Promise<string> {
			if (readGate) return readGate.promise;
			const current = files.get(file.path);
			if (current === undefined) throw new Error(`file not found: ${file.path}`);
			return current;
		},
		async modify(file: TFile, content: string): Promise<void> {
			if (modifyImpl) return modifyImpl(file.path, content);
			if (!files.has(file.path)) throw new Error(`file not found: ${file.path}`);
			files.set(file.path, content);
			writes.push({ path: file.path, content });
		},
		/** Dumb recorder: applies the callback result verbatim, no conflict logic. */
		async process(file: TFile, fn: (data: string) => string): Promise<string> {
			processCalls.push({ path: file.path });
			const disk = files.get(file.path);
			if (disk === undefined) throw new Error(`file not found: ${file.path}`);
			const next = fn(disk);
			if (next !== disk) {
				if (modifyImpl) {
					await modifyImpl(file.path, next);
				} else {
					files.set(file.path, next);
					writes.push({ path: file.path, content: next });
				}
			}
			return next;
		},
		on(_event: string, handler: (file: TFile) => void): unknown {
			modifyHandlers.push(handler);
			return {};
		},
		emitModify(file: TFile): void {
			for (const handler of modifyHandlers) handler(file);
		},
		externalWrite(path: string, content: string): void {
			files.set(path, content);
		},
	};
}

type FakeVault = ReturnType<typeof makeFakeVault>;

function makeFile(path: string): TFile {
	const file = new TFile();
	(file as unknown as { path: string }).path = path;
	(file as unknown as { name: string }).name = path.split("/").pop() ?? path;
	return file;
}

function makeContentEl(): HTMLElement {
	const el = document.createElement("div");
	(el as unknown as { empty: () => void }).empty = () => {
		el.innerHTML = "";
	};
	(el as unknown as { addClasses: (classes: string[]) => void }).addClasses = (classes: string[]) => {
		for (const cls of classes) el.classList.add(cls);
	};
	(el as unknown as { addClass: (cls: string) => void }).addClass = (cls: string) => {
		el.classList.add(cls);
	};
	return el;
}

async function makePlugin(
	stored: unknown,
	leaves: { view: unknown }[] = [],
): Promise<CSVEditorPlugin> {
	const plugin = new (CSVEditorPlugin as unknown as new () => CSVEditorPlugin)();
	(plugin as unknown as { loadData: () => Promise<unknown> }).loadData = () => Promise.resolve(stored);
	(plugin as unknown as { saveData: (data: unknown) => Promise<void> }).saveData = vi.fn(() =>
		Promise.resolve(),
	);
	(plugin as unknown as { app: unknown }).app = {
		workspace: { getLeavesOfType: () => leaves },
	};
	await plugin.loadSettings();
	return plugin;
}

function makeView(plugin: CSVEditorPlugin, vault: FakeVault, file: TFile): CSVEditorView {
	const view = new CSVEditorView({} as never, plugin as never);
	(view as unknown as { app: unknown }).app = {
		vault,
		loadLocalStorage: (key: string) => vault.drafts.get(key) ?? null,
		saveLocalStorage: (key: string, value: unknown) => value === null ? vault.drafts.delete(key) : vault.drafts.set(key, value),
	};
	(view as unknown as { file: TFile }).file = file;
	(view as unknown as { contentEl: HTMLElement }).contentEl = makeContentEl();
	(view as unknown as { registerEvent: (event: unknown) => unknown }).registerEvent = (
		event: unknown,
	) => event;
	return view;
}

/** Drive an edit through the stub App exactly as the real App would. */
function simulateEdit(text: string): void {
	const store = stubStore();
	store.coordinator!.schedule(text);
	store.props.onDirtyChange(true, text);
}

async function waitForStubContent(content: string): Promise<void> {
	await vi.waitFor(() => expect(stubStore().props?.initialData).toBe(content));
}

const openViews: { view: CSVEditorView; file: TFile }[] = [];

async function openFile(plugin: CSVEditorPlugin, vault: FakeVault, path: string): Promise<CSVEditorView> {
	const file = makeFile(path);
	const view = makeView(plugin, vault, file);
	openViews.push({ view, file });
	await view.onLoadFile(file);
	return view;
}

beforeEach(() => {
	CSVEditorView.recoveryByPath.clear();
	try {
		globalThis.localStorage?.clear();
	} catch {
		// Storage may be unavailable; the static map still isolates tests.
	}
	const store = stubStore();
	store.props = null;
	store.coordinator = null;
	store.mounts = 0;
	store.unmounts = 0;
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	// Directly unmount any roots left mounted so React state cannot leak
	// across tests (no saves: the vaults are discarded with the test).
	for (const { view } of openViews.splice(0)) {
		const root = (view as unknown as { root?: { unmount: () => void } | null }).root;
		try {
			root?.unmount();
		} catch {
			// Already unmounted.
		}
		(view as unknown as { root?: null }).root = null;
	}
});

describe("CSVEditorView self-write echoes", () => {
	it("ignores a late read of an older own write after a newer save", async () => {
		const vault = makeFakeVault();
		vault.seed("e.csv", "h\nA\n");
		const plugin = await makePlugin({ autoSave: false });
		const view = await openFile(plugin, vault, "e.csv");
		await waitForStubContent("h\nA\n");
		const file = (view as unknown as { file: TFile }).file;

		const firstWrite = deferred<void>();
		vault.setModifyImpl(async (path, content) => {
			if (content === "h\nB\n") await firstWrite.promise;
			vault.externalWrite(path, content);
		});
		simulateEdit("h\nB\n");
		const flushing = stubStore().coordinator!.flush();
		simulateEdit("h\nC\n");

		// Obsidian reports the B write; its read resolves only after C is saved.
		const lateRead = deferred<string>();
		vault.setReadGate(lateRead);
		vault.emitModify(file);
		firstWrite.resolve();
		await flushing;
		expect(vault.content("e.csv")).toBe("h\nC\n");
		const mountsBefore = stubStore().mounts;

		lateRead.resolve("h\nB\n");
		vault.setReadGate(null);
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(view.hasConflict()).toBe(false);
		expect(stubStore().mounts).toBe(mountsBefore);
		expect(stubStore().props.initialData).toBe("h\nA\n");
	});

	it("still reloads an external revert to a previously saved state", async () => {
		const vault = makeFakeVault();
		vault.seed("e.csv", "h\nA\n");
		const plugin = await makePlugin({ autoSave: false });
		const view = await openFile(plugin, vault, "e.csv");
		await waitForStubContent("h\nA\n");
		const file = (view as unknown as { file: TFile }).file;

		simulateEdit("h\nB\n");
		await stubStore().coordinator!.flush();
		simulateEdit("h\nC\n");
		await stubStore().coordinator!.flush();
		expect(vault.content("e.csv")).toBe("h\nC\n");

		// Later, sync or git restores the earlier saved version B.
		vault.externalWrite("e.csv", "h\nB\n");
		vault.emitModify(file);
		await waitForStubContent("h\nB\n");
		expect(view.hasConflict()).toBe(false);
	});
});

describe("CSVEditorView stale recovery", () => {
	it("drops a recovery record that already matches the disk", async () => {
		const vault = makeFakeVault();
		vault.seed("r.csv", "h\nv1\n");
		vault.drafts.set(recoveryStorageKey("r.csv"), { content: "h\nv1\n", savedAt: 1 });
		const plugin = await makePlugin({ autoSave: false });
		const view = await openFile(plugin, vault, "r.csv");
		await waitForStubContent("h\nv1\n");
		expect(view.getRecoveryNotice()).toBeNull();
		expect(vault.drafts.has(recoveryStorageKey("r.csv"))).toBe(false);

		// A later external edit must not be shadowed by the old draft on reopen.
		vault.externalWrite("r.csv", "h\nv2\n");
		const reopened = await openFile(plugin, vault, "r.csv");
		await waitForStubContent("h\nv2\n");
		expect(reopened.getRecoveryNotice()).toBeNull();
	});
});

describe("CSVEditorView shared recovery record", () => {
	it("a clean second pane closing does not delete the other pane's draft", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const vault = makeFakeVault();
		vault.seed("m.csv", "h\n1\n");
		const plugin = await makePlugin({ autoSave: false });
		const paneB = await openFile(plugin, vault, "m.csv");
		await waitForStubContent("h\n1\n");
		const paneA = await openFile(plugin, vault, "m.csv");
		await waitForStubContent("h\n1\n");

		simulateEdit("h\n1\nA\n");
		// The stub routes the edit to whichever pane rendered last.
		const [dirty, clean] = paneA.getPendingDraft() !== null ? [paneA, paneB] : [paneB, paneA];
		expect(clean.getPendingDraft()).toBeNull();
		vault.setModifyImpl(() => Promise.reject(new Error("disk full")));
		await dirty.onUnloadFile(dirty.file!);
		expect(readPersistedRecovery(dirty.app, "m.csv")?.content).toBe("h\n1\nA\n");

		await clean.onUnloadFile(clean.file!);
		expect(readPersistedRecovery(clean.app, "m.csv")?.content).toBe("h\n1\nA\n");
		expect(CSVEditorView.recoveryByPath.get("m.csv")?.content).toBe("h\n1\nA\n");
	});

	it("a pane that recovers the draft owns it, so its discard clears it", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const vault = makeFakeVault();
		vault.seed("m.csv", "h\n1\n");
		vault.drafts.set(recoveryStorageKey("m.csv"), { content: "h\n1\ndraft\n", savedAt: 1, owner: "csv-view-old" });
		const plugin = await makePlugin({ autoSave: false });
		await openFile(plugin, vault, "m.csv");
		await waitForStubContent("h\n1\ndraft\n");
		stubStore().props.onDiscardRecovery();
		await waitForStubContent("h\n1\n");
		expect(readPersistedRecovery({ loadLocalStorage: (k: string) => vault.drafts.get(k) ?? null, saveLocalStorage: () => undefined } as never, "m.csv")).toBeUndefined();
	});
});

describe("CSVEditorView review-2 regressions", () => {
	it("a draft stashed while auto-save is paused reopens still paused", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const vault = makeFakeVault();
		vault.seed("w.csv", 'a,b\n1,27"\n');
		const plugin = await makePlugin({ autoSave: true });
		const view = await openFile(plugin, vault, "w.csv");
		await waitForStubContent('a,b\n1,27"\n');
		act(() => stubStore().props.onHoldChange(true));
		simulateEdit('a,b\n2,"27"""\n');
		vault.setModifyImpl(() => Promise.reject(new Error("held")));
		await view.onUnloadFile(view.file!);
		expect(readPersistedRecovery(view.app, "w.csv")).toMatchObject({ normalizes: true });

		await openFile(plugin, vault, "w.csv");
		await waitForStubContent('a,b\n2,"27"""\n');
		expect(stubStore().props.pendingNormalization).toBe(true);
	});

	it("closing a pane before its file loads keeps an older session's draft", async () => {
		const vault = makeFakeVault();
		vault.seed("o.csv", "h\n1\n");
		vault.drafts.set(recoveryStorageKey("o.csv"), { content: "h\n1\nold\n", savedAt: 1 });
		vault.drafts.set(recoveryStorageKey("p.csv"), { content: "h\n1\nold2\n", savedAt: 1, owner: "csv-view-1" });
		const plugin = await makePlugin({ autoSave: false });
		const gate = deferred<string>();
		vault.setReadGate(gate);
		for (const path of ["o.csv", "p.csv"]) {
			const file = makeFile(path);
			const view = makeView(plugin, vault, file);
			const loading = view.onLoadFile(file);
			await view.onUnloadFile(file);
			gate.resolve("h\n1\n");
			await loading;
		}
		expect(readPersistedRecovery({ loadLocalStorage: (k: string) => vault.drafts.get(k) ?? null, saveLocalStorage: () => undefined } as never, "o.csv")?.content).toBe("h\n1\nold\n");
		expect(vault.drafts.has(recoveryStorageKey("p.csv"))).toBe(true);
	});

	it("background stash commits an open cell editor before stashing", async () => {
		const vault = makeFakeVault();
		vault.seed("c.csv", "h\n1\n");
		const plugin = await makePlugin({ autoSave: false });
		const view = await openFile(plugin, vault, "c.csv");
		await waitForStubContent("h\n1\n");
		stubStore().props.onCommitEditorReady(() => simulateEdit("h\ntyped\n"));
		view.stashForBackground();
		expect(readPersistedRecovery(view.app, "c.csv")?.content).toBe("h\ntyped\n");
		expect(vault.writes).toHaveLength(0);
	});

	it("Cancel is remembered: no re-prompt, and presentation changes still apply", async () => {
		const vault = makeFakeVault();
		vault.seed("a.csv", "a,b");
		const plugin = await makePlugin({ autoSave: false });
		const view = await openFile(plugin, vault, "a.csv");
		await waitForStubContent("a,b");
		const prompt = vi.fn().mockResolvedValue("cancel");
		view.promptSettingsSwitch = prompt;
		simulateEdit("edited,b");
		plugin.settings.delimiter = ";";
		await view.refresh();
		await view.refresh();
		expect(prompt).toHaveBeenCalledTimes(1);
		plugin.settings.allowColumnResize = !plugin.settings.allowColumnResize;
		expect(await view.applyPresentationSettings()).toBe(true);
		await vi.waitFor(() => expect(stubStore().props.allowColumnResize).toBe(plugin.settings.allowColumnResize));
		expect(stubStore().props.delimiter).toBe(",");
	});

	it("with auto-save on, a failed pre-switch save shows the error instead of prompting", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const vault = makeFakeVault();
		vault.seed("a.csv", "a,b");
		const plugin = await makePlugin({ autoSave: true, autoSaveDelay: 2000 });
		const view = await openFile(plugin, vault, "a.csv");
		await waitForStubContent("a,b");
		const prompt = vi.fn().mockResolvedValue("save");
		view.promptSettingsSwitch = prompt;
		simulateEdit("edited,b");
		vault.setModifyImpl(() => Promise.reject(new Error("disk full")));
		plugin.settings.delimiter = ";";
		await view.refresh();
		expect(prompt).not.toHaveBeenCalled();
		expect(view.hasSaveError()).toBe(true);
	});

	it("serializes prompts from several panes", async () => {
		const vault = makeFakeVault();
		vault.seed("a.csv", "a,b");
		vault.seed("b.csv", "a,b");
		const plugin = await makePlugin({ autoSave: false });
		const first = await openFile(plugin, vault, "a.csv");
		await waitForStubContent("a,b");
		simulateEdit("edited,a");
		const second = await openFile(plugin, vault, "b.csv");
		await waitForStubContent("a,b");
		simulateEdit("edited,b");
		let open = 0;
		let maxOpen = 0;
		const prompt = async () => {
			open++;
			maxOpen = Math.max(maxOpen, open);
			await new Promise((resolve) => setTimeout(resolve, 5));
			open--;
			return "cancel" as const;
		};
		first.promptSettingsSwitch = prompt;
		second.promptSettingsSwitch = prompt;
		plugin.settings.delimiter = ";";
		await Promise.all([first.refresh(), second.refresh()]);
		expect(maxOpen).toBe(1);
	});
});

describe("CSVEditorView recovery size cap", () => {
	it("keeps an oversized draft in memory only and tells the user", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		noticeMessages.length = 0;
		const vault = makeFakeVault();
		vault.seed("big.csv", "h\n1\n");
		vault.drafts.set(recoveryStorageKey("big.csv"), { content: "h\n1\nolder\n", savedAt: 1 });
		const plugin = await makePlugin({ autoSave: false });
		const view = await openFile(plugin, vault, "big.csv");
		await waitForStubContent("h\n1\nolder\n");
		const big = "h\n" + "x".repeat(MAX_PERSISTED_RECOVERY_CHARS) + "\n";
		simulateEdit(big);
		vault.setModifyImpl(() => Promise.reject(new Error("disk full")));
		await view.onUnloadFile(view.file!);

		expect(CSVEditorView.recoveryByPath.get("big.csv")?.content).toBe(big);
		// The older smaller draft is removed rather than left to resurface.
		expect(vault.drafts.has(recoveryStorageKey("big.csv"))).toBe(false);
		expect(noticeMessages).toHaveLength(1);
		expect(noticeMessages[0]).toMatch(/too large .* recovery copy/);
	});

	it("tells the user when vault storage rejects the recovery copy", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		noticeMessages.length = 0;
		const vault = makeFakeVault();
		vault.seed("q.csv", "h\n1\n");
		const plugin = await makePlugin({ autoSave: false });
		const view = await openFile(plugin, vault, "q.csv");
		await waitForStubContent("h\n1\n");
		vault.drafts.set(recoveryStorageKey("q.csv"), { content: "h\n1\nolder\n", savedAt: 1 });
		(view.app as unknown as { saveLocalStorage: (k: string, v: unknown) => void }).saveLocalStorage = (k, v) => {
			if (v !== null) throw new Error("QuotaExceededError");
			vault.drafts.delete(k);
		};
		simulateEdit("h\n1\n2\n");
		vault.setModifyImpl(() => Promise.reject(new Error("disk full")));
		await view.onUnloadFile(view.file!);
		expect(CSVEditorView.recoveryByPath.get("q.csv")?.content).toBe("h\n1\n2\n");
		expect(noticeMessages[0]).toMatch(/could not be stored/);
		// The older draft is removed so it cannot resurface on restart.
		expect(vault.drafts.has(recoveryStorageKey("q.csv"))).toBe(false);
	});
});

describe("CSVEditorView commands", () => {
	it("runs grid commands only while a grid is mounted", async () => {
		const vault = makeFakeVault();
		vault.seed("k.csv", "a\n1\n");
		const plugin = await makePlugin({});
		const view = await openFile(plugin, vault, "k.csv");
		await waitForStubContent("a\n1\n");
		expect(view.canRunCommands()).toBe(false);
		const commands = { save: vi.fn(), selectAll: vi.fn() };
		stubStore().props.onCommandsReady(commands);
		expect(view.canRunCommands()).toBe(true);
		// Select all yields to a focused text field.
		const input = document.createElement("input");
		document.body.appendChild(input);
		input.focus();
		expect(view.canRunCommands("selectAll")).toBe(false);
		expect(view.canRunCommands("save")).toBe(true);
		input.remove();
		expect(view.canRunCommands("selectAll")).toBe(true);
		expect(view.runCommand("selectAll")).toBe(true);
		expect(commands.selectAll).toHaveBeenCalledTimes(1);
		await view.onUnloadFile(view.file!);
		expect(view.canRunCommands()).toBe(false);
		expect(view.runCommand("save")).toBe(false);
		expect(commands.save).not.toHaveBeenCalled();
	});
});

describe("CSVEditorView custom delimiter", () => {
	it("uses a stored custom delimiter instead of sniffing", async () => {
		const vault = makeFakeVault();
		vault.seed("c.csv", "a:b\n1:2\n");
		const plugin = await makePlugin({ delimiter: ":" });
		await openFile(plugin, vault, "c.csv");
		await waitForStubContent("a:b\n1:2\n");
		expect(stubStore().props.delimiter).toBe(":");
	});
});

describe("CSVEditorView background stash", () => {
	it("stashes manual-save edits without writing them", async () => {
		const vault = makeFakeVault();
		vault.seed("b.csv", "h\n1\n");
		const plugin = await makePlugin({ autoSave: false });
		const view = await openFile(plugin, vault, "b.csv");
		await waitForStubContent("h\n1\n");
		simulateEdit("h\n1\nbg\n");
		view.stashForBackground();
		expect(readPersistedRecovery(view.app, "b.csv")?.content).toBe("h\n1\nbg\n");
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(vault.writes).toHaveLength(0);
	});

	it("with auto-save on, also saves and then clears the stash", async () => {
		const vault = makeFakeVault();
		vault.seed("b.csv", "h\n1\n");
		const plugin = await makePlugin({ autoSave: true, autoSaveDelay: 2000 });
		const view = await openFile(plugin, vault, "b.csv");
		await waitForStubContent("h\n1\n");
		simulateEdit("h\n1\nbg\n");
		view.stashForBackground();
		expect(readPersistedRecovery(view.app, "b.csv")?.content).toBe("h\n1\nbg\n");
		await vi.waitFor(() => expect(vault.content("b.csv")).toBe("h\n1\nbg\n"));
		await vi.waitFor(() => expect(readPersistedRecovery(view.app, "b.csv")).toBeUndefined());
	});
});

describe("CSVEditorView quit flush", () => {
	it("writes a debounced edit to disk on quit and clears the recovery record", async () => {
		const vault = makeFakeVault();
		vault.seed("q.csv", "h\n1\n");
		const plugin = await makePlugin({ autoSave: true, autoSaveDelay: 2000 });
		const view = await openFile(plugin, vault, "q.csv");
		await waitForStubContent("h\n1\n");

		simulateEdit("h\n1\nquit\n");
		await view.flushForQuit();

		expect(vault.content("q.csv")).toBe("h\n1\nquit\n");
		expect(readPersistedRecovery(view.app, "q.csv")).toBeUndefined();
		expect(CSVEditorView.recoveryByPath.has("q.csv")).toBe(false);
	});

	it("persists the draft synchronously before the quit write settles", async () => {
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const vault = makeFakeVault();
		vault.seed("q.csv", "h\n1\n");
		const plugin = await makePlugin({ autoSave: true, autoSaveDelay: 2000 });
		const view = await openFile(plugin, vault, "q.csv");
		await waitForStubContent("h\n1\n");

		const write = deferred<void>();
		vault.setModifyImpl(() => write.promise);
		simulateEdit("h\n1\npending\n");
		const quitting = view.flushForQuit();

		// The app may exit here; the draft must already be in vault storage.
		expect(readPersistedRecovery(view.app, "q.csv")?.content).toBe("h\n1\npending\n");

		write.reject(new Error("disk gone"));
		await quitting;
		expect(readPersistedRecovery(view.app, "q.csv")?.content).toBe("h\n1\npending\n");
		expect(consoleSpy).toHaveBeenCalledWith("CSV Sheet Editor save failed", expect.any(Error));
	});

	it("keeps the quit stash when an older in-flight save finishes first", async () => {
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const vault = makeFakeVault();
		vault.seed("q.csv", "h\nv1\n");
		const plugin = await makePlugin({ autoSave: false });
		const view = await openFile(plugin, vault, "q.csv");
		await waitForStubContent("h\nv1\n");

		const v2Write = deferred<void>();
		vault.setModifyImpl(async (path, content) => {
			if (content === "h\nv2\n") {
				await v2Write.promise;
				vault.externalWrite(path, content);
				return;
			}
			throw new Error("disk gone");
		});
		simulateEdit("h\nv2\n");
		const v2 = stubStore().coordinator!.flush().catch(() => undefined);
		simulateEdit("h\nv3\n");
		const quitting = view.flushForQuit();
		expect(readPersistedRecovery(view.app, "q.csv")?.content).toBe("h\nv3\n");

		v2Write.resolve();
		await v2;
		await quitting;
		expect(vault.content("q.csv")).toBe("h\nv2\n");
		expect(readPersistedRecovery(view.app, "q.csv")?.content).toBe("h\nv3\n");
		expect(consoleSpy).toHaveBeenCalled();
	});

	it("does nothing for a clean view", async () => {
		const vault = makeFakeVault();
		vault.seed("q.csv", "h\n1\n");
		const plugin = await makePlugin({ autoSave: true });
		const view = await openFile(plugin, vault, "q.csv");
		await waitForStubContent("h\n1\n");

		await view.flushForQuit();
		expect(vault.writes).toHaveLength(0);
		expect(readPersistedRecovery(view.app, "q.csv")).toBeUndefined();
	});
});

describe("CSVEditorView file sessions", () => {
	it("save-fails → unload → reopen offers the recovery draft", async () => {
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const vault = makeFakeVault();
		vault.seed("a.csv", "h\n1\n");
		const plugin = await makePlugin({ autoSave: false });
		const view = await openFile(plugin, vault, "a.csv");
		await waitForStubContent("h\n1\n");

		simulateEdit("h\n1\ndraft\n");
		expect(view.getPendingDraft()).toBe("h\n1\ndraft\n");

		// Disk writes now fail; the unload flush rejects and the draft is stashed.
		vault.setModifyImpl(() => Promise.reject(new Error("disk full")));
		const file = (view as unknown as { file: TFile }).file;
		await view.onUnloadFile(file);

		expect(vault.writes).toHaveLength(0);
		expect(CSVEditorView.recoveryByPath.get("a.csv")?.content).toBe("h\n1\ndraft\n");
		expect(readPersistedRecovery(view.app, "a.csv")?.content).toBe("h\n1\ndraft\n");
		expect(consoleSpy).toHaveBeenCalledWith("CSV Sheet Editor save failed", expect.any(Error));

		// Reopen with a fresh view while the disk still holds the old content:
		// the stashed draft is rendered instead, marked dirty, with a notice.
		vault.setModifyImpl(null);
		const beforeMounts = stubStore().mounts;
		const reopened = await openFile(plugin, vault, "a.csv");
		await waitForStubContent("h\n1\ndraft\n");

		expect(stubStore().mounts).toBeGreaterThan(beforeMounts);
		expect(reopened.getPendingDraft()).toBe("h\n1\ndraft\n");
		expect(reopened.getRecoveryNotice()).toMatch(/Recovered unsaved changes.*review and save or discard/);
		expect(vault.content("a.csv")).toBe("h\n1\n");
		expect(vault.writes).toHaveLength(0);
	});

	it("conflict → reload never rewrites the discarded local content", async () => {
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const vault = makeFakeVault();
		vault.seed("a.csv", "base\n1\n");
		const plugin = await makePlugin({ autoSave: false });
		const view = await openFile(plugin, vault, "a.csv");
		await waitForStubContent("base\n1\n");

		simulateEdit("base\n1\nlocal\n");

		// External change diverges from the dirty baseline → conflict, no clobber.
		vault.externalWrite("a.csv", "base\n1\nexternal\n");
		const file = (view as unknown as { file: TFile }).file;
		vault.emitModify(file);
		await vi.waitFor(() => expect(view.hasConflict()).toBe(true));
		expect(view.getConflict()).toEqual({ diskContent: "base\n1\nexternal\n" });
		expect(stubStore().props.initialData).toBe("base\n1\n");
		expect(vault.content("a.csv")).toBe("base\n1\nexternal\n");

		const mountsBefore = stubStore().mounts;
		const unmountsBefore = stubStore().unmounts;
		await view.resolveConflict("reload");
		await waitForStubContent("base\n1\nexternal\n");
		// Let the old coordinator's unmount-cleanup flush settle.
		await new Promise((resolve) => setTimeout(resolve, 10));

		expect(view.hasConflict()).toBe(false);
		expect(view.getPendingDraft()).toBe(null);
		// Reload remounts once (old root unmounted, new root mounted).
		expect(stubStore().unmounts).toBe(unmountsBefore + 1);
		expect(stubStore().mounts).toBe(mountsBefore + 1);
		// The discarded local draft must never reach the disk.
		expect(vault.writes.filter((write) => write.content.includes("local"))).toHaveLength(0);
		expect(vault.writes).toHaveLength(0);
		expect(vault.content("a.csv")).toBe("base\n1\nexternal\n");
		expect(consoleSpy).not.toHaveBeenCalledWith(
			"CSV Sheet Editor save failed",
			expect.objectContaining({ message: expect.stringContaining("local") }),
		);
	});

	it("edit-during-refresh-read preserves the newer revision", async () => {
		const vault = makeFakeVault();
		vault.seed("a.csv", "h\n1\n");
		const plugin = await makePlugin({ autoSave: false });
		const view = await openFile(plugin, vault, "a.csv");
		await waitForStubContent("h\n1\n");
		const mountsAfterLoad = stubStore().mounts;

		// The refresh re-read hangs; a newer edit lands while it is in flight.
		const gate = deferred<string>();
		vault.setReadGate(gate);
		const read = vi.spyOn(vault, "read");
		const refreshPromise = view.refresh();
		await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
		simulateEdit("h\n1\nnewer\n");
		gate.resolve("h\n1\n");
		await refreshPromise;
		vault.setReadGate(null);

		// The stale read must not clobber the newer local revision.
		expect(view.getPendingDraft()).toBe("h\n1\nnewer\n");
		expect(stubStore().props.initialData).toBe("h\n1\n");
		expect(stubStore().mounts).toBe(mountsAfterLoad);
		expect(vault.writes).toHaveLength(0);
	});

	it("resize-only settings change applies live with no remount and no save", async () => {
		const vault = makeFakeVault();
		vault.seed("a.csv", "h\n1\n");
		const plugin = await makePlugin({ autoSave: false });
		const view = await openFile(plugin, vault, "a.csv");
		await waitForStubContent("h\n1\n");
		(plugin as unknown as { app: unknown }).app = {
			workspace: { getLeavesOfType: () => [{ view }] },
		};

		const mountsBefore = stubStore().mounts;
		const unmountsBefore = stubStore().unmounts;
		const renderAppSpy = vi.spyOn(view as unknown as { renderApp: (...args: unknown[]) => void }, "renderApp");
		const applySpy = vi.spyOn(view, "applyPresentationSettings");
		const refreshSpy = vi.spyOn(view, "refresh");

		plugin.settings.allowColumnResize = !plugin.settings.allowColumnResize;
		await plugin.saveSettings();
		await vi.waitFor(() =>
			expect(stubStore().props.allowColumnResize).toBe(plugin.settings.allowColumnResize),
		);

		expect(applySpy).toHaveBeenCalledTimes(1);
		expect(refreshSpy).not.toHaveBeenCalled();
		expect(renderAppSpy).not.toHaveBeenCalled();
		// Same root re-render: no unmount, no fresh mount, no disk write.
		expect(stubStore().unmounts).toBe(unmountsBefore);
		expect(stubStore().mounts).toBe(mountsBefore);
		expect(vault.writes).toHaveLength(0);
	});

	it("latest onDirtyChange snapshot wins for recovery when a save is in flight", async () => {
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const vault = makeFakeVault();
		vault.seed("a.csv", "h\n1\n");
		const plugin = await makePlugin({ autoSave: false });
		const view = await openFile(plugin, vault, "a.csv");
		await waitForStubContent("h\n1\n");

		// Two rapid snapshots: the view must stash the latest (B), not the first (A).
		simulateEdit("h\n1\nA\n");
		simulateEdit("h\n1\nB\n");
		expect(view.getPendingDraft()).toBe("h\n1\nB\n");

		vault.setModifyImpl(() => Promise.reject(new Error("disk full")));
		const file = (view as unknown as { file: TFile }).file;
		await view.onUnloadFile(file);

		expect(CSVEditorView.recoveryByPath.get("a.csv")?.content).toBe("h\n1\nB\n");
		expect(readPersistedRecovery(view.app, "a.csv")?.content).toBe("h\n1\nB\n");
		expect(consoleSpy).toHaveBeenCalledWith("CSV Sheet Editor save failed", expect.any(Error));
	});
});

it("recognizes an external revert to an older local save, even after a rename", async () => {
	const vault = makeFakeVault();
	vault.seed("a.csv", "base");
	const view = await openFile(await makePlugin({ autoSave: false }), vault, "a.csv");
	await waitForStubContent("base");
	simulateEdit("local");
	await stubStore().coordinator!.flush();
	const file = view.file!;
	file.path = "renamed.csv";
	vault.externalWrite(file.path, "external");
	vault.emitModify(file);
	await waitForStubContent("external");
	simulateEdit("new draft");
	vault.externalWrite(file.path, "local");
	await expect(stubStore().coordinator!.flush()).rejects.toThrow("conflict");
	expect(view.getConflict()?.diskContent).toBe("local");
	expect(vault.content(file.path)).toBe("local");
	await view.resolveConflict("overwrite");
	expect(vault.content(file.path)).toBe("new draft");
	expect(stubStore().coordinator!.isDirty()).toBe(false);
	expect(view.hasConflict()).toBe(false);
});

it("saves pending edits on close in vaults without process()", async () => {
	const vault = makeFakeVault();
	Object.defineProperty(vault, "process", { value: undefined });
	vault.seed("a.csv", "base");
	const view = await openFile(await makePlugin({ autoSave: false }), vault, "a.csv");
	await waitForStubContent("base");
	simulateEdit("edited");
	await view.onUnloadFile(view.file!);
	expect(vault.content("a.csv")).toBe("edited");
	expect(readPersistedRecovery(view.app, "a.csv")).toBeUndefined();
});

it("retains edits made while a conflict reload is reading disk", async () => {
	const vault = makeFakeVault();
	vault.seed("a.csv", "base");
	const view = await openFile(await makePlugin({ autoSave: false }), vault, "a.csv");
	await waitForStubContent("base");
	simulateEdit("first draft");
	vault.externalWrite("a.csv", "external");
	vault.emitModify(view.file!);
	await vi.waitFor(() => expect(view.hasConflict()).toBe(true));
	const gate = deferred<string>();
	vault.setReadGate(gate);
	const reload = view.resolveConflict("reload");
	simulateEdit("newer draft");
	gate.resolve("external");
	await reload;
	expect(view.getPendingDraft()).toBe("newer draft");
	expect(view.hasConflict()).toBe(true);
});

it("finishes the previous file's close before opening another file in the same pane", async () => {
	const vault = makeFakeVault();
	vault.seed("old.csv", "old");
	vault.seed("next.csv", "next");
	const view = await openFile(await makePlugin({ autoSave: false }), vault, "old.csv");
	await waitForStubContent("old");
	simulateEdit("edited");
	const write = deferred<void>();
	vault.setModifyImpl(async (path, text) => {
		await write.promise;
		vault.externalWrite(path, text);
	});
	const closing = view.onUnloadFile(view.file!);
	const next = makeFile("next.csv");
	view.file = next;
	const opening = view.onLoadFile(next);
	write.resolve(undefined);
	await Promise.all([closing, opening]);
	await waitForStubContent("next");
	expect(vault.content("old.csv")).toBe("edited");
	expect(vault.content("next.csv")).toBe("next");
	expect(view.getPendingDraft()).toBeNull();
});

it("discarding a recovered draft restores disk and clears recovery for the next open", async () => {
	const vault = makeFakeVault();
	vault.seed("a.csv", "on disk");
	CSVEditorView.recoveryByPath.set("a.csv", { content: "recovered", savedAt: Date.now() });
	const plugin = await makePlugin({ autoSave: false });
	const view = await openFile(plugin, vault, "a.csv");
	await waitForStubContent("recovered");
	stubStore().props.onDiscardRecovery();
	await waitForStubContent("on disk");
	expect(view.getPendingDraft()).toBeNull();
	await view.onUnloadFile(view.file!);
	expect(CSVEditorView.peekRecovery("a.csv")).toBeUndefined();
	expect(vault.writes).toEqual([]);
});

it("applies presentation changes to a dirty grid without writing a manual-save file", async () => {
	const vault = makeFakeVault();
	vault.seed("a.csv", "base");
	const plugin = await makePlugin({ autoSave: false });
	const view = await openFile(plugin, vault, "a.csv");
	await waitForStubContent("base");
	simulateEdit("draft");
	plugin.settings.allowColumnResize = false;
	expect(await view.applyPresentationSettings()).toBe(true);
	await vi.waitFor(() => expect(stubStore().props.allowColumnResize).toBe(false));
	expect(vault.content("a.csv")).toBe("base");
	expect(view.getPendingDraft()).toBe("draft");
});

it("Save and switch: saves the edits, then applies the delimiter (a failed save keeps the grid)", async () => {
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	const vault = makeFakeVault();
	vault.seed("a.csv", "a,b");
	const plugin = await makePlugin({ autoSave: false });
	const view = await openFile(plugin, vault, "a.csv");
	await waitForStubContent("a,b");
	const prompt = vi.fn().mockResolvedValue("save");
	view.promptSettingsSwitch = prompt;
	simulateEdit("edited,b");
	plugin.settings.delimiter = ";";
	expect(await view.applyPresentationSettings()).toBe(false);
	vault.setModifyImpl(() => Promise.reject(new Error("disk full")));
	await view.refresh();
	expect(prompt).toHaveBeenCalledWith("a.csv", false);
	await vi.waitFor(() => expect(stubStore().props.saveError).toBeInstanceOf(Error));
	expect(stubStore().props.delimiter).toBe(",");
	expect(view.getPendingDraft()).toBe("edited,b");
	vault.setModifyImpl(null);
	await view.refresh();
	await waitForStubContent("edited,b");
	expect(vault.content("a.csv")).toBe("edited,b");
	expect(stubStore().props.delimiter).toBe(";");
});

it("Discard and switch: drops the edits without writing and applies the setting", async () => {
	const vault = makeFakeVault();
	vault.seed("a.csv", "a,b");
	const plugin = await makePlugin({ autoSave: false });
	const view = await openFile(plugin, vault, "a.csv");
	await waitForStubContent("a,b");
	view.promptSettingsSwitch = vi.fn().mockResolvedValue("discard");
	simulateEdit("edited,b");
	plugin.settings.firstRowIsHeader = false;
	await view.refresh();
	await vi.waitFor(() => expect(stubStore().props.firstRowIsHeader).toBe(false));
	expect(stubStore().props.initialData).toBe("a,b");
	expect(vault.writes).toHaveLength(0);
	expect(view.getPendingDraft()).toBeNull();
});

it("Cancel: keeps the edits and the current settings, and writes nothing", async () => {
	const vault = makeFakeVault();
	vault.seed("a.csv", "a,b");
	const plugin = await makePlugin({ autoSave: false });
	const view = await openFile(plugin, vault, "a.csv");
	await waitForStubContent("a,b");
	view.promptSettingsSwitch = vi.fn().mockResolvedValue("cancel");
	simulateEdit("edited,b");
	plugin.settings.delimiter = ";";
	await view.refresh();
	expect(vault.writes).toHaveLength(0);
	expect(stubStore().props.delimiter).toBe(",");
	expect(view.getPendingDraft()).toBe("edited,b");
});

it("does not prompt for a clean file or a presentation-only refresh", async () => {
	const vault = makeFakeVault();
	vault.seed("a.csv", "a,b");
	const plugin = await makePlugin({ autoSave: false });
	const view = await openFile(plugin, vault, "a.csv");
	await waitForStubContent("a,b");
	const prompt = vi.fn();
	view.promptSettingsSwitch = prompt;
	plugin.settings.delimiter = ";";
	await view.refresh();
	await vi.waitFor(() => expect(stubStore().props.delimiter).toBe(";"));
	expect(prompt).not.toHaveBeenCalled();
});

it("keeps the dirty grid when an external file cannot be reloaded", async () => {
	const vault = makeFakeVault();
	vault.seed("a.csv", "base");
	const view = await openFile(await makePlugin({ autoSave: false }), vault, "a.csv");
	await waitForStubContent("base");
	simulateEdit("draft");
	vault.externalWrite("a.csv", "external");
	vault.emitModify(view.file!);
	await vi.waitFor(() => expect(view.hasConflict()).toBe(true));
	vi.spyOn(vault, "read").mockRejectedValueOnce(new Error("offline"));
	await view.resolveConflict("reload");
	expect(view.hasConflict()).toBe(true);
	expect(view.getPendingDraft()).toBe("draft");
	stubStore().props.onResolveConflict("keep");
	expect(view.hasConflict()).toBe(false);
	expect(vault.content("a.csv")).toBe("external");
});

it.each(["not json", '{"content":42,"savedAt":0}'])("opens disk content when persisted recovery is invalid (%s)", async (corrupt) => {
	const vault = makeFakeVault();
	vault.drafts.set(recoveryStorageKey("a.csv"), corrupt);
	vault.seed("a.csv", "original");
	const view = await openFile(await makePlugin({ autoSave: false }), vault, "a.csv");
	await waitForStubContent("original");
	expect(view.getRecoveryNotice()).toBeNull();
	expect(view.getDisplayText()).toBe("a.csv");
	expect(view.getViewType()).toBe("csv-editor");
	expect(view.getIcon()).toBe("table");
});

describe("vault-scoped recovery", () => {
	it("keeps the recovery record scoped to the vault and validates its shape", () => {
		const path = "ledger.csv";
		const draft = { content: "Name\nGedeb", savedAt: 10 };
		const key = recoveryStorageKey(path);
		const sourceVault = { loadLocalStorage: vi.fn(() => draft), saveLocalStorage: vi.fn() };
		expect(readPersistedRecovery(sourceVault, path)).toEqual(draft);
		expect(sourceVault.loadLocalStorage).toHaveBeenCalledWith(key);
		for (const invalid of [null, false, 1, {}, { content: "x" }, { content: "x", savedAt: "invalid" }]) {
			expect(readPersistedRecovery({ ...sourceVault, loadLocalStorage: () => invalid }, path)).toBeUndefined();
		}
		const brokenVault = { ...sourceVault, loadLocalStorage: () => { throw new Error("unavailable"); } };
		expect(readPersistedRecovery(brokenVault, path)).toBeUndefined();
	});
});

it("asks before reinterpreting an open cell with manual save", async () => {
	const vault = makeFakeVault();
	vault.seed("a.csv", "a,b\n1,2");
	const plugin = await makePlugin({ autoSave: false });
	const view = await openFile(plugin, vault, "a.csv");
	await waitForStubContent("a,b\n1,2");
	const prompt = vi.fn().mockResolvedValue("cancel");
	view.promptSettingsSwitch = prompt;
	stubStore().props.onCommitEditorReady(() => simulateEdit("a,b\n1,typed"));
	plugin.settings.delimiter = ";";
	await view.refresh();
	expect(prompt).toHaveBeenCalledWith("a.csv", false);
	expect(view.getPendingDraft()).toBe("a,b\n1,typed");
	expect(vault.writes).toHaveLength(0);
	expect(stubStore().props.delimiter).toBe(",");
});

it("keeps a live cell draft when another pane writes before blur", async () => {
	const vault = makeFakeVault();
	vault.seed("a.csv", "Name\nAlice");
	const view = await openFile(await makePlugin({ autoSave: false }), vault, "a.csv");
	await waitForStubContent("Name\nAlice");
	const store = stubStore();
	store.props.onCommitEditorReady(() => simulateEdit("Name\nlocal"));
	vault.externalWrite("a.csv", "Name\nremote");
	vault.emitModify(view.file!);
	await vi.waitFor(() => expect(view.hasConflict()).toBe(true));
	expect(view.getPendingDraft()).toBe("Name\nlocal");
	expect(vault.content("a.csv")).toBe("Name\nremote");
	expect(store.mounts).toBe(1);
});
