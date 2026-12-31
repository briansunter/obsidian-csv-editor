import { type App, FileView, Notice, Platform, TFile, WorkspaceLeaf } from "obsidian";
import { createRoot, type Root } from "react-dom/client";
import type { ReactNode } from "react";
import CSVEditorApp, { type EditorCommands } from "./CSVEditorApp";
import type CSVEditorPlugin from "./main";
import { sniffDelimiter } from "./csvParser";
import { promptSettingsSwitch, type SettingsSwitchChoice } from "./SettingsSwitchModal";

export const VIEW_TYPE_CSV_EDITOR = "csv-editor";

/** Thrown by saveToDisk when the disk content diverged from baseDiskContent. */
export class SaveConflictError extends Error {
	constructor(message = "CSV Sheet Editor save conflict: the file changed on disk") {
		super(message);
		this.name = "SaveConflictError";
	}
}

export type ConflictAction = "reload" | "overwrite" | "keep";

export interface RecoveredDraft {
	content: string;
	savedAt: number;
	/** View that wrote the record; only it may clear the record without a matching save. */
	owner?: string;
	/** The draft was made while the file had formatting warnings (auto-save paused). */
	normalizes?: boolean;
}

/**
 * Largest draft (in UTF-16 code units) persisted to vault storage. Larger
 * drafts stay in memory for this session only, and the user is told, instead
 * of filling Obsidian's local storage (typically about 5 MB per origin).
 */
export const MAX_PERSISTED_RECOVERY_CHARS = 1_000_000;

export type PersistResult = "saved" | "too-large" | "failed";

const RECOVERY_KEY_PREFIX = "csv-editor-recovery:";

/** Vault-scoped recovery key for a file path. */
export function recoveryStorageKey(path: string): string {
	return `${RECOVERY_KEY_PREFIX}${path}`;
}

type DraftStorage = Pick<App, "loadLocalStorage" | "saveLocalStorage">;

/** Read the recovery record from the current vault. */
export function readPersistedRecovery(app: DraftStorage, path: string): RecoveredDraft | undefined {
	try {
		const value: unknown = app.loadLocalStorage(recoveryStorageKey(path));
		if (!value || typeof value !== "object" || !("content" in value) || !("savedAt" in value)
			|| typeof value.content !== "string" || typeof value.savedAt !== "number") return undefined;
		const owner = "owner" in value && typeof value.owner === "string" ? value.owner : undefined;
		const normalizes = "normalizes" in value && value.normalizes === true;
		return { content: value.content, savedAt: value.savedAt, ...(owner ? { owner } : {}), ...(normalizes ? { normalizes } : {}) };
	} catch {
		return undefined;
	}
}

function writePersistedRecovery(app: DraftStorage, path: string, draft: RecoveredDraft | null): PersistResult {
	if (draft !== null && draft.content.length > MAX_PERSISTED_RECOVERY_CHARS) {
		// Drop any older, smaller persisted draft: it would resurrect stale edits.
		writePersistedRecovery(app, path, null);
		return "too-large";
	}
	try {
		app.saveLocalStorage(recoveryStorageKey(path), draft);
		return "saved";
	} catch {
		// The in-memory copy remains available when storage is full or
		// unavailable. Remove an older draft so it cannot resurface on restart.
		if (draft !== null) {
			try {
				app.saveLocalStorage(recoveryStorageKey(path), null);
			} catch {
				// Nothing more can be done; the in-memory copy remains.
			}
		}
		return "failed";
	}
}

