export const Platform = {
	isMobile: false,
};

export class Plugin {}
export class PluginSettingTab {
	updates = 0;
	refreshes = 0;
	hidden = 0;
	update(): void { this.updates++; }
	refreshDomState(): void { this.refreshes++; }
	hide(): void { this.hidden++; }
}
export class Setting {
	setName(_name: string) { return this; }
	setDesc(_desc: string) { return this; }
	addDropdown(_cb: (d: unknown) => unknown) { return this; }
	addToggle(_cb: (t: unknown) => unknown) { return this; }
	addSlider(_cb: (s: unknown) => unknown) { return this; }
	addText(_cb: (t: unknown) => unknown) { return this; }
	/** Buttons created through addButton, so tests can click them. */
	static buttons: { text: string; click: () => void }[] = [];
	addButton(cb: (b: unknown) => unknown) {
		const record = { text: "", click: () => undefined as void };
		const button = {
			setButtonText(text: string) { record.text = text; return button; },
			setCta() { return button; },
			setDestructive() { return button; },
			onClick(handler: () => void) { record.click = handler; return button; },
		};
		cb(button);
		Setting.buttons.push(record);
		return this;
	}
}
/** Minimal Modal: open() immediately closes, so a prompt resolves to its default. */
export class Modal {
	app: unknown;
	contentEl = { createEl: () => ({}), empty: () => undefined };
	titleEl = { setText: () => undefined };
	constructor(app: unknown) { this.app = app; }
	onOpen(): void {}
	onClose(): void {}
	open(): void { this.onOpen(); this.onClose(); }
	close(): void { this.onClose(); }
}
export class FileView {}
export class TFile {}
export class WorkspaceLeaf {}
export class App {}

export const noticeMessages: string[] = [];
export class Notice {
	constructor(message: string, _timeout?: number) { noticeMessages.push(message); }
}
