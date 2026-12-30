import { ReleaseTypes, type SpaceDatabase } from "../space/database.ts";
import { abortable, waitAborted } from "@destack/environment";
import {
    and,
    Condition,
    desc,
    eq,
    inArray,
    isNull,
    lt,
    or,
    sql,
    type SQL,
    Table,
    TABLE,
    type TableCondition,
    type TableState,
} from "@destack/db";
import {
    type BlobStore,
    type DatabaseConnection,
    DatabaseHandle,
    type Controller,
    type Projection,
    type Snapshot,
    type Transaction,
} from "@destack/db/database";
import { appliedDigests, type ProviderIndex } from "../resource/resource.ts";
import {
    type SpaceProvider,
    Database,
    build,
    restore,
    Restore,
    snapshot,
    SPACE_PROVIDER,
    transfer,
    type Transfer,
    type Fence,
} from "@destack/installation/object";
import { RequestId, type Call, Scope, Subject } from "@destack/sync";
import { Replica } from "@destack/sync/dataflow";
import { placement, Placement, type space } from "@destack/account/object";
import { TransferReplica } from "./replica.ts";
import { stopInstances } from "../installation/deployment.ts";
import {
    machineBound,
    type HandoffOptions,
    type TransferHandoff,
    SourceHandoff,
} from "./handoff.ts";
import type { Runtime } from "../runtime/index.ts";
import {
    type Digest,
    type Identifier,
    type UuidEnvironment,
    present,
    schema,
} from "@destack/schema";
import type { IdentityKeystore } from "@destack/account/identity";
import {
    type ObjectServer,
    type Resource,
    ResourceState,
    type ResourceType,
    type SettlementContext,
} from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { type ResourceId, ResourceRecord } from "@destack/resource";
import { Recipient } from "@destack/identity";
import { AccessContext, Caller, principal } from "@destack/access";
import type { BuildStore } from "@destack/build/store";
import { TelemetryScope } from "@destack/telemetry";
import { InstallationError } from "@destack/installation/error";
import { ObjectRemote } from "@destack/object/client";

/** The spaces a machine receives at once. */
const TRANSFER_CONCURRENCY = 4;

/** What a machine moves spaces with: the sources' handoffs, providers and store. */
export interface TransferOptions {
    /** The machine serving the spaces. */
    readonly machine: Identifier<"machine">;
    /** The space's database, which a move fences and copies. */
    readonly database: DatabaseConnection;
    /** The remote toward the universe, which places the spaces as this machine. */
    readonly remote: ObjectRemote;
    /** Connect to a source's handoff by its machine. */
    readonly source: (
        machine: Identifier<"machine">,
        spaceId: Identifier<"space">,
    ) => Promise<TransferHandoff>;
    /** The providers of the space's resources, from the stack and the other modules. */
    readonly providers: ProviderIndex;
    /** The space's blobs, which snapshots and restores write into. */
    readonly blobs: BlobStore;
    /** The schema of the spaces. */
    readonly schema: SpaceDatabase;
    /** The space's builds, reading through to its machine's builds. */
    readonly builds: BuildStore;
    /** The keystore of the machine's spaces. */
    readonly keystore: IdentityKeystore;
    /** The runtime running the spaces' instances. */
    readonly runtime: Runtime;
    /** Flush the space's events still in its log into segments, which a move takes alone. */
    readonly flush: () => Promise<void>;
}

/** The space's object store a move runs its calls through as its principal. */
export type TransferStore = Pick<
    ObjectStore,
    "database" | "blobs" | "as" | "mutate" | "clock" | "environment"
>;

/** The space's database and the blobs its main database's states live in. */
export type TransferSpace = Pick<ObjectStore, "database" | "blobs">;

/** A resource of the space whose provider fences its content, with its record. */
interface ResourceFence {
    /** The provider's fence. */
    readonly fence: NonNullable<SpaceProvider["fence"]>;
    /** The resource as its provider reads it. */
    readonly record: ResourceRecord;
}

