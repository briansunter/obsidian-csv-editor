import { Plugin } from "obsidian";
import { CSVEditorView, VIEW_TYPE_CSV_EDITOR } from "./csvView";
import { CSVEditorSettingTab, DEFAULT_SETTINGS, sanitizeSettings, type CSVEditorSettings } from "./settings";

/**
 * Optional lightweight hook a view may expose to apply presentation-only
 * settings (e.g. column resizing) without re-reading the file. Resolves true
 * when the settings were applied live; false (or a rejection) means the
 * caller must fall back to a full refresh. Views that predate the hook
 * simply don't declare it and get a full refresh instead.
 */
interface ViewWithPresentationSettings {
	applyPresentationSettings?: () => boolean | Promise<boolean>;
}

export default class CSVEditorPlugin extends Plugin {
	settings!: CSVEditorSettings;
	/** Snapshot of settings at the last save, used to detect presentation-only changes. */
	private prevSettings: CSVEditorSettings | null = null;

	async onload() {
		await this.loadSettings();

		this.registerView(VIEW_TYPE_CSV_EDITOR, (leaf) => new CSVEditorView(leaf, this));
		this.registerExtensions(["csv"], VIEW_TYPE_CSV_EDITOR);

		this.addSettingTab(new CSVEditorSettingTab(this.app, this));

		// No default hotkeys: Mod+S and Mod+A belong to core. Users can bind these.
		const commandFor = (id: string, name: string, command: "save" | "selectAll") =>
			this.addCommand({
				id,
				name,
				checkCallback: (checking) => {
					const view = this.app.workspace.getActiveViewOfType(CSVEditorView);
					if (!view || !view.canRunCommands(command)) return false;
					if (!checking) view.runCommand(command);
					return true;
				},
			});
		commandFor("save-csv-file", "Save CSV file", "save");
		commandFor("select-all-cells", "Select all cells", "selectAll");

		// Mobile apps can be killed in the background without quit/unload.
		const stashAll = () => {
			for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CSV_EDITOR)) {
				if (leaf.view instanceof CSVEditorView) leaf.view.stashForBackground();
			}
		};
		this.registerDomEvent(activeDocument, "visibilitychange", () => {
			if (activeDocument.visibilityState === "hidden") stashAll();
		});
		this.registerDomEvent(window, "pagehide", stashAll);

		// Quitting does not reliably await view teardown, so flush debounced
		// edits through Obsidian's quit task queue.
		this.registerEvent(
			this.app.workspace.on("quit", (tasks) => {
				for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CSV_EDITOR)) {
					const view = leaf.view;
					if (view instanceof CSVEditorView) {
						tasks.add(() => view.flushForQuit());
					}
				}
			}),
		);
	}

	onunload() {}

	async loadSettings() {
		this.settings = sanitizeSettings(await this.loadData());
		this.prevSettings = { ...this.settings };
	}

	async saveSettings() {
		const prev = this.prevSettings ?? DEFAULT_SETTINGS;
		const next = this.settings;
		this.prevSettings = { ...next };
		await this.saveData(this.settings);

		// Column resizing is presentation-only: it never changes how the file
		// is parsed or serialized. Anything else (delimiter, header mode, and
		// conservatively the auto-save knobs the grid was constructed with)
		// requires a full refresh so open views reinterpret the file.
		const presentationOnly =
			prev.delimiter === next.delimiter &&
			prev.firstRowIsHeader === next.firstRowIsHeader &&
			prev.autoSave === next.autoSave &&
			prev.autoSaveDelay === next.autoSaveDelay;

		// Refresh all open CSV editor views so new settings take effect immediately.
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CSV_EDITOR)) {
			const view = leaf.view;
			if (view instanceof CSVEditorView) {
				if (presentationOnly) {
					const candidate = view as unknown as ViewWithPresentationSettings;
					if (typeof candidate.applyPresentationSettings === "function") {
						let applied = false;
						try {
							applied = await candidate.applyPresentationSettings();
						} catch {
							applied = false;
						}
						if (applied) continue;
						// Not applied live (or the hook failed) — fall through
						// to a full refresh below.
					}
				}
				void view.refresh().catch((error: unknown) => {
					console.error("CSV Sheet Editor could not refresh after settings changed", error);
				});
			}
		}
	}
}
