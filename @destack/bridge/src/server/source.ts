import { AccessContext, Grant, Manager, type ManagerColumns, principal } from "@destack/access";
import { and, eq, inArray, now, Row, Table } from "@destack/db";
import type { Transaction } from "@destack/db/database";
import type { Clock, Network } from "@destack/environment";
import { Failure } from "@destack/error";
import { installation } from "@destack/installation/object";
import {
    Chunk,
    type Condition,
    InputSchema,
    type MethodCallOf,
    type ObjectReconciliation,
    type ObjectServer,
    type ObjectType,
    SYNCED,
    textChunk,
    TextSpan,
} from "@destack/object";
import { Markdown } from "@destack/object/markdown";
import type { ObjectStore } from "@destack/object/server";
import type { ServerContext } from "@destack/object/workload";
import { DeclarationReference } from "@destack/package/declare";
import {
    canonicalize,
    Identifier,
    type JsonObject,
    JsonValue,
    present,
    schema,
} from "@destack/schema";
import { type Call, ObjectReference, RequestId, Scope, Subject } from "@destack/sync";
import {
    COLLECTION_KIND,
    type Entry,
    FETCH,
    Listing,
    type ListInput,
    ProviderRequest,
    type ProviderResponse,
} from "../declare/collection.ts";
import { SOURCE_KIND, SourceDescription } from "../declare/source.ts";
import { BridgeError } from "../error/error.ts";
import { SourceProblem } from "../object/problem.ts";
import {
    LOADING,
    type Source,
    source,
    type SourceReason,
    SYNCED_CONDITION,
} from "../object/source.ts";
import { type SourceRecord, sourceRecord } from "../object/source-record.ts";
import { PublicFile } from "../public/file.ts";
import { type SourceObject, SourceMapping } from "./mapping.ts";

/** The records written in one transaction: about 200 KB of rows and audit at 2 KB each. */
const STEP_RECORDS = 100;

/** The records a source may lose at once without asking, a small calendar's worth. */
const FEW_RECORDS = 10;

/** The most pages of one listing: half a million entries at 500 a page. */
const MAX_PAGES = 1000;

/** The shortest time between two reads: a public file changes a few times a day. */
const SHORTEST_INTERVAL = 15 * 60_000;

/** The time between two reads of a source whose provider asks for none. */
const INTERVAL = 60 * 60_000;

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
    /** Run the code of a bridge once. */
    readonly run: NonNullable<ServerContext["run"]>;
}

