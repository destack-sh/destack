import { loan } from "@destack/connection/object";
import { now, Table } from "@destack/db";
import type { MethodCall, MethodCallOf, ObjectServer } from "@destack/object";
import type { DeclarationReference } from "@destack/package/declare";
import { canonicalize, present, schema } from "@destack/schema";
import { installation } from "@destack/installation/object";
import { SOURCE_KIND } from "../declare/source.ts";
import { BridgeError } from "../error/error.ts";
import { type Source, source } from "../object/source.ts";
import { PublicFile } from "./file.ts";
import { unavailable } from "./problem.ts";
import { Provider, type ProviderEnvironment } from "./provider.ts";
import { SourceReconciliation } from "./reconciliation.ts";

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
            providers: {
                authorize: async (call) => {
                    // require the app, or a reader of its installation
                    const app = await Provider.app(call, call.input.definition);
                    const isReader =
                        app !== undefined &&
                        (await call.check(installation.permission("read"), app)).isAllowed;
                    if (!isReader) {
                        await requireApp(call, call.input.definition);
                    }
                    await requireTarget(call);
                },
                prepare: async (call) => ({ providers: await Provider.all(call) }),
                handle: async (call) => call.prepared,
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
                    const personId = call.caller.subject?.id;
                    const { account } = await environment.lease(
                        lent,
                        {
                            personId,
                            allows: (app) => Provider.isFrom(call.caller, app),
                            collection,
                            known: null,
                        },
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
    call: MethodCallOf<typeof source, "providers" | "preview", unknown>,
): Promise<void> {
    // require the parent
    const { parent, definition } = call.input;
    if (parent !== undefined) {
        await call.authorizeScoped(["parent"]);

        return;
    }

    // refuse a source without a type of its own app
    const declared = await call.declarations(SOURCE_KIND, definition.packageId);
    const found = declared.find(({ name }) => name === definition.name);
    if (found?.description.object.packageId !== definition.packageId) {
        throw unavailable("Forbidden");
    }

    // require the creation of the type
    await call.requireCreation(call.requireType(found.description.object));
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
