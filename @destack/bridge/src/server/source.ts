import { AccessContext, Grant, Manager, type ManagerColumns, principal } from "@destack/access";
import { and, eq, inArray, isNotNull, now, Row, Table } from "@destack/db";
import type { Snapshot, Transaction } from "@destack/db/database";
import { loan } from "@destack/connection/object";
import type { Clock, Crypto, Network } from "@destack/environment";
import { Failure } from "@destack/error";
import { Account } from "@destack/account/object";
import { installation } from "@destack/installation/object";
import {
    type Condition,
    InputSchema,
    type MethodCall,
    type MethodCallOf,
    type ObjectReconciliation,
    type ObjectServer,
    type ObjectType,
    Report,
    SYNCED,
    textChunk,
} from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import type { ServerContext } from "@destack/object/workload";
import { DeclarationReference } from "@destack/package/declare";
import {
    canonicalize,
    Identifier,
    type JsonObject,
    JsonValue,
    nth,
    present,
    schema,
} from "@destack/schema";
import { type Call, ObjectReference, RequestId, Scope, Subject } from "@destack/sync";
import {
    Busy,
    COLLECTION_KIND,
    CollectionDescription,
    type Entry,
    FETCH,
    Listing,
    type ListInput,
    ProviderRequest,
    type ProviderResponse,
    Write,
} from "../declare/collection.ts";
import { SOURCE_KIND } from "../declare/source.ts";
import { BridgeError } from "../error/error.ts";
import { SourceProblem } from "../object/problem.ts";
import {
    LOADING,
    type Provider,
    type Source,
    source,
    type SourceReason,
    type SourceRefusal,
    SYNCED_CONDITION,
} from "../object/source.ts";
import { type SourceRecord, sourceRecord } from "../object/source-record.ts";
import { PublicFile } from "../public/file.ts";
import type { RecordKey } from "../record/record.ts";
import { SourceAccount } from "./account.ts";
import {
    FollowedSource,
    isEqual,
    isTrashed,
    isTrashedWithParent,
    objectValues,
    parentIdOf,
    pick,
} from "./followed.ts";
import { type MadeObjects, type SourceObject } from "./mapping.ts";
import { problemOf, unavailable } from "./problem.ts";

/** The records written in one transaction: about 200 KB of rows and audit at 2 KB each. */
const STEP_RECORDS = 100;

/** The records a source may lose at once without asking, a small calendar's worth. */
const FEW_RECORDS = 10;

/** The most pages of one listing: half a million entries at 500 a page. */
const MAX_PAGES = 1000;

/** The most changes that one pass sends before it reads again: about a minute at two a second. */
const MAX_WRITES = 100;

/** The most times that one pass reads and sends, for a provider that changes all the time. */
const MAX_ROUNDS = 3;

/** The most entries left out that a source tells of, what a person reads through. */
const MAX_REFUSALS = 50;

/** The shortest time that a provider may ask for: a public file changes a few times a day. */
const SHORTEST_INTERVAL = 15 * 60_000;

/** The time between two reads where neither the provider nor the bridge says one. */
const INTERVAL = 60 * 60_000;

/** How long a read counts as recent, so that one person opening views costs a read a minute. */
const FRESH_MILLISECONDS = 60_000;

/** The longest time between two reads. */
const LONGEST_INTERVAL = 24 * 60 * 60_000;

/** The revision of a row. */
const REVISION = schema.number().int();

/** What the sources' server reads providers with. */
export interface SourceEnvironment {
    /** The network of the host. */
    readonly network: Network;
    /** The clock of the host. */
    readonly clock: Clock;
    /** The WebCrypto that signs requests to providers. */
    readonly crypto: Crypto;
    /** Run the code of a bridge once. */
    readonly run: NonNullable<ServerContext["run"]>;
    /** Lease the account of a person's loan. */
    readonly lease: typeof leaseAccount;
}

/** Serve sources: each read once due, its objects kept equal to the provider's records. */
export function sourceServer(environment: SourceEnvironment): ObjectServer<typeof source> {
    return {
        methods: {
            follow: {
                handle: async (call, next) => {
                    // create one that is due, called by its host or by the account it reads with
                    const { loan: lent } = call.input;
                    const address =
                        lent === undefined || lent === null
                            ? PublicFile.address(call.input.address)
                            : call.input.address;
                    const known = await findFollowed(call, address);
                    if (known === undefined) {
                        const title =
                            lent === undefined || lent === null ? new URL(address).hostname : null;

                        return await next(
                            call.with({
                                input: { ...call.input, address, title, dueAt: call.now },
                            }),
                        );
                    }

                    // wake an ended one for the caller, and leave one that follows
                    if (known.endedAt !== null) {
                        await call.mutate(call.caller, [source.call("wake", source.target(known))]);
                        const woken = await findFollowed(call, address);

                        return present(woken, "the source that follows again");
                    }

                    return known;
                },
            },
            refresh: (call) => call.update({ dueAt: call.now }),
            open: async (call) => {
                // leave one that was read within the last minute, that is due, or that stopped
                const { readAt, dueAt, endedAt, suspendedAt } = call.target;
                const isFresh = readAt !== null && call.now - readAt < FRESH_MILLISECONDS;
                const isDue = dueAt !== null && dueAt <= call.now;
                const isStopped = endedAt !== null || suspendedAt !== null;

                return isFresh || isDue || isStopped
                    ? call.target
                    : await call.update({ dueAt: call.now });
            },
            accept: (call) => call.update({ acceptedAt: call.now, dueAt: call.now }),
            connect: async (call) => {
                // require an account for what one follows with an account
                const { loan: lent = null } = call.input;
                const { id, loan: before } = call.target;
                if ((before === null) !== (lent === null)) {
                    const reader = before === null ? "a public address" : "an account";
                    throw BridgeError.of(
                        "SOURCE_INVALID",
                        `source '${id}' is invalid: must keep reading with '${reader}'`,
                    );
                }

                return await call.update({
                    delegator: call.caller.subject,
                    loan: lent,
                    dueAt: call.now,
                });
            },
            unfollow: (call) => call.update({ endedAt: call.now, dueAt: call.now }),
            wake: (call) =>
                call.update({
                    delegator: call.caller.subject,
                    endedAt: null,
                    suspendedAt: null,
                    cursor: null,
                    readAt: null,
                    dueAt: call.now,
                }),
            collections: async (call) => ({
                // list the ones that read a public address
                collections: (await findCollections(call, call.input.definition))
                    .filter(({ description }) => description.account === null)
                    .map(({ description }) => referenceOf(description)),
            }),
            providers: {
                prepare: async (call) => ({ providers: await providersOf(call) }),
                handle: async (call) => call.prepared,
            },
            preview: {
                prepare: async (call) => {
                    // read with the caller's account, or a public address
                    const { collection, address, values, loan: lent } = call.input;
                    if (lent === undefined) {
                        const input = {
                            address: PublicFile.address(address),
                            cursor: null,
                            values,
                        };

                        return await list(environment, collection, input, undefined);
                    }
                    const personId = call.caller.subject?.id;
                    const { account } = await environment.lease(
                        lent,
                        { personId, collection },
                        {
                            query: (asked) => call.query(call.self, asked),
                            read: (table) => call.read(table),
                        },
                    );

                    return await list(
                        environment,
                        collection,
                        { address, cursor: null, values },
                        account,
                    );
                },
                handle: async (call) => {
                    const { root, changed, refused, hasMore } = call.prepared;

                    return { root, entries: changed, refused, hasMore };
                },
            },
        },
        controllers: [
            {
                name: "synchronize",
                when: {
                    dueAt: { lte: now },
                    // let go of the objects of a paused source too
                    OR: [{ suspendedAt: { isNull: true } }, { endedAt: { isNotNull: true } }],
                },
                reconcile: async (reconciliation) => {
                    for (const row of reconciliation.rows) {
                        await new SourcePass(
                            reconciliation,
                            Table.record(source.table, row),
                            environment,
                        ).run();
                    }
                },
            },
        ],
    };
}

