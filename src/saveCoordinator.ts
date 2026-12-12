/**
 * saveCoordinator.ts — serializes onSave calls so the latest edit always wins.
 *
 * Invariants:
 *   - Never run two onSave calls concurrently.
 *   - If a newer snapshot arrives while a save is in-flight, it is written
 *     immediately after the in-flight save resolves (never lost, never skipped).
 *   - saveNow / flush do not resolve until the latest pending snapshot is on
 *     disk; they REJECT on save failure (drain rethrows, pending stays dirty).
 *     A failed OLDER in-flight save does not abort them: a newer pending
 *     snapshot is still attempted once, and only its failure rejects.
 *   - lastError holds the most recent save failure (null once a save succeeds
 *     again); getLastError() exposes it and flushWithResult() maps the
 *     resolve/reject outcome to a discriminated SaveResult.
 *   - Dirty / pending state is cleared only when the saved snapshot is still
 *     the latest pending one. A failed save leaves the latest snapshot dirty.
 *   - kick() never throws: background debounce failures only log via
 *     console.error and leave pending dirty (no tight retry loop).
 *   - Debounce (autoSave) and manual-save (autoSave=false) behaviour are
 *     preserved; with autoSave off, edits only mark dirty and never auto-fire.
 */

/** Discriminated outcome of a flush: resolved save vs. rejection reason. */
export type SaveResult = { status: "saved" } | { status: "failed"; error: unknown };

export interface SaveCoordinatorOptions {
	save: (text: string) => Promise<void>;
	autoSave: boolean;
	autoSaveDelay: number;
	onDirtyChange?: (dirty: boolean) => void;
	/** Start with automatic saving held (see {@link SaveCoordinator.setHeld}). */
	held?: boolean;
}

export class SaveCoordinator {
	private pending: string | null = null;
	private inFlight: Promise<void> | null = null;
	/** Incremented for every snapshot request (schedule / saveNow). */
	private pendingSeq = 0;
	/** pendingSeq of the snapshot the in-flight save is writing. */
	private inFlightSeq = -1;
	private timer: number | undefined;
	private readonly save: (text: string) => Promise<void>;
	private readonly autoSave: boolean;
	private readonly autoSaveDelay: number;
	private readonly onDirtyChange?: (dirty: boolean) => void;
	/** Most recent save failure, or null once a save has succeeded again. */
	lastError: unknown = null;
	/**
	 * When held, edits only mark dirty: no debounced save and flush() does not
	 * write. Only an explicit saveNow() writes. Used while a file has parser
	 * warnings so a save never normalizes it without the user asking.
	 */
	private held = false;

	constructor(opts: SaveCoordinatorOptions) {
		this.held = opts.held ?? false;
		this.save = opts.save;
		this.autoSave = opts.autoSave;
		this.autoSaveDelay = opts.autoSaveDelay;
		this.onDirtyChange = opts.onDirtyChange;
	}

	/** Record the latest snapshot and (when autoSave is on) schedule a debounced save. */
	schedule(text: string): void {
		this.pending = text;
		this.pendingSeq++;
		this.onDirtyChange?.(true);
		if (!this.autoSave || this.held) return;
		window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => this.kick(), this.autoSaveDelay);
	}

	/** Save the given snapshot immediately, waiting for any in-flight save first. */
	async saveNow(text: string): Promise<void> {
		this.clearTimer();
		this.pending = text;
		const requestSeq = ++this.pendingSeq;
		this.onDirtyChange?.(true);
		await this.drain(requestSeq);
	}

	/** Wait until the latest pending snapshot (and any in-flight save) completes. */
	async flush(): Promise<void> {
		this.clearTimer();
		if (this.held) {
			// Let an in-flight explicit save finish; keep later edits dirty.
			if (this.inFlight !== null) await this.inFlight;
			return;
		}
		await this.drain();
	}

	/** Hold or resume automatic saving. Resuming schedules any pending edit. */
	setHeld(held: boolean): void {
		if (this.held === held) return;
		this.held = held;
		if (held) {
			this.clearTimer();
			return;
		}
		if (this.pending !== null && this.autoSave) {
			window.clearTimeout(this.timer);
			this.timer = window.setTimeout(() => this.kick(), this.autoSaveDelay);
		}
	}

	isHeld(): boolean {
		return this.held;
	}

	/** Flush and map the resolve/reject outcome to a discriminated result. */
	async flushWithResult(): Promise<SaveResult> {
		try {
			await this.flush();
			return { status: "saved" };
		} catch (error: unknown) {
			return { status: "failed", error };
		}
	}

	/** The most recent save failure, or null once a save has succeeded again. */
	getLastError(): unknown {
		return this.lastError;
	}

	/** Cancel any pending debounce timer without saving. */
	clearTimer(): void {
		window.clearTimeout(this.timer);
		this.timer = undefined;
	}

	/**
	 * Drop any pending snapshot and debounce timer without saving, and report
	 * clean. Used when local edits are discarded (conflict reload, recovery
	 * overwrite) so a later unmount-cleanup flush cannot resurrect them.
	 */
	discardPending(): void {
		window.clearTimeout(this.timer);
		this.timer = undefined;
		if (this.pending !== null) {
			this.pending = null;
			this.onDirtyChange?.(false);
		}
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
		/* istanbul ignore next: every kick() call site (debounce timer after schedule(), the guarded drain() loop, re-kick after success) only runs with a snapshot pending. */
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
					this.lastError = null;
					this.onDirtyChange?.(false);
				}
			});
		this.inFlight = promise;
		this.inFlightSeq = this.pendingSeq;

		// Attach both settlement handlers to the original promise. Using an
		// unobserved `promise.finally(...)` here would create a second rejected
		// promise on failure and surface an unhandled rejection to the host.
		void promise.then(
			() => {
				this.inFlight = null;
				if (this.pending !== null && !this.held) {
					this.kick();
				}
			},
			(error: unknown) => {
				this.lastError = error;
				console.error("CSV Sheet Editor save failed", error);
				this.inFlight = null;
			},
		);
	}

	/**
	 * Await the in-flight save (if any), then keep saving until the pending
	 * snapshot is cleared. Rethrows the first failure (pending stays dirty) so
	 * saveNow / flush reject instead of swallowing the error.
	 */
	private async drain(requestSeq?: number): Promise<void> {
		for (;;) {
			const current = this.inFlight;
			if (current !== null) {
				const awaitedSeq = this.inFlightSeq;
				try {
					await current;
				} catch (error) {
					// A failed OLDER save must not abort a newer snapshot the
					// caller asked to write (e.g. a conflict overwrite queued
					// behind a stale save). Rethrow only when nothing newer is
					// pending, so the latest snapshot is still attempted once. A
					// sequence (not text) comparison also retries a request whose
					// text equals the failed one (e.g. an authorized overwrite).
					if (this.pending === null || this.pendingSeq === awaitedSeq) throw error;
					continue;
				}
			}
			if (this.pending === null) return;
			// While held, an explicit saveNow writes its own request only; a
			// newer edit made after it stays dirty until the hold is lifted.
			if (this.held && requestSeq !== undefined && this.pendingSeq !== requestSeq) return;
			this.kick();
		}
	}
}