/** Unique across restarts, so a new pane never matches an old owner id. */
function createViewId(): string {
	return `csv-view-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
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
	/** Identifies this pane as the owner of recovery records it writes. */
	private readonly viewId = createViewId();
	/** True while the App reports auto-save paused for formatting warnings. */
	private held = false;
	/** Passed to the App when rendering a recovered draft that still needs normalizing. */
	private pendingNormalization = false;
	/** Commits an open cell editor without saving; provided by the App. */
	private commitEditor: (() => void) | null = null;
	/** Grid actions for the plugin's commands; provided by the App. */
	private editorCommands: EditorCommands | null = null;
	/** Reinterpreting settings the user declined to switch to (Cancel). */
	private declinedSettings: { delimiter: string; firstRowIsHeader: boolean } | null = null;
	/** Serializes settings-switch prompts across panes. */
	private static promptQueue: Promise<unknown> = Promise.resolve();
	/** Paths already warned about an unpersistable recovery copy this session. */
	private recoveryWarned = new Set<string>();
	/** Monotonically increasing token used to discard stale async reads. */
	private loadGeneration = 0;
	private closing: Promise<void> | null = null;
	/** File currently owned by this view; cleared before an unload flush. */
	private activeFile: TFile | null = null;
	/** The vault listener is view-scoped, not file-load-scoped. */
	private modifyListenerRegistered = false;
	/** Flush function provided by CSVEditorApp — awaited before unmounting. */
	private flushPending: ((draft?: string) => Promise<void>) | null = null;
	/** Discard function provided by CSVEditorApp — drops pending saves without writing. */
	private discardPending: (() => void) | null = null;
	/** Set during onUnloadFile teardown; async continuations abort when true. */
	private disposed = false;
	/** True when the grid has edits not yet saved to disk. */
	private dirty = false;
	/** Most recent save failure surfaced to the App; null when clean. */
	private saveError: unknown = null;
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
	/** Asks how to handle unsaved edits before a reinterpreting settings change. Replaceable in tests. */
	promptSettingsSwitch: (fileName: string, normalizes: boolean) => Promise<SettingsSwitchChoice> = (fileName, normalizes) =>
		promptSettingsSwitch(this.app, fileName, normalizes);
	/** Settings the current root was rendered with; null before the first render. */
	private renderedSettings: RenderedSettings | null = null;
	/**
	 * Incremented after every successful save. A modify event whose read
	 * straddles one of our saves may return an outdated disk state, so it is
	 * re-read instead of being treated as an external change.
	 */
	private writeSeq = 0;
	/** initialData the current root was rendered with; reused by pushStateToApp. */
	private renderedContent: string | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: CSVEditorPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	/**
	 * Store the unsaved draft for a path (in memory and in vault storage),
	 * owned by this pane. Panes on the same file share one record per path.
	 */
	private stashRecovery(path: string, content: string): void {
		const record: RecoveredDraft = {
			content,
			savedAt: Date.now(),
			owner: this.viewId,
			...(this.held || this.pendingNormalization ? { normalizes: true } : {}),
		};
		CSVEditorView.recoveryByPath.set(path, { ...record });
		const result = writePersistedRecovery(this.app, path, record);
		if (result === "saved") {
			this.recoveryWarned.delete(path);
			return;
		}
		if (this.recoveryWarned.has(path)) return;
		this.recoveryWarned.add(path);
		const name = path.split("/").pop() ?? path;
		const reason = result === "too-large"
			? `are too large (${(content.length / 1_000_000).toFixed(1)} million characters) to keep a recovery copy`
			: "could not be stored as a recovery copy";
		new Notice(`CSV Sheet Editor: unsaved changes to ${name} ${reason} that survives restarting Obsidian. Save them before quitting.`, 10000);
	}

	/**
	 * Remove the recovery record for a path when it belongs to this pane, or
	 * when its content is already on disk (`diskContent`). A record another
	 * pane wrote for different content is left alone.
	 */
	private clearRecovery(path: string, diskContent?: string): void {
		const memory = CSVEditorView.recoveryByPath.get(path);
		const persisted = readPersistedRecovery(this.app, path);
		const removable = (record: RecoveredDraft | undefined) =>
			record !== undefined && (record.owner === this.viewId || record.content === diskContent);
		if (memory && removable(memory)) CSVEditorView.recoveryByPath.delete(path);
		if (persisted && removable(persisted)) writePersistedRecovery(this.app, path, null);
	}

	getViewType(): string {
		return VIEW_TYPE_CSV_EDITOR;
	}

	getDisplayText(): string {
		return this.file?.name ?? "CSV Sheet Editor";
	}

	getIcon(): string {
		return "table";
	}

	async onLoadFile(file: TFile): Promise<void> {
		const generation = ++this.loadGeneration;
		if (this.closing) await this.closing;
		if (generation !== this.loadGeneration) return;
		this.disposed = false;
		this.registerModifyListener();
		this.activeFile = file;
		let content: string;
		try {
			content = await this.app.vault.read(file);
		} catch (error) {
			console.error("CSV Sheet Editor could not read the file", error);
			return;
		}
		if (
			generation !== this.loadGeneration ||
			this.activeFile !== file ||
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
		this.commitEditor = null;
		this.discardPending = null;
		this.baseDiskContent = content;
		this.saveError = null;
		this.pendingDraft = null;
		this.recoveryNotice = null;
		// Restore an unsaved draft stashed by a failed unload (or a previous
		// process lifetime in vault-scoped storage) when it differs from disk.
		const recovered = CSVEditorView.peekRecovery(file.path) ?? readPersistedRecovery(this.app, file.path);
		if (recovered && recovered.content !== content) {
			const notice =
				`Recovered unsaved changes from ${new Date(recovered.savedAt).toLocaleString()}; ` +
				"review and save or discard.";
			// This pane now holds the draft: claim the shared record so its
			// own discard or save can clear it.
			const claimed: RecoveredDraft = { ...recovered, owner: this.viewId };
			CSVEditorView.recoveryByPath.set(file.path, { ...claimed });
			writePersistedRecovery(this.app, file.path, claimed);
			this.renderApp(file, recovered.content, {
				clearConflict: true,
				recoveryNotice: notice,
				pendingNormalization: recovered.normalizes === true,
			});
			this.localRevision++;
			this.dirty = true;
			this.pendingDraft = recovered.content;
			return;
		}
		if (recovered) {
			// The draft already reached disk (e.g. written outside this view).
			// Drop it so it cannot resurface over a later external edit.
			this.clearRecovery(file.path, content);
		}
		this.renderApp(file, content, { clearConflict: true });
	}

	onUnloadFile(file: TFile): Promise<void> {
		if (this.closing) return this.closing;
		// Tear down first so concurrent async continuations abort instead of
		// re-rendering or re-saving into a view that no longer owns the file.
		this.disposed = true;
		if (this.activeFile === file) {
			this.activeFile = null;
		}
		++this.loadGeneration;
		// Await any pending save BEFORE tearing down the React root to prevent data loss.
		const flush = this.flushPending;
		this.flushPending = null;
		this.commitEditor = null;
		this.discardPending = null;

		this.closing = (async () => {
			if (flush) {
				try {
					await flush();
				} catch (error: unknown) {
					if (this.saveError === null) {
						this.saveError = error;
						console.error("CSV Sheet Editor save failed", error);
					}
					this.dirty = true;
				}
			}
			const draft = this.pendingDraft;
			if ((this.dirty || this.saveError !== null) && draft !== null) {
				this.stashRecovery(file.path, draft);
			} else {
				// Clean close: no unsaved work remains, so drop a draft this pane
				// left behind (or one already on disk). Another pane's draft for
				// the same file stays.
				this.clearRecovery(file.path, this.baseDiskContent ?? undefined);
			}
			if (this.root) {
				this.root.unmount();
				this.root = null;
			}
		})().finally(() => { this.closing = null; });
		return this.closing;
	}

	/**
	 * Best-effort save before Obsidian quits. Quit teardown is not guaranteed to
	 * await onUnloadFile, so the dirty draft is first written to recovery
	 * storage synchronously, then the pending save is flushed. A successful
	 * save clears the recovery record again (see saveToDisk).
	 */
	async flushForQuit(): Promise<void> {
		const file = this.activeFile;
		if (!file || this.disposed) return;
		// Starting the flush synchronously commits any open cell editor and
		// starts the write, which updates pendingDraft before the stash below.
		const flush = this.flushPending;
		const flushing = flush ? flush() : Promise.resolve();
		const draft = this.pendingDraft;
		if ((this.dirty || this.saveError !== null) && draft !== null) {
			this.stashRecovery(file.path, draft);
		}
		try {
			await flushing;
		} catch {
			// saveToDisk already recorded and logged the failure; the recovery
			// record written above keeps the draft for the next launch.
		}
	}

	/**
	 * The app was backgrounded (mobile) or the window is going away: the OS may
	 * kill the process without quit or unload. Stash the dirty draft right away
	 * and, when auto-save is on, start the pending save. Manual-save edits are
	 * only stashed, never written.
	 */
	stashForBackground(): void {
		const file = this.activeFile;
		if (!file || this.disposed) return;
		// Commit text still open in a cell editor first; with auto-save off this
		// only marks the grid dirty, it never writes.
		try {
			this.commitEditor?.();
		} catch {
			// Logged by the App; stash whatever draft exists.
		}
		const draft = this.pendingDraft;
		if ((this.dirty || this.saveError !== null) && draft !== null) {
			this.stashRecovery(file.path, draft);
		}
		if (this.renderedSettings?.autoSave && this.flushPending) {
			// Failures are surfaced by saveToDisk; the stash above keeps the draft.
			void this.flushPending().catch(() => undefined);
		}
	}

	/**
	 * Flush pending changes (if any) then re-render with current settings.
	 * Called by main.ts after settings are saved so open views pick up changes
	 * without needing to close and reopen the file.
	 */
	async refresh(): Promise<void> {
		const prev = this.renderedSettings;
		const cur = this.plugin.settings;
		const reinterprets = prev !== null &&
			(prev.delimiter !== cur.delimiter || prev.firstRowIsHeader !== cur.firstRowIsHeader);
		const declined = this.declinedSettings;
		if (reinterprets && declined && declined.delimiter === cur.delimiter && declined.firstRowIsHeader === cur.firstRowIsHeader) {
			// The user already chose to keep editing with the old settings.
			return;
		}
		if (reinterprets && prev && this.file) {
			if (!prev.autoSave) this.commitEditor?.();
			// Auto-save on: write pending edits first, as before. Auto-save off
			// (or a save that cannot run): never save silently; ask instead.
			if (prev.autoSave && this.flushPending) {
				try {
					await this.flushPending();
				} catch {
					// Already logged inside flush
				}
				if (this.disposed) return;
				// A failed save or a conflict is already on screen; let the user
				// resolve it before switching.
				if (this.saveError !== null || this.conflict !== null) return;
			}
			if (this.dirty) {
				const file = this.file;
				const normalizes = this.held;
				// One prompt at a time across panes.
				const turn = CSVEditorView.promptQueue.then(() => this.promptSettingsSwitch(file.name, normalizes));
				CSVEditorView.promptQueue = turn.catch(() => undefined);
				const choice = await turn;
				if (this.disposed || this.activeFile !== file) return;
				if (choice === "cancel") {
					this.declinedSettings = { delimiter: cur.delimiter, firstRowIsHeader: cur.firstRowIsHeader };
					return;
				}
				if (choice === "discard") {
					await this.reloadFromDisk(file);
					return;
				}
				const draft = this.pendingDraft;
				if (draft !== null && this.flushPending) {
					try {
						await this.flushPending(draft);
					} catch {
						// saveToDisk surfaced the error; keep the unsaved grid.
					}
				}
				if (this.disposed || this.dirty) return;
			}
		}
		if (this.flushPending && !reinterprets) {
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
				console.error("CSV Sheet Editor could not refresh the file", error);
				return;
			}
			if (this.disposed) return;
			if (generation !== this.loadGeneration || sid !== this.sessionId || rev !== this.localRevision) return;
			if (
				this.activeFile !== file ||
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
		// A reinterpreting change the user declined (Cancel) stays declined:
		// keep the file's current delimiter/header mode and apply the rest.
		const declined = this.declinedSettings;
		const keepsDeclined = declined !== null &&
			declined.delimiter === cur.delimiter && declined.firstRowIsHeader === cur.firstRowIsHeader;
		if (
			(!keepsDeclined && (cur.delimiter !== prev.delimiter || cur.firstRowIsHeader !== prev.firstRowIsHeader)) ||
			cur.autoSave !== prev.autoSave ||
			cur.autoSaveDelay !== prev.autoSaveDelay
		) {
			return false;
		}
		this.renderedSettings = { ...cur, delimiter: prev.delimiter, firstRowIsHeader: prev.firstRowIsHeader };
		this.pushStateToApp();
		return true;
	}

	/** Re-renders the app when an external process changes the file on disk. */
	private async handleExternalModify(file: TFile): Promise<void> {
		if (!this.file || this.activeFile !== file || file.path !== this.file.path) return;
		const generation = ++this.loadGeneration;
		const sid = this.sessionId;
		const rev = this.localRevision;
		const wasDirty = this.dirty;
		const writeSeq = this.writeSeq;
		let newContent: string;
		try {
			newContent = await this.app.vault.read(file);
		} catch (error) {
			console.error("CSV Sheet Editor could not read an external file change", error);
			return;
		}
		if (this.disposed) return;
		if (writeSeq !== this.writeSeq && generation === this.loadGeneration) {
			// One of our saves finished while this read was in flight, so the
			// result may be an outdated echo of our own earlier write. Read the
			// disk again; a genuine external change is still detected.
			await this.handleExternalModify(file);
			return;
		}
		if (this.disposed) return;
		if (generation !== this.loadGeneration || sid !== this.sessionId || rev !== this.localRevision) return;
		if (
			!this.file ||
			this.activeFile !== file ||
			file.path !== this.file.path
		) return;

		// The current disk baseline includes our own latest successful write.
		if (newContent === this.baseDiskContent) return;
		this.commitEditor?.();

		// User edits win — do not overwrite unsaved work. Record the divergence
		// as a conflict when the disk content differs from our baseline.
		if (this.dirty || wasDirty) {
			this.conflict = { diskContent: newContent };
			this.pushStateToApp();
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
	private resolveDelimiter(content: string, delimiter: string): string {
		if (delimiter === "auto") {
			return sniffDelimiter(content, ",");
		}
		return delimiter;
	}

	/** Build the App element for the given file and initial content. */
	private buildAppElement(file: TFile, content: string): ReactNode {
		const settings = this.renderedSettings ?? this.plugin.settings;
		return (
			<CSVEditorApp
				initialData={content}
				delimiter={this.resolveDelimiter(content, settings.delimiter)}
				autoSave={settings.autoSave}
				autoSaveDelay={settings.autoSaveDelay}
				allowColumnResize={settings.allowColumnResize}
				firstRowIsHeader={settings.firstRowIsHeader}
				saveError={this.saveError}
				conflictDiskContent={this.conflict?.diskContent ?? null}
				recoveryNotice={this.recoveryNotice}
				pendingNormalization={this.pendingNormalization}
				onHoldChange={(held) => {
					this.held = held;
					if (!held) this.pendingNormalization = false;
				}}
				onCommitEditorReady={(commit) => {
					this.commitEditor = commit;
				}}
				onCommandsReady={(commands) => {
					this.editorCommands = commands;
				}}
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
							this.pendingDraft = draftText;
						}
					}
					this.dirty = isDirty;
				}}
				onResolveConflict={(action) => {
					void this.resolveConflict(action).catch(() => {});
				}}
				onDiscardRecovery={() => { void this.reloadFromDisk(file); }}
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
		if (!this.root || !this.file || this.activeFile !== this.file || this.renderedContent === null) return;
		this.root.render(this.buildAppElement(this.file, this.renderedContent));
	}

	/** Mounts (or re-mounts) the React app with the given initial content. */
	private renderApp(
		file: TFile,
		content: string,
		opts?: { clearConflict?: boolean; recoveryNotice?: string | null; pendingNormalization?: boolean },
	): void {
		this.pendingNormalization = opts?.pendingNormalization ?? false;
		this.declinedSettings = null;
		this.held = this.pendingNormalization;
		this.editorCommands = null;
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
		this.commitEditor = null;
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

	/** Run a grid command; false when the view has no mounted grid. */
	runCommand(command: keyof EditorCommands): boolean {
		const commands = this.editorCommands;
		if (!commands || this.disposed || !this.root) return false;
		commands[command]();
		return true;
	}

	/**
	 * True when a grid is mounted and can take the command. Select all yields
	 * to a focused text field (cell editor, rename dialog) so a hotkey bound
	 * to it still selects the field's text.
	 */
	canRunCommands(command?: keyof EditorCommands): boolean {
		if (this.editorCommands === null || this.disposed || this.root === null) return false;
		if (command === "selectAll") {
			const focused = activeDocument.activeElement as HTMLElement | null;
			if (focused && (focused.tagName === "INPUT" || focused.tagName === "TEXTAREA" || focused.isContentEditable)) return false;
		}
		return true;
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
		return this.pendingDraft;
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
			await this.reloadFromDisk(file);
			return;
		}
		// Authorize replacing the disk version the user reviewed. A subsequent
		// external edit is a new conflict. Queue the overwrite with ordinary saves.
		this.commitEditor?.();
		const draft = this.pendingDraft;
		if (draft === null || !this.flushPending) return;
		this.baseDiskContent = conflict.diskContent;
		await this.flushPending(draft);
		if (this.conflict === conflict) {
			this.conflict = null;
			this.pushStateToApp();
		}
	}

	private async reloadFromDisk(file: TFile): Promise<void> {
		const revision = this.localRevision;
		const session = this.sessionId;
		let content: string;
		try {
			content = await this.app.vault.read(file);
		} catch (error) {
			console.error("CSV Sheet Editor could not reload the file", error);
			return;
		}
		if (this.disposed || this.activeFile !== file || this.sessionId !== session || this.localRevision !== revision) return;
		// Clear drafts first, then discard the old coordinator's pending
		// state and detach its flush BEFORE unmounting: otherwise the
		// unmount cleanup would resave the discarded edits.
		this.pendingDraft = null;
		try {
			this.discardPending?.();
		} catch {
			// Discarding is best-effort; flushPending is detached below.
		}
		this.flushPending = null;
		this.commitEditor = null;
		this.discardPending = null;
		this.clearRecovery(file.path, content);
		this.baseDiskContent = content;
		this.saveError = null;
		this.renderApp(file, content, { clearConflict: true, recoveryNotice: null });
	}

	private async saveToDisk(file: TFile, content: string): Promise<void> {
		const session = this.sessionId;
		this.pendingDraft = content;
		const base = this.baseDiskContent;
		const replace = (disk: string): string => {
			if (session !== this.sessionId || (this.activeFile !== null && this.activeFile !== file)) {
				throw new SaveConflictError("CSV Sheet Editor save aborted: the file changed");
			}
			if (base !== null && disk !== base && disk !== content) {
				this.conflict = { diskContent: disk };
				throw new SaveConflictError();
			}
			return content;
		};
		try {
			const vault = this.app.vault;
			if (typeof vault.process === "function") {
				await vault.process(file, replace);
			} else {
				// Older vault APIs lack process(). Recheck the disk before modifying.
				const disk = await vault.read(file);
				await vault.modify(file, replace(disk));
			}
		} catch (error: unknown) {
			if (session !== this.sessionId) throw error;
			this.saveError = error;
			console.error("CSV Sheet Editor save failed", error);
			this.dirty = true;
			this.pushStateToApp();
			throw error;
		}
		if (session !== this.sessionId) return;
		this.baseDiskContent = content;
		this.writeSeq++;
		this.conflict = null;
		this.saveError = null;
		if (this.pendingDraft === content) this.pendingDraft = null;
		this.recoveryNotice = null;
		// Keep a stashed draft that is newer than this write (e.g. stashed on
		// quit while an older save was still in flight).
		if (this.pendingDraft === null) {
			this.clearRecovery(file.path, content);
		}
		this.pushStateToApp();
	}
}