/** A collection of an installed bridge, with the installation that has it. */
interface InstalledCollection {
    /** The bridge's installation. */
    readonly installation: ObjectReference;
    /** The collection. */
    readonly description: CollectionDescription;
    /** The collection whose entries it lists one of, absent for an address. */
    readonly of?: CollectionDescription;
}

/** Find the installed collections that list the records an app's source takes. */
async function findCollections(
    call: Pick<MethodCall, "read" | "declarations" | "scope">,
    definition: DeclarationReference,
): Promise<InstalledCollection[]> {
    // read the records the app takes
    const declared = await call.declarations(SOURCE_KIND, definition.packageId);
    const taken = new Set(
        declared
            .filter(({ name }) => name === definition.name)
            .flatMap(({ description }) => description.inside)
            .map(({ record }) => DeclarationReference.key(record)),
    );

    // find the collections of the installed packages that have them
    const installed = await call.read(installation.table).findMany({
        where: { scope: call.scope },
        orderBy: { packageId: "asc" },
    });
    const found: InstalledCollection[] = [];
    for (const { id, scope, packageId } of installed) {
        const all = (await call.declarations(COLLECTION_KIND, packageId)).map(
            ({ description }) => description,
        );
        for (const description of all) {
            const of = all.find(({ name }) => name === description.of);
            if (taken.has(DeclarationReference.key(description.record))) {
                found.push({
                    installation: installation.reference(scope, id),
                    description,
                    ...(of === undefined ? {} : { of }),
                });
            }
        }
    }

    return found;
}

/** List the installed bridges that fill an app's objects from accounts, with the caller's loans. */
async function providersOf(
    call: MethodCallOf<typeof source, "providers", unknown>,
): Promise<Provider[]> {
    // read the loans of a person to this installation at their home
    const person = call.caller.subject;
    if (!principal.user.is(person)) {
        return [];
    }
    const lent = await call.query(
        call.self,
        loan.call("list", { scope: Account.home(Account.personal(person.id)) }),
    );

    // describe each bridge once, with what all of its collections need of an account
    const collections = await findCollections(call, call.input.definition);
    const borrower = Subject.parse(call.self.subject);
    const providers = new Map<string, Provider>();
    for (const { installation: bridge, description, of } of collections) {
        const needs = [of?.account, description.account].filter((need) => (need ?? null) !== null);
        const [need] = needs;
        if (need === undefined || need === null) {
            continue;
        }
        const known = providers.get(bridge.id);
        const scopes = needs.flatMap((each) => each?.scopes ?? []);
        providers.set(bridge.id, {
            installation: bridge,
            borrower,
            publisher: nth(description.package.name.slice(1).split("/"), 0),
            account: {
                ...need,
                scopes: [...new Set([...(known?.account.scopes ?? []), ...scopes])],
            },
            collections: [
                ...(known?.collections ?? []),
                {
                    collection: referenceOf(description),
                    of: of === undefined ? null : referenceOf(of),
                },
            ],
            loans: lent.items
                .filter(({ object }) => object.id === bridge.id)
                .map((each) => ({ loan: loan.reference(each.scope, each.id), title: each.title })),
        });
    }

    return [...providers.values()];
}

/** Refer to a collection by its package and name. */
function referenceOf({ package: owner, name }: CollectionDescription): DeclarationReference {
    return { packageId: owner.id, name };
}

/** Lease the account of a person's loan for a collection's bridge, with the account's title. */
export async function leaseAccount(
    reference: ObjectReference,
    asked: {
        /** The person who must have lent it. */
        readonly personId: string | undefined;
        /** The collection that reads with it. */
        readonly collection: DeclarationReference;
    },
    context: {
        /** Ask as the installation that borrows it. */
        readonly query: <Result>(call: Call<Result>) => Promise<Result>;
        /** Read the space's rows. */
        readonly read: Snapshot["read"];
    },
): Promise<{ readonly account: SourceAccount; readonly title: string }> {
    // read the loan, which only its borrower and its person can
    const { query, read } = context;
    const target = { scope: reference.scope, id: loan.identifier(reference.id) };
    const lent = await query(loan.call("get", target)).catch((error: unknown) => {
        throw Failure.of(error).code === "NOT_FOUND" ? unavailable("Unauthorized", error) : error;
    });

    // refuse another person's, and one for another bridge
    const bridge = await read(installation.table).findFirst({
        where: { id: installation.identifier(lent.object.id) },
    });
    if (asked.personId !== lent.person.id || bridge?.packageId !== asked.collection.packageId) {
        throw unavailable("Forbidden");
    }

    return { account: await SourceAccount.lease(reference, query), title: lent.title };
}

