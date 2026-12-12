import { afterEach, describe, expect, it, vi } from "vitest";
import CSVEditorPlugin from "../../src/main";
import { CSVEditorView } from "../../src/csvView";
import { DEFAULT_SETTINGS } from "../../src/settings";

interface TestablePlugin extends Omit<CSVEditorPlugin, "app"> {
	loadData: () => Promise<unknown>;
	saveData: (data: unknown) => Promise<void>;
	app: { workspace: { getLeavesOfType: (type: string) => { view: unknown }[] } };
}

function makePlugin(stored: unknown, leaves: { view: unknown }[] = []): TestablePlugin {
	const plugin = new (CSVEditorPlugin as unknown as new () => TestablePlugin)();
	plugin.loadData = () => Promise.resolve(stored);
	plugin.saveData = vi.fn(() => Promise.resolve());
	plugin.app = { workspace: { getLeavesOfType: () => leaves } };
	return plugin;
}

function makeView(plugin: TestablePlugin): CSVEditorView {
	return new CSVEditorView({} as never, plugin as unknown as never);
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("CSVEditorPlugin settings lifecycle", () => {
	it("loadSettings sanitizes hostile stored data instead of bare Object.assign", async () => {
		const plugin = makePlugin({ delimiter: "bogus", autoSaveDelay: 99999, autoSave: "yes" });
		await plugin.loadSettings();
		expect(plugin.settings.delimiter).toBe("auto");
		expect(plugin.settings.autoSaveDelay).toBe(2000);
		expect(plugin.settings.autoSave).toBe(false);
	});

	it("loadSettings falls back to defaults when nothing was stored", async () => {
		const plugin = makePlugin(null);
		await plugin.loadSettings();
		expect(plugin.settings).toEqual(DEFAULT_SETTINGS);
	});

	it("saveSettings persists and refreshes reinterpretation changes", async () => {
		const plugin = makePlugin(null);
		await plugin.loadSettings();
		const view = makeView(plugin);
		const refreshSpy = vi.spyOn(view, "refresh").mockResolvedValue(undefined);
		plugin.app.workspace.getLeavesOfType = () => [{ view }];

		plugin.settings.delimiter = ";";
		await plugin.saveSettings();

		expect(plugin.saveData).toHaveBeenCalledWith(plugin.settings);
		expect(refreshSpy).toHaveBeenCalledTimes(1);
	});

	it("saveSettings uses applyPresentationSettings for resize-only changes", async () => {
		const plugin = makePlugin(null);
		await plugin.loadSettings();
		const view = makeView(plugin);
		const apply = vi.fn().mockResolvedValue(true);
		(view as unknown as { applyPresentationSettings: () => Promise<boolean> }).applyPresentationSettings = apply;
		const refreshSpy = vi.spyOn(view, "refresh").mockResolvedValue(undefined);
		plugin.app.workspace.getLeavesOfType = () => [{ view }];

		plugin.settings.allowColumnResize = !plugin.settings.allowColumnResize;
		await plugin.saveSettings();

		expect(apply).toHaveBeenCalledTimes(1);
		expect(refreshSpy).not.toHaveBeenCalled();
	});

	it("saveSettings falls back to refresh when the hook reports not-applied", async () => {
		const plugin = makePlugin(null);
		await plugin.loadSettings();
		const view = makeView(plugin);
		(view as unknown as { applyPresentationSettings: () => Promise<boolean> }).applyPresentationSettings =
			vi.fn().mockResolvedValue(false);
		const refreshSpy = vi.spyOn(view, "refresh").mockResolvedValue(undefined);
		plugin.app.workspace.getLeavesOfType = () => [{ view }];

		plugin.settings.allowColumnResize = !plugin.settings.allowColumnResize;
		await plugin.saveSettings();

		expect(refreshSpy).toHaveBeenCalledTimes(1);
	});

	it("saveSettings falls back to refresh when the hook is absent", async () => {
		const plugin = makePlugin(null);
		await plugin.loadSettings();
		const view = makeView(plugin);
		// Simulate a view that predates the hook: feature-detect must fail.
		(view as unknown as { applyPresentationSettings?: unknown }).applyPresentationSettings = undefined;
		const refreshSpy = vi.spyOn(view, "refresh").mockResolvedValue(undefined);
		plugin.app.workspace.getLeavesOfType = () => [{ view }];

		plugin.settings.allowColumnResize = !plugin.settings.allowColumnResize;
		await plugin.saveSettings();

		expect(refreshSpy).toHaveBeenCalledTimes(1);
	});

	it("saveSettings falls back to refresh when the hook rejects", async () => {
		const plugin = makePlugin(null);
		await plugin.loadSettings();
		const view = makeView(plugin);
		(view as unknown as { applyPresentationSettings: () => Promise<boolean> }).applyPresentationSettings =
			vi.fn().mockRejectedValue(new Error("hook failed"));
		const refreshSpy = vi.spyOn(view, "refresh").mockResolvedValue(undefined);
		plugin.app.workspace.getLeavesOfType = () => [{ view }];

		plugin.settings.allowColumnResize = !plugin.settings.allowColumnResize;
		await expect(plugin.saveSettings()).resolves.toBeUndefined();

		expect(refreshSpy).toHaveBeenCalledTimes(1);
	});

	it("onload wires the view, extension, and settings tab", async () => {
		const plugin = makePlugin(null);
		const registerView = vi.fn();
		const registerExtensions = vi.fn();
		const addSettingTab = vi.fn();
		(plugin as any).registerView = registerView;
		(plugin as any).registerExtensions = registerExtensions;
		(plugin as any).addSettingTab = addSettingTab;
		const registerEvent = vi.fn();
		(plugin as any).registerEvent = registerEvent;
		const commands: { id: string; name: string; hotkeys?: unknown; checkCallback: (checking: boolean) => boolean }[] = [];
		(plugin as any).addCommand = vi.fn((command: (typeof commands)[number]) => { commands.push(command); return command; });
		const domHandlers = new Map<string, () => void>();
		(plugin as any).registerDomEvent = vi.fn((_target: unknown, name: string, cb: () => void) => { domHandlers.set(name, cb); });
		let quitHandler: ((tasks: { add: (cb: () => Promise<unknown>) => void }) => void) | undefined;
		(plugin.app.workspace as any).on = vi.fn((name: string, cb: typeof quitHandler) => {
			if (name === "quit") quitHandler = cb;
			return { name };
		});

		await plugin.onload();

		expect(plugin.settings).toEqual(DEFAULT_SETTINGS);
		expect(registerView).toHaveBeenCalledTimes(1);
		expect(registerExtensions).toHaveBeenCalledWith(["csv"], expect.any(String));
		expect(addSettingTab).toHaveBeenCalledTimes(1);
		expect(registerEvent).toHaveBeenCalledWith({ name: "quit" });

		// Commands have no default hotkeys and only apply to an active CSV view.
		expect(commands.map((c) => [c.id, c.name, c.hotkeys])).toEqual([
			["save-csv-file", "Save CSV file", undefined],
			["select-all-cells", "Select all cells", undefined],
		]);
		const activeView = makeView(plugin);
		const run = vi.spyOn(activeView, "runCommand").mockReturnValue(true);
		const canRun = vi.spyOn(activeView, "canRunCommands").mockReturnValue(true);
		let active: unknown = null;
		(plugin.app.workspace as any).getActiveViewOfType = () => active;
		expect(commands[0]!.checkCallback(true)).toBe(false);
		active = activeView;
		expect(commands[0]!.checkCallback(true)).toBe(true);
		expect(run).not.toHaveBeenCalled();
		commands[0]!.checkCallback(false);
		commands[1]!.checkCallback(false);
		expect(run.mock.calls).toEqual([["save"], ["selectAll"]]);
		canRun.mockReturnValue(false);
		expect(commands[1]!.checkCallback(true)).toBe(false);

		// On quit, every open CSV view gets a flush task; other views are skipped.
		const view = makeView(plugin);
		const flushSpy = vi.spyOn(view, "flushForQuit").mockResolvedValue(undefined);
		plugin.app.workspace.getLeavesOfType = () => [{ view }, { view: {} }];
		const added: (() => Promise<unknown>)[] = [];
		quitHandler!({ add: (cb) => { added.push(cb); } });
		expect(added).toHaveLength(1);
		await added[0]!();
		expect(flushSpy).toHaveBeenCalledTimes(1);

		// Backgrounding (hidden) and pagehide stash every open CSV view.
		const stashSpy = vi.spyOn(view, "stashForBackground").mockImplementation(() => undefined);
		const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
		domHandlers.get("visibilitychange")!();
		expect(stashSpy).not.toHaveBeenCalled();
		visibility.mockReturnValue("hidden");
		domHandlers.get("visibilitychange")!();
		domHandlers.get("pagehide")!();
		expect(stashSpy).toHaveBeenCalledTimes(2);
	});

	it("saveSettings logs when a view refresh rejects", async () => {
		const plugin = makePlugin(null);
		await plugin.loadSettings();
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const view = makeView(plugin);
		vi.spyOn(view, "refresh").mockRejectedValue(new Error("refresh failed"));
		plugin.app.workspace.getLeavesOfType = () => [{ view }];
		plugin.onunload();

		plugin.settings.delimiter = ";";
		await plugin.saveSettings();

		await vi.waitFor(() =>
			expect(consoleSpy).toHaveBeenCalledWith(
				"CSV Sheet Editor could not refresh after settings changed",
				expect.any(Error),
			),
		);
	});

	it("saveSettings without a prior loadSettings falls back to defaults for change detection", async () => {
		const plugin = makePlugin(null, []);
		plugin.settings = { ...DEFAULT_SETTINGS };
		await plugin.saveSettings();
		expect(plugin.saveData).toHaveBeenCalledWith(plugin.settings);
	});

	it("saveSettings ignores leaves that are not CSV editor views", async () => {
		const plugin = makePlugin(null);
		await plugin.loadSettings();
		plugin.app.workspace.getLeavesOfType = () => [{ view: {} }];
		await expect(plugin.saveSettings()).resolves.toBeUndefined();
		expect(plugin.saveData).toHaveBeenCalledTimes(1);
	});
});
