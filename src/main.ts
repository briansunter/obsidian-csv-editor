import { Plugin } from "obsidian";
import { CSVEditorView, VIEW_TYPE_CSV_EDITOR } from "./csvView";
import { CSVEditorSettingTab, DEFAULT_SETTINGS, sanitizeSettings, type CSVEditorSettings } from "./settings";

/**
 * Optional lightweight hook a view may expose to apply presentation-only
 * settings (e.g. column resizing) without re-reading the file. Views that
 * predate the hook simply don't declare it and get a full refresh instead.
 */
interface ViewWithPresentationSettings {
	applyPresentationSettings?: () => void | Promise<unknown>;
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
						try {
							await candidate.applyPresentationSettings();
						} catch (error: unknown) {
							console.error("CSV Editor could not apply presentation settings", error);
						}
						continue;
					}
				}
				void view.refresh().catch((error: unknown) => {
					console.error("CSV Editor could not refresh after settings changed", error);
				});
			}
		}
	}
}
