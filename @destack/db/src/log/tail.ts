/** The most entries a tail keeps. */
const WINDOW_ENTRIES = 256;

/** The most estimated bytes a tail keeps per database connection: 512 KiB. */
const WINDOW_BYTES = 512 * 1024;

/** The base estimated bytes of one log entry's metadata and object overhead. */
const ENTRY_OVERHEAD_BYTES = 256;

/** What a tail reads of a log entry: its sequence, transaction, table and scope. */
export interface TailEntry {
    /** The entry's sequence. */
    readonly sequence: number;
    /** The transaction that wrote it, null outside one. */
    readonly transaction: string | null;
    /** The SQL name of the table it changed. */
    readonly table: string;
    /** The changed row's scope. */
    readonly scope: string;
    /** The changed row after the write, when present. */
    readonly row?: Readonly<Record<string, unknown>> | null;
    /** The changed values before an update, when present. */
    readonly previous?: Readonly<Record<string, unknown>> | null;
}

/** What one read of every table past a sequence returned. */
export interface TailRead<Entry extends TailEntry> {
    /** The entries read, in sequence order. */
    readonly entries: readonly Entry[];
    /** The log's latest sequence as the read saw it: its last entry's, or the head past it. */
    readonly sequence: number;
    /** The sequence compaction removed the changes up to. */
    readonly logStart: number;
    /** Whether the read reached the head, a full page leaving more to read. */
    readonly isLast: boolean;
}

/** A follower's entries from the tail: those of its tables and scopes after its sequence. */
export interface TailPage<Entry extends TailEntry> {
    /** The entries, in sequence order, at most the page's limit. */
    readonly entries: readonly Entry[];
    /** The sequence the page ends at: its last entry's when full, else the tail's. */
    readonly sequence: number;
    /** Whether the page reached the log's head, so the follower waits for the next commit. */
    readonly isLast: boolean;
}

/** A process's latest read of a database's log, which every follower in the process shares. */
export class LogTail<Entry extends TailEntry> {
    /** The entries read, in sequence order, all after the window's start. */
    #entries: Entry[] = [];
    /** The estimated byte size of each entry in `#entries`, in matching order. */
    #sizes: number[] = [];
    /** The total estimated bytes of `#entries`. */
    #bytes = 0;
    /** The sequence the window starts after, absent before the first read. */
    #start: number | undefined;
    /** The latest sequence read: the last entry's, or the head past it. */
    #sequence = 0;
    /** The sequence compaction removed the changes up to, as the last read saw it. */
    #logStart = 0;
    /** The commit generation the latest read began at, which a follower woken earlier may reuse. */
    #generation = -1;
    /** Whether the latest read reached the log's head. */
    #isLast = false;
    /** The resets so far, each dropping the read in flight. */
    #resets = 0;
    /** The read in flight, which every follower woken by the same commits joins. */
    #reading: Promise<void> | undefined;

    /** The latest sequence read. */
    get sequence(): number {
        return this.#sequence;
    }

    /** Read every table past the window once for followers woken at a generation, sharing reads. */
    async advance(
        generation: number,
        after: number,
        head: number | undefined,
        read: (after: number) => Promise<TailRead<Entry>>,
    ): Promise<void> {
        // wait out every read in flight, then reuse one that began at the generation or after
        while (this.#reading !== undefined) {
            await this.#reading;
        }
        if (this.#generation >= generation && this.#isLast) {
            return;
        }

        // skip the read while the window reaches the known head, as no commit logged past it
        const isAtHead = head !== undefined && this.#start !== undefined && this.#sequence >= head;
        if (isAtHead && this.#isLast) {
            this.#generation = generation;

            return;
        }

        // read past the window, the first read starting it at the first follower's sequence
        const start = this.#start ?? after;
        this.#reading = this.#read(generation, start, read);
        await this.#reading;
    }