/** Serve transfers: mark each move at the universe as it is created. */
export function transferServer(options: TransferOptions): ObjectServer<typeof transfer> {
    return {
        methods: {
            create: {
                prepare: (context) => mark(context, options),
                // unmark a move whose creation failed
                cancel: async (context) => {
                    await unmark(context, options);
                },
                handle: async (context, next) => {
                    // move the space from this machine at its epoch
                    const located = context.prepared;

                    return next(
                        context.with({
                            input: {
                                ...context.input,
                                source: principal.machine.reference(
                                    Scope.universe.id,
                                    located.machine,
                                ),
                                sourceEpoch: located.epoch,
                                requestedBy: Subject.object(
                                    requester(context.caller.subject, context.scope),
                                ),
                            },
                        }),
                    );
                },
            },
            fence: {
                // fence the space and its resources before the call's transaction, stopping its instances
                prepare: async (context) => {
                    const moving = await SpaceTransfer.plan(options, context.target);

                    return moving.fence(options, context.now);
                },
                handle: async (context) => context.prepared,
            },
            complete: (call) => call.update({ completedAt: call.now, outcome: "succeeded" }),
            snapshot: async (call) => {
                // request the resource's snapshot once, answering its digest once the machine took it
                const record = call.target;
                const spaceId = schema.identifier("space").parse(record.scope);

                return SourceHandoff.snapshot(options.providers, call, { spaceId, ...call.input });
            },
            cancel: {
                // place the space at the next epoch to refuse every later step of a running move
                prepare: async (context) => {
                    // refuse an ended transfer
                    const record = context.target;
                    if (record.completedAt !== null) {
                        throw InstallationError.of(
                            "TRANSFER_BLOCKED",
                            `cannot cancel transfer '${record.id}': has ended`,
                        );
                    }

                    // place the space at the next epoch
                    const located = await SpaceTransfer.locate(options, record);
                    const next = { ...located, epoch: located.epoch + 1 };
                    await ObjectRemote.mutate(options.remote, next.scope, {
                        id: RequestId.create(context.environment),
                        calls: [SpaceTransfer.placing(next)],
                    });

                    return located;
                },
                // serve the space again, end the transfer and retire its snapshots
                handle: async (context) => {
                    // unfence the space as the canceller
                    const located = context.prepared;
                    await context.mutate(context.caller, [
                        transfer.call("unfenceScope", transfer.target(context.target)),
                    ]);

                    // retire its snapshots as the space
                    const retired = await context
                        .read(snapshot.table)
                        .findMany({ where: { space: { id: located.space } } });
                    await context.mutate(
                        AccessContext.of(
                            Caller.of(principal.space.reference(Scope.universe.id, located.space)),
                            context.now,
                        ),
                        retired.map(({ id }) => snapshot.call("delete", { id })),
                    );

                    return context.update({ completedAt: context.now, outcome: "cancelled" });
                },
                // lift the fences of the space's resources once cancelled
                confirm: async (context, prepared) => {
                    // read the cancelled move and lift its fences
                    const id = schema.identifier("transfer").parse(context.id);
                    const record = await SpaceTransfer.read(context.database, id);
                    const cancelled = await SpaceTransfer.of(
                        { database: context.database, blobs: options.blobs },
                        prepared,
                        record.target.id,
                        options.schema,
                    );
                    await cancelled.lift(options.providers);
                },
            },
        },
    };
}

/** Read who requests a transfer: its caller, or the space for a move its scheduler starts. */
function requester(caller: Subject | undefined, spaceId: string): Subject {
    return caller === undefined ? principal.space.reference(Scope.universe.id, spaceId) : caller;
}

/** Mark a space this machine serves as moving to a target at the universe. */
async function mark(
    call: Pick<Snapshot, "read"> & {
        readonly scope: string;
        readonly now: number;
        readonly environment: UuidEnvironment;
        readonly input: { readonly target: { readonly id: string } };
        readonly id: string;
    },
    options: TransferOptions,
): Promise<Placement> {
    // transfer only a space this machine serves, under the identifier its move records
    const { scope, input } = call;
    const [located] = await Placement.find(call, [schema.identifier("space").parse(scope)]);
    if (located === undefined || located.machine !== options.machine) {
        throw InstallationError.of(
            "SERVING_BLOCKED",
            `cannot transfer '${scope}': served by another machine`,
        );
    }

    // mark the move at the epoch this machine serves the space at
    const move = { accountId: located.scope, id: located.space, epoch: located.epoch };
    const transferId = schema.identifier("transfer").parse(call.id);
    await ObjectRemote.mutate(options.remote, located.scope, {
        id: RequestId.create(call.environment),
        calls: [
            placement.call("move", {
                ...move,
                target: input.target.id,
                transferId,
            }),
        ],
    });

    return located;
}

/** Clear the move a failed transfer creation marked, unless another transfer of the space runs. */
async function unmark(context: SettlementContext, options: TransferOptions): Promise<void> {
    // leave a space another machine serves now
    const spaceId = schema.identifier("space").parse(context.scope);
    const [located] = await Placement.find(context.database.snapshot(), [spaceId]);
    if (located === undefined || located.machine !== options.machine) {
        return;
    }

    // leave the move of a transfer still running
    const [running] = await context.database
        .select({ id: transfer.table.id })
        .from(transfer.table)
        .where(and(eq(transfer.table.scope, spaceId), isNull(transfer.table.completedAt)));
    if (running !== undefined) {
        return;
    }

    // serve the space at its epoch again, which clears the move
    const placed = { accountId: located.scope, id: spaceId, epoch: located.epoch };
    await ObjectRemote.mutate(options.remote, located.scope, {
        id: RequestId.create(context.environment),
        calls: [placement.call("place", placed)],
    });
}

/** The move of one space to another machine. */
export class SpaceTransfer {
    /** Report whether a machine's volume of a space predates its move away. */
    static async isStale(
        database: DatabaseConnection,
        spaceId: Identifier<"space">,
        machine: Identifier<"machine">,
        epoch: number,
    ): Promise<boolean> {
        // read the moves away before the epoch and back at the epoch
        const rows = await database
            .select({ sourceId: transfer.table.sourceId, targetId: transfer.table.targetId })
            .from(transfer.table)
            .where(
                and(
                    eq(transfer.table.scope, spaceId),
                    or(
                        and(
                            eq(transfer.table.sourceId, machine),
                            or(
                                isNull(transfer.table.outcome),
                                eq(transfer.table.outcome, "succeeded"),
                            ),
                            lt(transfer.table.sourceEpoch, epoch),
                        ),
                        and(
                            eq(transfer.table.targetId, machine),
                            eq(transfer.table.sourceEpoch, epoch),
                        ),
                    ),
                ),
            );
        const isDeparted = rows.some((row) => row.sourceId === machine);
        const isReturning = rows.some((row) => row.targetId === machine);

        return isDeparted && !isReturning;
    }

