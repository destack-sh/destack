import { TABLE, type Table, LogPosition } from "@destack/db";
import type { Page, ResultChange, RowChange } from "../query/page.ts";
import { canonicalize, type JsonObject, JsonValue } from "@destack/schema";
import type { Query } from "../query/query.ts";
import type { Audience } from "./audience.ts";
import { Evaluation, QueryDifference, type CommitRequest } from "./evaluation.ts";
import { Feed, type FeedOptions } from "./feed.ts";
import { type Clock, Notify } from "@destack/environment";
import { SyncError } from "../error/error.ts";
import { Failure } from "@destack/error";
import { TelemetryScope } from "@destack/telemetry";
import type { RequestKey, SubscriptionRequest } from "../replica/publication.ts";

/** How a stream opens. */
type Opening =
    | "snapshot"
    | "other-log"
    | "other-epoch"
    | "reshape"
    | "extend"
    | "behind"
    | "resume";

/** One subscriber's queries over a feed, alone behind the head and shared at the head. */
export class Stream {
    /** The feed the stream reads. */
    readonly #feed: Feed;
    /** The queries the stream follows. */
    #queries: Readonly<Record<string, Query>>;
    /** The queries a subscriber asked the stream to move to, absent once it moved. */
    #requested: Reshape | undefined;
    /** The subscriber's request the stream follows, absent without one. */
    readonly #request: StreamRequest | undefined;
    /** The parameters the stream reflects, absent for a stream without a request. */
    #parameters: JsonObject | undefined;
    /** Aborts once the stream must end: its caller's session lapsed or its request failed. */
    readonly #ended = new AbortController();
    /** Disarms the session's lapse once the stream ends. */
    readonly #disarm = new AbortController();
    /** Who the stream serves. */
    readonly #audience: Audience;
    /** The followed evaluation: a separate one, or a shared one. */
    #evaluation: Evaluation;
    /** The shortest time between two pages at the head. */
    readonly #every: number | undefined;
    /** The moves of the stream to other queries, and its beats. */
    readonly #moves = new Notify();
    /** The last advance the stream took, with the evaluation that decided it. */
    #taken: { readonly evaluation: Evaluation; readonly index: number } | undefined;
    /** The feed's beats when the stream last published, a later one making it publish again. */
    #lastBeat: number;
    /** Whether the stream was beaten alone since it last published, making it publish again. */
    #isBeaten = false;
    /** The position the request last waited for, as its row holds it, absent before any row. */
    #waiting: string | undefined;
    /** The scopes whose commits the stream publishes its position past, beside its queries'. */
    readonly #scopes: readonly string[];
    /** The follower's queued mutation ids, checked against a snapshot's start position. */
    readonly #pending: readonly string[];

    /** Create the stream of a subscriber. */
    constructor(
        feed: Feed,
        queries: Readonly<Record<string, Query>>,
        audience: Audience,
        options: FeedOptions = {},
    ) {
        // evaluate the queries alone
        this.#feed = feed;
        this.#request = options.request;
        this.#parameters = options.request?.parameters;
        this.#every = options.every;
        this.#scopes = options.scopes ?? [];
        this.#pending = options.pending ?? [];
        this.#queries = queries;
        this.#audience = audience;
        this.#evaluation = new Evaluation(feed, queries, audience);
        this.#lastBeat = feed.beats.rounds;
    }

    /** Move the stream to other queries at its next position, waking its wait. */
    reshape(queries: Readonly<Record<string, Query>>, parameters?: JsonObject): void {
        // record the queries, then wake the wait
        this.#requested = { queries, ...(parameters === undefined ? {} : { parameters }) };
        this.#moves.notify();
    }

    /** Make the stream publish its position at its next decision, as a feed's heartbeat does. */
    beat(): void {
        this.#isBeaten = true;
        this.#moves.notify();
    }

