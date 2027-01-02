import { AccessContext, Grant, type Manager, principal } from "@destack/access";
import { loan } from "@destack/connection/object";
import { and, eq, inArray, isNotNull, type Row, Table } from "@destack/db";
import type { BlobUpload } from "@destack/db";
import type { Snapshot, Transaction } from "@destack/db/database";
import { Failure } from "@destack/error";
import {
    type Condition,
    ObjectFile,
    type ObjectReconciliation,
    type RecordTimes,
    Report,
    SYNCED,
} from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { DeclarationReference } from "@destack/package/declare";
import { type JsonObject, nth, present, schema, Uuid } from "@destack/schema";
import { type Call, ObjectReference, RequestId, Scope, Subject } from "@destack/sync";
import {
    type CollectionRecord,
    type Listing,
    RecordWrite,
    type RefusalReason,
    type WatchInput,
} from "../declare/collection.ts";
import { BridgeError } from "../error/error.ts";
import type { SourceProblem } from "../object/problem.ts";
import { record, type RecordRow } from "../object/record.ts";
import {
    BUSY,
    LOADING,
    SHORTEST_INTERVAL,
    CLIENT_INTERVAL,
    WAKE_INTERVAL,
    wakeAt,
    WATCHED_INTERVAL,
    type Source,
    source,
    type SourceListing,
    type SourceReason,
    SourceWatch,
    SYNCED_CONDITION,
} from "../object/source.ts";
import { SourceDeclaration } from "./declaration.ts";
import { RecordLookup } from "./lookup.ts";
import { unavailable } from "./problem.ts";
import { Provider, type ProviderEnvironment } from "./provider.ts";
import { EQUAL, LATE, type RecordChange, RecordReconciliation, type RecordStep } from "./record.ts";
import { isTrashed, readRow } from "./row.ts";

/** The records of one transaction: about 200 KB of rows and audit at 2 KB each. */
const STEP_RECORDS = 100;

/** The records that a source may lose without a question, a small calendar's worth. */
const FEW_RECORDS = 10;

/** The maximum pages of one listing: half a million records at 500 a page. */
const MAX_PAGES = 1000;

/** The maximum changes of one batch: ten seconds at ten a second. */
const MAX_WRITES = 100;

/** The first pause for a busy provider, which doubles each time (Google's recommendation). */
const SHORTEST_PAUSE = 1000;

/** The longest pause for a busy provider, as providers count requests by the minute. */
const LONGEST_PAUSE = 64_000;

/** The maximum unreadable records of a source, as many as a person reads. */
const MAX_UNREADABLE = 50;

/** The default time between two listings. */
const INTERVAL = 60 * 60_000;

/** The time before the end of a watch at which it is renewed, the longest between two listings. */
const RENEWAL_MILLISECONDS = 24 * 60 * 60_000;

/** The pause after a home did not answer a watch, an hour. */
const REQUEST_MILLISECONDS = 60 * 60_000;

/** The longest time between two listings. */
const LONGEST_INTERVAL = 24 * 60 * 60_000;

/** A record's row without its values, which are 20 MB for 10,000 events. */
type RecordState = Pick<RecordRow, "id" | "key" | "goneAt" | "listedAt"> & {
    readonly parentId: string;
};

/** The result of one page. */
interface PageResult {
    /** The progress of the source. */
    readonly fields: SourceFields & Pick<Source, "listing" | "cursor">;
    /** The milliseconds until the next listing. */
    readonly interval: number;
    /** Whether a watched provider may keep the source waiting longer. */
    readonly isWaiting: boolean;
    /** The milliseconds that a busy provider needs, absent otherwise. */
    readonly wait?: number;
}

/** The fields that a run writes on its source. */
type SourceFields = Partial<
    Pick<
        Source,
        | "prunedAt"
        | "cursor"
        | "format"
        | "listing"
        | "count"
        | "isCreatable"
        | "unreadable"
        | "title"
        | "subject"
        | "loan"
        | "watch"
        | "provider"
        | "readAt"
        | "refilledAt"
        | "dueAt"
    >
>;

/** One run of a source, which synchronizes its records and objects. */
export class SourceReconciliation {
    /** The object store. */
    readonly store: ObjectStore;
    /** The source. */
    readonly row: Source;
    /** The current time. */
    readonly now: number;
    /** The reconciliation of the controller. */
    readonly #reconciliation: ObjectReconciliation<typeof source>;
    /** The access to providers. */
    readonly #environment: ProviderEnvironment;
    /** The records that wait for another record. */
    readonly #waiting = new Set<RecordRow["id"]>();
    /** The loan that the run reads with, null for a public address. */
    #loanId: string | null;

    /** Reconcile a due source. */
    constructor(
        reconciliation: ObjectReconciliation<typeof source>,
        row: Source,
        environment: ProviderEnvironment,
    ) {
        // store the run and its source
        this.store = reconciliation.store;
        this.row = row;
        this.now = reconciliation.now;
        this.#reconciliation = reconciliation;
        this.#environment = environment;
        this.#loanId = row.loan?.id ?? null;
    }

    /** The current time. */
    get time(): number {
        return Math.max(this.store.clock.now(), this.now);
    }