/** Find the source that follows the same thing for the same object already. */
async function findFollowed(
    call: MethodCallOf<typeof source, "follow">,
    address: string,
): Promise<Source | undefined> {
    // compare the declarations too
    const { definition, collection, parent } = call.input;
    const sources = await call.read(source.table).findMany({
        where: {
            scope: schema.identifier("space").parse(call.scope),
            parent: { id: parent.id },
            address,
        },
    });
    const followed = canonicalize([definition, collection]);

    return sources.find((each) => canonicalize([each.definition, each.collection]) === followed);
}

/** List what a bridge's collection has at an address, refusing with the problem a person sees. */
async function list(
    environment: SourceEnvironment,
    collection: DeclarationReference,
    input: ListInput,
    account: SourceAccount | undefined,
): Promise<Listing> {
    const { address, cursor, values } = input;
    const asked = { address, cursor, values };

    return Listing.parse(await run(environment, collection, "list", asked, account));
}

/** Run a method of a bridge's collection, refusing with the problem a person sees. */
async function run(
    environment: SourceEnvironment,
    collection: DeclarationReference,
    method: "list" | "create" | "update" | "remove",
    input: JsonObject & { readonly address: string },
    account: SourceAccount | undefined,
): Promise<JsonValue> {
    // send the code's requests to the account's API or the followed host alone, noting what fails one
    let problem: SourceProblem | undefined;
    const fetch = async (sent: JsonObject, signal: AbortSignal): Promise<ProviderResponse> => {
        // require the API of the account, or the followed host
        const { url, headers = {}, method: verb = "GET", body } = ProviderRequest.parse(sent);
        const isCovered =
            account === undefined
                ? URL.parse(url)?.host === new URL(input.address).host && verb === "GET"
                : account.covers(url);
        if (!isCovered) {
            throw BridgeError.of("ADDRESS_INVALID", `address '${url}' is invalid: elsewhere`);
        }
        problem = "Unreachable";
        try {
            const request = new Request(url, {
                method: verb,
                headers,
                signal,
                ...(body === undefined ? {} : { body }),
            });
            const response = await (account === undefined
                ? PublicFile.fetch(url, request, environment)
                : account.fetch(request, environment));
            const { status } = response;
            problem = problemOf(status);

            return {
                status,
                headers: Object.fromEntries(response.headers),
                body: await response.text(),
            };
        } catch (error) {
            problem = BridgeError.is(error, "FILE_UNAVAILABLE") ? "Unreachable" : "Invalid";
            throw error;
        }
    };

    // run the bridge's code, and find whose failure it is
    let answer: JsonValue;
    try {
        const exported = { subpath: `./collection/${collection.name}.handler`, name: method };

        answer = await environment.run(collection.packageId, exported, [input], { [FETCH]: fetch });
    } catch (error) {
        const own = Failure.of(error).code === "NOT_FOUND" ? "Uninstalled" : "Invalid";
        throw unavailable(problem ?? own, error);
    }

    // come back later where the provider takes no more requests now
    if (Busy.safeParse(answer).success) {
        throw unavailable("Unreachable");
    }

    return answer;
}

/** A source's record without its values. */
type RecordRow = Pick<SourceRecord, "id" | "scope" | "key" | "parent" | "changedAt" | "goneAt">;

/** What a listing left once its entries are written. */
interface ListingResult extends Pick<Listing, "cursor" | "interval" | "refused"> {
    /** Whether an entry waits for one that the listing did not have. */
    readonly isWaiting: boolean;
}

/** One pass over a source: what its provider has now, written to its objects. */
class SourcePass {
    /** The controller's pass. */
    readonly #reconciliation: ObjectReconciliation<typeof source>;
    /** The space's store. */
    readonly #store: ObjectStore;
    /** The source. */
    readonly #row: Source;
    /** What the provider does not take, by the object. */
    readonly #refusals: Map<string, SourceRefusal>;
    /** The records whose entries wait for the one that they are in. */
    readonly #waiting = new Set<string>();
    /** What the server reads providers with. */
    readonly #environment: SourceEnvironment;
    /** The type of the object the source fills. */
    readonly #parent: ObjectType;