    /** Stream the queries from a position until aborted, or to a completed page once drained. */
    async *run(
        after: LogPosition | undefined,
        signal: AbortSignal,
        options: Pick<FeedOptions, "previous" | "drain"> = {},
    ): AsyncGenerator<Page> {
        // follow the subscriber's request, ending at a completed page once its session lapses
        let previous = options.previous;
        const drain = AbortSignal.any([
            ...(options.drain === undefined ? [] : [options.drain]),
            this.#ended.signal,
        ]);
        const following = new AbortController();
        const requesting = this.#followRequest(AbortSignal.any([signal, following.signal]));
        const lapsesAt = this.#request?.lapsesAt;
        if (lapsesAt !== undefined) {
            const { clock } = this.#feed;
            clock.sleep(lapsesAt - clock.now(), this.#disarm.signal).then(
                () =>
                    this.#ended.abort(
                        SyncError.of(
                            "CREDENTIAL_UNAUTHENTICATED",
                            "authentication required: the caller's session lapsed",
                        ),
                    ),
                () => {},
            );
        }

        // log the stream's start
        const scope = this.#scope;
        const streamed = this.#attributes();
        scope.log.info("destack.stream.opened", streamed);

        // publish the log's current epoch
        const { log, epoch: started } = await this.#feed.database.log.position();
        let epoch = started;
        let sequence: number | undefined;
        let isSent = false;
        try {
            while (!signal.aborted) {
                try {
                    // continue within the epoch or start over with a snapshot
                    if (sequence === undefined) {
                        // start over with a snapshot for a new subscriber
                        const total = Object.keys(this.#queries).length;
                        let opening: AsyncGenerator<Page, number>;
                        let kind: Opening;
                        let hydrated: number;
                        if (after === undefined) {
                            opening = this.#snapshot(signal);
                            kind = "snapshot";
                            hydrated = total;
                        }
                        // start over with a snapshot of another log
                        else if (after.log !== log) {
                            opening = this.#snapshot(signal);
                            kind = "other-log";
                            hydrated = total;
                        }
                        // start over with a snapshot of another epoch
                        else if (after.epoch !== epoch) {
                            opening = this.#snapshot(signal);
                            kind = "other-epoch";
                            hydrated = total;
                        }
                        // start over with a snapshot when more entries follow than an evaluation knows rows
                        else if (await this.#isBehind(after)) {
                            opening = this.#snapshot(signal);
                            kind = "behind";
                            hydrated = total;
                        }
                        // compare with the subscriber's previous queries
                        else if (previous !== undefined) {
                            const difference =
                                previous === null
                                    ? undefined
                                    : QueryDifference.of(previous, this.#queries);
                            // start over when a query was removed or changed
                            if (difference === undefined || !difference.isAdditive) {
                                opening = this.#snapshot(signal);
                                kind = "reshape";
                                hydrated = total;
                            }
                            // resume with the same queries
                            else if (difference.isEmpty) {
                                opening = this.#resume(after, signal);
                                kind = "resume";
                                hydrated = 0;
                            }
                            // hydrate the added queries
                            else {
                                const added = Object.keys(difference.added);
                                opening = this.#extend(after, added, signal);
                                kind = "extend";
                                hydrated = added.length;
                            }
                        }
                        // resume within the epoch
                        else {
                            opening = this.#resume(after, signal);
                            kind = "resume";
                            hydrated = 0;
                        }

                        // send the opening pages, noting whether any went out
                        let opened = await opening.next();
                        const tables = new Set<string>();
                        let changes = 0;
                        while (opened.done !== true) {
                            isSent = true;
                            changes += opened.value.changes.length;
                            for (const change of opened.value.changes) {
                                tables.add(change.table);
                            }
                            yield opened.value;
                            opened = await opening.next();
                        }
                        sequence = opened.value;

                        // log the opening
                        scope.log.info("destack.stream.opened", {
                            ...streamed,
                            "destack.stream.opening": kind,
                            "destack.stream.changes": changes,
                            "destack.stream.hydrated": hydrated,
                            "destack.stream.tables": [...tables].toSorted(),
                        });
                    }

                    // publish the opened position when the opening arrived there without sending a page
                    const start = { log, epoch, sequence };
                    if (!isSent && !signal.aborted) {
                        isSent = true;
                        yield { reset: false, complete: true, changes: [], position: start };
                    }
                    const published = this.#follow(start, signal, drain);
                    yield* this.#every === undefined
                        ? published
                        : Stream.coalesce(
                              published,
                              this.#every,
                              this.#feed.tables,
                              this.#feed.clock,
                          );

                    // end the stream once it must, after the completed page it drained to
                    const ended = this.#ended.signal;
                    if (ended.aborted && !signal.aborted) {
                        throw ended.reason;
                    }

                    return;
                } catch (error) {
                    // start over after a lost position or epoch
                    if (!Feed.isLost(error)) {
                        throw error;
                    }
                    const head = await this.#feed.database.log.position();
                    await this.#renew(head);
                    epoch = head.epoch;
                    after = undefined;
                    previous = undefined;
                    sequence = undefined;
                }
            }
        } finally {
            // log the stream's end and its reason
            const ended = signal.aborted ? signal : this.#ended.signal;
            scope.log.info("destack.stream.closed", {
                ...streamed,
                ...(ended.aborted
                    ? { "destack.stream.reason": Failure.of(ended.reason).message }
                    : {}),
            });
            if (!this.#feed.leave(this, this.#evaluation)) {
                this.#evaluation.disarm();
            }
            following.abort();
            this.#disarm.abort();
            await requesting;
        }
    }

    /** The telemetry the stream logs to. */
    get #scope(): TelemetryScope {
        const { telemetry } = this.#feed.database.state.environment;

        return TelemetryScope.of(import.meta.destack.package, telemetry);
    }