    /** Synchronize the source, or store its problem. */
    async run(): Promise<void> {
        // release the objects of an ended source
        if (this.row.endedAt !== null) {
            await this.#release();
            await this.#unwatch();
            await this.#observe(undefined, { dueAt: null, watch: null });

            return;
        }

        // stop without a parent
        const parent = await this.#parent();
        if (parent === undefined) {
            return;
        }

        // refuse the planned creations of a source that starts again
        const { readAt, cursor, listing } = this.row;
        const isStart = readAt === null && cursor === null && listing === null;
        if (isStart && this.#failure() === undefined) {
            await this.#refusePlanned("disconnected", this.now - 1);
        }
        // refuse late creations
        else {
            await this.#refusePlanned("unconfirmed", this.now - LATE - 1);
        }

        // synchronize, and catch a problem
        try {
            await this.#synchronize(parent);
        } catch (error) {
            // throw internal errors
            const problem = SourceReconciliation.#problemOf(error);
            if (problem === undefined) {
                throw error;
            }

            // stop where the source or its parent changed
            const current = await this.store.database.commit((transaction) =>
                this.#current(transaction),
            );
            if (current === undefined || (await this.#parent()) === undefined) {
                return;
            }

            // store the problem
            await this.#fail(problem);

            // report errors of the bridge or the app
            if (problem === "Invalid") {
                this.store.instruments.captureException(error);
            }
        }
    }

    /** Write objects as the person may, recorded as the app's changes and managed by the source. */
    async write(
        step: RecordStep,
        calls: readonly Call[],
        manager: Manager,
        times: RecordTimes | undefined,
    ): Promise<void> {
        const { scope } = this.row;
        const mutation = { id: step.requestId, calls };
        await this.store.mutate(await step.authorize(), mutation, {
            transaction: step.transaction,
            scope,
            manager,
            author: this.author,
            ...(times === undefined ? {} : { times }),
        });
    }

    /** The app, as whose changes the source's are recorded. */
    get author(): Subject {
        const type = this.store.requireType(this.row.parent);

        return Subject.parse(this.store.as(type, this.now).subject);
    }

    /** Read the parent, absent while in the trash. */
    async #parent(): Promise<Row | undefined> {
        // return a parent outside the trash
        const { parent } = this.row;
        const type = this.store.requireType(parent);
        const object = await readRow(this.store.database.snapshot(), type, parent.id);
        if (object === undefined || !isTrashed(object)) {
            return object;
        }

        // check again later whether a person restored it
        await this.store.database.commit(async (transaction) => {
            if ((await this.#current(transaction)) !== undefined) {
                const dueAt = this.now + SHORTEST_INTERVAL;
                await this.#observe(undefined, { dueAt }, transaction);
            }
        });

        return undefined;
    }

    /** Read one page, then send one batch of changes. */
    async #synchronize(parent: Row): Promise<void> {
        // check the access, and show the first load
        await this.store.database.commit((transaction) => this.#authorize(transaction));
        const declaration = await SourceDeclaration.open(this.store, this.row);
        const failure = this.#failure();
        if (this.row.readAt === null && failure === undefined) {
            await this.#observe({ status: "unknown", reason: LOADING }, {});
        }

        // read a page, then send changes
        const values = Table.json(this.store.requireType(this.row.parent).table, parent);
        const provider = await this.#provider(declaration);
        const page = await this.#receive(declaration, provider, values);
        const sent = page.wait === undefined ? await this.#send(declaration, provider) : page;

        // watch the provider once everything is read
        const isRead = page.fields.listing === null && sent.wait === undefined;
        const watch = isRead ? await this.#watch(declaration, provider) : this.row.watch;
        const isNew = watch !== this.row.watch && SourceWatch.isLive(watch, this.now);
        const isClient = declaration.methods.watch?.by === "client";

        // store the progress
        const lateAt = await this.#lateAt();
        await this.store.database.commit(async (transaction) => {
            // skip a source that a person changed
            const current = await this.#current(transaction);
            if (current === undefined) {
                return;
            }
            const { fields } = page;
            await this.#retry(fields.isCreatable ?? this.row.isCreatable, transaction);
            const isBusy = sent.wait !== undefined;
            const changed = await this.#changed(this.#waiting.size + 1, { transaction });
            const left = changed.find(({ id }) => !this.#waiting.has(id));

            // continue with the next page or batch
            const next = this.time + 1;
            const plannedAt = left?.changedAt ?? Infinity;
            const isLeft = plannedAt <= next;
            const { refilledAt } = { ...this.row, ...fields };
            const dueAt = isBusy
                ? Math.min(next + this.#pause(sent.wait ?? 0), lateAt)
                : fields.listing !== null || isLeft || isNew
                  ? next
                  : this.#isWoken(current)
                    ? isClient
                        ? next
                        : wakeAt({ refilledAt }, next)
                    : Math.min(
                          plannedAt,
                          this.now +
                              (page.isWaiting && SourceWatch.isLive(watch, this.now)
                                  ? Math.max(
                                        page.interval,
                                        isClient ? CLIENT_INTERVAL : WATCHED_INTERVAL,
                                    )
                                  : page.interval),
                      );
            const isKnown = this.row.readAt !== null || fields.readAt !== undefined;
            const reason = isBusy ? BUSY : fields.listing === null ? SYNCED : undefined;
            const status = isKnown ? ("true" as const) : ("unknown" as const);

            // store the progress with the current appearance of the provider
            const read: Snapshot["read"] = (table) => transaction.view().read(table);
            const { scope, collection } = this.row;
            const appearance = await Provider.find({ read, scope }, collection);
            await this.#observe(
                reason === undefined
                    ? failure === undefined
                        ? undefined
                        : { status: "unknown", reason: LOADING }
                    : { status, reason },
                { ...fields, dueAt, watch, ...(appearance && { provider: appearance }) },
                transaction,
            );
        });
    }

    /** Watch the address, or renew its watch before the end. */
    async #watch(declaration: SourceDeclaration, provider: Provider): Promise<Source["watch"]> {
        // keep a live watch of the account
        const { now, row } = this;
        const { watch } = row;
        const loanId = this.#loanId;
        const isOwn = watch !== null && watch.loanId === loanId;

        // leave an address without reports
        if (isOwn && watch.endsAt === null) {
            return watch;
        }

        // keep a watch or a refusal until its end
        const left = isOwn ? (watch.endsAt ?? 0) - now : 0;
        if (watch !== null && left > (watch.state === null ? 0 : RENEWAL_MILLISECONDS)) {
            return watch;
        }

        // read where the provider reports to
        const { watch: watched } = declaration.methods;
        const isClient = watched?.by === "client";
        const address =
            watched?.by === "webhook"
                ? await this.#environment.webhook.address(this.store, row.id, watched.webhook)
                : isClient
                  ? await this.#receiver()
                  : undefined;
        if (address === undefined) {
            return null;
        }
        // ask again after a pause, with the earlier watch until its end
        else if ("pause" in address) {
            return left > 0 ? watch : { state: null, endsAt: now + address.pause, loanId };
        }

        // watch the address in place of the account
        const id = Uuid.v4(this.store.environment.random);
        const answer = await provider.watch({ ...address, id });
        const made = answer === undefined || "kind" in answer ? undefined : answer;

        // log a refusal
        if (answer !== undefined && "kind" in answer && answer.kind === "refused") {
            this.store.instruments.log.warn("destack.source.unwatched", {
                "destack.source.id": row.id,
                "destack.source.reason": answer.reason,
                "http.response.status_code": answer.status,
            });
        }
        // leave an address without reports until an update
        else if (answer !== undefined && "kind" in answer) {
            return { state: null, endsAt: null, loanId };
        }

        // replace the earlier watch
        const earlier = isOwn ? watch.state : null;
        if (made !== undefined && earlier !== null && !isClient) {
            await provider.unwatch(earlier);
        }

        // keep the earlier watch to its end
        if (made === undefined && earlier !== null && left > 0) {
            return watch;
        }

        return made === undefined
            ? { state: null, endsAt: now + RENEWAL_MILLISECONDS, loanId }
            : {
                  ...made,
                  // renew the watch of a client each day
                  endsAt: isClient
                      ? Math.min(made.endsAt, now + 2 * RENEWAL_MILLISECONDS)
                      : made.endsAt,
                  loanId,
              };
    }

    /** Read what receives the reports about the account, or how long to pause without one. */
    async #receiver(): Promise<
        Pick<WatchInput, "receiver" | "token"> | { readonly pause: number }
    > {
        // read the address of the loan
        const { row } = this;
        const id = this.#loanId;
        const { webhook, report } = this.#environment;
        const address = id === null ? undefined : await webhook.loanAddress(id);
        if (row.loan === null || id === null || address === undefined) {
            return { pause: RENEWAL_MILLISECONDS };
        }

        // request the reports
        try {
            const { scope } = row.loan;
            const target = await report(this.store, { scope, id: loan.identifier(id) }, address);

            return target === null
                ? { pause: RENEWAL_MILLISECONDS }
                : { receiver: target, token: address.token };
        } catch (error) {
            // go on without reports, and capture an internal error
            const { code, reason } = Failure.of(error);
            const { instruments } = this.store;
            if (code === "INTERNAL_SERVER_ERROR") {
                instruments.captureException(error);
            } else {
                instruments.log.warn("destack.source.unwatched", {
                    "destack.source.id": row.id,
                    "error.type": reason ?? code,
                });
            }

            return { pause: REQUEST_MILLISECONDS };
        }
    }

    /** End the watch of an ended source. */
    async #unwatch(): Promise<void> {
        // skip a source without a watch
        const state = this.row.watch?.state ?? null;
        if (state === null) {
            return;
        }

        // end it with the account
        try {
            const declaration = await SourceDeclaration.open(this.store, this.row);
            if (declaration.methods.watch?.by === "webhook") {
                const provider = await this.#provider(declaration);
                await provider.unwatch(state);
            }
        } catch (error) {
            // throw internal errors
            if (SourceReconciliation.#problemOf(error) === undefined) {
                throw error;
            }
        }
    }

