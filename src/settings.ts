import { App, PluginSettingTab, Setting } from "obsidian";
import type CSVEditorPlugin from "./main";

export interface CSVEditorSettings {
	delimiter: string;
	autoSave: boolean;
	autoSaveDelay: number;
	allowColumnResize: boolean;
	firstRowIsHeader: boolean;
}

export const DEFAULT_SETTINGS: CSVEditorSettings = {
	delimiter: "auto",
	autoSave: true,
	autoSaveDelay: 300,
	allowColumnResize: true,
	firstRowIsHeader: true,
};

export class CSVEditorSettingTab extends PluginSettingTab {
	plugin: CSVEditorPlugin;

	constructor(app: App, plugin: CSVEditorPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl).setName("Delimiter").setDesc("Character used to separate CSV fields").addDropdown((dropdown) =>
			dropdown
				.addOptions({
					auto: "Auto-detect",
					",": "Comma (,)",
					";": "Semicolon (;)",
					"\t": "Tab",
					"|": "Pipe (|)",
				})
				.setValue(this.plugin.settings.delimiter)
				.onChange(async (value) => {
					this.plugin.settings.delimiter = value;
					await this.plugin.saveSettings();
				}),
		);

		new Setting(containerEl)
			.setName("First row is header")
			.setDesc("Treat the first row of the file as column names")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.firstRowIsHeader).onChange(async (value) => {
					this.plugin.settings.firstRowIsHeader = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl).setName("Auto-save").setDesc("Automatically save changes to CSV files").addToggle((toggle) =>
			toggle.setValue(this.plugin.settings.autoSave).onChange(async (value) => {
				this.plugin.settings.autoSave = value;
				await this.plugin.saveSettings();
			}),
		);

		new Setting(containerEl)
			.setName("Auto-save delay")
			.setDesc("Delay in milliseconds before auto-saving (100-2000ms)")
			.addSlider((slider) =>
				slider
					.setLimits(100, 2000, 100)
					.setValue(this.plugin.settings.autoSaveDelay)
					.setDynamicTooltip()
					.onChange(async (value) => {
						this.plugin.settings.autoSaveDelay = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Column resizing")
			.setDesc("Allow column widths to be resized by dragging. Mobile users may want to disable this.")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.allowColumnResize).onChange(async (value) => {
					this.plugin.settings.allowColumnResize = value;
					await this.plugin.saveSettings();
				}),
			);
	}
}
