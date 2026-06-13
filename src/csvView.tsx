import { FileView, Platform, TFile, WorkspaceLeaf } from "obsidian";
import { createRoot, type Root } from "react-dom/client";
import CSVEditorApp from "./CSVEditorApp";
import type CSVEditorPlugin from "./main";
import { sniffDelimiter } from "./csvParser";

export const VIEW_TYPE_CSV_EDITOR = "csv-editor";

export class CSVEditorView extends FileView {
	private root: Root | null = null;
	private plugin: CSVEditorPlugin;
	/** The last content this view wrote to disk — used to ignore self-save vault events. */
	private lastWrittenContent: string | null = null;
	/** Flush function provided by CSVEditorApp — awaited before unmounting. */
	private flushPending: (() => Promise<void>) | null = null;
	/** True when the grid has edits not yet saved to disk. */
	private dirty = false;
	/** The raw content currently displayed (used for refresh without re-reading). */
	private currentContent: string = "";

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
		this.currentContent = content;
		this.renderApp(file, content);

		// Watch for external changes (sync, another device, another pane).
		// registerEvent ties the listener lifetime to this view component.
		this.registerEvent(
			this.app.vault.on("modify", (changedFile) => {
				if (!this.file || changedFile.path !== this.file.path) return;
				if (!(changedFile instanceof TFile)) return;
				void this.handleExternalModify(changedFile);
			}),
		);
	}

	onUnloadFile(_file: TFile): Promise<void> {
		// Await any pending save BEFORE tearing down the React root to prevent data loss.
		const flush = this.flushPending;
		this.flushPending = null;

		return (async () => {
			if (flush) {
				try {
					await flush();
				} catch {
					// Already logged inside flush
				}
			}
			if (this.root) {
				this.root.unmount();
				this.root = null;
			}
		})();
	}

	/**
	 * Flush pending changes (if any) then re-render with current settings.
	 * Called by main.ts after settings are saved so open views pick up changes
	 * without needing to close and reopen the file.
	 */
	async refresh(): Promise<void> {
		if (this.flushPending) {
			try {
				await this.flushPending();
			} catch {
				// Already logged inside flush
			}
		}

		if (this.file) {
			// Re-read file so we have fresh content (flush may have just written it).
			const content = await this.app.vault.read(this.file);
			this.currentContent = content;
			this.renderApp(this.file, content);
		}
	}

	/** Re-renders the app when an external process changes the file on disk. */
	private async handleExternalModify(file: TFile): Promise<void> {
		const newContent = await this.app.vault.read(file);

		// Ignore echo from our own vault.modify call
		if (newContent === this.lastWrittenContent) return;

		// User edits win — do not overwrite unsaved work
		if (this.dirty) return;

		this.currentContent = newContent;
		this.renderApp(file, newContent);
	}

	/** Resolve a concrete delimiter from settings (handle "auto"). */
	private resolveDelimiter(content: string): string {
		const { delimiter } = this.plugin.settings;
		if (delimiter === "auto") {
			return sniffDelimiter(content, ",");
		}
		return delimiter;
	}

	/** Mounts (or re-mounts) the React app with the given initial content. */
	private renderApp(file: TFile, content: string): void {
		if (this.root) {
			this.root.unmount();
			this.root = null;
		}

		const container = this.contentEl;
		container.empty();
		container.addClasses(["csv-editor-view"]);
		if (Platform.isMobile) {
			container.addClass("csv-editor-mobile");
		}

		const settings = this.plugin.settings;
		const resolvedDelimiter = this.resolveDelimiter(content);
		this.flushPending = null;
		this.dirty = false;

		this.root = createRoot(container);
		this.root.render(
			<CSVEditorApp
				initialData={content}
				delimiter={resolvedDelimiter}
				autoSave={settings.autoSave}
				autoSaveDelay={settings.autoSaveDelay}
				allowColumnResize={settings.allowColumnResize}
				firstRowIsHeader={settings.firstRowIsHeader}
				onSave={async (csvText) => {
					await this.saveToDisk(file, csvText);
				}}
				onFlushReady={(flush) => {
					this.flushPending = flush;
				}}
				onDirtyChange={(isDirty) => {
					this.dirty = isDirty;
				}}
			/>,
		);
	}

	private async saveToDisk(file: TFile, content: string): Promise<void> {
		this.lastWrittenContent = content;
		await this.app.vault.modify(file, content);
	}
}
