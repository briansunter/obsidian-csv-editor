import { describe, expect, it, vi } from "vitest";
import { Setting } from "obsidian";
import {
	CSVEditorSettingTab,
	DEFAULT_SETTINGS,
	MAX_AUTO_SAVE_DELAY,
	MIN_AUTO_SAVE_DELAY,
	VALID_DELIMITERS,
	clampAutoSaveDelay,
	sanitizeSettings,
} from "../../src/settings";

describe("VALID_DELIMITERS", () => {
	it("covers auto plus every delimiter the parser supports", () => {
		expect([...VALID_DELIMITERS]).toEqual(["auto", ",", ";", "\t", "|"]);
	});
});

describe("clampAutoSaveDelay", () => {
	it("passes through in-range integers unchanged", () => {
		expect(clampAutoSaveDelay(100)).toBe(100);
		expect(clampAutoSaveDelay(300)).toBe(300);
		expect(clampAutoSaveDelay(2000)).toBe(2000);
	});

	it("clamps out-of-range values to the slider bounds", () => {
		expect(clampAutoSaveDelay(0)).toBe(MIN_AUTO_SAVE_DELAY);
		expect(clampAutoSaveDelay(-500)).toBe(MIN_AUTO_SAVE_DELAY);
		expect(clampAutoSaveDelay(9999)).toBe(MAX_AUTO_SAVE_DELAY);
	});

	it("truncates fractional values toward zero before clamping", () => {
		expect(clampAutoSaveDelay(350.9)).toBe(350);
		expect(clampAutoSaveDelay(1999.9)).toBe(1999);
	});

	it("falls back to the default for non-finite or non-numeric input", () => {
		for (const bad of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, "300", true, {}, []]) {
			expect(clampAutoSaveDelay(bad)).toBe(DEFAULT_SETTINGS.autoSaveDelay);
		}
	});
});

describe("sanitizeSettings", () => {
	it("returns defaults for null, undefined, and non-object input", () => {
		for (const raw of [null, undefined, 42, "csv", true, []]) {
			expect(sanitizeSettings(raw)).toEqual(DEFAULT_SETTINGS);
		}
	});

	it("keeps an already-valid settings object intact", () => {
		const valid = {
			delimiter: ";",
			autoSave: false,
			autoSaveDelay: 500,
			allowColumnResize: false,
			firstRowIsHeader: false,
		};
		expect(sanitizeSettings(valid)).toEqual(valid);
	});

	it("falls back to auto for unknown delimiter values", () => {
		for (const bad of ["comma", '"', " ", "\n", "\r", "😀", "\uFEFF", "\0", "\uD800", "\u00A0", "\u2028", "\u200B", "", "  ", 0, null, [","]]) {
			expect(sanitizeSettings({ delimiter: bad }).delimiter).toBe("auto");
		}
	});

	it("accepts a single-character custom delimiter", () => {
		for (const delimiter of [":", "~", "^", "#"]) {
			expect(sanitizeSettings({ delimiter }).delimiter).toBe(delimiter);
		}
	});

	it("accepts every allowlisted delimiter verbatim", () => {
		for (const delimiter of VALID_DELIMITERS) {
			expect(sanitizeSettings({ delimiter }).delimiter).toBe(delimiter);
		}
	});

	it("coerces booleans via === true", () => {
		expect(sanitizeSettings({ autoSave: 1 as unknown as boolean }).autoSave).toBe(false);
		expect(sanitizeSettings({ autoSave: "true" as unknown as boolean }).autoSave).toBe(false);
		expect(sanitizeSettings({ allowColumnResize: 1 as unknown as boolean }).allowColumnResize).toBe(false);
		expect(sanitizeSettings({ firstRowIsHeader: 0 as unknown as boolean }).firstRowIsHeader).toBe(false);
		expect(sanitizeSettings({ autoSave: true }).autoSave).toBe(true);
	});

	it("preserves defaults for missing boolean keys", () => {
		const result = sanitizeSettings({});
		expect(result.autoSave).toBe(DEFAULT_SETTINGS.autoSave);
		expect(result.allowColumnResize).toBe(DEFAULT_SETTINGS.allowColumnResize);
		expect(result.firstRowIsHeader).toBe(DEFAULT_SETTINGS.firstRowIsHeader);
	});

	it("clamps autoSaveDelay into 100..2000 with fallback 300", () => {
		expect(sanitizeSettings({ autoSaveDelay: 50 }).autoSaveDelay).toBe(100);
		expect(sanitizeSettings({ autoSaveDelay: 5000 }).autoSaveDelay).toBe(2000);
		expect(sanitizeSettings({ autoSaveDelay: Number.NaN }).autoSaveDelay).toBe(300);
		expect(sanitizeSettings({}).autoSaveDelay).toBe(300);
	});

	it("never throws on hostile input", () => {
		expect(() =>
			sanitizeSettings(Object.assign(Object.create(null), { delimiter: {}, autoSaveDelay: "x" })),
		).not.toThrow();
	});
});