    /** Send the refused objects again once the person may create records. */
    async #retry(isCreatable: boolean, transaction: Transaction): Promise<void> {
        // skip a source without a new permission
        if (!isCreatable || this.row.isCreatable) {
            return;
        }

        // change the refused records
        const { id } = this.row;
        const refused = await transaction
            .view()
            .read(record.table)
            .findMany({ where: { source: { id }, refusedReason: "readonly" } });
        await this.#reconciliation.mutate(
            refused.map((row) =>
                record.call("replace", {
                    ...record.target(row),
                    ...EQUAL,
                    plannedAt: row.values === null ? row.refusedAt : null,
                    changedAt: row.refusedAt,
                }),
            ),
            { transaction },
        );
    }

    /** Read the next page of a listing. */
    async #receive(
        declaration: SourceDeclaration,
        provider: Provider,
        values: JsonObject,
    ): Promise<PageResult> {
        // continue the current listing, or list everything in a new format
        const { now } = this;
        const row = declaration.isOutdated(this.row)
            ? { ...this.row, cursor: null, listing: null, count: null }
            : this.row;
        const isWhole = row.cursor === null;
        const listing = row.listing ?? this.#listing(row.cursor);
        const page = await provider.list({ cursor: listing.cursor, values });

        // wait for a busy provider, and restart an expired listing
        if ("kind" in page) {
            return page.kind === "busy"
                ? {
                      fields: { listing: row.listing, cursor: row.cursor },
                      interval: 0,
                      isWaiting: false,
                      wait: page.wait ?? 0,
                  }
                : {
                      fields: { listing: this.#restart(listing), cursor: null, count: 0 },
                      interval: 0,
                      isWaiting: false,
                  };
        }

        // refuse an endless listing
        const hasMore = page.next.kind === "page";
        const isEndless =
            hasMore && (page.next.cursor === listing.cursor || listing.page >= MAX_PAGES);
        if (isEndless) {
            throw BridgeError.of(
                "RECORD_INVALID",
                `listing is invalid: page '${listing.page}' must lead to another one or be the last`,
            );
        }

        // remove missing records of a single page
        const isMarked =
            page.deleted === "unlisted" &&
            (hasMore || listing.page > 1 || listing.againAt !== null);
        const unread = page.unreadable.flatMap(({ key }) => (key === null ? [] : [key]));
        const keys = new Set([...page.records.map(({ key }) => key), ...unread]);
        const named = typeof page.deleted === "string" ? [] : page.deleted;
        const torn = named.find((key) => keys.has(key));
        if (torn !== undefined) {
            throw BridgeError.of(
                "RECORD_INVALID",
                `listing is invalid: record '${torn}' is both listed and deleted`,
            );
        }
        const isGone = ({ key, listedAt }: RecordState) =>
            isMarked ? (listedAt ?? 0) < listing.startedAt : !keys.has(key);
        if (!isMarked) {
            await this.#remove(declaration, [
                ...(await this.#gone(page, isGone)),
                ...(await this.#goneInside(declaration, page, keys)),
            ]);
        }
        // mark unreadable records as listed
        else {
            await this.#mark(declaration, unread);
        }

        // write the records
        let waiting = await this.#write(declaration, page.records, isMarked);
        let count: number;
        do {
            count = waiting.length;
            waiting = await this.#write(declaration, waiting, isMarked);
        } while (waiting.length < count);

        // store the next page
        const read = new Set([...keys, ...named]);
        const before = listing.page === 1 && isWhole ? [] : row.unreadable;
        const unreadable = [
            ...before.filter(({ key }) => key === null || !read.has(key)),
            ...page.unreadable,
        ];
        const [first] = waiting;
        const next = { ...listing, waiting: listing.waiting ?? first?.key ?? null };
        const fields = {
            cursor: row.cursor,
            format: declaration.format,
            isCreatable: page.isCreatable && declaration.methods.create !== undefined,
            unreadable: unreadable.slice(-MAX_UNREADABLE),
            count: (row.count ?? 0) + page.records.length,
        };
        if (page.next.kind === "page") {
            const { cursor } = page.next;

            return {
                fields: { ...fields, listing: { ...next, cursor, page: listing.page + 1 } },
                interval: 0,
                isWaiting: false,
            };
        }

        // list again for waiting or missing records
        const isEverything = page.deleted === "unlisted" || listing.isWhole;
        const isWaiting = next.waiting !== null && isEverything;
        const states = isMarked ? await this.#states() : [];
        const isMissing = states.some((state) => state.goneAt === null && isGone(state));
        if ((isWaiting || isMissing) && listing.page > 1 && listing.againAt === null) {
            const again = { ...this.#listing(null), startedAt: listing.startedAt, againAt: now };

            return {
                fields: {
                    ...fields,
                    listing: { ...again, isExpired: listing.isExpired },
                    count: 0,
                },
                interval: 0,
                isWaiting: false,
            };
        }
        // refuse a record that still waits
        else if (isWaiting) {
            throw BridgeError.of(
                "RECORD_INVALID",
                `record '${next.waiting}' is invalid: needs a record that the listing does not have`,
            );
        }

        // remove records missing from both listings
        if (isMarked) {
            await this.#remove(declaration, await this.#gone(page, isGone));
        }
        const { startedAt, againAt } = listing;
        const isUnsure =
            next.waiting !== null ||
            (againAt !== null &&
                states.some(
                    ({ goneAt, listedAt }) =>
                        goneAt === null &&
                        listedAt !== null &&
                        listedAt >= startedAt &&
                        listedAt <= againAt,
                ));
        const usual = page.interval === null ? declaration.interval : undefined;
        const wait = usual ?? interval(page.interval);

        return {
            fields: {
                ...fields,
                // list everything again where a record is uncertain
                cursor: isUnsure ? null : page.next.cursor,
                listing: null,
                count: null,
                readAt: now,
                // take one wake for the listing
                refilledAt: Math.max(this.row.refilledAt ?? now, now) + WAKE_INTERVAL,
                prunedAt: null,
            },
            interval: isUnsure ? Math.min(wait, SHORTEST_INTERVAL) : wait,
            isWaiting: !isUnsure,
        };
    }

    /** Start a listing at a cursor, null for a full listing. */
    #listing(cursor: string | null): SourceListing {
        return {
            cursor,
            startedAt: this.now,
            page: 1,
            isWhole: cursor === null,
            waiting: null,
            againAt: null,
            isExpired: false,
        };
    }

    /** Restart an expired listing once. */
    #restart(listing: SourceListing): SourceListing {
        // refuse a second restart
        const { cursor, page, isWhole, isExpired, startedAt, againAt } = listing;
        if (cursor === null || isExpired) {
            throw BridgeError.of(
                "RECORD_INVALID",
                `listing is invalid: page '${page}' expired '${cursor === null ? "without a cursor" : "again"}'`,
            );
        }

        // start a full listing
        const whole = this.#listing(null);
        const isFirst = page === 1 && !isWhole;

        return againAt === null
            ? { ...whole, isExpired: !isFirst }
            : { ...whole, startedAt, againAt, isExpired: true };
    }

    /** Compute the pause for a busy provider, doubling up to a minute. */
    #pause(wait: number): number {
        const last = this.row.conditions[SYNCED_CONDITION];
        const since = last?.reason === BUSY ? this.now - last.changedAt : 0;

        return Math.max(wait, Math.min(Math.max(since, SHORTEST_PAUSE), LONGEST_PAUSE));
    }

    /** Mark records as listed. */
    async #mark(declaration: SourceDeclaration, keys: readonly string[]): Promise<void> {
        const states = keys.length === 0 ? [] : await this.#states({ keys });
        const { now: listedAt } = this;
        for (const batch of steps(states)) {
            await this.#step(declaration, async ({ transaction, calls }) => {
                for (const row of await SourceReconciliation.#rows(transaction.view(), batch)) {
                    calls.push(record.call("replace", { ...record.target(row), listedAt }));
                }
            });
        }
    }

    /** Store the HTML of some records as files at once, and return the records with the files. */
    async #store(
        declaration: SourceDeclaration,
        records: readonly CollectionRecord[],
    ): Promise<readonly CollectionRecord[]> {
        // make the files
        const made: CollectionRecord[] = [];
        const uploads: BlobUpload[] = [];
        for (const each of records) {
            const mapping = present(declaration.mapping(each.type), "the mapping of a record");
            const files = await mapping.files(each.values, this.store, this.#environment.crypto);
            made.push({ ...each, values: files.values });
            uploads.push(...files.uploads);
        }

        // put the missing blobs in one pack
        if (uploads.length > 0) {
            await this.store.blobs.put(uploads);
        }

        return made;
    }

    /** Write records in steps, and return the waiting records. */
    async #write(
        declaration: SourceDeclaration,
        records: readonly CollectionRecord[],
        isMarked: boolean,
    ): Promise<readonly CollectionRecord[]> {
        // skip unlisted types
        const listed = await this.#store(
            declaration,
            records.filter(({ type }) => declaration.mapping(type) !== undefined),
        );

        // refuse duplicate keys
        const keys = new Set(listed.map(({ key }) => key));
        if (keys.size < listed.length) {
            throw BridgeError.of("RECORD_INVALID", "listing is invalid: two records have one key");
        }

        // write each step in one transaction
        const waiting: CollectionRecord[] = [];
        for (const batch of steps(listed)) {
            const outcomes = await this.#step(declaration, async (step) => {
                // load the rows of the step
                const { lookup } = step;
                await lookup.load(
                    batch.flatMap(({ type: $type, key, creation }) => [
                        { $type, key },
                        ...(creation === null ? [] : [{ $type, key: creation }]),
                    ]),
                );

                // write each record
                const outcome: string[] = [];
                for (const item of batch) {
                    const row = await lookup.find(item);
                    const run = new RecordReconciliation(this, step, row);
                    const how = await run.receive(item);
                    outcome.push(how);

                    // mark a skipped record as listed
                    if (isMarked && how === "skipped" && row !== undefined) {
                        const { now: listedAt } = this;
                        step.calls.push(
                            record.call("replace", { ...record.target(row), listedAt }),
                        );
                    }
                }

                return outcome;
            });
            waiting.push(...batch.filter((_, index) => outcomes[index] === "waiting"));
        }

        return waiting;
    }

    /**
     * Send one batch of changes, oldest first.
     *
     * Each answer is stored at once, so a stopped run repeats few changes.
     * Return the pause of a busy provider.
     */
    async #send(
        declaration: SourceDeclaration,
        provider: Provider,
    ): Promise<{ readonly wait?: number }> {
        // collect the changes, except waiting changes
        this.#waiting.clear();
        const changes: { readonly id: RecordRow["id"]; readonly change: RecordChange }[] = [];
        const read = new Set<string>();
        const until = this.time;
        let left = await this.#changed(MAX_WRITES, { until });
        while (left.length > 0 && changes.length < MAX_WRITES) {
            // read the changes of a batch in one transaction
            const batch = left.slice(0, MAX_WRITES - changes.length);
            const found = await this.#step(declaration, async (step) => {
                // read their rows
                const rows = await SourceReconciliation.#rows(step.transaction.view(), batch);
                const byId = new Map(rows.map((row) => [row.id, row]));
                const each: (RecordChange | "waiting" | undefined)[] = [];

                // skip a deleted record
                for (const { id } of batch) {
                    const row = byId.get(id);
                    const run = new RecordReconciliation(this, step, row);
                    each.push(row === undefined ? undefined : await run.change(true));
                }

                return each;
            });

            // separate the waiting changes
            for (const [index, { id }] of batch.entries()) {
                read.add(id);
                const change = found[index];
                if (change === "waiting") {
                    this.#waiting.add(id);
                } else if (change !== undefined) {
                    changes.push({ id, change });
                }
            }

            // read past waiting changes
            const next = await this.#changed(read.size + MAX_WRITES, { until });
            left = next.filter(({ id }) => !read.has(id));
        }
        if (changes.length === 0) {
            // refuse the oldest change of a cycle
            const [oldest] = this.#waiting;
            if (oldest !== undefined) {
                this.#waiting.clear();
                await this.#reconcile(declaration, oldest, async (run) => await run.change(false));
            }

            return {};
        }

        // read the texts of the included objects
        const writes = await Promise.all(
            changes.map(async ({ change: { method, input, files, included = [] } }) => {
                // read the HTML of each
                const { blobs } = this.store;
                const texts = await Promise.all(
                    included.map(async ({ mapping, values }) => await mapping.texts(values, blobs)),
                );
                const given = texts.length === 0 ? input : { ...input, included: texts };

                return {
                    write: RecordWrite.parse({ method, input: given }),
                    read: (key: string) => {
                        const found = files?.get(key);

                        return found && ObjectFile.read(found, blobs);
                    },
                };
            }),
        );

        // send the batch, and store each answer
        let wait: number | undefined;
        await provider.write(
            writes,
            async (index, answer) => {
                // pause while the provider is busy
                const { id, change } = nth(changes, index);
                if (answer.kind === "busy") {
                    wait = answer.wait ?? 0;
                } else if (answer.kind === "conflict") {
                    wait ??= 0;
                }
                // store the parents, then the answer
                else {
                    this.#waiting.clear();
                    if (answer.kind === "written" && answer.parents !== undefined) {
                        await this.#write(declaration, answer.parents, false);
                    }

                    // store the files of the record
                    const written = answer.kind === "written" ? answer.record : null;
                    const [item = null] = await this.#store(
                        declaration,
                        written === null ? [] : [written],
                    );

                    // store the answer
                    await this.#reconcile(declaration, id, async (run) => {
                        if (answer.kind === "written") {
                            await run.accept(change.method, item, change.values);
                        } else if (answer.kind === "started") {
                            run.progress(answer.progress, change.values ?? {});
                        } else if (
                            change.method === "create" &&
                            change.input.progress !== undefined &&
                            (answer.kind === "failed" || answer.reason === "unconfirmed")
                        ) {
                            run.wait(change.values);
                        } else {
                            const reason = answer.kind === "refused" ? answer.reason : "unknown";
                            await run.refuse(reason, change.values, true);

                            // log the provider's text
                            if (answer.kind === "refused" && answer.message !== undefined) {
                                this.store.instruments.log.warn("destack.record.refused", {
                                    "destack.source.id": this.row.id,
                                    "destack.record.reason": reason,
                                    "destack.record.message": answer.message,
                                });
                            }
                        }
                    });
                }
            },
            (error) => this.store.instruments.captureException(error),
        );

        return wait === undefined ? {} : { wait };
    }

    /**
     * Find the deleted records.
     *
     * A listing without most records is probably wrong, so a person decides.
     */
    async #gone(
        page: Listing,
        isGone: (state: RecordState) => boolean,
    ): Promise<readonly RecordState[]> {
        // find the deleted records
        const { deleted } = page;
        if (typeof deleted !== "string") {
            const states = deleted.length === 0 ? [] : await this.#states({ keys: deleted });

            return states.filter(({ goneAt }) => goneAt === null);
        } else if (deleted === "unknown" || page.next.kind === "page") {
            return [];
        }

        // find missing records of a full listing
        const isEmpty = page.records.length === 0 && (this.row.count ?? 0) === 0;
        const states = (await this.#states()).filter(({ goneAt }) => goneAt === null);
        const absent = states.filter((state) => isGone(state));
        const isMost = (count: number) =>
            count > 0 && (isEmpty || (count > FEW_RECORDS && count > states.length / 2));
        const isQuestion = this.row.prunedAt === null && isMost(absent.length);
        if (isQuestion && isMost(await this.#countLive(absent))) {
            throw unavailable("Emptied");
        }

        return absent;
    }

    /** Find the records that a page lacks inside its whole records. */
    async #goneInside(
        declaration: SourceDeclaration,
        { records, deleted }: Listing,
        keys: ReadonlySet<string>,
    ): Promise<readonly RecordState[]> {
        // skip a full listing, which lacks the same records
        const whole = records.filter(({ isWhole }) => isWhole);
        if (deleted === "unlisted" || whole.length === 0) {
            return [];
        }

        // find the objects of the whole records
        const above = await this.#states({ keys: whole.map(({ key }) => key) });
        const view = this.store.database.snapshot();
        const found: RecordState[] = [];
        for (const batch of steps(above)) {
            // find the objects directly inside
            const parent = { id: { in: batch.map(({ parentId }) => parentId) } };
            const scope = this.row.scope;
            const inside = await Promise.all(
                declaration.objects
                    .filter(({ parent: nesting }) => nesting !== undefined)
                    .map(
                        async ({ table }) =>
                            await view.read(table).findMany({ where: { scope, parent } }),
                    ),
            );
            const objects = inside.flat().map((row) => schema.string().parse(row["id"]));

            // find their records
            for (const some of steps(objects)) {
                found.push(...(await this.#states({ objects: some })));
            }
        }

        return found.filter(({ key, goneAt }) => goneAt === null && !keys.has(key));
    }

    /** Count the records with a live object. */
    async #countLive(states: readonly RecordState[]): Promise<number> {
        // read the objects in batches
        let count = 0;
        const view = this.store.database.snapshot();
        for (const batch of steps(states)) {
            for (const row of await SourceReconciliation.#rows(view, batch)) {
                const type = this.store.requireType(row.parent);
                const object = await readRow(view, type, row.parent.id);
                const isLive =
                    object !== undefined &&
                    !(await RecordReconciliation.isDeleted(view, row, object));
                count += isLive ? 1 : 0;
            }
        }

        return count;
    }

    /** Delete the objects of deleted records, parents first. */
    async #remove(declaration: SourceDeclaration, states: readonly RecordState[]): Promise<void> {
        const parents = new Set(states.map(({ parentId }) => parentId));
        for (const batch of steps(states)) {
            await this.#step(declaration, async (step) => {
                for (const row of await SourceReconciliation.#rows(
                    step.transaction.view(),
                    batch,
                )) {
                    await new RecordReconciliation(this, step, row).remove(parents);
                }
            });
        }
    }

    /** Release all objects of the source to the space. */
    async #release(): Promise<void> {
        for (const batch of steps(await this.#states())) {
            await this.store.database.commit(async (transaction) => {
                // release each object
                const rows = await SourceReconciliation.#rows(transaction.view(), batch);
                const calls: Call[] = [];
                for (const row of rows) {
                    calls.push(
                        ...(await RecordReconciliation.release(this.store, transaction, row)),
                    );
                }
                await this.#reconciliation.mutate(calls, { transaction });
            });
        }
        await this.#refusePlanned("disconnected");
    }

    /** Refuse the planned creations until a time, or all. */
    async #refusePlanned(reason: RefusalReason, until?: number): Promise<void> {
        // read the types with a planned time
        const types = await SourceDeclaration.planned(this.store, this.row).catch(
            (error: unknown) => {
                // throw an unexpected failure
                const problem = SourceReconciliation.#problemOf(error);
                if (problem === undefined) {
                    throw error;
                }

                return undefined;
            },
        );

        // refuse them in one commit
        await this.store.database.commit(async (transaction) => {
            // find the planned creations
            const waiting = await this.#changed(undefined, {
                transaction,
                ...(until === undefined ? {} : { until }),
            });
            const planned = waiting.filter(
                ({ type, values }) =>
                    values === null && types?.has(DeclarationReference.key(type)) === true,
            );

            // refuse a creation after its first step as unconfirmed
            await this.#reconciliation.mutate(
                planned.map((row) =>
                    record.call("replace", {
                        ...record.target(row),
                        ...EQUAL,
                        refusedAt: this.now,
                        refusedReason: row.progress === null ? reason : "unconfirmed",
                    }),
                ),
                { transaction },
            );
        });
    }

    /** Reconcile one record with its current row. */
    async #reconcile<Result>(
        declaration: SourceDeclaration,
        id: RecordRow["id"],
        work: (run: RecordReconciliation) => Promise<Result>,
    ): Promise<Result | undefined> {
        return await this.#step(declaration, async (step) => {
            const [row] = await SourceReconciliation.#rows(step.transaction.view(), [{ id }]);

            return row === undefined
                ? undefined
                : await work(new RecordReconciliation(this, step, row));
        });
    }

    /** Read the rows of some records. */
    static async #rows(
        view: Pick<Snapshot, "read">,
        batch: readonly Pick<RecordRow, "id">[],
    ): Promise<readonly RecordRow[]> {
        return await view
            .read(record.table)
            .findMany({ where: { id: { in: batch.map(({ id }) => id) } } });
    }

    /** Run a step in one transaction, writing the record rows last. */
    async #step<Result>(
        declaration: SourceDeclaration,
        work: (step: RecordStep) => Promise<Result>,
    ): Promise<Result> {
        return await this.store.database.commit(async (transaction) => {
            // check the access once
            const { crypto } = this.store.environment;
            let caller: Promise<AccessContext> | undefined;
            const step: RecordStep = {
                transaction,
                requestId: RequestId.create(this.store.environment),
                lookup: new RecordLookup(transaction.view(), this.row, declaration, crypto),
                authorize: async () => await (caller ??= this.#authorize(transaction)),
                calls: [],
            };

            // write the record rows last
            const result = await work(step);
            await this.#reconciliation.mutate(step.calls, { transaction });

            return result;
        });
    }

    /** Read the unsent changes until a time, or all, oldest first. */
    async #changed(
        limit: number | undefined,
        { until, transaction }: { readonly until?: number; readonly transaction?: Transaction },
    ): Promise<readonly RecordRow[]> {
        // read them in the transaction, if any
        const { id, scope } = this.row;
        const view = transaction?.view() ?? this.store.database.snapshot();
        const time = until === undefined ? { isNotNull: true as const } : { lte: until };

        return await view.read(record.table).findMany({
            where: { scope, source: { id }, changedAt: time },
            orderBy: { changedAt: "asc", id: "asc" },
            ...(limit === undefined ? {} : { limit }),
        });
    }

    /** Find when the next unsent change is late. */
    async #lateAt(): Promise<number> {
        const { id, scope } = this.row;
        const next = await this.store.database
            .snapshot()
            .read(record.table)
            .findFirst({
                where: { scope, source: { id }, changedAt: { gt: this.now - LATE - 1 } },
                orderBy: { changedAt: "asc" },
            });

        return (next?.changedAt ?? Infinity) + LATE + 1;
    }

    /** Read the records of the source, all, by key or by object. */
    async #states({
        keys,
        objects,
    }: {
        readonly keys?: readonly string[];
        readonly objects?: readonly string[];
    } = {}): Promise<readonly RecordState[]> {
        const { id, key, goneAt, listedAt, parentId, sourceId, values } = record.table;

        return await this.store.database
            .select({ id, key, goneAt, listedAt, parentId })
            .from(record.table)
            .where(
                and(
                    eq(sourceId, this.row.id),
                    isNotNull(values),
                    ...(keys === undefined ? [] : [inArray(key, [...keys])]),
                    ...(objects === undefined ? [] : [inArray(parentId, [...objects])]),
                ),
            );
    }

    /** Authorize the app for the person who follows. */
    async #authorize(transaction: Transaction): Promise<AccessContext> {
        // stop where the source or its parent changed
        const { scope, delegator, parent } = this.row;
        const type = this.store.requireType(parent);
        const object = await readRow(transaction.view(), type, parent.id);
        const isStopped = object === undefined || isTrashed(object);
        if (isStopped || (await this.#current(transaction)) === undefined) {
            throw unavailable("Missing");
        }

        // read the grant of the app
        const { now: at } = this;
        const delegate = this.store.as(type, at).subject;
        const grant = await Grant.find(
            transaction.view(),
            { delegator: principal.space.reference(Scope.universe.id, scope), delegate },
            at,
            "actors",
        );
        if (grant === undefined) {
            throw unavailable("Forbidden");
        }

        // require write access to the parent
        const subject = Subject.parse(delegator);
        const caller = AccessContext.of(
            Grant.caller({ subject, actors: [delegate] }, [grant], at),
            at,
        );
        const authorization = await this.store.authorizeHere(transaction, scope, caller);
        const { isAllowed } = await authorization.check(
            type.permission("write"),
            ObjectReference.parse(parent),
        );
        if (!isAllowed) {
            throw unavailable("Forbidden");
        }

        return caller;
    }

    /** Report whether the provider reported a change since the listing began. */
    #isWoken(current: Source): boolean {
        const { listing, wokenAt } = this.row;
        const isBefore = listing !== null && wokenAt !== null && wokenAt > listing.startedAt;

        return isBefore || current.wokenAt !== wokenAt;
    }

    /** Read the source, absent once a person changed it since the run began. */
    async #current(transaction: Transaction): Promise<Source | undefined> {
        const { id, generation } = this.row;
        const row = await transaction
            .view()
            .read(source.table)
            .findFirst({ where: { id: source.identifier(id) } });

        return row?.generation === generation ? row : undefined;
    }

    /** Open the provider with the source's account, or without one. */
    async #provider(declaration: SourceDeclaration): Promise<Provider> {
        // open the provider, without a loan for a public address
        const { now } = this;
        const context = { store: this.store, row: this.row, now };
        const { provider, leased } = await Provider.open(this.#environment, context, declaration);
        if (leased === null) {
            return provider;
        }

        // store who the account is, and go on with a new loan of it
        const id = loan.identifier(leased.loan.id);
        this.#loanId = id;
        if (id !== this.row.loan?.id || this.row.title !== leased.lent.title) {
            await this.#observe(undefined, { ...leased.lent, loan: { ...leased.loan, id } });
        }

        return provider;
    }

    /** Store a problem, and wait longer after each failure. */
    async #fail(problem: SourceProblem): Promise<void> {
        // count from the first failure
        const { now: at } = this;
        const last = this.#failure();
        const since = last?.reason === problem ? last.changedAt : at;

        // take a report of the next sign-in
        if (problem === "Unauthorized") {
            await this.#receiver();
        }

        // forget the watch of an account without access
        const isLost = problem === "Unauthorized" || problem === "Forbidden";

        // schedule the next try
        const isOver = problem === "Invalid" || problem === "Emptied";
        await this.#observe(
            { status: "false", reason: problem },
            {
                dueAt: Math.min(at + interval(at - since), await this.#lateAt()),
                ...(isLost ? { watch: null } : {}),
                // restart a broken listing
                ...(isOver ? { listing: null, count: null } : {}),
            },
        );
    }

    /** Read the last problem, absent after a change by a person. */
    #failure(): Condition | undefined {
        const { conditions, generation } = this.row;
        const last = conditions[SYNCED_CONDITION];

        return last?.status === "false" && last.observedGeneration === generation
            ? last
            : undefined;
    }

    /** Store the condition and the fields of a run. */
    async #observe(
        decision:
            | { readonly status: "true" | "false" | "unknown"; readonly reason: SourceReason }
            | undefined,
        fields: SourceFields,
        transaction?: Transaction,
    ): Promise<void> {
        const report = {
            ...(decision === undefined ? {} : { decision: { ...decision, message: "" } }),
            fields,
        };
        await this.#reconciliation.mutate(
            [Report.call(source, this.row, report, SYNCED_CONDITION)],
            transaction === undefined ? {} : { transaction },
        );
    }

    /** Read the problem of an error, absent for an internal error. */
    static #problemOf(error: unknown): SourceProblem | undefined {
        // unavailable source
        if (BridgeError.is(error, "SOURCE_UNAVAILABLE")) {
            return error.data.problem;
        }
        // invalid record
        else if (BridgeError.is(error, "RECORD_INVALID")) {
            return "Invalid";
        }
        // forbidden write
        else if (Failure.of(error).code === "FORBIDDEN") {
            return "Forbidden";
        } else {
            return undefined;
        }
    }
}

/** Limit a time between two listings. */
function interval(wait: number | null): number {
    return Math.min(Math.max(wait ?? INTERVAL, SHORTEST_INTERVAL), LONGEST_INTERVAL);
}

/** Split records into steps. */
function* steps<Each>(all: readonly Each[]): Generator<readonly Each[]> {
    for (let start = 0; start < all.length; start += STEP_RECORDS) {
        yield all.slice(start, start + STEP_RECORDS);
    }
}