    /** Take a due source. */
    constructor(
        reconciliation: ObjectReconciliation<typeof source>,
        row: Source,
        environment: SourceEnvironment,
    ) {
        // take the pass, its source and the type of its parent
        this.#reconciliation = reconciliation;
        this.#store = reconciliation.store;
        this.#row = row;
        this.#environment = environment;
        this.#parent = reconciliation.store.requireType(row.parent);
        this.#refusals = new Map(
            row.refused.flatMap((each) => ("object" in each ? [[each.object.id, each]] : [])),
        );
    }

    /** Write what changed, or record why not. */
    async run(): Promise<void> {
        // leave the objects of an ended source to the space
        if (this.#row.endedAt !== null) {
            await this.#leave();

            return;
        }

        // end with the object it fills
        const parent = await this.#filled();
        if (parent === undefined) {
            return;
        }

        // write what changed, recording a problem the person can do something about
        try {
            await this.#synchronize(parent);
        } catch (error) {
            // throw what is not the person's to know
            const problem = SourcePass.#problemOf(error);
            if (problem === undefined) {
                throw error;
            }

            // leave a source that a person decided anew about to the next pass, or whose object went
            const isCurrent = await this.#store.database.commit((transaction) =>
                this.#isCurrent(transaction),
            );
            if (!isCurrent || (await this.#filled()) === undefined) {
                return;
            }
            await this.#fail(problem);

            // report what only the bridge or the app can correct
            if (problem === "Invalid") {
                this.#store.instruments.captureException(error);
            }
        }
    }

    /** Report whether nobody decided anew about the source since the pass began. */
    async #isCurrent(transaction: Transaction): Promise<boolean> {
        const { id, generation } = this.#row;
        const row = await transaction
            .view()
            .read(source.table)
            .findFirst({ where: { id: source.identifier(id) } });

        return row !== undefined && row.generation === generation;
    }

    /** Read the object that the source fills, looking again later while that is in the trash. */
    async #filled(): Promise<Row | undefined> {
        // take one that is not in the trash, or none any more
        const parent = await this.#store.database.commit((transaction) =>
            this.#read(transaction, this.#parent, this.#row.parent.id),
        );
        if (parent === undefined || !isTrashed(parent)) {
            return parent;
        }
        await this.#observe(undefined, { dueAt: this.#reconciliation.now + SHORTEST_INTERVAL });

        return undefined;
    }

    /** Write what the provider changed since the last pass, then send what people changed here. */
    async #synchronize(parent: Row): Promise<void> {
        // check the person's access, and say that a first pass runs
        await this.#store.database.commit((transaction) => this.#authorize(transaction));
        const { readAt } = this.#row;
        const followed = await FollowedSource.open(this.#store, this.#row);
        if (readAt === null && this.#failure() === undefined) {
            await this.#observe({ status: "unknown", reason: LOADING }, {});
        }

        // read first, and again for what changed there while something was sent
        const values = Table.json(this.#parent.table, parent);
        const account = await this.#account();
        let { cursor } = this.#row;
        let refused = this.#row.refused.flatMap((each) => ("object" in each ? [] : [each]));
        let read: ListingResult;
        let round = 0;
        do {
            read = await this.#receive(followed, values, account, { cursor, refused });
            ({ cursor } = read);
            refused = [...read.refused];
            round += 1;
        } while ((await this.#send(followed)) && round < MAX_ROUNDS);

        // note the cursor last, and go on at once where more waits to be sent
        const { interval: asked, isWaiting } = read;
        const { now: at } = this.#reconciliation;
        const usual = asked === null ? followed.interval : undefined;
        const wait =
            isWaiting || round === MAX_ROUNDS
                ? Math.min(usual ?? SHORTEST_INTERVAL, SHORTEST_INTERVAL)
                : (usual ?? interval(asked));
        await this.#store.database.commit(async (transaction) => {
            // leave what a person decided meanwhile
            if (!(await this.#isCurrent(transaction))) {
                return;
            }

            // find what may be sent at once
            const left = await this.#changedRecords(this.#waiting.size + 1, transaction);
            const isLeft = left.some((record) => !this.#waiting.has(record.id));

            // go on at a later time than this pass, as the same one wakes nothing
            const next = Math.max(this.#store.clock.now(), at) + 1;
            await this.#observe(
                { status: "true", reason: SYNCED },
                {
                    // read everything again where an entry waits for one that no listing since had
                    cursor: isWaiting ? null : cursor,
                    refused: [...refused, ...this.#refusals.values()].slice(-MAX_REFUSALS),
                    readAt: at,
                    dueAt: isLeft && round < MAX_ROUNDS ? next : at + wait,
                    acceptedAt: null,
                },
                transaction,
            );
        });
    }

    /** Read every page the provider has since a cursor, writing the entries of each. */
    async #receive(
        followed: FollowedSource,
        values: JsonObject,
        account: SourceAccount | undefined,
        from: Pick<Listing, "cursor" | "refused">,
    ): Promise<ListingResult> {
        // write the entries of each page before the next, an early one waiting for what it needs
        const { address, collection } = this.#row;
        const listed = new Set<string>();
        const early: SourceObject[] = [];
        let { cursor } = from;
        const cursors = new Set([cursor]);

        // tell anew what is left out, or add to it where only the changes are listed
        const refused = cursor === null ? [] : [...from.refused];
        let page: Listing;
        do {
            page = await list(this.#environment, collection, { address, cursor, values }, account);
            for (const { key } of page.changed) {
                listed.add(key);
            }
            await this.#remove(await this.#gone(page, listed));
            const mapped = await this.#map(followed, page.changed);
            early.push(...(await this.#writeAll(mapped, followed)));
            refused.push(...page.refused);
            ({ cursor } = page);

            // refuse more pages without end, by a cursor that leads nowhere or by their number
            if (
                page.hasMore &&
                (cursor === null || cursors.has(cursor) || cursors.size >= MAX_PAGES)
            ) {
                throw BridgeError.of(
                    "ENTRY_INVALID",
                    `listing is invalid: page ${cursors.size} must lead to another one or be the last`,
                );
            }
            cursors.add(cursor);
        } while (page.hasMore);

        // write the early ones as long as one of them finds what it needs
        let waiting: readonly SourceObject[] = early;
        let count: number;
        do {
            count = waiting.length;
            waiting = await this.#writeAll(waiting, followed);
        } while (waiting.length < count);

        // refuse one that needs what a listing of everything does not have
        const [first] = waiting;
        const isWhole = page.gone === "unseen" || from.cursor === null;
        if (first !== undefined && isWhole) {
            throw BridgeError.of(
                "ENTRY_INVALID",
                `entry '${first.entry.key}' is invalid: needs an entry that the listing does not have`,
            );
        }

        return {
            cursor,
            interval: page.interval,
            refused: refused.slice(-MAX_REFUSALS),
            isWaiting: first !== undefined,
        };
    }

    /**
     * Send what people changed here, answering whether to read again.
     *
     * One entry goes after another, the oldest change first.
     * Each answer is noted by itself, so an end in the middle repeats one entry at most.
     */
    async #send(followed: FollowedSource): Promise<boolean> {
        // send each change on its own
        let isChanged = false;
        this.#waiting.clear();
        for (const record of await this.#changedRecords(MAX_WRITES)) {
            // compare the object with its record once more, and leave one that is equal again
            this.#refusals.delete(record.parent.id);
            const change = await this.#store.database.commit((transaction) =>
                this.#change(transaction, followed, record),
            );
            if (change === undefined) {
                continue;
            } else if (change === "waiting") {
                this.#waiting.add(record.id);
                continue;
            }

            // send the difference, with the version it is for
            const { method, input, sent } = change;
            const answer = await this.#ask(method, { key: record.key, ...input });

            // read again where they changed it meanwhile
            if (answer.kind === "changed") {
                isChanged = true;
            }
            // keep what they do not take, and say why
            else if (answer.kind === "refused") {
                const refusal = {
                    ...(answer.message === undefined ? {} : { message: answer.message }),
                    ...(sent === null ? {} : { values: sent }),
                };
                const refused = { ...sourceRecord.target(record), changedAt: null, refusal };
                await this.#reconciliation.mutate([sourceRecord.call("note", refused)]);
                this.#refusals.set(record.parent.id, {
                    object: record.parent,
                    ...(answer.message === undefined ? {} : { reason: answer.message }),
                });
            }
            // note what they have now
            else {
                await this.#accept(followed, record, answer.entry, sent);
            }
        }

        return isChanged;
    }

    /** Write an entry at the provider, one that the bridge fails on counting as refused. */
    async #ask(
        method: "create" | "update" | "remove",
        input: JsonObject,
    ): Promise<Write | { readonly kind: "refused"; readonly message?: never }> {
        // lease the account for each, so that one that is taken back writes nothing more
        const { address, collection } = this.#row;
        const account = await this.#account();
        try {
            const answer = await run(
                this.#environment,
                collection,
                method,
                { address, ...input },
                account,
            );

            return Write.parse(answer);
        } catch (error) {
            // end the pass where the provider or the account fails, as every entry would
            const isOwn =
                error instanceof schema.Error ||
                (BridgeError.is(error, "SOURCE_UNAVAILABLE") && error.data.problem === "Invalid");
            if (!isOwn) {
                throw error;
            }

            // report what only the bridge can correct, and go on with the others
            this.#store.instruments.captureException(error);

            return { kind: "refused" };
        }
    }

    /** Read what to send of a record, noting that it is equal to its object where nothing is. */
    async #change(
        transaction: Transaction,
        followed: FollowedSource,
        record: SourceRecord,
    ): Promise<
        | {
              /** The method. */
              readonly method: "create" | "update" | "remove";
              /** Its input beside the address and the key. */
              readonly input: JsonObject;
              /** The object's values that it sends, null for a removal. */
              readonly sent: JsonObject | null;
          }
        | "waiting"
        | undefined
    > {
        // check the person's access again, as each change is theirs
        await this.#authorize(transaction);
        const { version } = record;
        const change = await followed.change(transaction.view(), record);

        // note that both are equal
        if (change === undefined) {
            const equal = { ...sourceRecord.target(record), changedAt: null, refusal: null };
            await this.#reconciliation.mutate([sourceRecord.call("note", equal)], {
                transaction,
            });

            return undefined;
        }
        // remove an entry
        else if (change.method === "remove") {
            return { method: "remove", input: { version }, sent: null };
        }

        // write the values as the provider's record has them
        const { method, values: sent } = change;
        const values = await followed.mapping.recordValues(
            record.record,
            sent,
            async (id) => (await this.#recordOf(transaction, id))?.key,
        );
        if (method === "update") {
            return { method, input: { version, values }, sent };
        }

        // wait for the entry that a new one is in
        const { parentId } = change;
        const isInside = parentId !== this.#row.parent.id;
        const parent = isInside ? await this.#recordOf(transaction, parentId) : null;
        if (parent === undefined) {
            return "waiting";
        }

        // leave out an empty value, which a record does not have
        const filled = Object.entries(values).filter(([, value]) => value !== null);

        return { method, input: { parent, values: Object.fromEntries(filled) }, sent };
    }

    /** Note an entry as they answered it, and write here what they made of it. */
    async #accept(
        followed: FollowedSource,
        record: SourceRecord,
        entry: Entry | null,
        sent: JsonObject | null,
    ): Promise<void> {
        // note a removed one gone
        const { now: at } = this.#reconciliation;
        if (entry === null) {
            await this.#reconciliation.mutate([
                sourceRecord.call("note", {
                    ...sourceRecord.target(record),
                    goneAt: at,
                    changedAt: null,
                    refusal: null,
                }),
            ]);

            return;
        }

        // compare with what was sent, so that only what they made of it is written
        const [mapped] = await this.#map(followed, [entry]);
        await this.#write([present(mapped, "the entry of a write")], followed, sent ?? {});
    }

    /** Write entries a step at a time, answering those that need an object not here yet. */
    async #writeAll(
        entries: readonly SourceObject[],
        followed: FollowedSource,
    ): Promise<readonly SourceObject[]> {
        const waiting: SourceObject[] = [];
        for (const step of steps(entries)) {
            waiting.push(...(await this.#write(step, followed)));
        }

        return waiting;
    }

    /** Lease the account that the source reads with, absent for a public address. */
    async #account(): Promise<SourceAccount | undefined> {
        // read a public address without one
        const { loan: lent, collection, delegator } = this.#row;
        if (lent === null) {
            return undefined;
        }
        const caller = this.#store.as(source, this.#reconciliation.now);
        const { account, title } = await this.#environment.lease(
            lent,
            { personId: delegator.id, collection },
            {
                query: (call) => this.#store.query(caller, call),
                read: (table) => this.#store.database.snapshot().read(table),
            },
        );

        // record the account of the first pass
        if (this.#row.title === null) {
            await this.#observe(undefined, { title });
        }
        // refuse any other account
        else if (this.#row.title !== title) {
            throw unavailable("Unauthorized");
        }

        return account;
    }

    /** Map a step of entries, refusing two with one key. */
    async #map(
        { mapping }: FollowedSource,
        entries: readonly Entry[],
    ): Promise<readonly SourceObject[]> {
        // find the objects that were made here, whose identifiers do not derive from the records
        const all: SourceObject[] = [];
        for (const step of steps(entries)) {
            const named = await Promise.all(step.map((entry) => mapping.recordIds(entry)));
            const made = await this.#objects([...new Set(named.flat())]);

            // map each entry, leaving out a record the app does not list
            const mapped = await Promise.all(step.map((entry) => mapping.map(entry, made)));
            all.push(...mapped.filter((each) => each !== undefined));
        }
        if (new Set(ids(all)).size < all.length) {
            throw BridgeError.of("ENTRY_INVALID", "listing is invalid: two entries have one key");
        }

        return all;
    }

    /**
     * Find the records that are gone at the provider.
     *
     * A listing without most of them is a fault more often than a wish.
     * So a person decides.
     */
    async #gone(page: Listing, listed: ReadonlySet<string>): Promise<readonly RecordRow[]> {
        // take the named ones, none while more pages follow or the provider does not say
        const { gone } = page;
        if (typeof gone !== "string") {
            const named = gone.length === 0 ? [] : await this.#rows([...gone]);

            return named.filter(({ goneAt }) => goneAt === null);
        } else if (gone === "unknown" || page.hasMore) {
            return [];
        }

        // take what a complete listing does not have, asking a person before most of them go
        const records = (await this.#rows()).filter(({ goneAt }) => goneAt === null);
        const left = records.filter(({ key }) => !listed.has(key));
        const isMost =
            left.length > 0 &&
            (listed.size === 0 || (left.length > FEW_RECORDS && left.length > records.length / 2));
        if (isMost && this.#row.acceptedAt === null) {
            throw unavailable("Emptied");
        }

        return left;
    }

    /**
     * Write a step of records to their objects as the person, answering those that wait.
     *
     * Given what was sent, only what the provider made of it counts as its change.
     */
    async #write(
        step: readonly SourceObject[],
        followed: FollowedSource,
        sent?: JsonObject,
    ): Promise<readonly SourceObject[]> {
        return await this.#store.database.commit(async (transaction) => {
            // read the records as they last were
            const caller = await this.#authorize(transaction);
            const known = new Map(
                (await this.#records(ids(step), transaction)).map((record) => [record.id, record]),
            );

            // write each object whose record changed, all of them in a first pass
            const notes: Call[] = [];
            const waiting: SourceObject[] = [];
            for (const mapped of step) {
                const record = known.get(sourceRecord.identifier(mapped.recordId));
                const { values, version } = mapped.entry;
                const isSame =
                    record !== undefined &&
                    record.goneAt === null &&
                    record.version === version &&
                    canonicalize(record.values) === canonicalize(values);
                if (isSame && sent === undefined && this.#row.readAt !== null) {
                    continue;
                }
                if (!(await this.#hasRequirements(transaction, mapped))) {
                    waiting.push(mapped);
                    continue;
                }

                // compare with what both had last, and with what is there now for one just created
                const last = await this.#last(followed, mapped, record, sent);
                const written = await this.#writeObject(transaction, caller, mapped, {
                    followed,
                    last,
                    isGone: record !== undefined && record.goneAt !== null,
                    isMade: record?.values === null,
                });

                // note the record, unless its object is the space's own
                if (written !== "left") {
                    notes.push(this.#note(mapped, record, written === "changed"));
                }
            }
            await this.#reconciliation.mutate(notes, { transaction });

            return waiting;
        });
    }

    /** Read the values that object and record had last, absent for an entry seen first. */
    async #last(
        { mapping }: FollowedSource,
        mapped: SourceObject,
        record: SourceRecord | undefined,
        sent: JsonObject | undefined,
    ): Promise<JsonObject | undefined> {
        if (record === undefined) {
            return undefined;
        }

        // take an entry whose creation got no answer as it is there
        const known =
            record.values === null
                ? mapped.values
                : await mapping.objectValues(record.record, record.values, new Map());

        return { ...known, ...sent };
    }

    /** Describe the call that notes a record as the provider has it now. */
    #note(mapped: SourceObject, record: SourceRecord | undefined, isChanged: boolean): Call {
        // take what the provider said
        const { entry, type, id, recordId } = mapped;
        const { scope } = this.#row;
        const { now: at } = this.#reconciliation;
        const { values, version } = entry;

        return record === undefined
            ? sourceRecord.call("create", {
                  ...sourceRecord.in(scope),
                  id: sourceRecord.identifier(recordId),
                  parent: type.reference(scope, id),
                  source: source.reference(scope, this.#row.id),
                  record: entry.record,
                  key: entry.key,
                  values,
                  version,
              })
            : sourceRecord.call("note", {
                  ...sourceRecord.target(record),
                  values,
                  version,
                  changedAt: isChanged && record.refusal === null ? (record.changedAt ?? at) : null,
                  refusal: isChanged ? record.refusal : null,
                  goneAt: null,
              });
    }

    /** Create an object or change what its record changed, answering how both are after it. */
    async #writeObject(
        transaction: Transaction,
        caller: AccessContext,
        mapped: SourceObject,
        given: {
            /** What the app and the bridge declare. */
            readonly followed: FollowedSource;
            /** The values both had last, absent for an entry seen first. */
            readonly last: JsonObject | undefined;
            /** Whether the provider did not have the entry before. */
            readonly isGone: boolean;
            /** Whether the object was made here, and is new to the provider. */
            readonly isMade: boolean;
        },
    ): Promise<"equal" | "changed" | "left"> {
        // create a new one below its parent, once what it needs exists
        const { followed, last, isGone, isMade } = given;
        const { type, id, recordId, values, parentId } = mapped;
        const manager = this.#manager(mapped, followed);
        const target = { ...type.in(this.#row.scope), id };
        const row = await this.#read(transaction, type, id);
        if (row === undefined) {
            const parent = { id: parentId ?? this.#row.parent.id };
            await this.#mutate(transaction, caller, manager, [
                type.call("create", { ...values, ...target, parent }),
            ]);

            return "equal";
        }

        // leave one that someone else made under the identifier, and one that a person detached
        const columns = SourcePass.#managed(type, row);
        const isOwn = Manager.manages(columns, manager);
        if (last === undefined) {
            this.#store.instruments.captureException(
                BridgeError.of(
                    "ENTRY_INVALID",
                    `entry '${recordId}' is invalid: its object is taken`,
                ),
            );

            return "left";
        } else if (!isOwn && columns.managerInstallationId !== null) {
            return "left";
        }

        // leave one that went to the trash with what it is in, as it was when that comes back
        if (isTrashedWithParent(row)) {
            return "left";
        }

        // leave one that a person removed here, whose removal is still to send
        const current = await this.#values(transaction, type, row);
        const isRemovable = followed.methods.remove !== undefined;
        if (isTrashed(row) && !isGone && (isOwn || isMade) && isRemovable) {
            await this.#manage(transaction, type, row, manager);

            return "changed";
        }

        // find what changed on each side since both were equal
        const isKept = (name: string) => !columns.detachedFields.includes(name);
        const names = Object.keys(values).filter(isKept);
        const theirs = names.filter((name) => !isEqual(type, name, values[name], last[name]));
        const writable = new Set(followed.fields(mapped.entry));
        const ours = names.filter(
            (name) => writable.has(name) && !isEqual(type, name, current[name], last[name]),
        );

        // take back one that nobody changed since the source ended, or that was just made here
        if (!isOwn) {
            const isUntouched =
                !isTrashed(row) &&
                Object.keys(last).every((name) => isEqual(type, name, current[name], last[name]));
            if (!isUntouched && !isMade) {
                return "left";
            }
        }
        await this.#manage(transaction, type, row, manager);

        // write what they changed, then again what a person changed of the same
        const both = ours.filter((name) => theirs.includes(name));
        const calls = [
            ...(isTrashed(row) ? [type.call("restore", target)] : []),
            ...this.#changes(type, target, pick(values, theirs)),
            ...this.#changes(type, target, pick(current, both)),
        ];
        if (calls.length > 0) {
            await this.#mutate(transaction, caller, manager, calls);
        }

        return ours.some((name) => !isEqual(type, name, current[name], values[name]))
            ? "changed"
            : "equal";
    }

    /** Describe the calls that give an object some values, its fields at once and each text. */
    #changes(type: ObjectType, target: JsonObject, values: JsonObject): Call[] {
        // tell the fields of a row from its texts
        const updatable = InputSchema.fields(type.input("update")).shape;
        const entries = Object.entries(values);
        const fields = entries.filter(([name]) => Object.hasOwn(updatable, name));
        const texts = entries.filter(([name]) => type.text.includes(name));

        return [
            ...(fields.length === 0
                ? []
                : [type.call("update", { ...target, ...Object.fromEntries(fields) })]),
            ...texts.map(([field, text]) =>
                type.call("replace", {
                    ...target,
                    field,
                    text: present(text, `the text of '${field}'`),
                    run: Identifier.create(textChunk.identity, this.#store.environment),
                }),
            ),
        ];
    }

    /** Report whether the objects that an entry is in or refers to are here. */
    async #hasRequirements(transaction: Transaction, mapped: SourceObject): Promise<boolean> {
        for (const reference of mapped.requirements) {
            const type = this.#store.requireType(reference);
            if ((await this.#read(transaction, type, reference.id)) === undefined) {
                return false;
            }
        }

        return true;
    }

    /** Remove the objects of records that are gone, the outermost taking the ones in it along. */
    async #remove(records: readonly RecordRow[]): Promise<void> {
        const below = new Set(records.map(({ parent }) => parent.id));
        for (const step of steps(records)) {
            await this.#store.database.commit(async (transaction) => {
                // delete each as the person, unless something else took it along
                const caller = await this.#authorize(transaction);
                for (const record of step) {
                    // leave one that is gone, or in another that goes
                    const type = this.#store.requireType(record.parent);
                    const row = await this.#read(transaction, type, record.parent.id);
                    if (row === undefined || isTrashed(row) || below.has(parentIdOf(row))) {
                        continue;
                    }

                    // leave one that became the space's own
                    const columns = SourcePass.#managed(type, row);
                    const manager = Manager.isManaged(columns) ? Manager.read(columns) : null;
                    if (manager === null) {
                        continue;
                    }

                    // leave one that a person changed here since to the space
                    if (record.changedAt !== null) {
                        await this.#manage(transaction, type, row, null);
                        continue;
                    }

                    // delete it as its manager
                    const target = { ...type.in(this.#row.scope), id: record.parent.id };
                    await this.#mutate(transaction, caller, manager, [type.call("delete", target)]);
                }

                // note them gone, keeping what they were for their return
                const { now: goneAt } = this.#reconciliation;
                const notes = step.map((record) =>
                    sourceRecord.call("note", {
                        ...sourceRecord.target(record),
                        goneAt,
                        changedAt: null,
                    }),
                );
                await this.#reconciliation.mutate(notes, { transaction });
            });
        }
    }

    /** Leave the objects to the space a step at a time, keeping which record each one was. */
    async #leave(): Promise<void> {
        const records = await this.#rows();
        for (const step of steps(records)) {
            await this.#store.database.commit(async (transaction) => {
                for (const record of step) {
                    const type = this.#store.requireType(record.parent);
                    const row = await this.#read(transaction, type, record.parent.id);
                    if (row !== undefined && Manager.isManaged(SourcePass.#managed(type, row))) {
                        await this.#manage(transaction, type, row, null);
                    }
                }
            });
        }
        await this.#observe(undefined, { dueAt: null });
    }

    /** Read what manages an object, refusing a type that nothing can manage. */
    static #managed(type: ObjectType, row: Row): ManagerColumns {
        if (!type.isDeclarable()) {
            throw BridgeError.of(
                "ENTRY_INVALID",
                `source is invalid: nothing manages '${type.name}'`,
            );
        }

        return Table.record(type.table, row);
    }

    /** Set what manages an object, unless that is the same already. */
    async #manage(
        transaction: Transaction,
        type: ObjectType,
        row: Row,
        manager: Manager | null,
    ): Promise<void> {
        const { managerObject, managerName } = SourcePass.#managed(type, row);
        const isSame =
            managerName === (manager?.name ?? null) &&
            canonicalize(managerObject) === canonicalize(manager?.object ?? null);
        if (!isSame) {
            const { detachedFields, ...columns } = Manager.values(manager);
            await transaction.write({
                table: type.table,
                before: row,
                after: {
                    ...row,
                    ...columns,
                    // keep what a person detached while the object is managed
                    ...(manager === null ? { detachedFields } : {}),
                    revision: REVISION.parse(row["revision"]) + 1,
                },
            });
        }
    }

    /** Read the values of an object with its texts, which its row does not have. */
    async #values(transaction: Transaction, type: ObjectType, row: Row): Promise<JsonObject> {
        return await objectValues(transaction, type, row, this.#row.scope);
    }

    /**
     * Name the source as the manager of the fields that a record's object has from it.
     *
     * It has this package's installation and the app's package, a pair no stack has.
     * So the stacks of neither one remove the object as undeclared.
     */
    #manager({ recordId, values, entry }: SourceObject, followed: FollowedSource): Manager {
        // leave people what the provider changes too
        const writable = new Set(followed.fields(entry));
        const isDeletable = followed.methods.remove !== undefined && entry.isRemovable;

        return Manager.schema.parse({
            installationId: this.#store.as(source).subject.id,
            packageId: this.#parent.package.id,
            name: recordId,
            object: {
                id: this.#row.id,
                fields: Object.keys(values).filter((name) => !writable.has(name)),
                isDeletable,
            },
        });
    }

    /** Act for the person through the app, within what both may do now. */
    async #authorize(transaction: Transaction): Promise<AccessContext> {
        // stop where a person decided anew about the source, or the object that it fills went
        const { scope, delegator, parent } = this.#row;
        const filled = await this.#read(transaction, this.#parent, parent.id);
        const isStopped = filled === undefined || isTrashed(filled);
        if (isStopped || !(await this.#isCurrent(transaction))) {
            throw unavailable("Missing");
        }

        // read what the space lets the app do for people
        const { now: at } = this.#reconciliation;
        const delegate = this.#store.as(this.#parent, at).subject;
        const grant = await Grant.find(
            transaction.view(),
            { delegator: principal.space.reference(Scope.universe.id, scope), delegate },
            at,
            "actors",
        );
        if (grant === undefined) {
            throw unavailable("Forbidden");
        }

        // require the person to write in the parent
        const subject = Subject.parse(delegator);
        const caller = AccessContext.of(
            Grant.caller({ subject, actors: [delegate] }, [grant], at),
            at,
        );
        const authorization = await this.#store.authorizeHere(transaction, scope, caller);
        const { isAllowed } = await authorization.check(
            this.#parent.permission("write"),
            ObjectReference.parse(parent),
        );
        if (!isAllowed) {
            throw unavailable("Forbidden");
        }

        return caller;
    }

    /** Run an object's calls as the caller, the object managed by the source. */
    async #mutate(
        transaction: Transaction,
        caller: AccessContext,
        manager: Manager,
        calls: readonly Call[],
    ): Promise<void> {
        const { scope } = this.#row;
        const mutation = { id: RequestId.create(this.#store.environment), calls };
        await this.#store.mutate(caller, mutation, { transaction, scope, manager });
    }

    /** Read some of the source's records as they last were. */
    async #records(named: string[], transaction: Transaction): Promise<readonly SourceRecord[]> {
        const { id, scope } = this.#row;
        const given = named.map((each) => sourceRecord.identifier(each));

        return await transaction
            .view()
            .read(sourceRecord.table)
            .findMany({ where: { scope, source: { id }, id: { in: given } } });
    }

    /** Read the records that changed here and may be sent, the oldest change first. */
    async #changedRecords(
        limit: number,
        transaction?: Transaction,
    ): Promise<readonly SourceRecord[]> {
        const { id, scope } = this.#row;
        const view = transaction?.view() ?? this.#store.database.snapshot();

        return await view.read(sourceRecord.table).findMany({
            where: {
                scope,
                source: { id },
                changedAt: { isNotNull: true },
            },
            orderBy: { changedAt: "asc", id: "asc" },
            limit,
        });
    }

    /** Find the objects that some records fill, by the rows of the records. */
    async #objects(recordIds: readonly string[]): Promise<MadeObjects> {
        // read the rows of the records
        const { table } = sourceRecord;
        const given = recordIds.map((each) => sourceRecord.identifier(each));
        const rows = await this.#store.database
            .select({ id: table.id, parentId: table.parentId })
            .from(table)
            .where(and(eq(table.sourceId, this.#row.id), inArray(table.id, given)));

        return new Map(rows.map(({ id, parentId }) => [id, parentId]));
    }

    /** Refer to the record of an object, absent while the provider does not have it. */
    async #recordOf(transaction: Transaction, id: string): Promise<RecordKey | undefined> {
        const { id: sourceId, scope } = this.#row;
        const found = await transaction
            .view()
            .read(sourceRecord.table)
            .findFirst({ where: { scope, source: { id: sourceId }, parent: { id } } });

        return found === undefined || found.values === null || found.goneAt !== null
            ? undefined
            : { $record: found.record, key: found.key };
    }

    /** Read the source's records without their values, all of them or those with some keys. */
    async #rows(keys?: readonly string[]): Promise<readonly RecordRow[]> {
        // read a few columns, about 2 MB for 10,000 events in place of 20 MB
        const { table } = sourceRecord;
        const { id: sourceId } = this.#row;
        const rows = await this.#store.database
            .select({
                id: table.id,
                scope: table.scope,
                key: table.key,
                changedAt: table.changedAt,
                goneAt: table.goneAt,
                packageId: table.parentPackageId,
                type: table.parentType,
                parentId: table.parentId,
            })
            .from(table)
            .where(
                and(
                    eq(table.sourceId, sourceId),
                    // leave out an object that the provider does not have yet
                    isNotNull(table.values),
                    ...(keys === undefined ? [] : [inArray(table.key, [...keys])]),
                ),
            );

        return rows.map(({ packageId, type, parentId, ...row }) => ({
            ...row,
            parent: ObjectReference.parse({ packageId, type, scope: row.scope, id: parentId }),
        }));
    }

    /** Read an object's row, one in the trash too. */
    async #read(transaction: Transaction, type: ObjectType, id: string): Promise<Row | undefined> {
        const row = await transaction
            .view()
            .read(type.table)
            .findFirst({ where: { id, scope: this.#row.scope } });

        return row === undefined ? undefined : Row.parse(row);
    }

    /** Record why a pass failed, waiting as long again as it has failed for that reason. */
    async #fail(problem: SourceProblem): Promise<void> {
        // count from the first pass that failed so
        const { now: at } = this.#reconciliation;
        const last = this.#failure();
        const since = last?.reason === problem ? last.changedAt : at;

        // read again after that time
        await this.#observe(
            { status: "false", reason: problem },
            { dueAt: at + interval(at - since) },
        );
    }

    /** Read why the pass before failed, absent where a person changed the source since. */
    #failure(): Condition | undefined {
        const { conditions, generation } = this.#row;
        const last = conditions[SYNCED_CONDITION];

        return last?.status === "false" && last.observedGeneration === generation
            ? last
            : undefined;
    }

    /** Record a decision and the fields a pass found, at the source's generation. */
    async #observe(
        decision:
            | { readonly status: "true" | "false" | "unknown"; readonly reason: SourceReason }
            | undefined,
        fields: Partial<
            Pick<Source, "acceptedAt" | "cursor" | "refused" | "title" | "readAt" | "dueAt">
        >,
        transaction?: Transaction,
    ): Promise<void> {
        const report = {
            ...(decision === undefined ? {} : { decision: { ...decision, message: "" } }),
            fields,
        };
        await this.#reconciliation.mutate(
            [Report.call(source, this.#row, report, SYNCED_CONDITION)],
            transaction === undefined ? {} : { transaction },
        );
    }

    /** Read the problem a failure is for the person, absent for a failure of the platform. */
    static #problemOf(error: unknown): SourceProblem | undefined {
        // take a problem found here
        if (BridgeError.is(error, "SOURCE_UNAVAILABLE")) {
            return error.data.problem;
        }
        // take an entry that does not fit
        else if (BridgeError.is(error, "ENTRY_INVALID")) {
            return "Invalid";
        }
        // take a write the person may not do
        else if (Failure.of(error).code === "FORBIDDEN") {
            return "Forbidden";
        } else {
            return undefined;
        }
    }
}

/** Split what one pass writes into the steps of its transactions. */
function* steps<Each>(all: readonly Each[]): Generator<readonly Each[]> {
    for (let start = 0; start < all.length; start += STEP_RECORDS) {
        yield all.slice(start, start + STEP_RECORDS);
    }
}

/** List the identifiers of the rows that have some records. */
function ids(step: readonly SourceObject[]): string[] {
    return step.map(({ recordId }) => recordId);
}

/** Read how long to wait, within the limits. */
function interval(asked: number | null): number {
    return Math.min(Math.max(asked ?? INTERVAL, SHORTEST_INTERVAL), LONGEST_INTERVAL);
}
