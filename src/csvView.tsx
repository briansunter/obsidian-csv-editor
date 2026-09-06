import { FileView, Platform, TFile, WorkspaceLeaf } from "obsidian";
import { createRoot, type Root } from "react-dom/client";
import type { ComponentType, ReactNode } from "react";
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

const RECOVERY_KEY_PREFIX = "csv-editor-recovery:";

/** localStorage key for the persisted recovery draft of a file path. */
export function recoveryStorageKey(path: string): string {
	return `${RECOVERY_KEY_PREFIX}${path}`;
}

/** Read a persisted recovery draft without removing it; undefined when absent or invalid. */
export function readPersistedRecovery(path: string): RecoveredDraft | undefined {
	try {
		if (typeof globalThis.localStorage === "undefined") return undefined;
		const raw = globalThis.localStorage.getItem(recoveryStorageKey(path));
		if (!raw) return undefined;
		const parsed = JSON.parse(raw) as Partial<RecoveredDraft>;
		if (typeof parsed.content !== "string" || typeof parsed.savedAt !== "number") {
			return undefined;
		}
		return { content: parsed.content, savedAt: parsed.savedAt };
	} catch {
		return undefined;
	}
}

/** Persist a recovery draft; never throws (storage may be unavailable or full). */
export function writePersistedRecovery(path: string, draft: RecoveredDraft): void {
	try {
		globalThis.localStorage?.setItem(recoveryStorageKey(path), JSON.stringify(draft));
	} catch {
		// Recovery persistence is best-effort; the in-memory map still applies.
	}
}

/** Remove a persisted recovery draft; never throws. */
export function clearPersistedRecovery(path: string): void {
	try {
		globalThis.localStorage?.removeItem(recoveryStorageKey(path));
	} catch {
		// Recovery persistence is best-effort.
	}
}

/**
 * Props the App layer consumes. Implemented by the App-layer owner: the view
 * passes every field below on each render, and the App live-applies a changed
 * allowColumnResize prop via effect (no remount needed for resize-only changes).
 */
export interface CSVEditorAppContractProps {
	initialData: string;
	delimiter: string;
	autoSave: boolean;
	autoSaveDelay: number;
	allowColumnResize: boolean;
	firstRowIsHeader: boolean;
	onSave: (csvText: string) => Promise<void>;
	/** Called with a flush function that saves pending changes. */
	onFlushReady?: (flush: () => Promise<void>) => void;
	/** Called with dirty state plus the latest CSV text when dirty. */
	onDirtyChange?: (dirty: boolean, draftText?: string) => void;
	/** Called with a discard function that drops pending saves without writing. */
	onDiscardReady?: (discard: () => void) => void;
	saveError?: unknown;
	conflictDiskContent?: string | null;
	recoveryNotice?: string | null;
	onRetrySave?: () => void;
	onResolveConflict?: (action: ConflictAction) => void;
	onDismissNotices?: () => void;
}

/** Settings snapshot captured per render; used to detect live-appliable changes. */
interface RenderedSettings {
	delimiter: string;
	firstRowIsHeader: boolean;
	autoSave: boolean;
	autoSaveDelay: number;
	allowColumnResize: boolean;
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

	/** Peek at a stashed draft without removing it. */
	static peekRecovery(path: string): RecoveredDraft | undefined {
		return CSVEditorView.recoveryByPath.get(path);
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
	/** Discard function provided by CSVEditorApp — drops pending saves without writing. */
	private discardPending: (() => void) | null = null;
	/** Set during onUnloadFile teardown; async continuations abort when true. */
	private disposed = false;
	/** True when the grid has edits not yet saved to disk. */
	private dirty = false;
	/** Most recent save failure surfaced to the App; null when clean. */
	private saveError: unknown = null;
	/** Latest local text handed to saveToDisk; cleared on successful save. */
	private lastLocalDraft: string | null = null;
	/** Unsaved draft preserved for recovery when a save fails. */
	private pendingDraft: string | null = null;
	/** Last known disk content; baseline for conflict detection. */
	private baseDiskContent: string | null = null;
	/** Set when the disk diverged from baseDiskContent while dirty. */
	private conflict: { diskContent: string } | null = null;
	/** Banner text for a restored recovery draft; null when none. */
	private recoveryNotice: string | null = null;
	/** Incremented on every renderApp; guards refresh against stale reads. */
	private sessionId = 0;
	/** Incremented on every onDirtyChange(true); guards refresh against edits. */
	private localRevision = 0;
	/** Settings the current root was rendered with; null before the first render. */
	private renderedSettings: RenderedSettings | null = null;
	/** initialData the current root was rendered with; reused by pushStateToApp. */
	private renderedContent: string | null = null;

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
		this.disposed = false;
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
		if (this.disposed) return;
		// Drop any stale coordinator state before (re)rendering so a previous
		// session's pending save cannot leak into the newly mounted App.
		try {
			this.discardPending?.();
		} catch {
			// Discarding is best-effort; the render below resets the slots.
		}
		this.flushPending = null;
		this.discardPending = null;
		this.lastWrittenContent = null;
		this.lastWrittenFilePath = null;
		this.baseDiskContent = content;
		this.saveError = null;
		this.lastLocalDraft = null;
		this.pendingDraft = null;
		this.recoveryNotice = null;
		// Restore an unsaved draft stashed by a failed unload (or a previous
		// process lifetime via localStorage) when it differs from disk.
		const recovered = CSVEditorView.peekRecovery(file.path) ?? readPersistedRecovery(file.path);
		if (recovered && recovered.content !== content) {
			const notice =
				`Recovered unsaved changes from ${new Date(recovered.savedAt).toLocaleString()}; ` +
				"review and save or discard.";
			this.renderApp(file, recovered.content, { clearConflict: true, recoveryNotice: notice });
			this.localRevision++;
			this.dirty = true;
			this.lastLocalDraft = recovered.content;
			this.pendingDraft = recovered.content;
			return;
		}
		this.renderApp(file, content, { clearConflict: true });
	}

