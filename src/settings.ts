import { App, PluginSettingTab, Setting } from "obsidian";
import type CSVEditorPlugin from "./main";

export interface CSVEditorSettings {
	delimiter: string;
	autoSave: boolean;
	autoSaveDelay: number;
}

export const DEFAULT_SETTINGS: CSVEditorSettings = {
	delimiter: ",",
	autoSave: true,
	autoSaveDelay: 300,
};

const PRESET_DELIMITERS: Record<string, string> = {
	",": "Comma (,)",
	";": "Semicolon (;)",
	"\t": "Tab",
	"|": "Pipe (|)",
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

		const isPreset = this.plugin.settings.delimiter in PRESET_DELIMITERS;

		new Setting(containerEl)
			.setName("Delimiter")
			.setDesc("Character used to separate CSV fields")
			.addDropdown((dropdown) =>
				dropdown
					.addOptions({ ...PRESET_DELIMITERS, custom: "Custom…" })
					.setValue(isPreset ? this.plugin.settings.delimiter : "custom")
					.onChange(async (value) => {
						if (value !== "custom") {
							this.plugin.settings.delimiter = value;
						} else if (this.plugin.settings.delimiter in PRESET_DELIMITERS) {
							this.plugin.settings.delimiter = ",";
						}
						await this.plugin.saveSettings();
						this.display();
					}),
			);

		if (!isPreset) {
			new Setting(containerEl)
				.setName("Custom delimiter")
				.setDesc("A single character to use as the delimiter")
				.addText((text) =>
					text
						.setPlaceholder(",")
						.setValue(this.plugin.settings.delimiter)
						.onChange(async (value) => {
							const next = value.length > 0 ? value[0]! : ",";
							this.plugin.settings.delimiter = next;
							await this.plugin.saveSettings();
						}),
				);
		}

		new Setting(containerEl)
			.setName("Auto-save")
			.setDesc("Automatically save changes to CSV files")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.autoSave).onChange(async (value) => {
					this.plugin.settings.autoSave = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("Auto-save delay")
			.setDesc("Delay in milliseconds before auto-saving (100–2000 ms)")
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
	}
}
