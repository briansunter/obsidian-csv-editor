import { FileView, Platform, TFile, WorkspaceLeaf } from "obsidian";
import { createRoot, type Root } from "react-dom/client";
import CSVEditorApp from "./CSVEditorApp";
import type CSVEditorPlugin from "./main";
import { sniffDelimiter } from "./csvParser";

export const VIEW_TYPE_CSV_EDITOR = "csv-editor";

export class CSVEditorView extends FileView {
	private root: Root | null = null;
	private plugin: CSVEditorPlugin;
	/** Monotonically increasing token used to discard stale async reads. */
	private loadGeneration = 0;
	/** Path currently owned by this view; cleared before an unload flush. */
	private activeFilePath: string | null = null;
	/** The vault listener is view-scoped, not file-load-scoped. */
	private modifyListenerRegistered = false;
	/** The last content this view wrote to disk — used to ignore self-save vault events. */
	private lastWrittenContent: string | null = null;
	private lastWrittenFilePath: string | null = null;
	/** Flush function provided by CSVEditorApp — awaited before unmounting. */
	private flushPending: (() => Promise<void>) | null = null;
	/** True when the grid has edits not yet saved to disk. */
	private dirty = false;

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
		this.registerModifyListener();
		this.activeFilePath = file.path;
		const generation = ++this.loadGeneration;
		let content: string;
		try {
			content = await this.app.vault.read(file);
		} catch (error) {
			console.error("CSV Editor could not read the file", error);
			return;
		}
		if (
			generation !== this.loadGeneration ||
			this.activeFilePath !== file.path ||
			(this.file && this.file.path !== file.path)
		) return;
		this.lastWrittenContent = null;
		this.lastWrittenFilePath = null;
		this.renderApp(file, content);
	}

	onUnloadFile(file: TFile): Promise<void> {
		if (this.activeFilePath === file.path) {
			this.activeFilePath = null;
		}
		++this.loadGeneration;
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
			// A failed save leaves the editor dirty. Do not re-read the old disk
			// content and replace the live unsaved grid during a settings refresh.
			if (this.dirty) return;
		}

		if (this.file) {
			// Re-read file so we have fresh content (flush may have just written it).
			const file = this.file;
			const generation = ++this.loadGeneration;
			let content: string;
			try {
				content = await this.app.vault.read(file);
			} catch (error) {
				console.error("CSV Editor could not refresh the file", error);
				return;
			}
			if (
				generation !== this.loadGeneration ||
				this.activeFilePath !== file.path ||
				this.file?.path !== file.path
			) return;
			this.renderApp(file, content);
		}
	}

	/** Re-renders the app when an external process changes the file on disk. */
	private async handleExternalModify(file: TFile): Promise<void> {
		if (!this.file || this.activeFilePath !== file.path || file.path !== this.file.path) return;
		const generation = ++this.loadGeneration;
		let newContent: string;
		try {
			newContent = await this.app.vault.read(file);
		} catch (error) {
			console.error("CSV Editor could not read an external file change", error);
			return;
		}
		if (
			generation !== this.loadGeneration ||
			!this.file ||
			this.activeFilePath !== file.path ||
			file.path !== this.file.path
		) return;

		// Ignore echo from our own vault.modify call
		if (file.path === this.lastWrittenFilePath && newContent === this.lastWrittenContent) return;

		// User edits win — do not overwrite unsaved work
		if (this.dirty) return;

		this.renderApp(file, newContent);
	}

	private registerModifyListener(): void {
		if (this.modifyListenerRegistered) return;
		this.modifyListenerRegistered = true;

		// Watch for external changes (sync, another device, another pane). This
		// listener belongs to the view component and must not be registered once
		// per file opened in a reused leaf.
		this.registerEvent(
			this.app.vault.on("modify", (changedFile) => {
				if (!(changedFile instanceof TFile)) return;
				if (!this.file || changedFile.path !== this.file.path) return;
				void this.handleExternalModify(changedFile);
			}),
		);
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
		this.lastWrittenFilePath = file.path;
		this.lastWrittenContent = content;
		await this.app.vault.modify(file, content);
	}
}
