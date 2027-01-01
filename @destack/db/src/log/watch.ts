import { abortTrace } from "@destack/environment";
import { type Channel, type Commit, DELIVERED, type Delivery } from "../channel/channel.ts";
import type { LogTransaction, SequencedEntry } from "./entry.ts";
import type { LogPosition } from "./position.ts";
import { LOG_START, LOG_TABLES } from "./schema.ts";
import { estimateEntryBytes } from "./tail.ts";
import type { DatabaseConnectionRole } from "../database/connection.ts";
import type { TelemetryScope } from "@destack/telemetry";

/** The most transaction headers in memory per connection. */
const TRANSACTION_LIMIT = 2048;

/** The most estimated bytes of log entries in memory per connection: 512 KiB. */
const TAIL_BYTES = 512 * 1024;

/** Who announces a connection's commits: the connection after commit, or the database inside it. */
export type Announcer = "connection" | "database";

/** The commits one physical connection's readers wait for. */
export class CommitWatch {
    /** The channel other writers announce commits on, absent for a sole writer or a reader. */
    readonly #channel: Channel<Commit> | undefined;
    /** Whether the connection writes the database, or only reads it, seeing no writer's commits. */
    readonly #role: DatabaseConnectionRole;
    /** The wakes of the watch, one per commit it announces to its readers, by database. */
    readonly #wakes;
    /** The readers waiting for a commit now, by database. */
    readonly #waits;
    /** The database's name, as OpenTelemetry's `db.namespace` reports it. */
    readonly #namespace: string;
    /** The SQL names of the tables whose commits the database announces inside the commit. */
    readonly #announced: Set<string>;
    /** The SQL names of every declared table, which a commit of unknown tables lists. */
    readonly #tables: Set<string>;
    /** The SQL names of the tables without change triggers, which write no log entries. */
    readonly #unlogged: ReadonlySet<string>;
    /** The version each table's cached reads are valid at, by SQL name. */
    readonly #versions: Map<string, number>;
    /** The latest version given, counting every commit received and every expiry. */
    #version = 0;
    /** Whether the watch receives other writers' commits: delivery started and has not failed. */
    #isListening = false;
    /** The readers waiting for the next commit. */
    readonly #waiting = new Set<(failure?: unknown) => void>();
    /** The tables committed since each waiting reader's last check. */
    readonly #committed = new Set<Set<string>>();
    /** Stop listening for other writers' commits. */
    #stop?: () => Promise<void>;
    /** The failure that ended listening. */
    #failure?: { readonly error: unknown };
    /** Settle once the watch receives others' commits or stops, failing as listening fails. */
    readonly listening: Promise<void>;
    /** Settle the listening wait. */
    readonly #settleListening: () => void;
    /** Fail the listening wait. */
    readonly #failListening: (error: unknown) => void;
    /** The latest committed sequence an announced commit or a head read saw, else zero. */
    #sequence = 0;
    /** The log and epoch a committed head read last saw, absent before one or after a restart. */
    #head: Omit<LogPosition, "sequence"> | undefined;
    /** The SQLite file's last head read. */
    #read: HeadRead | undefined;
    /** The latest position whose written tables a read of the log woke, absent before the first. */
    #caughtUp: Omit<LogPosition, "log"> | undefined;
    /** The wakes since the watch began: each commit received, delivery start and stop. */
    #generation = 0;
    /** The head-affecting events since the watch began: commits, pauses, resumes and expiries. */
    #revision = 0;
    /** The waits for this connection's commit tokens to reach every listening party. */
    readonly #deliveries = new Map<string, Delivery>();
    /** This connection's commit tokens the channel will echo, by their delivery round. */
    readonly #own = new Map<string, number>();
    /** This connection's commit tokens taken ahead of their echo, by their delivery round. */
    readonly #followed = new Map<string, number>();
    /** The delivery round, which each pause ends, as its outage may lose the echoes. */
    #round = 0;
    /** Immutable transaction begin headers read so far, bounded to recent transactions. */
    readonly #transactions = new Map<string, LogTransaction>();
    /** Contiguous recent log entries for the current epoch, shared by every log reader. */
    #tail: CachedTail | undefined;

