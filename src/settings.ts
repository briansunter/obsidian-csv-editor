import { displaySettingsRows, type SettingsRow } from "./settingsRows";
import { App, PluginSettingTab } from "obsidian";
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

/** Delimiter values the settings UI supports. Anything else falls back to "auto". */
export const VALID_DELIMITERS = ["auto", ",", ";", "\t", "|"] as const;

/** Bounds for the auto-save delay slider (milliseconds). */
export const MIN_AUTO_SAVE_DELAY = 100;
export const MAX_AUTO_SAVE_DELAY = 2000;

/** Clamp an unknown value into the auto-save delay range, falling back to the default. */
export function clampAutoSaveDelay(value: unknown): number {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		return DEFAULT_SETTINGS.autoSaveDelay;
	}
	return Math.min(MAX_AUTO_SAVE_DELAY, Math.max(MIN_AUTO_SAVE_DELAY, Math.trunc(value)));
}

function sanitizeBoolean(value: unknown, fallback: boolean): boolean {
	// A missing key means "never saved" — keep the default. Any explicitly
	// stored non-true value (wrong type, null, false) coerces via === true.
	if (value === undefined) return fallback;
	return value === true;
}

/**
 * Coerce unknown persisted data into valid settings. Never throws: missing
 * keys fall back to defaults, out-of-range values are clamped, and wrongly
 * typed values coerce to the closest safe value.
 */
export function sanitizeSettings(raw: unknown): CSVEditorSettings {
	const record: Record<string, unknown> =
		typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
	const delimiter = record.delimiter;
	return {
		delimiter:
			typeof delimiter === "string" && (VALID_DELIMITERS as readonly string[]).includes(delimiter)
				? delimiter
				: DEFAULT_SETTINGS.delimiter,
		autoSave: sanitizeBoolean(record.autoSave, DEFAULT_SETTINGS.autoSave),
		autoSaveDelay: clampAutoSaveDelay(record.autoSaveDelay),
		allowColumnResize: sanitizeBoolean(record.allowColumnResize, DEFAULT_SETTINGS.allowColumnResize),
		firstRowIsHeader: sanitizeBoolean(record.firstRowIsHeader, DEFAULT_SETTINGS.firstRowIsHeader),
	};
}

export class CSVEditorSettingTab extends PluginSettingTab {
	plugin: CSVEditorPlugin;

	constructor(app: App, plugin: CSVEditorPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		displaySettingsRows(this.containerEl, this.getSettingDefinitions());
	}

	getSettingDefinitions(): SettingsRow[] {
		const rows: SettingsRow[] = [];

		rows.push({
			name: "Delimiter",
			desc: "Character used to separate CSV fields",
			render: (setting) => {
				setting.addDropdown((dropdown) =>
					dropdown
						.addOptions({
							auto: "Auto-detect",
							",": "Comma (,)",
							";": "Semicolon (;)",
							"\t": "Tab",
							"|": "Pipe (|)",
						})
						.setValue(
							(VALID_DELIMITERS as readonly string[]).includes(this.plugin.settings.delimiter)
								? this.plugin.settings.delimiter
								: DEFAULT_SETTINGS.delimiter,
						)
						.onChange(async (value) => {
							this.plugin.settings.delimiter = sanitizeSettings({ delimiter: value }).delimiter;
							await this.plugin.saveSettings();
						}),
				);
			},
		});

		rows.push({
			name: "First row is header",
			desc: "Treat the first row of the file as column names",
			render: (setting) => {
				setting.addToggle((toggle) =>
						toggle.setValue(this.plugin.settings.firstRowIsHeader).onChange(async (value) => {
							this.plugin.settings.firstRowIsHeader = value;
							await this.plugin.saveSettings();
						}),
					);
			},
		});

		rows.push({
			name: "Auto-save",
			desc: "Automatically save changes to CSV files",
			render: (setting) => {
				setting.addToggle((toggle) =>
					toggle.setValue(this.plugin.settings.autoSave).onChange(async (value) => {
						this.plugin.settings.autoSave = value;
						await this.plugin.saveSettings();
					}),
				);
			},
		});

		rows.push({
			name: "Auto-save delay",
			desc: "Delay in milliseconds before auto-saving (100-2000ms)",
			render: (setting) => {
				setting.addSlider((slider) =>
						slider
							.setLimits(MIN_AUTO_SAVE_DELAY, MAX_AUTO_SAVE_DELAY, 100)
							.setValue(clampAutoSaveDelay(this.plugin.settings.autoSaveDelay))
							.onChange(async (value) => {
								this.plugin.settings.autoSaveDelay = clampAutoSaveDelay(value);
								await this.plugin.saveSettings();
							}),
					);
			},
		});

		rows.push({
			name: "Column resizing",
			desc: "Allow column widths to be resized by dragging. Mobile users may want to disable this.",
			render: (setting) => {
				setting.addToggle((toggle) =>
						toggle.setValue(this.plugin.settings.allowColumnResize).onChange(async (value) => {
							this.plugin.settings.allowColumnResize = value;
							await this.plugin.saveSettings();
						}),
					);
			},
		});
		return rows;
	}
}
