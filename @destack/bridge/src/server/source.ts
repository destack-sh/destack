import { loan } from "@destack/connection/object";
import { now, Table } from "@destack/db";
import type { MethodCallOf, ObjectServer } from "@destack/object";
import { canonicalize, present, schema } from "@destack/schema";
import { BridgeError } from "../error/error.ts";
import { type Source, source, SYNCED_CONDITION } from "../object/source.ts";
import { PublicFile } from "./file.ts";
import { Provider, type ProviderEnvironment } from "./provider.ts";
import { SHORTEST_INTERVAL, SourceReconciliation } from "./reconciliation.ts";

/** The shortest time between two polls of an open account. */
const POLL_INTERVAL = 30_000;

/** Serve sources, and synchronize each due source. */
export function sourceServer(environment: ProviderEnvironment): ObjectServer<typeof source> {
    return {
        methods: {
            follow: {
                handle: async (call, next) => {
                    // create a due source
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
            refresh: (call) => call.update({ dueAt: call.now }),
            poll: async (call) => {
                // find the next time of a poll
                const { readAt, dueAt, endedAt, suspendedAt, loan: lent } = call.target;
                const wait = lent === null ? SHORTEST_INTERVAL : POLL_INTERVAL;
                const at = readAt === null ? call.now : Math.max(call.now, readAt + wait);

                // skip due, stopped and failing sources
                const isDue = dueAt !== null && dueAt <= at;
                const isStopped = endedAt !== null || suspendedAt !== null;
                const isFailing = call.target.conditions[SYNCED_CONDITION]?.status === "false";

                return isDue || isStopped || isFailing
                    ? call.target
                    : await call.update({ dueAt: at });
            },
            prune: (call) => call.update({ prunedAt: call.now, dueAt: call.now }),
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
            unfollow: (call) => call.update({ endedAt: call.now, dueAt: call.now }),
            providers: {
                prepare: async (call) => ({ providers: await Provider.all(call) }),
                handle: async (call) => call.prepared,
            },
            preview: {
                prepare: async (call) => {
                    // read a public address
                    const { collection, address, values, loan: lent } = call.input;
                    if (lent === undefined) {
                        const file = PublicFile.address(address);
                        const provider = new Provider(environment, collection, file, undefined);

                        return await provider.preview(values);
                    }

                    // read with the caller's account
                    const personId = call.caller.subject?.id;
                    const { account } = await environment.lease(
                        lent,
                        { personId, collection },
                        {
                            query: (request) => call.query(call.self, request),
                            read: (table) => call.read(table),
                        },
                    );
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