describe("CSVEditorSettingTab display guards", () => {
	function makePluginWith(settings: Record<string, unknown>) {
		return {
			settings: { ...DEFAULT_SETTINGS, ...settings },
			saveSettings: vi.fn().mockResolvedValue(undefined),
		};
	}

	it("renders the slider with a clamped value when stored delay is out of range", () => {
		const plugin = makePluginWith({ autoSaveDelay: 9999 });
		let seenValue: number | null = null;
		const slider = {
			setLimits: vi.fn().mockReturnThis(),
			setValue: vi.fn((value: number) => {
				seenValue = value;
				return slider;
			}),
			setDynamicTooltip: vi.fn().mockReturnThis(),
			onChange: vi.fn().mockReturnThis(),
		};
		const spy = vi.spyOn(Setting.prototype, "addSlider").mockImplementation(function (this: unknown, cb: unknown) {
			(cb as (slider: unknown) => void)(slider);
			return this as Setting;
		});
		try {
			const tab = new CSVEditorSettingTab({} as never, plugin as never);
			for (const row of tab.getSettingDefinitions()) row.render(new Setting(document.createElement("div")), {} as never);
		} finally {
			spy.mockRestore();
		}
		expect(seenValue).toBe(MAX_AUTO_SAVE_DELAY);
	});

	it("renders the delimiter dropdown with the fallback when the stored value is invalid", () => {
		const plugin = makePluginWith({ delimiter: "bogus" });
		let seenValue: string | null = null;
		const dropdown = {
			addOptions: vi.fn().mockReturnThis(),
			setValue: vi.fn((value: string) => {
				seenValue = value;
				return dropdown;
			}),
			onChange: vi.fn().mockReturnThis(),
		};
		const spy = vi.spyOn(Setting.prototype, "addDropdown").mockImplementation(function (this: unknown, cb: unknown) {
			(cb as (dropdown: unknown) => void)(dropdown);
			return this as Setting;
		});
		try {
			const tab = new CSVEditorSettingTab({} as never, plugin as never);
			for (const row of tab.getSettingDefinitions()) row.render(new Setting(document.createElement("div")), {} as never);
		} finally {
			spy.mockRestore();
		}
		expect(seenValue).toBe("auto");
	});

	it("display wires dropdown, toggles, and slider changes through to settings", async () => {
		const plugin = makePluginWith({});
		interface ControlCapture {
			onChange?: (value: never) => Promise<void>;
		}
		interface FakeControl {
			addOptions: (...args: unknown[]) => FakeControl;
			setValue: (...args: unknown[]) => FakeControl;
			setLimits: (...args: unknown[]) => FakeControl;
			setDynamicTooltip: () => FakeControl;
			onChange: (cb: (value: never) => Promise<void>) => FakeControl;
		}
		const captures: ControlCapture[] = [];
		const makeControl = (capture: ControlCapture): FakeControl => {
			const control: FakeControl = {
				addOptions: () => control,
				setValue: () => control,
				setLimits: () => control,
				setDynamicTooltip: () => control,
				onChange: (cb: (value: never) => Promise<void>) => {
					capture.onChange = cb;
					return control;
				},
			};
			return control;
		};
		const hookNames = ["addDropdown", "addToggle", "addSlider"] as const;
		const proto = Setting.prototype as unknown as Record<string, unknown>;
		const originals = new Map<string, unknown>();
		for (const name of hookNames) {
			originals.set(name, proto[name]);
			proto[name] = function (this: unknown, cb: unknown) {
				const capture: ControlCapture = {};
				captures.push(capture);
				(cb as (control: unknown) => void)(makeControl(capture));
				return this;
			};
		}
		try {
			const tab = new CSVEditorSettingTab({} as never, plugin as never);
			for (const row of tab.getSettingDefinitions()) row.render(new Setting(document.createElement("div")), {} as never);
		} finally {
			for (const [name, original] of originals) proto[name] = original;
		}

		// Order: delimiter dropdown, header toggle, auto-save toggle, delay slider, resize toggle.
		expect(captures).toHaveLength(5);
		await captures[0]!.onChange!(";" as never);
		expect(plugin.settings.delimiter).toBe(";");
		await captures[1]!.onChange!(false as never);
		expect(plugin.settings.firstRowIsHeader).toBe(false);
		await captures[2]!.onChange!(false as never);
		expect(plugin.settings.autoSave).toBe(false);
		await captures[3]!.onChange!(700 as never);
		expect(plugin.settings.autoSaveDelay).toBe(700);
		await captures[4]!.onChange!(false as never);
		expect(plugin.settings.allowColumnResize).toBe(false);
		expect(plugin.saveSettings).toHaveBeenCalledTimes(5);
	});
});

