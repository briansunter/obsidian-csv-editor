import type { SettingDefinitionRender } from "obsidian";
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

/** Delimiter presets in the settings dropdown. */
export const VALID_DELIMITERS = ["auto", ",", ";", "\t", "|"] as const;

/**
 * A custom delimiter is any single character that cannot be confused with
 * CSV structure: not a double quote (field quoting), CR or LF (record
 * separators), or a space (field content).
 */
export function isValidCustomDelimiter(value: unknown): value is string {
	// One UTF-16 unit that is not a quote, whitespace (incl. line/paragraph
	// separators) or an invisible/control/format/surrogate code point
	// (e.g. NUL or the BOM, which the parser treats specially).
	return typeof value === "string" && value.length === 1 && value !== '"' && /^[^\s\p{C}]$/u.test(value);
}

function isPresetDelimiter(value: string): boolean {
	return (VALID_DELIMITERS as readonly string[]).includes(value);
}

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
			typeof delimiter === "string" && (isPresetDelimiter(delimiter) || isValidCustomDelimiter(delimiter))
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
	/** "Custom…" chosen in the dropdown before a character was entered. */
	private customDelimiterSelected = false;

	constructor(app: App, plugin: CSVEditorPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	/** Re-evaluate the custom-delimiter row's visibility in place. */
	private rerender(): void {
		this.refreshDomState();
	}

	hide(): void {
		// An unfinished "Custom…" choice does not survive closing settings.
		this.customDelimiterSelected = false;
		super.hide();
	}


	getSettingDefinitions(): SettingDefinitionRender[] {
		const rows: SettingDefinitionRender[] = [];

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
							custom: "Custom…",
						})
						.setValue(
							isPresetDelimiter(this.plugin.settings.delimiter)
								? (this.customDelimiterSelected ? "custom" : this.plugin.settings.delimiter)
								: isValidCustomDelimiter(this.plugin.settings.delimiter) ? "custom" : DEFAULT_SETTINGS.delimiter,
						)
						.onChange(async (value) => {
							if (value === "custom") {
								// Keep the current delimiter until a character is entered.
								this.customDelimiterSelected = true;
								this.rerender();
								return;
							}
							this.customDelimiterSelected = false;
							this.plugin.settings.delimiter = sanitizeSettings({ delimiter: value }).delimiter;
							await this.plugin.saveSettings();
							this.rerender();
						}),
				);
			},
		});

		rows.push({
			name: "Custom delimiter",
			desc: "One character, such as : or ~. Not a double quote, space or line break.",
			visible: () => this.customDelimiterSelected || !isPresetDelimiter(this.plugin.settings.delimiter),
			render: (setting) => {
				setting.addText((text) => {
					text.inputEl.maxLength = 1;
					text
						.setPlaceholder(":")
						.setValue(isPresetDelimiter(this.plugin.settings.delimiter) ? "" : this.plugin.settings.delimiter)
						.onChange(async (value) => {
							if (!isValidCustomDelimiter(value)) return;
							this.plugin.settings.delimiter = value;
							// A preset typed here (e.g. ",") is shown by the dropdown instead.
							if (isPresetDelimiter(value)) this.customDelimiterSelected = false;
							await this.plugin.saveSettings();
							if (isPresetDelimiter(value)) this.update();
						});
				});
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
