import { Plugin } from "obsidian";
import { CSVEditorView, VIEW_TYPE_CSV_EDITOR } from "./csvView";
import { CSVEditorSettingTab, DEFAULT_SETTINGS, type CSVEditorSettings } from "./settings";

export default class CSVEditorPlugin extends Plugin {
	settings!: CSVEditorSettings;

	async onload() {
		await this.loadSettings();

		this.registerView(VIEW_TYPE_CSV_EDITOR, (leaf) => new CSVEditorView(leaf, this));
		this.registerExtensions(["csv"], VIEW_TYPE_CSV_EDITOR);

		this.addSettingTab(new CSVEditorSettingTab(this.app, this));
	}

	onunload() {}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, (await this.loadData()) as Partial<CSVEditorSettings>);
	}

	async saveSettings() {
		await this.saveData(this.settings);

		// Refresh all open CSV editor views so new settings take effect immediately.
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CSV_EDITOR)) {
			const view = leaf.view;
			if (view instanceof CSVEditorView) {
				void view.refresh().catch((error: unknown) => {
					console.error("CSV Editor could not refresh after settings changed", error);
				});
			}
		}
	}
}