	onUnloadFile(file: TFile): Promise<void> {
		// Tear down first so concurrent async continuations abort instead of
		// re-rendering or re-saving into a view that no longer owns the file.
		this.disposed = true;
		if (this.activeFilePath === file.path) {
			this.activeFilePath = null;
		}
		++this.loadGeneration;
		// Await any pending save BEFORE tearing down the React root to prevent data loss.
		const flush = this.flushPending;
		this.flushPending = null;
		this.discardPending = null;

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
				const record: RecoveredDraft = { content: draft, savedAt: Date.now() };
				CSVEditorView.recoveryByPath.set(file.path, { ...record });
				writePersistedRecovery(file.path, record);
			} else {
				// Clean close: no unsaved work remains, so drop any stale draft
				// that an earlier failed session may have left behind.
				CSVEditorView.recoveryByPath.delete(file.path);
				clearPersistedRecovery(file.path);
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
			if (this.disposed) return;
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
			if (this.disposed) return;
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

	/**
	 * Apply presentation-only settings without re-reading the file.
	 * Returns true when the settings were applied live (same root, App state
	 * preserved) and false when the caller must fall back to a full refresh
	 * (delimiter / header-mode / auto-save changes need reinterpretation).
	 */
	async applyPresentationSettings(): Promise<boolean> {
		if (!this.root || !this.file) return true;
		const prev = this.renderedSettings;
		if (!prev) return false;
		const cur = this.plugin.settings;
		if (
			cur.delimiter !== prev.delimiter ||
			cur.firstRowIsHeader !== prev.firstRowIsHeader ||
			cur.autoSave !== prev.autoSave ||
			cur.autoSaveDelay !== prev.autoSaveDelay
		) {
			return false;
		}
		if (this.dirty) {
			// Only flush when dirty; a failed save aborts without remounting so
			// unsaved edits are never replaced.
			if (this.flushPending) {
				try {
					await this.flushPending();
				} catch {
					// Already logged inside flush
				}
				if (this.disposed) return true;
			}
			if (this.dirty) return true;
		}
		this.renderedSettings = { ...cur };
		this.pushStateToApp();
		return true;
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
		if (this.disposed) return;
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
				this.pushStateToApp();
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

	/** Build the App element for the given file and initial content. */
	private buildAppElement(file: TFile, content: string): ReactNode {
		const settings = this.plugin.settings;
		const AppComponent = CSVEditorApp as unknown as ComponentType<CSVEditorAppContractProps>;
		return (
			<AppComponent
				initialData={content}
				delimiter={this.resolveDelimiter(content)}
				autoSave={settings.autoSave}
				autoSaveDelay={settings.autoSaveDelay}
				allowColumnResize={settings.allowColumnResize}
				firstRowIsHeader={settings.firstRowIsHeader}
				saveError={this.saveError}
				conflictDiskContent={this.conflict?.diskContent ?? null}
				recoveryNotice={this.recoveryNotice}
				onSave={async (csvText) => {
					await this.saveToDisk(file, csvText);
				}}
				onFlushReady={(flush) => {
					this.flushPending = flush;
				}}
				onDiscardReady={(discard) => {
					this.discardPending = discard;
				}}
				onDirtyChange={(isDirty, draftText) => {
					if (isDirty) {
						this.localRevision++;
						// Capture the latest snapshot, not just the flag: the
						// coordinator may hold a newer snapshot than the one an
						// in-flight save started with.
						if (typeof draftText === "string") {
							this.lastLocalDraft = draftText;
							this.pendingDraft = draftText;
						}
					}
					this.dirty = isDirty;
				}}
				onRetrySave={() => {
					const draft = this.getPendingDraft();
					const currentFile = this.file;
					if (draft !== null && currentFile) {
						void this.saveToDisk(currentFile, draft).catch(() => {});
					}
				}}
				onResolveConflict={(action) => {
					void this.resolveConflict(action).catch(() => {});
				}}
				onDismissNotices={() => {
					this.dismissNotices();
				}}
			/>
		);
	}

	/**
	 * Re-render the SAME root with current state (conflict / save error /
	 * notices / settings). Unlike renderApp this never unmounts, so the App's
	 * useState (grid content, selection, undo history) is preserved.
	 */
	private pushStateToApp(): void {
		if (!this.root || !this.file || this.renderedContent === null) return;
		this.root.render(this.buildAppElement(this.file, this.renderedContent));
	}

	/** Mounts (or re-mounts) the React app with the given initial content. */
	private renderApp(file: TFile, content: string, opts?: { clearConflict?: boolean; recoveryNotice?: string | null }): void {
		this.sessionId++;
		if (opts?.clearConflict) {
			this.conflict = null;
		}
		if (opts && "recoveryNotice" in opts) {
			this.recoveryNotice = opts.recoveryNotice ?? null;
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
		this.flushPending = null;
		this.discardPending = null;
		this.dirty = false;
		this.renderedSettings = {
			delimiter: settings.delimiter,
			firstRowIsHeader: settings.firstRowIsHeader,
			autoSave: settings.autoSave,
			autoSaveDelay: settings.autoSaveDelay,
			allowColumnResize: settings.allowColumnResize,
		};
		this.renderedContent = content;

		this.root = createRoot(container);
		this.root.render(this.buildAppElement(file, content));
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

	/** Current recovery banner text, or null when none. */
	getRecoveryNotice(): string | null {
		return this.recoveryNotice;
	}

	/**
	 * Clear the save-error and notice banners without resolving the conflict
	 * itself. Drafts and conflict data are kept; conflicts resolve only via
	 * explicit resolveConflict actions.
	 */
	dismissNotices(): void {
		this.saveError = null;
		this.recoveryNotice = null;
		this.pushStateToApp();
	}

	/** Clear the recovery banner, keeping the restored draft until saved or overwritten. */
	dismissRecoveryNotice(): void {
		this.recoveryNotice = null;
		this.pushStateToApp();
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
		if (this.disposed) return;
		if (action === "keep") {
			this.conflict = null;
			this.pushStateToApp();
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
			if (this.disposed || this.file?.path !== file.path) return;
			// Clear drafts first, then discard the old coordinator's pending
			// state and detach its flush BEFORE unmounting: otherwise the
			// unmount cleanup would resave the discarded edits.
			this.lastLocalDraft = null;
			this.pendingDraft = null;
			try {
				this.discardPending?.();
			} catch {
				// Discarding is best-effort; flushPending is detached below.
			}
			this.flushPending = null;
			this.discardPending = null;
			CSVEditorView.recoveryByPath.delete(file.path);
			clearPersistedRecovery(file.path);
			this.baseDiskContent = content;
			this.saveError = null;
			this.renderApp(file, content, { clearConflict: true, recoveryNotice: null });
			return;
		}
		// overwrite: force the pending local draft to disk.
		const draft = this.pendingDraft ?? this.lastLocalDraft;
		if (draft === null) {
			this.conflict = null;
			this.pushStateToApp();
			return;
		}
		try {
			await this.app.vault.modify(file, draft);
		} catch (error) {
			this.saveError = error;
			console.error("CSV Editor save failed", error);
			this.dirty = true;
			this.pushStateToApp();
			throw error;
		}
		if (this.disposed || this.file?.path !== file.path) return;
		this.lastWrittenFilePath = file.path;
		this.lastWrittenContent = draft;
		this.baseDiskContent = draft;
		this.saveError = null;
		this.lastLocalDraft = null;
		this.pendingDraft = null;
		this.conflict = null;
		this.recoveryNotice = null;
		CSVEditorView.recoveryByPath.delete(file.path);
		clearPersistedRecovery(file.path);
		this.pushStateToApp();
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
					this.pushStateToApp();
					throw conflictError;
				}
			} else {
				const disk = await this.app.vault.read(file);
				if (this.disposed || this.file?.path !== file.path) {
					throw new SaveConflictError("CSV Editor save aborted: the file changed");
				}
				if (this.dirty && this.baseDiskContent !== null && disk !== this.baseDiskContent && disk !== this.lastWrittenContent) {
					this.conflict = { diskContent: disk };
					const conflictError = new SaveConflictError();
					this.saveError = conflictError;
					console.error("CSV Editor save conflict: the file changed on disk", conflictError);
					this.dirty = true;
					this.pushStateToApp();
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
			this.pushStateToApp();
			throw error;
		}
		this.lastWrittenFilePath = file.path;
		this.lastWrittenContent = content;
		this.baseDiskContent = content;
		this.saveError = null;
		this.lastLocalDraft = null;
		this.pendingDraft = null;
		this.recoveryNotice = null;
		CSVEditorView.recoveryByPath.delete(file.path);
		clearPersistedRecovery(file.path);
		this.pushStateToApp();
	}
}
