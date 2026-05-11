import { FileView, Platform, TFile, WorkspaceLeaf } from "obsidian";
import { createRoot, type Root } from "react-dom/client";
import CSVEditorApp from "./CSVEditorApp";
import type CSVEditorPlugin from "./main";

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
		if (this.root) {
			this.root.unmount();
			this.root = null;
		}

		container.empty();
		container.addClasses(["csv-editor-view"]);
		if (Platform.isMobile) {
			container.addClass("csv-editor-mobile");
		}

		this.root = createRoot(container);
		this.root.render(
			<CSVEditorApp
				initialData={content}
				delimiter={settings.delimiter}
				autoSave={settings.autoSave}
				autoSaveDelay={settings.autoSaveDelay}
				allowColumnResize={settings.allowColumnResize}
				onSave={async (csvText) => this.saveToDisk(file, csvText)}
			/>,
		);
	}

	onUnloadFile(_file: TFile): Promise<void> {
		if (this.root) {
			this.root.unmount();
			this.root = null;
		}
		return Promise.resolve();
	}

	private async saveToDisk(file: TFile, content: string): Promise<void> {
		await this.app.vault.modify(file, content);
	}
}
