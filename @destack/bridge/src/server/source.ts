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
import type { SourceProblem } from "../object/problem.ts";
import {
    SHORTEST_INTERVAL,
    type Source,
    source,
    type SourceCause,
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

/** The problem that a sign-in solves. */
const UNAUTHORIZED: SourceProblem = "Unauthorized";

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
                        await requireInstallation(call, definition);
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
                    await requireInstallation(call, definition);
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
                    await requireInstallation(call, call.target.definition);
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
                    // wake it as the source, which decides again on the row it writes
                    if (wakeOf(call.target, "poll", call.now) !== undefined) {
                        const { store } = call.execution;
                        const mutation = {
                            id: RequestId.create(store.environment),
                            calls: [
                                source.call("wake", {
                                    ...source.target(call.target),
                                    cause: "poll",
                                }),
                            ],
                        };
                        const { scope } = call;
                        await store.mutate(store.as(source, call.now), mutation, { scope });
                    }

                    return {};
                },
                handle: async (call) => await Promise.resolve(call.prepared),
            },
            wake: {
                handle: async (call) => {
                    // write what it changes
                    const { target } = call;
                    const fields = wakeOf(target, call.input.cause, call.now);
                    if (fields !== undefined) {
                        await call.mutate(call.self, [
                            Report.call(source, target, { fields }, SYNCED_CONDITION),
                        ]);
                    }

                    return target;
                },
            },
            preview: {
                authorize: async (call) => {
                    await requireInstallation(call, call.input.definition);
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
                    const { root, records, unreadable, next } = call.prepared;

                    return { root, records, unreadable, hasMore: next.kind === "page" };
                },
            },
        },
        controllers: [
            {
                // list again with each new release of an app or a bridge
                name: "renew",
                by: ["id"],
                for: { table: installation.table, column: "id" },
                reads: [
                    {
                        table: installation.table,
                        fields: ["currentId"],
                        on: { id: "id" },
                        isObserving: true,
                    },
                ],
                keys: "changed",
                reconcile: async ({ key, now: dueAt, database, mutate }) => {
                    // find the installation, skipping the key of a source
                    if (!installation.identifies(key)) {
                        return;
                    }
                    const view = database.snapshot();
                    const updated = await view
                        .read(installation.table)
                        .findFirst({ where: { id: installation.identifier(key) } });
                    if (updated === undefined) {
                        return;
                    }

                    // find the active sources that read with its package
                    const { packageId } = updated;
                    const scope = schema.identifier("space").parse(updated.scope);
                    const sources = await view.read(source.table).findMany({
                        where: { scope, endedAt: { isNull: true } },
                    });
                    const outdated = sources.filter(({ definition, collection }) =>
                        [definition, collection].some((each) => each.packageId === packageId),
                    );

                    // list them now, and try a refused watch again
                    const calls = outdated.map((row) => {
                        const isRefused = row.watch !== null && row.watch.state === null;
                        const fields = {
                            dueAt: Math.min(row.dueAt ?? dueAt, dueAt),
                            ...(isRefused ? { watch: null } : {}),
                        };

                        return Report.call(source, row, { fields }, SYNCED_CONDITION);
                    });
                    if (calls.length > 0) {
                        await mutate(calls);
                    }
                },
            },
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

/** Find when a poll lists a source. */
function pollAt(row: Source, time: number): number {
    // try a refused source once in each interval, for all its open views together
    const { readAt, loan: lent, watch } = row;
    if (isUnauthorized(row)) {
        return time + POLL_INTERVAL;
    }

    // wait longer for a public file, and for a provider that reports
    const reported = SourceWatch.isLive(watch, time) ? WAKE_INTERVAL : POLL_INTERVAL;
    const wait = lent === null ? SHORTEST_INTERVAL : reported;

    return readAt === null ? time : Math.max(time, readAt + wait);
}

/** Read what waking a source changes, undefined for nothing. */
function wakeOf(
    row: Source,
    cause: SourceCause,
    time: number,
): Partial<Pick<Source, "dueAt" | "wokenAt">> | undefined {
    // find whether it lists the source earlier than planned
    const { dueAt, endedAt, suspendedAt } = row;
    const at = cause === "poll" ? pollAt(row, time) : cause === "report" ? wakeAt(row, time) : time;
    const isEarlier = dueAt === null || dueAt > at;
    const isStopped = endedAt !== null || suspendedAt !== null;
    const isFailing = row.conditions[SYNCED_CONDITION]?.status === "false";
    const isRetried = isUnauthorized(row) && cause !== "report";

    // leave a stopped source, and one with another problem to its own next try
    if (isStopped || (isFailing && !isRetried && isEarlier)) {
        return undefined;
    }
    // bring the listing forward, noting a report
    else if (isEarlier) {
        return cause === "poll" ? { dueAt: at } : { dueAt: at, wokenAt: time };
    }
    // note a report during a listing
    else {
        return cause !== "poll" && dueAt <= time ? { wokenAt: time } : undefined;
    }
}

/** Report whether a source waits for a sign-in to its account. */
export function isUnauthorized({ loan: lent, conditions }: Source): boolean {
    return lent !== null && conditions[SYNCED_CONDITION]?.reason === UNAUTHORIZED;
}

/** Require the app of a source or a reader of its installation, and the target. */
async function requireReader(
    call: MethodCallOf<typeof source, "providers" | "bridges", unknown>,
): Promise<void> {
    // require the app or a reader
    const follower = await Provider.installation(call, call.input.definition);
    const isReader =
        follower !== undefined &&
        (await call.check(installation.permission("read"), follower)).isAllowed;
    if (!isReader) {
        await requireInstallation(call, call.input.definition);
    }

    // require the parent, or the creation of one
    await requireTarget(call);
}

/** Refuse a source of another installation. */
async function requireInstallation(
    call: Pick<MethodCall, "read" | "scope" | "caller">,
    definition: DeclarationReference,
): Promise<void> {
    const follower = await Provider.installation(call, definition);
    if (!Provider.isFrom(call.caller, follower)) {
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
            query: (request) => call.queryRemote(request, { scope: lent.scope, object: loan }),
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