    /** Watch the commits announced on a channel, or only this connection's without one. */
    constructor(
        channel: Channel<Commit> | undefined,
        unlogged: ReadonlySet<string>,
        role: DatabaseConnectionRole,
        scope: TelemetryScope,
        namespace: string,
    ) {
        // store the channel, the role, the unlogged tables and the telemetry, versioning the log's tables from the start
        this.#channel = channel;
        this.#namespace = namespace;
        this.#waits = scope.metric.upDownCounter("destack.log.wait.count", {
            unit: "{wait}",
            attributes: { "db.namespace": [namespace] },
        });
        this.#wakes = scope.metric.counter("destack.watch.wakes", {
            unit: "{wake}",
            attributes: { "db.namespace": [namespace] },
        });
        this.#role = role;
        this.#announced = new Set();
        this.#tables = new Set();
        this.#unlogged = unlogged;
        this.#versions = new Map(LOG_TABLES.map((table) => [table, 0]));

        // receive a sole writer's commits at once, and other writers' once listening
        const { promise, resolve, reject } = Promise.withResolvers<void>();
        promise.catch(() => undefined);
        this.listening = promise;
        this.#settleListening = resolve;
        this.#failListening = reject;
        if (channel === undefined) {
            resolve();
        }
    }

    /** The latest committed sequence an announced commit or a head read saw, else zero. */
    get sequence(): number {
        return this.#sequence;
    }

    /** The latest position whose written tables a read of the log woke, absent before the first. */
    get caughtUp(): Omit<LogPosition, "log"> | undefined {
        return this.#caughtUp;
    }

    /** The latest committed position once the watch has every commit, its own echoed. */
    get position(): LogPosition | undefined {
        return this.isComplete && this.#own.size === 0 && this.#head !== undefined
            ? { ...this.#head, sequence: this.#sequence }
            : undefined;
    }

    /** Peek at the latest commit's position at a data version. */
    peek(version: number): LogPosition | undefined {
        // take a complete watch's position, or the head while the watch saw no commit since
        const read = this.#read;
        const isCurrent = read?.version === version;
        const isUnchanged = isCurrent && read.generation === this.#generation;
        const head = isUnchanged && this.#head !== undefined ? this.#head : undefined;
        const complete = isCurrent ? this.position : undefined;

        return complete ?? (head === undefined ? undefined : { ...head, sequence: this.#sequence });
    }

    /** Take a committed head read at a data version, restarting the sequence at a new epoch. */
    observe(position: LogPosition, version: number | undefined, revision?: number): void {
        // drop a head read that raced with a commit, pause, resume or expiry
        if (revision !== undefined && revision !== this.#revision) {
            return;
        }

        // keep the log and epoch, raising the sequence within them and restarting it at new ones
        const head = this.#head;
        const isSame = head?.log === position.log && head.epoch === position.epoch;
        if (!isSame) {
            this.clearLog();
        }
        this.#head = { log: position.log, epoch: position.epoch };
        this.#sequence = isSame ? Math.max(this.#sequence, position.sequence) : position.sequence;

        // keep the data version the head holds at, until another commit or this watch's next one
        this.#read =
            version === undefined
                ? undefined
                : {
                      version,
                      generation: this.#generation,
                      sequence: position.sequence,
                      written: new Map(),
                  };
    }

    /** Whether a commit after a sequence may have written some tables. */
    isWritten(tables: readonly string[], after: number): boolean {
        // rule out tables this connection left alone since the head read
        const read = this.#read;
        if (read === undefined) {
            return true;
        }

        return tables.some((table) => (read.written.get(table) ?? read.sequence) > after);
    }

    /** The wakes since the watch began: each commit received, delivery start and stop. */
    get generation(): number {
        return this.#generation;
    }

    /** The head-affecting events since the watch began: commits, pauses, resumes and expiries. */
    get revision(): number {
        return this.#revision;
    }

    /** Whether the watch listens for the commits announced on its channel. */
    get isListening(): boolean {
        return this.#stop !== undefined;
    }

    /** Whether this connection writes the database alone, every commit its own. */
    get isSole(): boolean {
        return this.#role === "writer" && this.#channel === undefined;
    }

    /** Whether the watch receives every commit: a sole writer's, a channel's, never a reader's. */
    get isComplete(): boolean {
        return (
            this.#role === "writer" &&
            (this.#channel === undefined || (this.#isListening && this.#failure === undefined))
        );
    }

    /** Watch declared tables from now on, some of whose commits the database announces itself. */
    declare(tables: readonly string[], announced: readonly string[]): void {
        // version each new table at the current version, as no read of it is cached yet
        for (const table of tables) {
            this.#tables.add(table);
            if (!this.#versions.has(table)) {
                this.#versions.set(table, this.#version);
            }
        }
        for (const table of announced) {
            this.#announced.add(table);
        }
    }

    /** Stop watching dropped tables, forgetting their versions and announcements. */
    undeclare(tables: readonly string[]): void {
        for (const table of tables) {
            this.#tables.delete(table);
            this.#versions.delete(table);
            this.#announced.delete(table);
        }
    }

    /** Read the generation of the latest commit received writing each of some versioned tables. */
    versions(tables: readonly string[]): number[] {
        return tables.map((table) => {
            const version = this.#versions.get(table);
            if (version === undefined) {
                throw new TypeError(`table '${table}' has no commit version`);
            }

            return version;
        });
    }

    /** Decide whether the watch versions a table: a declared table or one of the log's. */
    isVersioned(table: string): boolean {
        return this.#versions.has(table);
    }

    /** Wait until a commit's token reaches every party listening in this process. */
    expect(token: string): Promise<void> {
        // remember a token the channel will echo as this connection's, even before listening settles
        if (this.#channel !== undefined) {
            this.#own.set(token, this.#round);
        }
        const delivery = this.#channel?.delivery(token) ?? DELIVERED;
        this.#deliveries.set(token, delivery);

        return delivery.delivered.finally(() => this.#deliveries.delete(token));
    }

    /** Take an own commit's last sequence when it follows every commit the watch saw. */
    follow(first: number | undefined, last: number, token: string | undefined): number | undefined {
        // take a commit that follows the watch's sequence, every earlier one announced in order
        const isFollowing = first === undefined || first - 1 <= this.#sequence;
        const round = token === undefined ? undefined : this.#own.get(token);
        if (isFollowing && token !== undefined && round !== undefined) {
            this.#own.delete(token);
            this.#followed.set(token, round);
        }

        return isFollowing ? last : undefined;
    }

    /** Stop waiting for the token of a transaction that never commits. */
    forget(token: string): void {
        // stop expecting the echo, then stop waiting for the delivery
        this.#own.delete(token);
        this.#followed.delete(token);
        this.#deliveries.get(token)?.forget();
        this.#deliveries.delete(token);
    }

    /** Whether commits announce on a channel, which other connections listen to. */
    get isShared(): boolean {
        return this.#channel !== undefined;
    }

    /** Whether readers wait for a commit. */
    get isWaiting(): boolean {
        return this.#waiting.size > 0;
    }

    /** Wake a commit's readers here, and announce what the database leaves unannounced. */
    notify(tables: ReadonlySet<string>, scripted: ReadonlySet<string>, sequence?: number): void {
        // drop the cached log entries once a table's log starts later
        if (tables.has(LOG_START)) {
            this.clearLog();
        }

        // advance to the commit's last sequence, every earlier one committed under SQLite's one writer
        this.#take([...tables], sequence);

        // wake this connection's readers of every written table, which it knows before the channel delivers
        this.#wake([...tables]);

        // move the head past this connection's own commit
        const read = this.#read;
        if (sequence !== undefined && read !== undefined) {
            for (const table of tables) {
                read.written.set(table, sequence);
            }
            this.#read = { ...read, generation: this.#generation };
        }

        // announce the tables the database leaves unannounced, and every table a script changed
        const announced = [...tables].filter(
            (table) => !this.#announced.has(table) || scripted.has(table),
        );
        if (this.#channel !== undefined && announced.length > 0) {
            this.#channel.notify({ kind: "commit", tables: announced });
        }
    }

    /** Fail every waiting and later reader. */
    fail(error: unknown): void {
        // record the failure, end the listening wait and wake the readers
        this.#failure = { error };
        this.#isListening = false;
        this.#failListening(error);
        const waiting = [...this.#waiting];
        this.#waiting.clear();
        for (const wake of waiting) {
            wake(error);
        }
    }

    /** Wait until a check of the newly committed tables passes. */
    async waitUntil(
        check: (tables: ReadonlySet<string>) => Promise<boolean>,
        signal: AbortSignal,
        generation?: number,
    ): Promise<void> {
        // record where the wait begins
        const site = abortTrace.begin();

        // collect the committed tables
        const committed = new Set(generation === this.#generation ? [] : this.#tables);
        this.#committed.add(committed);
        const attributes = { "db.namespace": this.#namespace };
        let wait: { readonly pass: (isPassed: boolean) => void } | undefined;
        try {
            // listen for other writers' commits
            await this.#listened(signal);
            while (!signal.aborted) {
                // fail on a failed channel
                if (this.#failure) {
                    throw this.#failure.error;
                }

                // register before the check
                const next = this.#next(signal);
                const tables: ReadonlySet<string> = new Set(committed);
                committed.clear();

                // check the committed tables
                const isPassed = await check(tables).catch(async (error: unknown) => {
                    // settle the wait
                    next.cancel();
                    await Promise.allSettled([next.settled]);
                    throw error;
                });
                if (isPassed) {
                    next.cancel();
                    await next.settled;
                    wait?.pass(true);

                    return;
                }

                // open the span at the first failed check
                wait ??= this.#openWait(attributes);
                await next.settled;
            }
        } catch (error) {
            wait?.pass(false);
            throw error;
        } finally {
            this.#committed.delete(committed);
        }
        wait?.pass(false);
        abortTrace.throwIfAborted(signal, site);
    }

    /** Count a wait until it settles. */
    #openWait(attributes: { readonly "db.namespace": string }): {
        readonly pass: (isPassed: boolean) => void;
    } {
        // count the wait
        const settled = Promise.withResolvers<boolean>();
        this.#waits.add(1, attributes);
        settled.promise.then(() => this.#waits.add(-1, attributes)).catch(reportError);

        return { pass: settled.resolve };
    }

    /** Listen for other writers' commits once. */
    listen(): void {
        // listen once a reader asks, so a connection without readers never listens
        if (this.#channel !== undefined) {
            this.#stop ??= this.#listen();
        }
    }

    /** Wake the readers of the tables commits up to a sequence wrote, as read from the log. */
    catchUp(position: Omit<LogPosition, "log">, tables: readonly string[] | "every"): void {
        // take the position, then wake the written tables and the log's, waking nobody without any
        this.#caughtUp = position;
        const written = tables === "every" ? [...this.#tables] : tables;
        if (written.length > 0) {
            this.#advance(written, [...written, ...LOG_TABLES]);
        }
    }

    /** Wake every reader and stop listening for other writers. */
    async stop(): Promise<void> {
        // end the listening waits and wake every reader
        this.#settleListening();
        this.#isListening = false;
        this.#wake("every");
        await this.#stop?.();
        await this.#channel?.close();
    }

    /** Wake the readers of tables here, versioning them, and the log's after a logged write. */
    #wake(tables: readonly string[] | "every"): void {
        // count the wake, then advance the woken tables' versions
        this.#wakes.add(1, { "db.namespace": this.#namespace });
        const woken = tables === "every" ? [...this.#tables] : tables;
        const isLogged = woken.some((table) => !this.#unlogged.has(table));
        this.#advance(woken, isLogged ? [...woken, ...LOG_TABLES] : woken);
    }

    /** Read a cached transaction header by transaction id. */
    transaction(id: string): LogTransaction | undefined {
        return this.#transactions.get(id);
    }

    /** Remember immutable transaction headers, dropping the oldest past the limit. */
    recordTransactions(entries: Iterable<LogTransaction>): void {
        for (const entry of entries) {
            if (entry.transaction !== null) {
                this.#transactions.set(entry.transaction, entry);
            }
        }
        for (const oldest of this.#transactions.keys()) {
            if (this.#transactions.size <= TRANSACTION_LIMIT) {
                break;
            }
            this.#transactions.delete(oldest);
        }
    }

    /** Read recent log entries covering `(after, through]` in one epoch, absent when uncovered. */
    tail(epoch: string, after: number, through: number): readonly SequencedEntry[] | undefined {
        const tail = this.#tail;
        if (
            tail === undefined ||
            tail.epoch !== epoch ||
            after < tail.from ||
            through > tail.through
        ) {
            return undefined;
        }

        return tail.entries.filter((entry) => entry.sequence > after && entry.sequence <= through);
    }

    /** Append a complete read of `(from, through]` to the in-memory tail for one epoch. */
    recordTail(
        epoch: string,
        from: number,
        through: number,
        entries: readonly SequencedEntry[],
    ): void {
        // extend the contiguous tail when this read overlaps or continues it
        const tail = this.#tail;
        if (
            tail !== undefined &&
            tail.epoch === epoch &&
            from <= tail.through &&
            through >= tail.through
        ) {
            for (const entry of entries) {
                if (entry.sequence > tail.through) {
                    const size = estimateEntryBytes(entry);
                    tail.entries.push(entry);
                    tail.sizes.push(size);
                    tail.bytes += size;
                }
            }
            tail.through = through;
            this.#trimTail(tail);

            return;
        }

        // start a fresh tail from this complete read and trim it to the bound
        const fresh = [...entries];
        const sizes = fresh.map((entry) => estimateEntryBytes(entry));
        const bytes = sizes.reduce((sum, size) => sum + size, 0);
        this.#tail = { epoch, from, through, entries: fresh, sizes, bytes };
        this.#trimTail(this.#tail);
    }

    /** Drop the oldest entries of a tail past the byte bound. */
    #trimTail(tail: CachedTail): void {
        // count the oldest entries past the bound
        let drop = 0;
        let remaining = tail.bytes;
        while (remaining > TAIL_BYTES) {
            remaining -= tail.sizes[drop] ?? 0;
            drop += 1;
        }
        if (drop === 0) {
            return;
        }

        // advance the tail's start past the last dropped entry
        const dropped = tail.entries.splice(0, drop);
        tail.sizes.splice(0, drop);
        tail.bytes = remaining;
        const lastDropped = dropped.at(-1);
        if (lastDropped !== undefined) {
            tail.from = Math.max(tail.from, lastDropped.sequence);
        }
    }

    /** Drop cached log entries and transaction headers, such as after compaction. */
    clearLog(): void {
        this.#transactions.clear();
        this.#tail = undefined;
    }

    /** Expire every cached read and the known head, waking no reader, such as after a lost race. */
    expire(): void {
        // count the expiry, then clear cached reads and the known head
        this.#revision += 1;
        this.#expire([...this.#tables, ...LOG_TABLES]);
        this.#head = undefined;
        this.#read = undefined;
        this.clearLog();
    }

    /** Take a commit's last sequence, forgetting the head after a logged commit without one. */
    #take(tables: readonly string[], sequence: number | undefined): void {
        // advance to the sequence, counting only a real advance so an already-taken echo keeps head reads valid
        if (sequence !== undefined) {
            if (sequence > this.#sequence) {
                this.#sequence = sequence;
                this.#revision += 1;
            }
        }
        // forget the head, which only a head read restores
        else if (tables.some((table) => !this.#unlogged.has(table))) {
            this.#head = undefined;
            this.#revision += 1;
        }
    }

    /** Count a commit, version the known tables, and wake every reader with the committed ones. */
    #advance(committed: readonly string[], versioned: readonly string[]): void {
        // count the commit and version the tables the watch knows
        this.#generation += 1;
        this.#expire(versioned);

        // add the tables
        for (const tables of this.#committed) {
            for (const table of committed) {
                tables.add(table);
            }
        }

        // wake the readers
        const waiting = [...this.#waiting];
        this.#waiting.clear();
        for (const wake of waiting) {
            wake();
        }
    }

    /** Give the known tables a new version, which every read cached before misses. */
    #expire(tables: readonly string[]): void {
        this.#version += 1;
        for (const table of tables) {
            if (this.#versions.has(table)) {
                this.#versions.set(table, this.#version);
            }
        }
    }

    /** Wait until the watch listens or stops listening, or for the abort. */
    #listened(signal: AbortSignal): Promise<void> {
        return new Promise((resolve) => {
            // end at once for an aborted signal
            if (signal.aborted) {
                resolve();

                return;
            }

            // end at the abort, or once listening settles or fails, with no listener left
            const abort = () => resolve();
            const settle = () => {
                signal.removeEventListener("abort", abort);
                resolve();
            };
            signal.addEventListener("abort", abort, { once: true });
            this.listen();
            this.listening.then(settle, settle);
        });
    }

    /** Wait for the next commit or the abort, with a cancel ending the wait at once. */
    #next(signal: AbortSignal): { readonly settled: Promise<void>; readonly cancel: () => void } {
        // end at once when already aborted
        if (signal.aborted) {
            return { settled: Promise.resolve(), cancel: () => {} };
        }

        // end at the next commit or failure, or at the abort or cancel
        const { promise, resolve, reject } = Promise.withResolvers<void>();
        const close = abortTrace.open(abortTrace.begin());
        const end = () => {
            // take the wait out with its listeners
            close();
            this.#waiting.delete(wake);
            signal.removeEventListener("abort", end);
            resolve();
        };
        const wake = (failure?: unknown) => {
            close();
            signal.removeEventListener("abort", end);
            if (failure === undefined) {
                resolve();
            } else {
                reject(failure);
            }
        };
        this.#waiting.add(wake);
        signal.addEventListener("abort", end, { once: true });

        return { settled: promise, cancel: end };
    }

    /** Forget the tokens of rounds before the last pause, whose echoes the outage may have lost. */
    #forgetLost(): void {
        for (const tokens of [this.#own, this.#followed]) {
            for (const [token, round] of tokens) {
                if (round < this.#round) {
                    tokens.delete(token);
                }
            }
        }
    }

    /** Wake the readers on each announced commit, and on each resumed delivery for all tables. */
    #listen(): () => Promise<void> {
        const stop = this.#channel?.listen({
            receive: (message) => {
                // drop cached log entries when another connection compacted the log
                if (message.tables.includes(LOG_START)) {
                    this.clearLog();
                }

                // take the commit's sequence, and wake on another connection's commit
                this.#take(message.tables, message.sequence);
                const { token } = message;
                const isOwn =
                    token !== undefined &&
                    (this.#own.delete(token) || this.#followed.delete(token));
                if (!isOwn) {
                    this.#wake(message.tables);
                }
            },
            resume: () => {
                // receive from here on, forget the head and cached log, and wake every reader, as a reconnect may have lost notifications
                this.#isListening = true;
                this.#revision += 1;
                this.#head = undefined;
                this.clearLog();
                this.#forgetLost();
                this.#settleListening();
                this.#wake("every");
            },
            fail: (error) => this.fail(error),
            pause: () => {
                // stop trusting what readers stored until delivery resumes, starting the next round
                this.#isListening = false;
                this.#revision += 1;
                this.#round += 1;
            },
        });

        return async () => stop?.();
    }
}

/** A head read of a SQLite file. */
interface HeadRead {
    /** The file's data version at the read. */
    readonly version: number;
    /** The watch's generation at the read or the latest own commit. */
    readonly generation: number;
    /** The head's sequence at the read. */
    readonly sequence: number;
    /** The sequence of this connection's latest commit to each table. */
    readonly written: Map<string, number>;
}

/** Contiguous recent log entries for one epoch, bounded by estimated bytes. */
interface CachedTail {
    /** The epoch of the cached entries. */
    readonly epoch: string;
    /** The sequence the tail starts after. */
    from: number;
    /** The latest sequence covered by the tail. */
    through: number;
    /** The cached log entries in sequence order. */
    entries: SequencedEntry[];
    /** The estimated byte size of each entry in `entries`, in matching order. */
    sizes: number[];
    /** The total estimated bytes of `entries`. */
    bytes: number;
}