    /** Append one read's entries and bounds, ending the read in flight before anyone resumes. */
    async #read(
        generation: number,
        start: number,
        read: (after: number) => Promise<TailRead<Entry>>,
    ): Promise<void> {
        // append the read's entries, keeping its head and log start
        try {
            const from = Math.max(start, this.#sequence);
            const resets = this.#resets;
            const { entries, sequence, logStart, isLast } = await read(from);

            // drop a read that began before a reset
            if (this.#resets !== resets) {
                return;
            }

            // move the window to its end
            this.#generation = generation;
            this.#start ??= start;
            this.#isLast = isLast;
            this.#entries.push(...entries);
            for (const entry of entries) {
                const size = estimateEntryBytes(entry);
                this.#sizes.push(size);
                this.#bytes += size;
            }
            this.#sequence = Math.max(this.#sequence, sequence);
            this.#logStart = logStart;
            this.#trim();
        }
        // end the read in flight, failed or not
        finally {
            this.#reading = undefined;
        }
    }

    /** Select a follower's page after a sequence, absent when the window starts after it. */
    page(
        after: number,
        tables: ReadonlySet<string>,
        scopes: ReadonlySet<string> | undefined,
        limit: number,
    ): TailPage<Entry> | undefined {
        // leave a follower behind the window or the log start to read on its own
        if (this.#start === undefined || after < this.#start || after < this.#logStart) {
            return undefined;
        }

        // take the follower's entries past the sequence, completing the last transaction of a full page
        const selected = this.#entries
            .slice(this.#first(after))
            .filter(
                (entry) =>
                    tables.has(entry.table) && (scopes === undefined || scopes.has(entry.scope)),
            );
        const full = selected.slice(0, limit);
        const last = full.at(-1);
        const entries =
            full.length === limit && last !== undefined && last.transaction !== null
                ? [
                      ...full,
                      ...selected
                          .slice(limit)
                          .filter((entry) => entry.transaction === last.transaction),
                  ]
                : full;

        // end a full page at its last entry, else at the tail
        const isFull = full.length === limit;
        const end = entries.at(-1)?.sequence ?? after;

        return {
            entries,
            sequence: isFull ? end : Math.max(end, this.#sequence),
            isLast: !isFull && this.#isLast,
        };
    }

    /** Find the index of the window's first entry past a sequence, by binary search. */
    #first(after: number): number {
        // halve the range until its start is the first entry past the sequence
        let low = 0;
        let high = this.#entries.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if ((this.#entries[middle]?.sequence ?? Infinity) > after) {
                high = middle;
            } else {
                low = middle + 1;
            }
        }

        return low;
    }

    /** Forget the window, as a new epoch or a restore leaves it stale. */
    reset(): void {
        // empty the window and its bounds, dropping the read in flight
        this.#resets += 1;
        this.#entries = [];
        this.#sizes = [];
        this.#bytes = 0;
        this.#start = undefined;
        this.#sequence = 0;
        this.#logStart = 0;
        this.#generation = -1;
        this.#isLast = false;
    }

    /** Drop the oldest entries past the window's count or byte bound, moving its start up. */
    #trim(): void {
        // count how many oldest entries to drop to stay within both count and byte bounds
        let drop = 0;
        let remaining = this.#bytes;
        while (
            drop < this.#entries.length &&
            (this.#entries.length - drop > WINDOW_ENTRIES || remaining > WINDOW_BYTES)
        ) {
            remaining -= this.#sizes[drop] ?? 0;
            drop += 1;
        }
        if (drop === 0) {
            return;
        }

        // drop the excess, starting the window after the last dropped entry
        const dropped = this.#entries.splice(0, drop);
        this.#sizes.splice(0, drop);
        this.#bytes = remaining;
        const last = dropped.at(-1);
        if (last !== undefined) {
            this.#start = last.sequence;
        }
    }
}

/** Estimate the retained bytes of one log entry. */
export function estimateEntryBytes(entry: TailEntry): number {
    // sum string and byte lengths across row and previous images
    let bytes = ENTRY_OVERHEAD_BYTES;
    if (entry.row !== undefined && entry.row !== null) {
        bytes += estimateRecordBytes(entry.row);
    }
    if (entry.previous !== undefined && entry.previous !== null) {
        bytes += estimateRecordBytes(entry.previous);
    }

    return bytes;
}

/** Estimate the retained bytes of one encoded row image. */
function estimateRecordBytes(record: Readonly<Record<string, unknown>>): number {
    // count UTF-16 string bytes and raw buffers
    let bytes = 0;
    for (const value of Object.values(record)) {
        if (typeof value === "string") {
            bytes += value.length * 2;
        } else if (value instanceof Uint8Array) {
            bytes += value.byteLength;
        }
    }

    return bytes;
}
