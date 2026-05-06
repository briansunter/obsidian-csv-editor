import { EventRef, FileView, Notice, TFile, WorkspaceLeaf } from "obsidian";
import { createRoot, type Root } from "react-dom/client";
import CSVEditorApp from "./CSVEditorApp";
import type CSVEditorPlugin from "./main";

export const VIEW_TYPE_CSV_EDITOR = "csv-editor";

export class CSVEditorView extends FileView {
	private root: Root | null = null;
	private plugin: CSVEditorPlugin;
	private modifyRef: EventRef | null = null;
	private suppressNextModify = false;
	private lastSavedContent: string | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: CSVEditorPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_TYPE_CSV_EDITOR;
	}

	getDisplayText(): string {
		return this.file?.name ?? "CSV Editor";
	}

	getIcon(): string {
		return "table";
	}

	async onLoadFile(file: TFile): Promise<void> {
		const content = await this.app.vault.read(file);
		this.lastSavedContent = content;
		this.mount(file, content);
		this.attachVaultWatcher();
	}

	onUnloadFile(_file: TFile): Promise<void> {
		this.detachVaultWatcher();
		this.unmount();
		this.lastSavedContent = null;
		return Promise.resolve();
	}

	async onClose(): Promise<void> {
		this.detachVaultWatcher();
		this.unmount();
	}

	private mount(file: TFile, content: string): void {
		const settings = this.plugin.settings;
		const container = this.contentEl;

		this.unmount();
		container.empty();
		container.addClass("csv-editor-view");

		this.root = createRoot(container);
		this.root.render(
			<CSVEditorApp
				key={file.path}
				initialData={content}
				delimiter={settings.delimiter}
				autoSave={settings.autoSave}
				autoSaveDelay={settings.autoSaveDelay}
				onSave={async (csvText) => this.saveToDisk(file, csvText)}
			/>,
		);
	}

	private unmount(): void {
		if (this.root) {
			this.root.unmount();
			this.root = null;
		}
	}

	private attachVaultWatcher(): void {
		this.detachVaultWatcher();
		this.modifyRef = this.app.vault.on("modify", (modified) => {
			if (this.file?.path !== modified.path) return;
			if (this.suppressNextModify) {
				this.suppressNextModify = false;
				return;
			}
			void this.reloadFromDisk();
		});
	}

	private detachVaultWatcher(): void {
		if (this.modifyRef) {
			this.app.vault.offref(this.modifyRef);
			this.modifyRef = null;
		}
	}

	private async reloadFromDisk(): Promise<void> {
		const file = this.file;
		if (!file) return;
		try {
			const content = await this.app.vault.read(file);
			if (content === this.lastSavedContent) return;
			this.lastSavedContent = content;
			this.mount(file, content);
		} catch (error) {
			console.error("CSV Editor failed to reload file", error);
		}
	}

	private async saveToDisk(file: TFile, content: string): Promise<void> {
		if (content === this.lastSavedContent) return;
		try {
			this.suppressNextModify = true;
			await this.app.vault.modify(file, content);
			this.lastSavedContent = content;
		} catch (error) {
			this.suppressNextModify = false;
			new Notice("CSV Editor: failed to save file");
			throw error;
		}
	}
}
