import { FileView, WorkspaceLeaf, TFile } from "obsidian";
import { createRoot, type Root } from "react-dom/client";
import CSVEditorApp from "./CSVEditorApp";
import type CSVEditorPlugin from "./main";
import type { CSVEditorSettings } from "./settings";

export const VIEW_TYPE_CSV_EDITOR = "csv-editor";

export class CSVEditorView extends FileView {
	private root: Root | null = null;
	private plugin: CSVEditorPlugin;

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
		const settings = this.plugin.settings;

		const container = this.contentEl;
		container.empty();
		container.addClasses(["csv-editor-view"]);

		this.root = createRoot(container);
		this.root.render(
			<CSVEditorApp
				initialData={content}
				delimiter={settings.delimiter}
				autoSave={settings.autoSave}
				autoSaveDelay={settings.autoSaveDelay}
				onSave={(csvText) => this.saveToDisk(csvText)}
			/>,
		);
	}

	onUnloadFile(file: TFile): Promise<void> {
		if (this.root) {
			this.root.unmount();
			this.root = null;
		}
		return Promise.resolve();
	}

	async saveToDisk(content: string): Promise<void> {
		if (this.file) {
			await this.app.vault.modify(this.file, content);
		}
	}
}
