import { FileView, Platform, TFile, WorkspaceLeaf } from "obsidian";
import { createRoot, type Root } from "react-dom/client";
import CSVEditorApp from "./CSVEditorApp";
import type CSVEditorPlugin from "./main";
import { sniffDelimiter } from "./csvParser";

export const VIEW_TYPE_CSV_EDITOR = "csv-editor";

/** Thrown by saveToDisk when the disk content diverged from baseDiskContent. */
export class SaveConflictError extends Error {
	constructor(message = "CSV Editor save conflict: the file changed on disk") {
		super(message);
		this.name = "SaveConflictError";
	}
}

export type ConflictAction = "reload" | "overwrite" | "keep";

export interface RecoveredDraft {
	content: string;
	savedAt: number;
}

export class CSVEditorView extends FileView {
	/** Recoverable drafts stashed when an unload flush fails, keyed by file path. */
	static recoveryByPath = new Map<string, RecoveredDraft>();

	/** Read-and-delete a stashed draft for the given path, if one exists. */
	static consumeRecovery(path: string): RecoveredDraft | undefined {
		const draft = CSVEditorView.recoveryByPath.get(path);
		if (draft !== undefined) {
			CSVEditorView.recoveryByPath.delete(path);
		}
		return draft;
	}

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
	/** Most recent save failure surfaced via console.error; null when clean. */
	private saveError: unknown = null;
	/** Latest local text handed to saveToDisk; cleared on successful save. */
	private lastLocalDraft: string | null = null;
	/** Unsaved draft preserved for recovery when a save fails. */
	private pendingDraft: string | null = null;
	/** Last known disk content; baseline for conflict detection. */
	private baseDiskContent: string | null = null;
	/** Set when the disk diverged from baseDiskContent while dirty. */
	private conflict: { diskContent: string } | null = null;
	/** Incremented on every renderApp; guards refresh against stale reads. */
	private sessionId = 0;
	/** Incremented on every onDirtyChange(true); guards refresh against edits. */
	private localRevision = 0;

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
		this.baseDiskContent = content;
		this.saveError = null;
		this.lastLocalDraft = null;
		this.pendingDraft = null;
		this.renderApp(file, content, { clearConflict: true });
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
				} catch (error: unknown) {
					if (this.saveError === null) {
						this.saveError = error;
						console.error("CSV Editor save failed", error);
					}
					this.dirty = true;
				}
			}
			const draft = this.pendingDraft ?? this.lastLocalDraft;
			if ((this.dirty || this.saveError !== null) && draft !== null) {
				this.pendingDraft = draft;
				CSVEditorView.recoveryByPath.set(file.path, { content: draft, savedAt: Date.now() });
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
			const sid = this.sessionId;
			const rev = this.localRevision;
			let content: string;
			try {
				content = await this.app.vault.read(file);
			} catch (error) {
				console.error("CSV Editor could not refresh the file", error);
				return;
			}
			if (generation !== this.loadGeneration || sid !== this.sessionId || rev !== this.localRevision) return;
			if (
				this.activeFilePath !== file.path ||
				this.file?.path !== file.path
			) return;
			if (this.dirty) return;
			this.baseDiskContent = content;
			this.renderApp(file, content);
		}
	}

	/** Re-renders the app when an external process changes the file on disk. */
	private async handleExternalModify(file: TFile): Promise<void> {
		if (!this.file || this.activeFilePath !== file.path || file.path !== this.file.path) return;
		const generation = ++this.loadGeneration;
		const sid = this.sessionId;
		const rev = this.localRevision;
		const wasDirty = this.dirty;
		let newContent: string;
		try {
			newContent = await this.app.vault.read(file);
		} catch (error) {
			console.error("CSV Editor could not read an external file change", error);
			return;
		}
		if (generation !== this.loadGeneration || sid !== this.sessionId || rev !== this.localRevision) return;
		if (
			!this.file ||
			this.activeFilePath !== file.path ||
			file.path !== this.file.path
		) return;

		// Ignore echo from our own successful write
		if (file.path === this.lastWrittenFilePath && newContent === this.lastWrittenContent) return;

		// User edits win — do not overwrite unsaved work. Record the divergence
		// as a conflict when the disk content differs from our baseline.
		if (this.dirty || wasDirty) {
			if (
				this.baseDiskContent === null ||
				(newContent !== this.baseDiskContent && newContent !== this.lastWrittenContent)
			) {
				this.conflict = { diskContent: newContent };
			}
			return;
		}

		this.baseDiskContent = newContent;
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
	private renderApp(file: TFile, content: string, opts?: { clearConflict?: boolean }): void {
		this.sessionId++;
		if (opts?.clearConflict) {
			this.conflict = null;
		}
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
					if (isDirty) {
						this.localRevision++;
					}
					this.dirty = isDirty;
				}}
			/>,
		);
	}

	/** True when the most recent save attempt failed. */
	hasSaveError(): boolean {
		return this.saveError !== null;
	}

	/** The most recent save failure, or null when clean. */
	getSaveError(): unknown {
		return this.saveError;
	}

	/** Latest unsaved local draft, if any. */
	getPendingDraft(): string | null {
		return this.pendingDraft ?? this.lastLocalDraft;
	}

	/** True when an external disk change diverged from local unsaved edits. */
	hasConflict(): boolean {
		return this.conflict !== null;
	}

	/** The recorded conflict, if any. */
	getConflict(): { diskContent: string } | null {
		return this.conflict;
	}

	/**
	 * Resolve the current conflict.
	 * - reload: discard local edits and render the disk content.
	 * - overwrite: force-write the pending local draft over the disk content.
	 * - keep: dismiss the conflict marker and keep editing locally.
	 */
	async resolveConflict(action: ConflictAction): Promise<void> {
		const conflict = this.conflict;
		if (!conflict) return;
		const file = this.file;
		if (!file) {
			this.conflict = null;
			return;
		}
		if (action === "keep") {
			this.conflict = null;
			return;
		}
		if (action === "reload") {
			let content: string;
			try {
				content = await this.app.vault.read(file);
			} catch (error) {
				console.error("CSV Editor could not reload the file", error);
				return;
			}
			this.baseDiskContent = content;
			this.saveError = null;
			this.lastLocalDraft = null;
			this.pendingDraft = null;
			this.renderApp(file, content, { clearConflict: true });
			return;
		}
		// overwrite: force the pending local draft to disk.
		const draft = this.pendingDraft ?? this.lastLocalDraft;
		if (draft === null) {
			this.conflict = null;
			return;
		}
		try {
			await this.app.vault.modify(file, draft);
		} catch (error) {
			this.saveError = error;
			console.error("CSV Editor save failed", error);
			this.dirty = true;
			throw error;
		}
		this.lastWrittenFilePath = file.path;
		this.lastWrittenContent = draft;
		this.baseDiskContent = draft;
		this.saveError = null;
		this.lastLocalDraft = null;
		this.pendingDraft = null;
		this.conflict = null;
	}

	private async saveToDisk(file: TFile, content: string): Promise<void> {
		this.lastLocalDraft = content;
		this.pendingDraft = content;
		try {
			const vault = this.app.vault as unknown as {
				process?: (file: TFile, fn: (data: string) => string) => Promise<string>;
			};
			if (typeof vault.process === "function") {
				let conflictDisk: string | null = null;
				const base = this.baseDiskContent;
				const lastWritten = this.lastWrittenContent;
				const wasDirty = this.dirty;
				await vault.process.call(this.app.vault, file, (disk: string) => {
					if (wasDirty && base !== null && disk !== base && disk !== lastWritten) {
						conflictDisk = disk;
						return disk;
					}
					return content;
				});
				if (conflictDisk !== null) {
					this.conflict = { diskContent: conflictDisk };
					const conflictError = new SaveConflictError();
					this.saveError = conflictError;
					console.error("CSV Editor save conflict: the file changed on disk", conflictError);
					this.dirty = true;
					throw conflictError;
				}
			} else {
				const disk = await this.app.vault.read(file);
				if (this.dirty && this.baseDiskContent !== null && disk !== this.baseDiskContent && disk !== this.lastWrittenContent) {
					this.conflict = { diskContent: disk };
					const conflictError = new SaveConflictError();
					this.saveError = conflictError;
					console.error("CSV Editor save conflict: the file changed on disk", conflictError);
					this.dirty = true;
					throw conflictError;
				}
				await this.app.vault.modify(file, content);
			}
		} catch (error: unknown) {
			if (error instanceof SaveConflictError) {
				throw error;
			}
			this.saveError = error;
			console.error("CSV Editor save failed", error);
			this.dirty = true;
			this.lastWrittenContent = null;
			this.lastWrittenFilePath = null;
			throw error;
		}
		this.lastWrittenFilePath = file.path;
		this.lastWrittenContent = content;
		this.baseDiskContent = content;
		this.saveError = null;
		this.lastLocalDraft = null;
		this.pendingDraft = null;
	}
}