    /** Report whether a machine received a space at an epoch or a later one. */
    static async isNewer(
        database: DatabaseConnection,
        spaceId: Identifier<"space">,
        machine: Identifier<"machine">,
        epoch: number,
    ): Promise<boolean> {
        const received = await database
            .snapshot()
            .read(transfer.table)
            .findFirst({
                where: {
                    scope: spaceId,
                    target: { id: machine },
                    outcome: "succeeded",
                    sourceEpoch: { gte: epoch },
                },
            });

        return received !== undefined;
    }

    /** The space as its source serves it. */
    readonly placement: Placement;
    /** The machine receiving the space. */
    readonly target: Identifier<"machine">;
    /** The replica of the space's rows. */
    readonly space: TransferReplica;
    /** The transfer's telemetry, on its space's database. */
    readonly #scope: TelemetryScope;

    /** The space moving. */
    get spaceId(): Identifier<"space"> {
        return this.placement.space;
    }

    /** Plan a space's move with its main database's states, by default those applied here. */
    static async of(
        space: TransferSpace,
        placed: Placement,
        target: Identifier<"machine">,
        spaceSchema: SpaceDatabase,
        states?: readonly ReleaseTypes[],
    ): Promise<SpaceTransfer> {
        // move the tables the states have of their own, leaving the ones they only replicate
        const main = states ?? (await SpaceTransfer.main(space, placed.space))?.states ?? [];
        const described = main.map((each) => spaceSchema.describe(each));
        const declared = spaceSchema.tables(described, space.database);
        const moved = SpaceTransfer.owned(space.database, declared);

        return new SpaceTransfer({
            placement: placed,
            target,
            space: await TransferReplica.of(space.database, placed.space, moved),
        });
    }

    /** Read the space's main database and its applied states, null while unprovisioned. */
    static async main(
        space: TransferSpace,
        spaceId: Identifier<"space">,
    ): Promise<{ readonly id: ResourceId; readonly states: ReleaseTypes[] } | null> {
        // read the main database and its applied states
        const read = space.database.snapshot();
        const main = await Database.mainMaybe(read, spaceId);
        if (main === undefined || main.reference === null) {
            return null;
        }
        const states = await Database.states(read, main);

        return {
            id: main.id,
            states: await Promise.all(
                ResourceState.applied(states).map((digest) =>
                    space.blobs.readJson(digest, ReleaseTypes),
                ),
            ),
        };
    }

    /** Create the tables a space's main database declares elsewhere. */
    static async migrate(
        database: DatabaseConnection,
        space: Identifier<"space">,
        id: ResourceId,
        spaceSchema: SpaceDatabase,
        states: readonly ReleaseTypes[],
    ): Promise<void> {
        // describe the tables, then migrate and declare them
        const described = states.map((each) => spaceSchema.describe(each));
        const declared = spaceSchema.tables(described, database);
        const plan = await DatabaseHandle.plan(database, declared, id);
        await database.apply(plan, id, space);
        database.state.declare(DatabaseHandle.tables(declared));
    }

    /** Describe the tables that only main declares. */
    static owned(
        database: DatabaseConnection,
        declared: readonly (readonly TableState[])[],
    ): Table[] {
        const own = new Set(database.tables.map((table) => table[TABLE].sqlName));
        const described = DatabaseHandle.owned(declared);

        return described.filter((table) => !own.has(table[TABLE].sqlName));
    }

    /** Plan the steps of a transfer while its source still serves its space. */
    static plan(
        options: Pick<HandoffOptions, "database" | "blobs" | "schema">,
        record: Transfer,
    ): Promise<SpaceTransfer> {
        // plan the transfer in its span
        return TelemetryScope.of(
            import.meta.destack.package,
            options.database.state.environment.telemetry,
        ).span("destack.transfer.plan", {}, async () => {
            // refuse a space placed elsewhere now
            const located = await SpaceTransfer.locate(options, record);

            // plan its move with its main database's tables, refusing a plan waiting for approval
            const read = options.database.snapshot();
            const main = await Database.mainMaybe(read, located.space);
            const states =
                main === undefined || main.reference === null
                    ? []
                    : await Promise.all(
                          appliedDigests(main, await Database.states(read, main)).map((digest) =>
                              options.blobs.readJson(digest, ReleaseTypes),
                          ),
                      );

            return SpaceTransfer.of(options, located, record.target.id, options.schema, states);
        });
    }

    /** Read where a transfer's space is placed, refusing a space its source no longer serves. */
    static async locate(
        options: Pick<HandoffOptions, "database">,
        record: Transfer,
    ): Promise<Placement> {
        const [located] = await Placement.find(options.database.snapshot(), [record.scope]);
        if (located === undefined || located.machine !== record.source.id) {
            throw InstallationError.of(
                "PLACEMENT_CONFLICT",
                `cannot transfer '${record.scope}': not placed on '${record.source.id}'`,
            );
        }

        return located;
    }

