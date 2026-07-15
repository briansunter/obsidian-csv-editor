/**
 * saveCoordinator.ts — serializes onSave calls so the latest edit always wins.
 *
 * Invariants:
 *   - Never run two onSave calls concurrently.
 *   - If a newer snapshot arrives while a save is in-flight, it is written
 *     immediately after the in-flight save resolves (never lost, never skipped).
 *   - saveNow / flush do not resolve until the latest pending snapshot is on
 *     disk (or a save has failed).
 *   - Dirty / pending state is cleared only when the saved snapshot is still
 *     the latest pending one. A failed save leaves the latest snapshot dirty.
 *   - Debounce (autoSave) and manual-save (autoSave=false) behaviour are
 *     preserved; with autoSave off, edits only mark dirty and never auto-fire.
 */

export interface SaveCoordinatorOptions {
	save: (text: string) => Promise<void>;
	autoSave: boolean;
	autoSaveDelay: number;
	onDirtyChange?: (dirty: boolean) => void;
}

export class SaveCoordinator {
	private pending: string | null = null;
	private inFlight: Promise<void> | null = null;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private readonly save: (text: string) => Promise<void>;
	private readonly autoSave: boolean;
	private readonly autoSaveDelay: number;
	private readonly onDirtyChange?: (dirty: boolean) => void;

	constructor(opts: SaveCoordinatorOptions) {
		this.save = opts.save;
		this.autoSave = opts.autoSave;
		this.autoSaveDelay = opts.autoSaveDelay;
		this.onDirtyChange = opts.onDirtyChange;
	}

	/** Record the latest snapshot and (when autoSave is on) schedule a debounced save. */
	schedule(text: string): void {
		this.pending = text;
		this.onDirtyChange?.(true);
		if (!this.autoSave) return;
		clearTimeout(this.timer);
		this.timer = setTimeout(() => this.kick(), this.autoSaveDelay);
	}

	/** Save the given snapshot immediately, waiting for any in-flight save first. */
	async saveNow(text: string): Promise<void> {
		this.clearTimer();
		this.pending = text;
		this.onDirtyChange?.(true);
		await this.drain();
	}

	/** Wait until the latest pending snapshot (and any in-flight save) completes. */
	async flush(): Promise<void> {
		this.clearTimer();
		await this.drain();
	}

	/** Cancel any pending debounce timer without saving. */
	clearTimer(): void {
		clearTimeout(this.timer);
		this.timer = undefined;
	}

	isDirty(): boolean {
		return this.pending !== null;
	}

	/**
	 * Start saving the pending snapshot if no save is already running.
	 * On success, clears dirty state only if the saved snapshot is still the
	 * latest pending one, then re-saves if a newer pending arrived during the
	 * save. On failure, leaves the latest snapshot dirty (no tight retry loop).
	 */
	private kick(): void {
		if (this.inFlight !== null) return;
		if (this.pending === null) return;

		const text = this.pending;
		let saveResult: Promise<void>;
		try {
			// Invoke synchronously so a zero-delay debounce has the same observable
			// timing as the previous implementation and as a normal vault.modify call.
			saveResult = this.save(text);
		} catch (error) {
			const rejection = error instanceof Error ? error : new Error(String(error));
			saveResult = Promise.reject(rejection);
		}
		const promise = Promise.resolve(saveResult)
			.then(() => {
				if (this.pending === text) {
					this.pending = null;
					this.onDirtyChange?.(false);
				}
			});
		this.inFlight = promise;

		// Attach both settlement handlers to the original promise. Using an
		// unobserved `promise.finally(...)` here would create a second rejected
		// promise on failure and surface an unhandled rejection to the host.
		void promise.then(
			() => {
				this.inFlight = null;
				if (this.pending !== null) {
					this.kick();
				}
			},
			(error: unknown) => {
				console.error("CSV Editor save failed", error);
				this.inFlight = null;
			},
		);
	}

	/**
	 * Await the in-flight save (if any), then keep saving until the pending
	 * snapshot is cleared. Stops on the first failure (pending stays dirty).
	 */
	private async drain(): Promise<void> {
		for (;;) {
			const current = this.inFlight;
			if (current !== null) {
				try {
					await current;
				} catch {
					return;
				}
			}
			if (this.pending === null) return;
			this.kick();
		}
	}
}
