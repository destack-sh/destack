import { loan } from "@destack/connection/object";
import { now, Table } from "@destack/db";
import {
    type MethodCall,
    type MethodCallOf,
    type ObjectServer,
    type ObjectType,
    Report,
} from "@destack/object";
import type { DeclarationReference } from "@destack/package/declare";
import { canonicalize, present, schema } from "@destack/schema";
import { installation } from "@destack/installation/object";
import { ObjectReference, RequestId } from "@destack/sync";
import { SOURCE_KIND } from "../declare/source.ts";
import { BridgeError } from "../error/error.ts";
import {
    SHORTEST_INTERVAL,
    type Source,
    source,
    SourceWatch,
    SYNCED_CONDITION,
    WAKE_INTERVAL,
    wakeAt,
} from "../object/source.ts";
import { PublicFile } from "./file.ts";
import { unavailable } from "./problem.ts";
import { Provider, type ProviderEnvironment } from "./provider.ts";
import { SourceReconciliation } from "./reconciliation.ts";
import { isTrashed, readRow } from "./row.ts";

/** The shortest time between two polls of an open account. */
const POLL_INTERVAL = 30_000;

/** The identity of a created object. */
const Created = schema.looseObject({ scope: schema.string(), id: schema.string() });

/** Serve sources, and synchronize each due source. */
export function sourceServer(environment: ProviderEnvironment): ObjectServer<typeof source> {
    return {
        methods: {
            follow: {
                handle: async (call, next) => {
                    // require the app for an account, then create a due source
                    const { definition, loan: lent } = call.input;
                    if (lent !== undefined && lent !== null) {
                        await requireApp(call, definition);
                    }
                    const address =
                        lent === undefined || lent === null
                            ? PublicFile.address(call.input.address)
                            : call.input.address;
                    const known = await findFollowed(call, address);
                    if (known === undefined) {
                        const title =
                            lent === undefined || lent === null ? new URL(address).hostname : null;
                        const provider = (await Provider.find(call, call.input.collection)) ?? null;
                        const input = { ...call.input, address, title, provider, dueAt: call.now };

                        return await next(call.with({ input }));
                    }

                    // connect an ended source again for the caller
                    if (known.endedAt !== null) {
                        const target = source.target(known);
                        const again =
                            lent === undefined || lent === null
                                ? {}
                                : { loan: loan.reference(lent.scope, lent.id) };
                        await call.mutate(call.caller, [
                            source.call("connect", { ...target, ...again }),
                        ]);
                        const found = await findFollowed(call, address);

                        return present(found, "the source that follows again");
                    }

                    return known;
                },
            },
            add: {
                authorize: async (call) => {
                    const { definition } = call.input;
                    await requireApp(call, definition);
                    await call.requireCreation(await requireFilled(call, definition));
                },
                prepare: async (call) => {
                    // read the host of a public address
                    const { address, loan: lent } = call.input;
                    if (lent === undefined) {
                        const file = PublicFile.address(address);

                        return { address: file, title: new URL(file).hostname, subject: null };
                    }

                    // read the account
                    const { lent: account } = await leaseOf(call, lent, environment);

                    return { address, ...account };
                },
                handle: async (call) => {
                    // go on in the object that the same account filled before
                    const { definition, collection, values, loan: lent } = call.input;
                    const again = lent === undefined ? {} : { loan: lent };
                    const known = await findFilled(call);
                    if (known !== undefined) {
                        const isFailing = known.conditions[SYNCED_CONDITION]?.status === "false";
                        if (known.endedAt !== null || isFailing) {
                            await call.mutate(call.caller, [
                                source.call("connect", { ...source.target(known), ...again }),
                            ]);
                        }

                        return { object: ObjectReference.parse(known.parent) };
                    }

                    // create an object, and follow the address in it
                    const type = await requireFilled(call, definition);
                    const [row] = await call.mutate(call.caller, [
                        type.call("create", { ...type.in(call.scope), ...values }),
                    ]);
                    const created = Created.parse(row);
                    const object = type.reference(created.scope, created.id);
                    await call.mutate(call.caller, [
                        source.call("follow", {
                            ...source.in(call.scope),
                            parent: object,
                            definition,
                            collection,
                            address: call.prepared.address,
                            ...(lent === undefined
                                ? {}
                                : { loan: loan.reference(lent.scope, lent.id) }),
                        }),
                    ]);

                    return { object };
                },
            },
            connect: async (call) => {
                // require an account for an account source
                const { loan: lent = null } = call.input;
                const { id, loan: before } = call.target;
                if ((before === null) !== (lent === null)) {
                    const reader = before === null ? "a public address" : "an account";
                    throw BridgeError.of(
                        "SOURCE_INVALID",
                        `source '${id}' is invalid: must keep reading with '${reader}'`,
                    );
                }

                // require the app for an account
                if (lent !== null) {
                    await requireApp(call, call.target.definition);
                }

                // restart an ended source from the beginning
                const again = { endedAt: null, suspendedAt: null, cursor: null, readAt: null };
                const none = { listing: null, count: null };

                return await call.update({
                    delegator: call.caller.subject,
                    loan: lent && { ...lent, id: loan.identifier(lent.id) },
                    dueAt: call.now,
                    ...(call.target.endedAt === null ? {} : { ...again, ...none }),
                });
            },
            bridges: {
                authorize: requireReader,
                prepare: async (call) => ({ bridges: await Provider.bridges(call) }),
                handle: async (call) => await Promise.resolve(call.prepared),
            },
            providers: {
                authorize: requireReader,
                prepare: async (call) => ({ providers: await Provider.all(call) }),
                handle: async (call) => call.prepared,
            },
            poll: {
                prepare: async (call) => {
                    // leave a source that a poll does not list earlier
                    const at = pollAt(call.target, call.now);
                    if (at === undefined) {
                        return {};
                    }

                    // schedule it as the source
                    const { store } = call.execution;
                    const mutation = {
                        id: RequestId.create(store.environment),
                        calls: [
                            Report.call(
                                source,
                                call.target,
                                { fields: { dueAt: at } },
                                SYNCED_CONDITION,
                            ),
                        ],
                    };
                    await store.mutate(store.as(source, call.now), mutation, { scope: call.scope });

                    return {};
                },
                handle: async (call) => await Promise.resolve(call.prepared),
            },
            wake: {
                handle: async (call) => {
                    // skip a stopped or scheduled source
                    const { target } = call;
                    const { dueAt, endedAt, suspendedAt, conditions } = target;
                    const at = wakeAt(target, call.now);
                    const isStopped = endedAt !== null || suspendedAt !== null;
                    const isFailing = conditions[SYNCED_CONDITION]?.status === "false";
                    const isLater = dueAt === null || dueAt > at;
                    const isWaiting = dueAt !== null && dueAt > call.now && !isLater;
                    if (isStopped || isWaiting || (isFailing && isLater)) {
                        return target;
                    }

                    // note a report during a listing
                    const fields = { wokenAt: call.now, ...(isLater ? { dueAt: at } : {}) };
                    await call.mutate(call.self, [
                        Report.call(source, target, { fields }, SYNCED_CONDITION),
                    ]);

                    return target;
                },
            },
            preview: {
                authorize: async (call) => {
                    await requireApp(call, call.input.definition);
                    await requireTarget(call);
                },
                prepare: async (call) => {
                    // read a public address
                    const { collection, address, values, loan: lent } = call.input;
                    if (lent === undefined) {
                        const file = PublicFile.address(address);
                        const provider = new Provider(environment, collection, file, undefined);

                        return await provider.preview(values);
                    }

                    // read with the caller's account
                    const { account } = await leaseOf(call, lent, environment);
                    const provider = new Provider(environment, collection, address, account);

                    return await provider.preview(values);
                },
                handle: async (call) => {
                    const { root, records, refusals, hasMore } = call.prepared;

                    return { root, records, refusals, hasMore };
                },
            },
        },
        controllers: [
            {
                name: "synchronize",
                when: {
                    dueAt: { lte: now },
                    // synchronize ended sources that are suspended too
                    OR: [{ suspendedAt: { isNull: true } }, { endedAt: { isNotNull: true } }],
                },
                reconcile: async (reconciliation) => {
                    for (const row of reconciliation.rows) {
                        await new SourceReconciliation(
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

/** Find when a poll lists a source, undefined where it lists it no earlier. */
function pollAt(row: Source, time: number): number | undefined {
    // wait longer for a public file, and for a provider that reports
    const { readAt, dueAt, endedAt, suspendedAt, loan: lent, watch } = row;
    const reported = SourceWatch.isLive(watch, time) ? WAKE_INTERVAL : POLL_INTERVAL;
    const wait = lent === null ? SHORTEST_INTERVAL : reported;

    // find the next time of a poll
    const at = readAt === null ? time : Math.max(time, readAt + wait);

    // skip due, stopped and failing sources
    const isDue = dueAt !== null && dueAt <= at;
    const isStopped = endedAt !== null || suspendedAt !== null;
    const isFailing = row.conditions[SYNCED_CONDITION]?.status === "false";

    return isDue || isStopped || isFailing ? undefined : at;
}

/** Require the app of a source or a reader of its installation, and the target. */
async function requireReader(
    call: MethodCallOf<typeof source, "providers" | "bridges", unknown>,
): Promise<void> {
    // require the app or a reader
    const app = await Provider.app(call, call.input.definition);
    const isReader =
        app !== undefined && (await call.check(installation.permission("read"), app)).isAllowed;
    if (!isReader) {
        await requireApp(call, call.input.definition);
    }

    // require the parent, or the creation of one
    await requireTarget(call);
}

/** Refuse a source of another app. */
async function requireApp(
    call: Pick<MethodCall, "read" | "scope" | "caller">,
    definition: DeclarationReference,
): Promise<void> {
    const app = await Provider.app(call, definition);
    if (!Provider.isFrom(call.caller, app)) {
        throw unavailable("Forbidden");
    }
}

/** Require the parent of a source, else the creation of the object that it fills. */
async function requireTarget(
    call: MethodCallOf<typeof source, "providers" | "bridges" | "preview", unknown>,
): Promise<void> {
    // require the parent
    const { parent, definition } = call.input;
    if (parent !== undefined) {
        await call.authorizeScoped(["parent"]);

        return;
    }

    // require the creation of the type
    await call.requireCreation(await requireFilled(call, definition));
}

/** Read the type that an app's source fills, refusing one of another app. */
async function requireFilled(
    call: Pick<MethodCall, "declarations" | "requireType">,
    definition: DeclarationReference,
): Promise<ObjectType> {
    // find the declaration
    const declared = await call.declarations(SOURCE_KIND, definition.packageId);
    const found = declared.find(({ name }) => name === definition.name);
    if (found?.description.object.packageId !== definition.packageId) {
        throw unavailable("Forbidden");
    }

    return call.requireType(found.description.object);
}

/** Lease an account that the caller lends. */
async function leaseOf(
    call: MethodCallOf<typeof source, "add" | "preview", unknown>,
    lent: ObjectReference,
    environment: ProviderEnvironment,
) {
    return await environment.lease(
        lent,
        {
            personId: call.caller.subject?.id,
            allows: (app) => Provider.isFrom(call.caller, app),
            collection: call.input.collection,
            known: null,
        },
        {
            query: (request) => call.query(call.self, request),
            read: (table) => call.read(table),
        },
    );
}

/** Find the source that read an address with the same account, where the caller may write. */
async function findFilled(call: MethodCallOf<typeof source, "add">): Promise<Source | undefined> {
    // list the sources of the address and the account, the active ones first
    const { definition, collection, loan: lent } = call.input;
    const { address, ...account } = call.prepared;
    const scope = schema.identifier("space").parse(call.scope);
    const sources = await call.read(source.table).findMany({ where: { scope, address } });
    const asked = canonicalize([definition, collection]);
    const alike = sources
        .filter(
            (each) =>
                canonicalize([each.definition, each.collection]) === asked &&
                (each.title === null
                    ? each.loan?.id === lent?.id
                    : Provider.isSame({ subject: each.subject, title: each.title }, account)),
        )
        .toSorted((one, other) => (other.endedAt ?? Infinity) - (one.endedAt ?? Infinity) || 0);

    // take the first whose object the caller may change, outside the trash
    for (const each of alike) {
        const parent = ObjectReference.parse(each.parent);
        const type = call.requireType(parent);
        const row = await readRow(call.snapshot, type, parent.id);
        const isHere = row !== undefined && !isTrashed(row);
        if (isHere && (await call.check(type.permission("write"), parent)).isAllowed) {
            return each;
        }
    }

    return undefined;
}

/** Find an existing source for the same address and object. */
async function findFollowed(
    call: MethodCallOf<typeof source, "follow">,
    address: string,
): Promise<Source | undefined> {
    // compare the declarations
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