    /** Read a space's active transfer, refusing a space without one. */
    static async readActive(
        database: DatabaseConnection,
        spaceId: Identifier<"space">,
    ): Promise<Transfer> {
        const record = await database
            .snapshot()
            .read(transfer.table)
            .findFirst({ where: { scope: spaceId, completedAt: { isNull: true } } });
        if (record === undefined) {
            throw InstallationError.of(
                "ACTIVE_TRANSFER_NOT_FOUND",
                "active transfer of this space not found",
            );
        }

        return record;
    }

    /** Read a transfer by its identifier, refusing one this database has no record of. */
    static async read(database: DatabaseConnection, id: Identifier<"transfer">): Promise<Transfer> {
        const record = await database.snapshot().read(transfer.table).findFirst({ where: { id } });
        if (record === undefined) {
            throw InstallationError.of("TRANSFER_NOT_FOUND", `transfer '${id}' not found`);
        }

        return record;
    }

    /** Plan a space's transfer to a target through its replica, refusing its own machine. */
    constructor(options: {
        readonly placement: Placement;
        readonly target: Identifier<"machine">;
        readonly space: TransferReplica;
    }) {
        // refuse handing a space to its own machine
        if (options.target === options.placement.machine) {
            throw InstallationError.of(
                "SERVING_BLOCKED",
                `cannot transfer '${options.placement.space}': already placed on '${options.target}'`,
            );
        }

        // store the placement, the space, the target and the replica
        this.placement = options.placement;
        this.target = options.target;
        this.space = options.space;
        this.#scope = TelemetryScope.of(
            import.meta.destack.package,
            options.space.database.state.environment.telemetry,
        );
    }

    /** Fence the space against writes unless fenced already, then its resources. */
    fence(
        options: Pick<TransferOptions, "providers" | "runtime" | "flush">,
        now: number,
    ): Promise<Fence> {
        // fence the space in its span
        return this.#scope.span(
            "destack.transfer.fence",
            { "destack.space.id": this.space.spaceId },
            async () => {
                // fence the space once, reading the database's position and the digest of the space's rows at it
                await this.space.database.commit(async (transaction) => {
                    const chain = await Scope.chain(transaction.view(), this.placement.space);
                    if (chain.every((link) => link.movedTo === undefined)) {
                        await Scope.fence(transaction, this.placement.space, this.target, now);
                    }
                });

                // flush the events still in the log, as the move takes segments alone
                await options.flush();

                // read the space's latest change, its rows' digest and its subtree
                const fenced = await this.space.database.transaction(async (database) => {
                    const scopes = await Scope.subtree(database.snapshot(), this.placement.space);

                    return {
                        position: await database.log.latest(this.space.tables, scopes),
                        digest: await TransferReplica.digest(
                            database,
                            this.space.digestTables(),
                            scopes,
                        ),
                        scopes,
                    };
                });

                // fence each resource's content once its writes in flight finish
                const fences = await this.#fences(options.providers);
                await Promise.all(fences.map((resource) => resource.fence.fence(resource.record)));

                // stop the space's instances running here before their resources are captured
                await this.#stop(options);

                return fenced;
            },
        );
    }

    /** Lift the fences of the space's resources here, once its move was cancelled. */
    lift(providers: ProviderIndex): Promise<void> {
        // lift its fences in its span
        return this.#scope.span(
            "destack.transfer.lift",
            { "destack.space.id": this.space.spaceId },
            async () => {
                const fences = await this.#fences(providers);
                await Promise.all(fences.map((resource) => resource.fence.lift(resource.record)));
            },
        );
    }

    /** Cut over to this machine. */
    cutover(
        source: TransferHandoff,
        signal: AbortSignal,
        options: TransferOptions,
        store: TransferStore,
    ): Promise<void> {
        // cut the space over in its span
        return this.#scope.span(
            "destack.transfer.cutover",
            { "destack.space.id": this.space.spaceId },
            async () => {
                // follow the source's rows up to its fence, restoring resources and builds meanwhile
                const fenced = await this.#followToFence(source, signal, options, store);

                // capture the space's rows, copy the blobs they reference and index the builds among them
                await this.#captureRows(source, fenced, options);
                await this.#copyBlobs(source, options, signal);
                await this.#indexBuilds(options.builds);

                // catch each resource up on what changed since its snapshot
                await this.#catchUp(signal, options, store, store.clock.now());

                // take over the space's rows and point each resource here
                await this.#takeOver(store);
                await this.settle(options, store);
            },
        );
    }

    /** Follow the source's rows up to its fence, restoring resources and builds meanwhile. */
    async #followToFence(
        source: TransferHandoff,
        signal: AbortSignal,
        options: TransferOptions,
        store: TransferStore,
    ): Promise<Fence> {
        // follow the source's rows of the space, failing the cutover once the follow fails
        const { database } = this.space;
        const { spaceId } = this;
        const halted = new AbortController();
        const following = AbortSignal.any([signal, halted.signal]);
        const isSynced = Promise.withResolvers<void>();
        const followed = this.space.replica
            .follow(
                database,
                ({ after }, stop) =>
                    source.watch(
                        { spaceId, ...(after === undefined ? {} : { after }) },
                        { signal: stop },
                    ),
                following,
                {
                    synced: () => isSynced.resolve(),
                    network: store.environment.network,
                    isHome: () => false,
                },
            )
            .catch((error: unknown) => halted.abort(error));
        try {
            // copy the rows' blobs once the replica took its first complete run, index the builds among them, then restore each resource
            await abortable(isSynced.promise, following);
            await this.#copyBlobs(source, options, signal);
            await this.#indexBuilds(options.builds);
            await this.#prepare(signal, options, store);

            // fence the source and follow up to its fence
            const record = await SpaceTransfer.readActive(database, spaceId);
            const fenced = await source.fence(record);
            await this.space.replica.wait(database, fenced.position, following);

            return fenced;
        } finally {
            // stop following
            halted.abort();
            await followed;
        }
    }

    /** Read the images of the space's live builds: its own, or those of releases. */
    static async images(
        reader: Snapshot,
        spaceId: Identifier<"space">,
        { isReleased }: { readonly isReleased: boolean },
    ): Promise<Set<Digest>> {
        const built = await reader
            .read(build.table)
            .findMany({ where: { scope: spaceId, expiredAt: { isNull: true } } });
        const listed = built.filter((row) => (row.source.kind === "release") === isReleased);

        return new Set(listed.flatMap((row) => (row.image === null ? [] : [row.image])));
    }

    /** Index the space's images and builds from its blobs, leaving releases to the registry. */
    async #indexBuilds(builds: BuildStore): Promise<void> {
        const images = await SpaceTransfer.images(this.space.database.snapshot(), this.spaceId, {
            isReleased: false,
        });
        for (const image of images) {
            await builds.record(image);
        }
    }

    /** Copy the referenced blobs that neither this machine's store nor its layer holds. */
    async #copyBlobs(
        source: TransferHandoff,
        options: TransferOptions,
        signal: AbortSignal,
    ): Promise<void> {
        const referenced = await source.blobs(this.spaceId, { signal });
        const unresolved = referenced.filter(
            (digest) => options.builds.layer.object(digest) === undefined,
        );
        await options.blobs.fetch(unresolved, {
            batch: (digests) => source.batch(this.spaceId, digests, { signal }),
        });
    }

    /** List the resource kinds whose tables the replica moves. */
    #moved(providers: ProviderIndex): ReturnType<ProviderIndex["objects"]> {
        return providers.objects().filter((object) => this.space.tables.includes(object.table));
    }

    /** List the space's provisioned resources. */
    async #provisioned(
        providers: ProviderIndex,
    ): Promise<{ readonly object: ResourceType<typeof space>; readonly row: Resource }[]> {
        const provisioned: {
            readonly object: ResourceType<typeof space>;
            readonly row: Resource;
        }[] = [];
        for (const object of this.#moved(providers)) {
            // read the kind's resources in the space's database
            const rows = await this.space.database
                .snapshot()
                .read(object.table)
                .findMany({ where: { scope: this.spaceId, reference: { isNotNull: true } } });

            // leave the space's main database, which moves with the space's replica
            const moved = rows.filter((row) => row.provider !== SPACE_PROVIDER);
            provisioned.push(...moved.map((row) => ({ object, row })));
        }

        return provisioned;
    }

    /** List the space's provisioned resources whose providers here fence their content. */
    async #fences(providers: ProviderIndex): Promise<ResourceFence[]> {
        const fenced: ResourceFence[] = [];
        for (const { object, row } of await this.#provisioned(providers)) {
            const provider = providers.of(object).find((entry) => entry.code === row.provider);
            if (provider?.fence !== undefined) {
                fenced.push({
                    fence: provider.fence,
                    record: ResourceRecord.of(provider.kind, row),
                });
            }
        }

        return fenced;
    }

    /** Capture the space's rows with their machine-bound rows opened here. */
    async #captureRows(
        source: TransferHandoff,
        fenced: Fence,
        options: TransferOptions,
    ): Promise<void> {
        // decrypt the machine-bound rows encrypted to a fresh recipient
        const recipient = await Recipient.generate(options.keystore.environment);
        const { open } = machineBound(options, recipient);

        // capture and verify the rows of the subtree the source fenced
        const arriving = this.space.within(fenced.scopes);
        await arriving.capture(source, fenced, recipient, open);
    }

    /** Restore each resource a provider here snapshots from a snapshot of the serving source. */
    async #prepare(
        signal: AbortSignal,
        options: TransferOptions,
        store: TransferStore,
    ): Promise<void> {
        const resources = await this.#restorable(options.providers);
        await this.#request(store, resources, await this.#restores(store.database), null);
        await this.#settle(store.database, signal);
    }

    /** Catch each restore up on the fenced source. */
    async #catchUp(
        signal: AbortSignal,
        options: TransferOptions,
        store: TransferStore,
        fencedAt: number,
    ): Promise<void> {
        // forget the restores of resources the fenced source no longer has
        const { database } = store;
        const resources = await this.#restorable(options.providers);
        const restores = await this.#restores(database);
        const deleted = restores.filter((row) => !resources.includes(row.resourceId));
        if (deleted.length > 0) {
            const ids = deleted.map((row) => row.id);
            await SpaceTransfer.forgetRestores(
                database,
                options.providers,
                this.spaceId,
                inArray(restore.table.id, ids),
            );
        }

        // request the missing restores and mark the others fenced, then wait until each caught up
        await this.#request(store, resources, restores, fencedAt);
        await this.#settle(database, signal);
    }

    /** Wait until each restore of the move restored its content, and caught up once fenced. */
    async #settle(database: DatabaseConnection, signal: AbortSignal): Promise<void> {
        await database.log.waitUntil(
            async () =>
                (await this.#restores(database)).every(
                    (row) =>
                        row.restoredAt !== null &&
                        (row.fencedAt === null || row.caughtUpAt !== null),
                ),
            signal,
        );
    }

    /** List the resources whose provider here snapshots them. */
    async #restorable(providers: ProviderIndex): Promise<ResourceId[]> {
        const resources: ResourceId[] = [];
        for (const { object, row } of await this.#provisioned(providers)) {
            const provider = providers.select(object, { ...row, provider: null });
            // refuse a kind without a provider here
            if (provider === undefined) {
                throw InstallationError.of(
                    "RESOURCE_PROVIDER_BLOCKED",
                    `cannot transfer resource '${row.id}': missing receiving provider of ${object.name}`,
                );
            }
            // restore a resource its provider snapshots
            else if (provider.snapshot !== undefined) {
                resources.push(row.id);
            }
        }

        return resources;
    }

    /** Request the restores of resources without one. */
    async #request(
        store: TransferStore,
        resources: readonly ResourceId[],
        restores: readonly Restore[],
        fencedAt: number | null,
    ): Promise<void> {
        const requested = new Set(restores.map((row) => row.resourceId));
        await store.database.commit(async (transaction) => {
            // request the restores of resources without one, and mark the others fenced once the source is, as the space
            const now = store.clock.now();
            const created = resources
                .filter((id) => !requested.has(id))
                .map((resourceId) =>
                    restore.call("create", {
                        space: principal.space.reference(Scope.universe.id, this.spaceId),
                        resourceId,
                        source: principal.machine.reference(
                            Scope.universe.id,
                            this.placement.machine,
                        ),
                        sourceEpoch: this.placement.epoch,
                        ...(fencedAt === null ? {} : { fencedAt }),
                    }),
                );
            const fenced =
                fencedAt === null
                    ? []
                    : restores
                          .filter(
                              (entry) =>
                                  entry.fencedAt === null && resources.includes(entry.resourceId),
                          )
                          .map((entry) => restore.call("update", { id: entry.id, fencedAt }));
            const calls = [...created, ...fenced];
            if (calls.length > 0) {
                await store.mutate(
                    AccessContext.of(
                        Caller.of(principal.space.reference(Scope.universe.id, this.spaceId)),
                        now,
                    ),
                    { id: RequestId.create(store.environment), calls },
                    { transaction, scope: Scope.universe.id },
                );
            }
        });
    }

    /** Read the restores of the move's resources. */
    async #restores(database: DatabaseConnection): Promise<Restore[]> {
        return await database.snapshot().read(restore.table).findMany({ where: this.#restoring() });
    }

    /** Match the restores of the move's resources. */
    #restoring(): TableCondition<typeof restore.table> {
        return {
            space: { id: this.spaceId },
            source: { id: this.placement.machine },
            sourceEpoch: this.placement.epoch,
        };
    }

    /** Place the space on its target at the next epoch, rekeyed, and serve its replica there. */
    place(
        options: Pick<TransferOptions, "remote" | "keystore">,
        database: DatabaseConnection,
        environment: UuidEnvironment,
    ): Promise<Placement> {
        // place it here in its span
        return this.#scope.span(
            "destack.transfer.place",
            { "destack.space.id": this.space.spaceId },
            async () => {
                // place the space here at the next epoch, and replace the keys of its source
                const placed = {
                    ...this.placement,
                    machine: this.target,
                    epoch: this.placement.epoch + 1,
                };
                await ObjectRemote.mutate(options.remote, placed.scope, {
                    id: RequestId.create(environment),
                    calls: [SpaceTransfer.placing(placed)],
                });
                await options.keystore.rekey(database, this.spaceId);

                // serve the replica and forget the restores the takeover recorded
                await database.commit(async (transaction) => {
                    await Scope.unfence(transaction, this.placement.space);
                    for (const row of await transaction
                        .read(restore.table)
                        .findMany({ where: this.#restoring() })) {
                        await this.space.rewrite(transaction, restore.table, row, null);
                    }
                });

                return placed;
            },
        );
    }

    /** Call the space's placement at an epoch as the calling machine. */
    static placing(placed: Placement): Call {
        return placement.call("place", {
            accountId: placed.scope,
            id: placed.space,
            epoch: placed.epoch,
        });
    }

    /** Abort the move as its target: forget its restores and destroy what they restored here. */
    abort(providers: ProviderIndex, database: DatabaseConnection): Promise<void> {
        // abort it in its span
        return this.#scope.span(
            "destack.transfer.abort",
            { "destack.space.id": this.spaceId },
            async () => {
                // forget the restores and destroy their resources
                const restoring = Condition.render(this.#restoring(), restore.table);
                await SpaceTransfer.forgetRestores(database, providers, this.spaceId, restoring);

                // drop a replica still following its source
                if (await this.space.replica.isRecorded(database.snapshot())) {
                    await Replica.drop(database, this.space.replica, { isHome: () => false });
                }
                // delete the rows taken over
                else {
                    await this.space.delete();
                }
            },
        );
    }

    /** Report whether the target took the space over, completing the move's transfer. */
    async isTakenOver(database: DatabaseConnection): Promise<boolean> {
        const [succeeded] = await database
            .select({ id: transfer.table.id })
            .from(transfer.table)
            .where(
                and(
                    eq(transfer.table.scope, this.spaceId),
                    eq(transfer.table.targetId, this.target),
                    eq(transfer.table.sourceEpoch, this.placement.epoch),
                    eq(transfer.table.outcome, "succeeded"),
                ),
            );

        return succeeded !== undefined;
    }

    /** Forget some restores and destroy the resources they restored here. */
    static async forgetRestores(
        database: DatabaseConnection,
        providers: ProviderIndex,
        spaceId: Identifier<"space">,
        restores: SQL | undefined,
    ): Promise<void> {
        // forget the restores and read what each recorded
        const forgotten = await database.transaction(
            async (transaction) =>
                await transaction.delete(restore.table).where(restores).returning(),
        );

        // destroy each resource a restore recorded through its provider here
        const records = forgotten.map((entry) => Table.record(restore.table, entry));
        for (const row of records.filter((entry) => entry.restoredAt !== null)) {
            const restored = Restore.restored(row);
            await providers.destroy(restored.provider, {
                id: row.resourceId,
                scope: spaceId,
                spec: restored.spec,
                reference: restored.reference,
            });
        }
    }

    /** Promote the space's rows, record each resource's move and complete the transfer. */
    async #takeOver(store: TransferStore): Promise<void> {
        const now = store.clock.now();

        // take over in one transaction on this machine's space database
        const scope = this.spaceId;
        await store.database.commit(async (transaction) => {
            // promote the replicated rows and write into them past the replicated fence
            await this.space.promote(transaction);
            await Scope.unfence(transaction, this.placement.space);

            // find the transfer the replica has
            const [record] = await transaction.read(transfer.table).findMany({
                where: {
                    scope,
                    completedAt: { isNull: true },
                },
            });
            if (record === undefined) {
                throw InstallationError.of(
                    "ACTIVE_TRANSFER_NOT_FOUND",
                    `active transfer of the replica of '${this.placement.space}' not found`,
                );
            }

            // complete the transfer
            await store.mutate(
                store.as(transfer),
                {
                    id: RequestId.create(store.environment),
                    calls: [transfer.call("complete", { id: record.id })],
                },
                { transaction, scope },
            );

            // fence the replica again until the universe places the space here
            await Scope.fence(transaction, this.placement.space, this.target, now);
        });
    }

    /** Promote the replicated rows and point each resource at its restore here. */
    async settle(
        options: Pick<TransferOptions, "providers" | "machine">,
        store: TransferStore,
    ): Promise<void> {
        // settle it in its span
        await this.#scope.span(
            "destack.transfer.settle",
            { "destack.space.id": this.spaceId },
            () => this.#promote(options, store),
        );
    }

    /** Promote the replicated rows and repoint the resources, in one transaction. */
    async #promote(
        options: Pick<TransferOptions, "providers" | "machine">,
        store: TransferStore,
    ): Promise<void> {
        const restored = await this.#restores(store.database);
        await this.space.database.commit(async (transaction) => {
            // promote the replicated rows
            await this.space.promote(transaction);

            // point each resource of the database at its restore here
            for (const object of this.#moved(options.providers)) {
                for (const entry of restored.filter((row) => object.identifies(row.resourceId))) {
                    const copy = Restore.restored(entry);
                    const [row] = await transaction.read(object.table).findMany({
                        where: {
                            scope: this.spaceId,
                            id: entry.resourceId,
                        },
                    });
                    if (row !== undefined) {
                        await this.space.rewrite(transaction, object.table, row, {
                            ...row,
                            provider: copy.provider,
                            reference: copy.reference,
                            location: copy.location,
                            machine: principal.machine.reference(
                                Scope.universe.id,
                                options.machine,
                            ),
                        });
                    }
                }
            }

            // point the space's main database at this machine's storage of it
            await this.#repointMain(transaction, options);
        });
    }

    /** Point a provisioned main database at the space's own storage on this machine. */
    async #repointMain(
        transaction: Transaction,
        options: Pick<TransferOptions, "providers" | "machine">,
    ): Promise<void> {
        // leave a main database its space has not provisioned yet
        const main = await Database.main(transaction.view(), this.spaceId);
        if (main.reference === null) {
            return;
        }

        // provision it with this machine's space provider and record where it lives
        const kind = present(
            options.providers.objects().find((object) => object.identifies(main.id)),
            "the resource kind of the main database",
        );
        const provider = present(
            options.providers.of(kind).find((entry) => entry.code === SPACE_PROVIDER),
            "the space provider of this machine",
        );
        const provisioning = present(provider.provision, "the space provider's provisioning");
        const { reference } = await provisioning.provision(ResourceRecord.of(provider.kind, main));
        await this.space.rewrite(transaction, kind.table, main, {
            ...main,
            reference,
            machine: principal.machine.reference(Scope.universe.id, options.machine),
        });
    }

    /** Stop the space's instances on this machine's runtime, whatever their records say. */
    async #stop(options: Pick<HandoffOptions, "runtime">): Promise<void> {
        await stopInstances(this.space.database, this.spaceId, options.runtime);
    }

    /** Match the spaces a machine took over and fenced toward itself. */
    static fenced(machine: Identifier<"machine">): SQL {
        return sql`${Scope.table.movedTo} = ${machine}`;
    }

    /** Find the latest move of a space a machine took over. */
    static async latest(
        space: TransferSpace,
        spaceId: Identifier<"space">,
        machine: Identifier<"machine">,
        spaceSchema: SpaceDatabase,
    ): Promise<SpaceTransfer | undefined> {
        // read the latest move here of the space fenced toward this machine
        const condition = SpaceTransfer.fenced(machine);
        const [latest] = await space.database
            .select({
                account: Scope.table.parent,
                source: transfer.table.sourceId,
                epoch: transfer.table.sourceEpoch,
            })
            .from(Scope.table)
            .innerJoin(
                transfer.table,
                and(
                    eq(transfer.table.scope, Scope.table.scope),
                    eq(transfer.table.targetId, machine),
                ),
            )
            .where(and(eq(Scope.table.scope, spaceId), condition))
            .orderBy(desc(transfer.table.createdAt))
            .limit(1);

        // plan it from the placement its source served
        if (latest === undefined) {
            return undefined;
        }
        const served = {
            space: spaceId,
            scope: schema.identifier("account").parse(latest.account),
            machine: latest.source,
            epoch: latest.epoch,
        };

        return SpaceTransfer.of(space, served, machine, spaceSchema);
    }

    /** Receive one space moving to this machine. */
    static async receive(
        moving: Placement,
        signal: AbortSignal,
        options: TransferOptions,
        store: TransferStore,
    ): Promise<void> {
        // find whether this machine replicates the space still or an earlier attempt took it over at this epoch
        const { database } = store;
        const move = await SpaceTransfer.of(store, moving, options.machine, options.schema);
        const [replicated] = await database
            .select({ id: Scope.table.scope })
            .from(Scope.table)
            .where(eq(Scope.table.scope, move.spaceId));
        const isReplicating =
            replicated !== undefined && (await move.space.replica.isRecorded(database.snapshot()));
        const isTakenOver =
            replicated !== undefined && !isReplicating && (await move.isTakenOver(database));

        // abort the takeover of a cancelled move here
        if (replicated !== undefined && !isReplicating && !isTakenOver) {
            const earlier = await SpaceTransfer.latest(
                store,
                move.spaceId,
                options.machine,
                options.schema,
            );
            if (earlier === undefined) {
                throw new TypeError(
                    `the rows of '${moving.space}' here belong to no transfer of this machine`,
                );
            }
            await earlier.abort(options.providers, database);
        }

        // settle a move taken over already, and place the space here
        if (isTakenOver) {
            await move.settle(options, store);
            await move.place(options, database, store.environment);
        }
        // otherwise create the source's main tables, then move the space
        else {
            const source = await options.source(moving.machine, move.spaceId);
            const main = await source.main(move.spaceId);
            const states = main?.states ?? [];
            if (main !== null) {
                await SpaceTransfer.migrate(
                    database,
                    move.spaceId,
                    main.id,
                    options.schema,
                    states,
                );
            }
            const moved = await SpaceTransfer.of(
                store,
                moving,
                options.machine,
                options.schema,
                states,
            );

            // cut over to this machine and place the space here
            await moved.cutover(source, signal, options, store);
            await moved.place(options, database, store.environment);
        }
    }

    /** Declare the controller receiving a space while its placement moves it to a standby. */
    static controller(
        options: TransferOptions,
        store: TransferStore,
    ): Controller<typeof placement.table> {
        return {
            name: "destack.transfer.receive",
            table: placement.table,
            when: { targetId: options.machine },
            concurrency: TRANSFER_CONCURRENCY,
            follow: async (rows, following) => {
                // receive the space, ending quietly once the placement leaves this machine
                const { spaceId, scope, machineId, epoch } = present(rows[0], "a moving placement");
                const moving = { space: spaceId, scope, machine: machineId, epoch };
                await SpaceTransfer.receive(moving, following.signal, options, store).catch(
                    (error: unknown) => {
                        if (!following.signal.aborted) {
                            throw error;
                        }
                    },
                );

                // hold the received space until its placement leaves this machine
                following.synced();
                await waitAborted(following.signal);
            },
        };
    }

    /** Declare a primary's projection placing the spaces a move fenced toward it. */
    static projection(options: TransferOptions, store: TransferStore): Projection {
        // key the spaces fenced toward this primary by their scope
        const { database } = store;
        const { machine } = options;

        return {
            name: "destack.transfer.finish",
            key: "scope",
            result: "process",
            all: [{ table: Scope.table, column: "scope", where: { movedTo: machine } }],
            reads: [
                // take a space's scope, its placement and its moves
                { table: Scope.table, where: { movedTo: machine }, fields: ["movedTo"] },
                {
                    table: placement.table,
                    fields: ["machineId", "targetId", "status", "epoch"],
                    on: { scope: "spaceId" },
                },
                {
                    table: transfer.table,
                    fields: ["completedAt", "outcome"],
                    on: { scope: "scope" },
                },
            ],
            project: async (key) => {
                // place a space fenced toward this primary once placed here
                const spaceId = schema.identifier("space").parse(key);
                const [row] = await database
                    .select({ machine: placement.table.machineId })
                    .from(placement.table)
                    .where(eq(placement.table.spaceId, spaceId));
                const move =
                    row?.machine === machine
                        ? await SpaceTransfer.latest(store, spaceId, machine, options.schema)
                        : undefined;
                await move?.place(options, database, store.environment);
            },
        };
    }
}