describe("custom delimiter setting", () => {
	function render(stored: Record<string, unknown>) {
		const plugin = { settings: sanitizeSettings(stored), saveSettings: vi.fn(() => Promise.resolve()) };
		const tab = new CSVEditorSettingTab({} as never, plugin as never);
		const proto = Setting.prototype as unknown as Record<string, unknown>;
		const originals = { addDropdown: proto.addDropdown, addText: proto.addText };
		const dropdown: { value?: string; onChange?: (v: string) => Promise<void> } = {};
		const text: { value?: string; maxLength?: number; onChange?: (v: string) => Promise<void> } = {};
		proto.addDropdown = function (this: unknown, cb: (d: unknown) => void) {
			const d = {
				addOptions: () => d,
				setValue: (v: string) => { dropdown.value = v; return d; },
				onChange: (fn: (v: string) => Promise<void>) => { dropdown.onChange = fn; return d; },
			};
			cb(d);
			return this;
		};
		proto.addText = function (this: unknown, cb: (t: unknown) => void) {
			const inputEl = { maxLength: 0 };
			const t = {
				inputEl,
				setPlaceholder: () => t,
				setValue: (v: string) => { text.value = v; return t; },
				onChange: (fn: (v: string) => Promise<void>) => { text.onChange = fn; return t; },
			};
			cb(t);
			text.maxLength = inputEl.maxLength;
			return this;
		};
		const rows = tab.getSettingDefinitions();
		const visibleRow = (name: string) => {
			const row = rows.find((r) => r.name === name)!;
			const visible = (row as { visible?: boolean | (() => boolean) }).visible;
			return typeof visible === "function" ? visible() : visible !== false;
		};
		try {
			for (const row of rows) (row as { render: (s: unknown, g: unknown) => void }).render(new Setting(document.createElement("div")), {});
		} finally {
			proto.addDropdown = originals.addDropdown;
			proto.addText = originals.addText;
		}
		return { plugin, tab, dropdown, text, visibleRow };
	}

	it("hides the custom row for presets and shows Custom… with the character otherwise", () => {
		expect(render({ delimiter: "," }).visibleRow("Custom delimiter")).toBe(false);
		const custom = render({ delimiter: ":" });
		expect(custom.dropdown.value).toBe("custom");
		expect(custom.text.value).toBe(":");
		expect(custom.text.maxLength).toBe(1);
		expect(custom.visibleRow("Custom delimiter")).toBe(true);
	});

	it("choosing Custom… reveals the row without changing the delimiter; a valid character applies", async () => {
		const { plugin, tab, dropdown, text, visibleRow } = render({ delimiter: "," });
		await dropdown.onChange!("custom");
		expect(plugin.settings.delimiter).toBe(",");
		expect(plugin.saveSettings).not.toHaveBeenCalled();
		expect((tab as unknown as { refreshes: number }).refreshes).toBe(1);
		expect(visibleRow("Custom delimiter")).toBe(true);
		await text.onChange!('"');
		await text.onChange!("");
		expect(plugin.saveSettings).not.toHaveBeenCalled();
		await text.onChange!(":");
		expect(plugin.settings.delimiter).toBe(":");
		expect(plugin.saveSettings).toHaveBeenCalledTimes(1);
		await dropdown.onChange!(";");
		expect(plugin.settings.delimiter).toBe(";");
		expect(visibleRow("Custom delimiter")).toBe(false);
	});

	it("closing settings forgets an unfinished Custom… choice", async () => {
		const { tab, dropdown, visibleRow } = render({ delimiter: "," });
		await dropdown.onChange!("custom");
		expect(visibleRow("Custom delimiter")).toBe(true);
		tab.hide();
		expect(visibleRow("Custom delimiter")).toBe(false);
		expect((tab as unknown as { hidden: number }).hidden).toBe(1);
	});

	it("a preset typed into the custom field switches the dropdown back", async () => {
		const { plugin, tab, dropdown, text, visibleRow } = render({ delimiter: ":" });
		await dropdown.onChange!("custom");
		await text.onChange!(",");
		expect(plugin.settings.delimiter).toBe(",");
		expect(visibleRow("Custom delimiter")).toBe(false);
		expect((tab as unknown as { updates: number }).updates).toBe(1);
	});
});
