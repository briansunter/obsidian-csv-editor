import { type App, Modal, Setting } from "obsidian";

export type SettingsSwitchChoice = "save" | "discard" | "cancel";

/**
 * Asks what to do with unsaved edits (auto-save off) before a delimiter or
 * header-mode change reinterprets the file. Closing the modal cancels.
 */
export class SettingsSwitchModal extends Modal {
	private choice: SettingsSwitchChoice = "cancel";
	private readonly resolve: (choice: SettingsSwitchChoice) => void;
	private readonly fileName: string;

	constructor(app: App, fileName: string, resolve: (choice: SettingsSwitchChoice) => void) {
		super(app);
		this.fileName = fileName;
		this.resolve = resolve;
	}

	onOpen(): void {
		this.titleEl.setText("Unsaved changes");
		this.contentEl.createEl("p", {
			text: `${this.fileName} has unsaved changes. The new delimiter or header setting changes how the file is read.`,
		});
		new Setting(this.contentEl)
			.addButton((button) => button.setButtonText("Cancel").onClick(() => this.pick("cancel")))
			.addButton((button) => button.setButtonText("Discard and switch").setDestructive().onClick(() => this.pick("discard")))
			.addButton((button) => button.setButtonText("Save and switch").setCta().onClick(() => this.pick("save")));
	}

	onClose(): void {
		this.contentEl.empty();
		this.resolve(this.choice);
	}

	private pick(choice: SettingsSwitchChoice): void {
		this.choice = choice;
		this.close();
	}
}

export function promptSettingsSwitch(app: App, fileName: string): Promise<SettingsSwitchChoice> {
	return new Promise((resolve) => new SettingsSwitchModal(app, fileName, resolve).open());
}