/** Serve sources: each read once due, its objects kept equal to the provider's records. */
export function sourceServer(environment: SourceEnvironment): ObjectServer<typeof source> {
    return {
        methods: {
            follow: {
                handle: async (call, next) => {
                    // create one that is due
                    const address = PublicFile.address(call.input.address);
                    const known = await findFollowed(call, address);
                    if (known === undefined) {
                        const title = new URL(address).hostname;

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
            accept: (call) => call.update({ acceptedAt: call.now, dueAt: call.now }),
            connect: (call) => call.update({ delegator: call.caller.subject, dueAt: call.now }),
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
            collections: (call) => collectionsOf(call),
            preview: {
                prepare: async ({ input: { collection, address, values } }) =>
                    await list(environment, collection, {
                        address: PublicFile.address(address),
                        cursor: null,
                        values,
                    }),
                handle: async (call) => {
                    const { root, changed, hasMore } = call.prepared;

                    return { root, entries: changed, hasMore };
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

/** List the installed collections of the records that an app's source takes. */
async function collectionsOf(
    call: MethodCallOf<typeof source, "collections">,
): Promise<{ readonly collections: DeclarationReference[] }> {
    // read the records the app takes
    const { definition } = call.input;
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
    const collections: DeclarationReference[] = [];
    for (const packageId of new Set(installed.map((each) => each.packageId))) {
        for (const { name, description } of await call.declarations(COLLECTION_KIND, packageId)) {
            if (taken.has(DeclarationReference.key(description.record))) {
                collections.push({ packageId, name });
            }
        }
    }

    return { collections };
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
): Promise<Listing> {
    // send the code's requests to the followed host alone, noting what fails one
    let problem: SourceProblem | undefined;
    const { host } = new URL(input.address);
    const fetch = async (sent: JsonObject, signal: AbortSignal): Promise<ProviderResponse> => {
        // require the followed host
        const { url, headers = {} } = ProviderRequest.parse(sent);
        if (URL.parse(url)?.host !== host) {
            throw BridgeError.of("ADDRESS_INVALID", `address is invalid: must be on '${host}'`);
        }
        problem = "Unreachable";
        try {
            const request = new Request(url, { headers, signal });
            const response = await PublicFile.fetch(url, request, environment);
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
    try {
        const exported = { subpath: `./collection/${collection.name}.handler`, name: "list" };
        const asked = { address: input.address, cursor: input.cursor, values: input.values };

        return Listing.parse(
            await environment.run(collection.packageId, exported, [asked], { [FETCH]: fetch }),
        );
    } catch (error) {
        const own = Failure.of(error).code === "NOT_FOUND" ? "Uninstalled" : "Invalid";
        throw unavailable(problem ?? own, error);
    }
}

/** Read what a provider's status means for the person, absent for an answer. */
function problemOf(status: number): SourceProblem | undefined {
    // a provider that cannot answer now
    if (status >= 500 || status === 429) {
        return "Unreachable";
    }
    // one that refuses
    else if (status === 401 || status === 403) {
        return "Unauthorized";
    }
    // one that has nothing there
    else if (status === 404 || status === 410) {
        return "Missing";
    } else {
        return undefined;
    }
}

/** Create the failure of a source for a reason that the person sees. */
function unavailable(problem: SourceProblem, cause?: unknown): Error {
    const message = `source is unavailable: '${problem}'`;

    return BridgeError.of("SOURCE_UNAVAILABLE", message, { data: { problem }, cause });
}

/** A source's record without its values. */
type RecordRow = Pick<SourceRecord, "id" | "scope" | "key" | "parent" | "goneAt">;

/** What a listing left once its entries are written. */
interface ListingResult extends Pick<Listing, "cursor" | "interval"> {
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
    }

    /** Write what changed, or record why not. */
    async run(): Promise<void> {
        // leave the objects of an ended source to the space
        if (this.#row.endedAt !== null) {
            await this.#leave();

            return;
        }

        // end with the object it fills, and look again later while that is in the trash
        const parent = await this.#store.database.commit((transaction) =>
            this.#read(transaction, this.#parent, this.#row.parent.id),
        );
        const { now: at } = this.#reconciliation;
        if (parent === undefined) {
            return;
        } else if (isTrashed(parent)) {
            await this.#observe(undefined, { dueAt: at + SHORTEST_INTERVAL });

            return;
        }

        // write what changed, recording a problem the person can do something about
        try {
            await this.#synchronize(parent);
        } catch (error) {
            const problem = SourcePass.#problemOf(error);
            if (problem === undefined) {
                throw error;
            }
            await this.#fail(problem);

            // report what only the bridge or the app can correct
            if (problem === "Invalid") {
                this.#store.instruments.captureException(error);
            }
        }
    }

    /** Write what the provider changed since the last pass. */
    async #synchronize(parent: Row): Promise<void> {
        // check the person's access, and say that a first pass runs
        await this.#store.database.commit((transaction) => this.#authorize(transaction));
        const { readAt } = this.#row;
        const mapping = await this.#mapping();
        if (readAt === null && this.#failure() === undefined) {
            await this.#observe({ status: "unknown", reason: LOADING }, {});
        }

        // note the cursor last
        const values = Table.json(this.#parent.table, parent);
        const { cursor, interval: asked, isWaiting } = await this.#receive(mapping, values);
        const { now: at } = this.#reconciliation;
        await this.#observe(
            { status: "true", reason: SYNCED },
            {
                // read everything again where an entry waits for one that no listing since had
                cursor: isWaiting ? null : cursor,
                readAt: at,
                dueAt: at + (isWaiting ? SHORTEST_INTERVAL : interval(asked)),
                acceptedAt: null,
            },
        );
    }

    /** Read every page the provider has since the last pass, writing the entries of each. */
    async #receive(mapping: SourceMapping, values: JsonObject): Promise<ListingResult> {
        // write the entries of each page before the next, an early one waiting for what it needs
        const { address, collection } = this.#row;
        const listed = new Set<string>();
        const early: SourceObject[] = [];
        let { cursor } = this.#row;
        const cursors = new Set([cursor]);
        let page: Listing;
        do {
            page = await list(this.#environment, collection, { address, cursor, values });
            for (const { key } of page.changed) {
                listed.add(key);
            }
            await this.#remove(await this.#gone(page, listed));
            early.push(...(await this.#writeAll(await this.#map(mapping, page.changed), mapping)));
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
            waiting = await this.#writeAll(waiting, mapping);
        } while (waiting.length < count);

        // refuse one that needs what a listing of everything does not have
        const [first] = waiting;
        const isWhole = page.gone === "unseen" || this.#row.cursor === null;
        if (first !== undefined && isWhole) {
            throw BridgeError.of(
                "ENTRY_INVALID",
                `entry '${first.entry.key}' is invalid: needs an entry that the listing does not have`,
            );
        }

        return { cursor, interval: page.interval, isWaiting: first !== undefined };
    }

    /** Write entries a step at a time, answering those that need an object not here yet. */
    async #writeAll(
        entries: readonly SourceObject[],
        mapping: SourceMapping,
    ): Promise<readonly SourceObject[]> {
        const waiting: SourceObject[] = [];
        for (const step of steps(entries)) {
            waiting.push(...(await this.#write(step, mapping)));
        }

        return waiting;
    }

    /** Read how the app's running release maps the records. */
    async #mapping(): Promise<SourceMapping> {
        // find the declaration in the app the space runs
        const { definition, scope, id } = this.#row;
        const { release, database, environment } = this.#store;
        const open = present(release, "the releases of the store");
        const build = await open(database.snapshot(), scope, definition.packageId);
        const declared = (await build?.declarations())?.find(
            ({ kind, name }) => kind === SOURCE_KIND.name && name === definition.name,
        );
        if (declared === undefined) {
            throw unavailable("Uninstalled");
        }

        return new SourceMapping({
            description: SourceDescription.parse(declared.description),
            source: { id, scope },
            requireType: (reference) => this.#requireType(reference),
            crypto: environment.crypto,
        });
    }

    /** Require an object type of the app whose object the source fills. */
    #requireType(reference: ObjectType["typeReference"]): ObjectType {
        if (reference.packageId !== this.#parent.package.id) {
            throw BridgeError.of(
                "ENTRY_INVALID",
                `type ${reference.type} is invalid: must be of the parent's package`,
            );
        }

        return this.#store.requireType(reference);
    }

    /** Map a step of entries, refusing two with one key. */
    async #map(mapping: SourceMapping, step: readonly Entry[]): Promise<readonly SourceObject[]> {
        // map each entry, leaving out a record the app does not list
        const mapped = await Promise.all(step.map((entry) => mapping.map(entry)));
        const known = mapped.filter((each) => each !== undefined);
        if (new Set(known.map(({ recordId }) => recordId)).size < known.length) {
            throw BridgeError.of("ENTRY_INVALID", "listing is invalid: two entries have one key");
        }

        return known;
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

    /** Write a step of records to their objects as the person, answering those that wait. */
    async #write(
        step: readonly SourceObject[],
        mapping: SourceMapping,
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
                const { values } = mapped.entry;
                const isSame =
                    record !== undefined && canonicalize(record.values) === canonicalize(values);
                const isBack = record !== undefined && record.goneAt !== null;
                if (isSame && !isBack && this.#row.readAt !== null) {
                    continue;
                }
                const last =
                    record === undefined
                        ? undefined
                        : await mapping.objectValues(record.record, record.values);
                if (!(await this.#hasRequirements(transaction, mapped))) {
                    waiting.push(mapped);
                    continue;
                }
                const isWritten = await this.#writeObject(transaction, caller, mapped, last);

                // note the record, unless its object is the space's own
                if (isWritten && (!isSame || isBack)) {
                    notes.push(this.#note(mapped, record));
                }
            }
            await this.#reconciliation.mutate(notes, { transaction });

            return waiting;
        });
    }

    /** Describe the call that notes a record as the provider has it now. */
    #note(mapped: SourceObject, record: SourceRecord | undefined): Call {
        const { entry, type, id, recordId } = mapped;
        const { scope } = this.#row;

        return record === undefined
            ? sourceRecord.call("create", {
                  ...sourceRecord.in(scope),
                  id: sourceRecord.identifier(recordId),
                  parent: type.reference(scope, id),
                  source: source.reference(scope, this.#row.id),
                  record: entry.record,
                  key: entry.key,
                  values: entry.values,
              })
            : sourceRecord.call("update", {
                  ...sourceRecord.target(record),
                  values: entry.values,
                  goneAt: null,
              });
    }

    /** Create an object or change what its record changed, answering whether the source has it. */
    async #writeObject(
        transaction: Transaction,
        caller: AccessContext,
        mapped: SourceObject,
        last: JsonObject | undefined,
    ): Promise<boolean> {
        // create a new one below its parent, once what it needs exists
        const { type, id, recordId, values, parentId } = mapped;
        const manager = this.#manager(mapped);
        const target = { ...type.in(this.#row.scope), id };
        const row = await this.#read(transaction, type, id);
        if (row === undefined) {
            const parent = { id: parentId ?? this.#row.parent.id };
            await this.#mutate(transaction, caller, manager, [
                type.call("create", { ...values, ...target, parent }),
            ]);

            return true;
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

            return false;
        } else if (!isOwn && columns.managerInstallationId !== null) {
            return false;
        }

        // take back one nobody changed since the source ended, and leave any other
        if (!isOwn) {
            const isUntouched =
                !isTrashed(row) && (await this.#isUntouched(transaction, type, row, last));
            if (!isUntouched) {
                return false;
            }
        }
        await this.#manage(transaction, type, row, manager);

        // bring one back from the trash, then change its fields and its texts
        const { detachedFields } = columns;
        const differs = Object.entries(values).filter(
            ([name, value]) =>
                !detachedFields.includes(name) &&
                canonicalize(value ?? null) !== canonicalize(last[name] ?? null),
        );
        const updatable = InputSchema.fields(type.input("update")).shape;
        const changed = differs.filter(([name]) => Object.hasOwn(updatable, name));
        const texts = differs.filter(([name]) => type.text.includes(name));
        const calls = [
            ...(isTrashed(row) ? [type.call("restore", target)] : []),
            ...(changed.length === 0
                ? []
                : [type.call("update", { ...target, ...Object.fromEntries(changed) })]),
            ...texts.map(([field, text]) =>
                type.call("replace", {
                    ...target,
                    field,
                    text: present(text, `the text of '${field}'`),
                    run: Identifier.create(textChunk.identity, this.#store.environment),
                }),
            ),
        ];
        if (calls.length > 0) {
            await this.#mutate(transaction, caller, manager, calls);
        }

        return true;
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
                    const parentId = row?.["parentId"];
                    const isBelow = typeof parentId === "string" && below.has(parentId);
                    if (row === undefined || isTrashed(row) || isBelow) {
                        continue;
                    }

                    // leave one that became the space's own
                    const columns = SourcePass.#managed(type, row);
                    const manager = Manager.isManaged(columns) ? Manager.read(columns) : null;
                    if (manager === null) {
                        continue;
                    }

                    // delete it as its manager
                    const target = { ...type.in(this.#row.scope), id: record.parent.id };
                    await this.#mutate(transaction, caller, manager, [type.call("delete", target)]);
                }

                // note them gone, keeping what they were for their return
                const { now: goneAt } = this.#reconciliation;
                const notes = step.map((record) =>
                    sourceRecord.call("update", { ...sourceRecord.target(record), goneAt }),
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

    /** Report whether an object still has the values and texts its record gave it. */
    async #isUntouched(
        transaction: Transaction,
        type: ObjectType,
        row: Row,
        last: JsonObject,
    ): Promise<boolean> {
        // read the texts, which the object's row does not have
        const { scope } = this.#row;
        const id = schema.string().parse(row["id"]);
        const texts = await Chunk.texts(transaction.view(), type, scope, id, []);
        const values = { ...Table.json(type.table, row), ...texts };

        // compare a text by what it says, and any other value as it is
        return Object.entries(last).every(([name, value]) => {
            const written = JsonValue.of(values[name] ?? null);

            return type.text.includes(name)
                ? markdownOf(type, name, written) === markdownOf(type, name, value ?? null)
                : canonicalize(written) === canonicalize(value ?? null);
        });
    }

    /**
     * Name the source as the manager of the fields that a record's object has from it.
     *
     * It has this package's installation and the app's package, a pair no stack has.
     * So the stacks of neither one remove the object as undeclared.
     */
    #manager({ recordId, values }: SourceObject): Manager {
        return Manager.schema.parse({
            installationId: this.#store.as(source).subject.id,
            packageId: this.#parent.package.id,
            name: recordId,
            object: { id: this.#row.id, fields: Object.keys(values), isDeletable: false },
        });
    }

    /** Act for the person through the app, within what both may do now. */
    async #authorize(transaction: Transaction): Promise<AccessContext> {
        // read what the space lets the app do for people
        const { scope, delegator, parent } = this.#row;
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
                goneAt: table.goneAt,
                packageId: table.parentPackageId,
                type: table.parentType,
                parentId: table.parentId,
            })
            .from(table)
            .where(
                and(
                    eq(table.sourceId, sourceId),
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
        fields: Partial<Pick<Source, "acceptedAt" | "cursor" | "readAt" | "dueAt">>,
    ): Promise<void> {
        await this.#reconciliation.observe(source, this.#row, {
            ...(decision === undefined ? {} : { decision: { ...decision, message: "" } }),
            fields,
        });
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

/** Write a text of an object as Markdown, the same for the same content. */
function markdownOf(type: ObjectType, name: string, text: JsonValue): string {
    const format = present(type.fields[name]?.textSchema, `the text of '${name}'`);

    return Markdown.stringify(format.nest(schema.array(TextSpan).parse(text)));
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

/** Report whether a row is in the trash. */
function isTrashed(row: Row): boolean {
    return row["deletedAt"] !== null && row["deletedAt"] !== undefined;
}