    /** Describe the stream for its logs: its request, its database and the tables it evaluates. */
    #attributes() {
        const key = this.#request?.key;
        const requested = key && {
            "destack.replica.name": key.name,
            "destack.replica.scope": key.scope,
            "destack.replica.target": key.target,
        };

        return {
            ...requested,
            "db.namespace": this.#feed.database.state.name,
            "destack.evaluation.tables": this.#evaluation.tables,
        };
    }

    /** Follow the subscriber's request: its parameters. */
    async #followRequest(signal: AbortSignal): Promise<void> {
        // follow nothing without a request
        const request = this.#request;
        if (request === undefined) {
            return;
        }

        // apply the request's row now and after each change, in order
        let applying = Promise.resolve();
        await request.feed
            .followRequest(
                request.key,
                (row) => {
                    applying = applying
                        .then(() => this.#applyRequest(request, row))
                        .catch((error: unknown) => {
                            this.#ended.abort(error);
                        });
                },
                signal,
            )
            .then(() => applying)
            .catch((error: unknown) => {
                // end the stream with a failure to follow the request
                if (!signal.aborted) {
                    this.#ended.abort(error);
                }
            });
    }

    /** Apply a request's changed parameters. */
    async #applyRequest(
        request: StreamRequest,
        row: SubscriptionRequest | undefined,
    ): Promise<void> {
        if (row === undefined) {
            return;
        }

        // publish the position once the follower waits for a position it did not wait for before
        const waiting = canonicalize([row.waitingLog, row.waitingEpoch, row.waitingSequence]);
        if (row.waitingSequence !== null && waiting !== this.#waiting) {
            this.beat();
        }
        this.#waiting = waiting;

        // move in place to the queries of changed parameters, as the subscriber decided
        if (!JsonValue.equals(row.parameters, this.#parameters ?? null)) {
            this.#parameters = row.parameters;
            this.reshape(await request.queries(row.parameters), row.parameters);
        }
    }

    /** Publish pages after a position, then its position past commits in its scopes and beats. */
    async *#follow(
        start: LogPosition,
        signal: AbortSignal,
        drain: AbortSignal | undefined,
    ): AsyncGenerator<Page> {
        // publish from the start until aborted, drained between completed pages, or over a replaced table
        const { log, epoch } = start;
        let position = start;
        let access = await this.#evaluation.access();
        let published = start.sequence;
        let hasWaited = false;
        const waking = drain === undefined ? [signal] : [signal, drain];
        const isEnding = () =>
            waking.some((each) => each.aborted) || !this.#feed.reads(this.#evaluation);
        while (!isEnding()) {
            // move to the queries a subscriber asked for, alone, at the current position
            const requested = this.#requested;
            if (requested !== undefined) {
                const sequence = yield* this.#reshapeAt(requested, position, access, signal);
                if (this.#requested === requested) {
                    this.#requested = undefined;
                }
                position = { log, epoch, sequence };
                access = await this.#evaluation.access();
                published = sequence;
            }

            // join the shared evaluation, taking its advances from the position afresh once it is another
            this.#evaluation = this.#feed.join(this, this.#evaluation, position);
            const beats = this.#feed.beats.rounds;
            const isBeaten = this.#isBeaten;
            this.#isBeaten = false;
            const taken = this.#taken?.evaluation === this.#evaluation ? this.#taken.index : 0;
            const advance = await this.#evaluation.next(taken, position);

            // catch up alone once the shared evaluation moved on, starting over where another access
            //  decided the position
            if (advance === undefined) {
                this.#isBeaten ||= isBeaten;
                const isSame = (await this.#renew(position)) === access;
                const sequence = isSame
                    ? yield* this.#resume(position, signal)
                    : yield* this.#snapshot(signal);
                position = { log, epoch, sequence };
                access = await this.#evaluation.access();
            }
            // publish the decided pages before waiting or moving on
            else {
                const { pages, commits, sequence, index, until } = advance;
                const mutations = this.#mutationsOf(commits);
                this.#taken = { evaluation: this.#evaluation, index };
                for (const [at, page] of pages.entries()) {
                    published = page.position.sequence;
                    const isLast = at === pages.length - 1;
                    yield isLast && mutations.length > 0 ? { ...page, mutations } : page;
                }

                // publish the decided position after a wake, a beat or the follower's own mutations
                const isMoved = hasWaited && published < sequence;
                const hasUnpublishedMutations = pages.length === 0 && mutations.length > 0;
                if (isMoved || beats !== this.#lastBeat || isBeaten || hasUnpublishedMutations) {
                    published = sequence;
                    this.#lastBeat = beats;
                    yield {
                        reset: false,
                        complete: true,
                        changes: [],
                        ...(hasUnpublishedMutations ? { mutations } : {}),
                        position: { log, epoch, sequence },
                    };
                }

                // wait at or past the feed for a commit, a reshape or a beat
                position = { log, epoch, sequence };
                access = advance.access;
                const isCaughtUp =
                    sequence >= this.#feed.sequence &&
                    (until === undefined || until > this.#feed.clock.now());
                if (
                    !isEnding() &&
                    isCaughtUp &&
                    this.#requested === undefined &&
                    this.#feed.beats.rounds === this.#lastBeat &&
                    !this.#isBeaten
                ) {
                    await this.#evaluation.wait(
                        sequence,
                        [
                            ...waking,
                            this.#feed.beats.signal,
                            this.#feed.replacing,
                            this.#moves.signal,
                        ],
                        this.#scopes,
                    );
                    hasWaited = true;
                }
            }
        }

        // end a drained stream at a completed page of its position, unless it just sent that page
        if (!signal.aborted && published < position.sequence) {
            yield { reset: false, complete: true, changes: [], position };
        }
    }

    /** Move to other queries at a position its access decided, returning the sequence reached. */
    async *#reshapeAt(
        { queries, parameters }: Reshape,
        position: LogPosition,
        access: string | undefined,
        signal: AbortSignal,
    ): AsyncGenerator<Page, number> {
        // take a new evaluation under the access at the position, unless its own stands there
        const at = this.#evaluation.position;
        const isOwn =
            !this.#feed.isShared(this.#evaluation) &&
            at !== undefined &&
            LogPosition.same(at, position);
        const isSame = isOwn || (await this.#renew(position)) === access;
        const reshaped = parameters === undefined ? {} : { parameters };

        // start over with the queries where another access decided the position
        if (!isSame) {
            this.#queries = queries;

            return yield* this.#snapshot(signal, reshaped);
        }

        // move the evaluation to the position
        if (isOwn) {
            this.#feed.leave(this, this.#evaluation);
        } else {
            this.#evaluation.forget(position);
        }

        // send what entered and left at the position
        const { added } = QueryDifference.of(this.#queries, queries);
        const page = await this.#evaluation.reshape(queries);
        this.#queries = queries;
        this.#scope.log.info("destack.stream.reshaped", {
            ...this.#attributes(),
            "destack.stream.changes": page.changes.length,
            "destack.stream.hydrated": Object.keys(added).length,
        });
        yield { ...page, complete: true, ...reshaped };

        return position.sequence;
    }

    /** Send a snapshot at the latest position and what followed, returning the last sequence. */
    async *#snapshot(
        signal: AbortSignal,
        reshaped: Pick<Page, "parameters"> = {},
    ): AsyncGenerator<Page, number> {
        // wait for the feed to establish its in-memory window, then hydrate the queries before catching up
        await this.#feed.ready(signal);
        const start = await this.#feed.database.log.position();
        const prior = await this.#committedBefore(start.sequence);

        // decide by the access at the position
        await this.#renew(start);
        this.#evaluation.forget(start);
        const last = yield* await this.#evaluation.hydrate(start);

        return yield* this.#catchUp(start, last, signal, prior, reshaped);
    }

    /** Look up which of the follower's pending mutations committed at or before a sequence. */
    async #committedBefore(through: number): Promise<CommitRequest[]> {
        // skip querying when the follower sent no pending mutations or the audience maps none
        if (this.#pending.length === 0 || this.#audience.request === undefined) {
            return [];
        }

        // group pending requests by caller and look them up through the log's unique caller-request index
        const byCaller = new Map<string, string[]>();
        for (const id of this.#pending) {
            const entry = this.#audience.request(id);
            if (entry === undefined) {
                continue;
            }
            const list = byCaller.get(entry.caller) ?? [];
            list.push(entry.request);
            byCaller.set(entry.caller, list);
        }
        const commits: CommitRequest[] = [];
        for (const [caller, requests] of byCaller) {
            const committed = await this.#feed.database.log.requests(caller, requests, through);
            for (const request of committed) {
                commits.push({ caller, request });
            }
        }

        return commits;
    }

    /** Decide whether more log entries follow a position than one evaluation knows rows. */
    async #isBehind(after: LogPosition): Promise<boolean> {
        const head = await this.#feed.database.log.position();

        return head.sequence - after.sequence > this.#feed.capacity;
    }

    /** Hydrate the added queries at a position, then catch up. */
    async *#extend(
        after: LogPosition,
        added: readonly string[],
        signal: AbortSignal,
    ): AsyncGenerator<Page, number> {
        // refresh the access at the position
        await this.#feed.ready(signal);
        await this.#renew(after);
        this.#evaluation.forget(after);
        const last = yield* await this.#evaluation.hydrate(after, added);

        return yield* this.#catchUp(after, last, signal);
    }

    /** Resume a subscriber at its position, sending what changed since. */
    async *#resume(after: LogPosition, signal: AbortSignal): AsyncGenerator<Page, number> {
        // move to the position without rows, then catch up
        this.#evaluation.forget(after);
        const pending = { reset: false, complete: false, changes: [], position: after };

        return yield* this.#catchUp(after, pending, signal);
    }

    /** Send a pending page and changes up to the latest position, returning the sequence. */
    async *#catchUp(
        position: LogPosition,
        pending: Page,
        signal: AbortSignal,
        prior: readonly CommitRequest[] = [],
        reshaped: Pick<Page, "parameters"> = {},
    ): AsyncGenerator<Page, number> {
        // replay the changes except the last page
        const target = (await this.#feed.database.log.position()).sequence;
        let sequence = position.sequence;
        let last = pending;
        const commits: CommitRequest[] = [...prior];
        while (sequence < target && !signal.aborted) {
            const pages = await this.#evaluation.advance(
                { ...position, sequence },
                false,
                signal,
                commits,
            );
            let next = await pages.next();
            while (next.done !== true) {
                // send the pending page unless empty
                if (last.reset || last.changes.length > 0 || (last.results?.length ?? 0) > 0) {
                    yield last;
                }
                last = next.value;
                next = await pages.next();
            }
            if (next.value === sequence) {
                await this.#feed.next(sequence, signal);
            }
            sequence = next.value;
        }

        // stop short of completing a page the changes never arrived at
        if (signal.aborted) {
            return sequence;
        }

        // complete the last page at the target with the follower's own mutations
        const final = Math.max(sequence, target);
        const mutations = this.#mutationsOf(commits);
        yield {
            ...last,
            ...reshaped,
            complete: true,
            ...(mutations.length === 0 ? {} : { mutations }),
            position: { ...position, sequence: final },
        };

        return final;
    }

    /** Filter a run's recorded requests to this stream's own mutations, preserving order. */
    #mutationsOf(commits: readonly CommitRequest[]): string[] {
        // skip filtering when the audience does not map requests or the run has none
        if (this.#audience.mutation === undefined || commits.length === 0) {
            return [];
        }
        const seen = new Set<string>();
        const mutations: string[] = [];
        for (const { caller, request } of commits) {
            const id = this.#audience.mutation(caller, request);
            if (id !== undefined && !seen.has(id)) {
                seen.add(id);
                mutations.push(id);
            }
        }

        return mutations;
    }

    /** Take a new evaluation under the access at a position, returning that access. */
    async #renew(position: LogPosition): Promise<string | undefined> {
        // read the access first, as a failure leaves the stream on its evaluation
        await this.#audience.refresh(position);

        // disarm the evaluation, unless other streams still share it
        if (!this.#feed.leave(this, this.#evaluation)) {
            this.#evaluation.disarm();
        }
        this.#evaluation = new Evaluation(this.#feed, this.#queries, this.#audience);

        return await this.#evaluation.access();
    }

    /** Publish pages at most once per interval, merging those within it. */
    static async *coalesce(
        pages: AsyncGenerator<Page>,
        every: number,
        tables: readonly Table[],
        clock: Clock,
    ): AsyncGenerator<Page> {
        // read the next page ahead, storing its failure for the next take
        let pending: Page | undefined;
        let published = Number.NEGATIVE_INFINITY;
        let next = Stream.#settle(pages.next());
        try {
            for (;;) {
                // race the next page with the interval's end on the clock
                const due = published + every;
                const sleeping = new AbortController();
                const arrived =
                    pending === undefined
                        ? await next
                        : await Promise.race([
                              next,
                              clock.sleep(due - clock.now(), sleeping.signal).then(
                                  () => undefined,
                                  () => undefined,
                              ),
                          ]);
                sleeping.abort();

                // publish the merged page at the interval's end
                if (arrived === undefined) {
                    if (pending === undefined) {
                        throw new TypeError("an interval ended without a pending page");
                    }
                    yield pending;
                    pending = undefined;
                    published = clock.now();
                }
                // rethrow the failure of the pages
                else if (arrived.status === "rejected") {
                    throw arrived.reason;
                }
                // publish what remains at the end
                else if (arrived.value.done === true) {
                    if (pending !== undefined) {
                        yield pending;
                    }

                    return;
                }
                // merge each page, or publish at once after a quiet interval
                else {
                    next = Stream.#settle(pages.next());
                    pending =
                        pending === undefined
                            ? arrived.value.value
                            : Stream.#merge(pending, arrived.value.value, tables);
                    if (clock.now() >= due) {
                        yield pending;
                        pending = undefined;
                        published = clock.now();
                    }
                }
            }
        } finally {
            // stop the pages once the consumer stops, after the read ahead
            await pages.return(undefined);
        }
    }

    /** Merge two consecutive pages. */
    static #merge(earlier: Page, later: Page, tables: readonly Table[]): Page {
        // net each row's changes, by table and key
        const changes = new Map<string, RowChange>();
        for (const change of [...earlier.changes, ...later.changes]) {
            const table = tables.find((entry) => entry[TABLE].sqlName === change.table);
            if (table === undefined) {
                throw new TypeError(`a merged page has an unknown table: '${change.table}'`);
            }
            const key = JSON.stringify([
                change.table,
                ...table[TABLE].key.map((name) => change.row[name]),
            ]);
            const known = changes.get(key);
            const net = known === undefined ? change : Stream.#netChange(known, change);
            if (net === undefined) {
                changes.delete(key);
            } else {
                changes.set(key, net);
            }
        }

        // record each group's last values
        const results = new Map<string, ResultChange>();
        for (const result of [...(earlier.results ?? []), ...(later.results ?? [])]) {
            if (result.group === null) {
                for (const key of [...results.keys()].filter((entry) =>
                    entry.startsWith(`${result.query}\n`),
                )) {
                    results.delete(key);
                }
            }
            results.set(`${result.query}\n${canonicalize(result.group)}`, result);
        }

        // keep both pages' watermarks and mutations
        const after = [...(earlier.after ?? []), ...(later.after ?? [])];
        const mutations = [...new Set([...(earlier.mutations ?? []), ...(later.mutations ?? [])])];

        // take the access of the later page, else of the earlier one
        const access = later.access ?? earlier.access;

        return {
            reset: earlier.reset,
            complete: later.complete,
            changes: [...changes.values()],
            ...(results.size === 0 ? {} : { results: [...results.values()] }),
            ...(after.length === 0 ? {} : { after }),
            ...(mutations.length === 0 ? {} : { mutations }),
            ...(access === undefined ? {} : { access }),
            position: later.position,
        };
    }

    /** Net two changes of one row. */
    static #netChange(earlier: RowChange, later: RowChange): RowChange | undefined {
        // forget a row that entered and left
        if (earlier.operation === "insert" && later.operation === "delete") {
            return undefined;
        }

        // net the two operations
        let operation = later.operation;
        if (earlier.operation === "insert" && later.operation === "update") {
            operation = "insert";
        } else if (earlier.operation === "delete" && later.operation !== "delete") {
            operation = "update";
        }

        return { ...later, operation };
    }

    /** Settle a read into its outcome, so a failure waits for its take. */
    static #settle<Value>(read: Promise<Value>): Promise<PromiseSettledResult<Value>> {
        return read.then(
            (value) => ({ status: "fulfilled", value }),
            (reason: unknown) => ({ status: "rejected", reason }),
        );
    }
}

/** A subscriber's request a stream follows at its source. */
export interface StreamRequest {
    /** The feed of the database recording the request. */
    readonly feed: Feed;
    /** The request's key at the source. */
    readonly key: RequestKey;
    /** When the caller's session ends the stream, absent in process, in UTC epoch milliseconds. */
    readonly lapsesAt?: number;
    /** The parameters the stream starts with. */
    readonly parameters: JsonObject;
    /** Compile the queries of a request's parameters. */
    readonly queries: (parameters: JsonObject) => Promise<Readonly<Record<string, Query>>>;
}

/** The queries a stream moves to, with the parameters they reflect. */
interface Reshape {
    /** The queries. */
    readonly queries: Readonly<Record<string, Query>>;
    /** The parameters, absent for a move of the source's own. */
    readonly parameters?: JsonObject;
}
