export const Platform = {
	isMobile: false,
};

export class Plugin {}
export class PluginSettingTab {}
export class Setting {
	setName(_name: string) { return this; }
	setDesc(_desc: string) { return this; }
	addDropdown(_cb: (d: unknown) => unknown) { return this; }
	addToggle(_cb: (t: unknown) => unknown) { return this; }
	addSlider(_cb: (s: unknown) => unknown) { return this; }
}
export class FileView {}
export class TFile {}
export class WorkspaceLeaf {}
export class App {}
