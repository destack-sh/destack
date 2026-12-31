import * as installationObject from "@destack/installation/object";
import {
    deployment,
    Deployment,
    GUEST,
    installation,
    installationRevision,
    Installation,
    SPACE_PROVIDER,
} from "@destack/installation/object";
import { job } from "@destack/workflow";
import { MAIN_DATABASE } from "@destack/installation/declare";
import * as accountObject from "@destack/account/object";
import { Addressee } from "@destack/account/server";
import {
    ADMITTED_CONDITION,
    LIMIT_CONTROLLER,
    Space,
    space,
    SPACE_RESOURCES,
    type SpaceResource,
} from "@destack/account/object";
import { Entitlement } from "@destack/finance/object";
import {
    and,
    Condition,
    type defineDatabase,
    eq,
    isNotNull,
    isNull,
    type Relation,
} from "@destack/db";
import type { DatabaseConnection, Projection, Transaction } from "@destack/db/database";
import type { Environment } from "@destack/environment";
import {
    type Decision,
    type ObjectController,
    type ObjectReconciliation,
    type ObjectServer,
    relationship,
    Report,
    SYNCED,
} from "@destack/object";
import { Digest, type Identifier, present, schema } from "@destack/schema";
import { RequestId, Scope, Subject } from "@destack/sync";
import { ObjectRemote } from "@destack/object/client";
import type { ObjectStore } from "@destack/object/server";
import {
    AccessContext,
    Caller,
    Contact,
    principal,
    Authorization,
    Relationship,
} from "@destack/access";
import { Failure } from "@destack/error";
import { Scheduler } from "../machine/scheduler.ts";
import type { TelemetryScope } from "@destack/telemetry";

/** An assignment's placement, the space of which its change touches. */
const ASSIGNMENT_PLACEMENT: Relation = {
    table: accountObject.placement.table,
    cardinality: "one",
    on: { kind: "key", column: "id", parent: "placementId" },
};

/** The relations to a space of whom something in it is shared with. */
const SHARE_RELATIONS = [accountObject.COLLABORATOR, accountObject.ADDRESSEE];

/** A space's role on a machine: placed here, moving here, or leaving. */
export type SpaceRole = "primary" | "standby" | "leaving";

/** Control the replicas of the spaces this machine serves: place, limit and delete each. */
export function spaceServer(options: {
    /** The remote toward the universe, receiving the space's status as the space. */
    readonly remote: ObjectRemote;
    /** Whether the machine checks its spaces' use against their accounts' entitlements. */
    readonly isEnforcingEntitlements: boolean;
    /** The machine's telemetry. */
    readonly scope: TelemetryScope;
}): ObjectServer<typeof space> {
    return { methods: {}, controllers: [limit(options)] };
}

/** Limit each served space: its deletion, suspension, entitlements and schedule. */
function limit(options: Parameters<typeof spaceServer>[0]): ObjectController<typeof space> {
    const { isEnforcingEntitlements } = options;

    return {
        name: LIMIT_CONTROLLER,
        reads: [
            ...Space.primary.watches,
            ...Scheduler.watches,
            ...(isEnforcingEntitlements ? Entitlement.watches : []),
            // look again at a deleting space as each of its uninstalling installations changes
            {
                table: installation.table,
                where: { deletedAt: { isNotNull: true } },
                fields: ["deletedAt"],
                on: { id: "scope" },
            },
        ],
        reconcile: async ({ rows, database, store, now, signal }) => {
            // leave a space gone or another machine serves
            const [row] = rows;
            if (row === undefined || !(await Space.primary.has(database.snapshot(), row.id))) {
                return;
            }

            // delete a space whose deletion is requested
            if (row.deletedAt !== null) {
                await remove(row, { database, store, now }, options);

                return;
            }

            // suspend or resume the space's scope here as its row asks
            await mirrorSuspension(row, { database, store, now });

            // decide the entitlements and schedule the space
            const accountId = accountObject.account.identifier(row.scope);
            const plan = Entitlement.of(database, accountId, Scope.universe.id);
            const allowed = isEnforcingEntitlements ? await plan.enforce(row, now) : {};
            const placed = await Scheduler.schedule(row, store);
            const report = observe(placed, allowed);

            // record the pass's decision, and whether its row has it already
            const isRecorded = Report.isRecorded(row, report, ADMITTED_CONDITION);
            options.scope.span.current()?.setAttributes({
                "destack.space.reason": report.decision?.reason ?? "",
                "destack.space.is_recorded": isRecorded,
            });

            // report the status to the universe as the space itself if its row lacks it
            if (!isRecorded) {
                await send(options.remote, row, report, store, signal);
            }
        },
    };
}

/** Suspend or resume the scope of a space at its home here, from the space's row. */
async function mirrorSuspension(
    row: Space,
    reconciliation: Pick<ObjectReconciliation<typeof space>, "database" | "store" | "now">,
): Promise<void> {
    // leave a scope already as the row asks
    const { database, store, now } = reconciliation;
    const [scope] = await Scope.read(database.snapshot(), [row.id]);
    const isSuspended = present(scope, `the scope of ${row.id}`).suspendedAt !== null;
    if (isSuspended === (row.suspendedAt !== null)) {
        return;
    }

    // mark the scope as the store's principal
    await database.commit(async (transaction) => {
        const authorization = new Authorization(
            store.authorizer,
            transaction,
            () => AccessContext.of(Caller.of(store.principal), now),
            store.environment,
            { within: async () => [] },
        );
        const reference = space.reference(row.scope, row.id);
        await (row.suspendedAt === null
            ? authorization.resume(reference)
            : authorization.suspend(reference));
    });
}

/** Delete a space. */
async function remove(
    row: Space,
    reconciliation: Pick<ObjectReconciliation<typeof space>, "database" | "store" | "now">,
    options: Pick<Parameters<typeof spaceServer>[0], "remote">,
): Promise<void> {
    // request the uninstall of the installations not deleting yet as the space
    const { database, store, now } = reconciliation;
    const itself = principal.space.reference(Scope.universe.id, row.id);
    const installed = await database
        .select({
            id: installation.table.id,
            scope: installation.table.scope,
            packageId: installation.table.packageId,
            deletedAt: installation.table.deletedAt,
            dependencies: installationRevision.table.dependencies,
        })
        .from(installation.table)
        .leftJoin(
            installationRevision.table,
            eq(installationRevision.table.id, installation.table.desiredId),
        )
        .where(eq(installation.table.scope, row.id));
    const live = installed.filter((entry) => entry.deletedAt === null);
    if (live.length > 0) {
        await store.mutate(
            AccessContext.of(Caller.of(itself), now),
            {
                id: RequestId.create(store.environment),
                calls: Installation.dependentsFirst(live).map((entry) =>
                    installation.call("delete", installation.target(entry)),
                ),
            },
            { component: space.name },
        );
    }
    if (installed.length > 0) {
        return;
    }

    // remove its row at the universe as this machine; a repeated removal finds it gone
    const finalize = space.call("finalize", {
        accountId: row.scope,
        id: row.id,
        finalizer: LIMIT_CONTROLLER,
    });
    await ObjectRemote.mutate(options.remote, row.scope, {
        id: RequestId.create(store.environment),
        calls: [finalize],
    }).catch(refuseUnlessRemoved);
}

/** Rethrow a call's failure unless the universe already removed the row the call targets. */
function refuseUnlessRemoved(error: unknown): void {
    const { domain, reason } = Failure.of(error);
    if (domain !== "http" || reason !== "NOT_FOUND") {
        throw error;
    }
}

/** Describe a space's status: its placement or pending plan, and its exceeded resources. */
function observe(
    placed: Decision,
    allowed: Partial<Readonly<Record<SpaceResource, Decision>>>,
): Report {
    // take the placement's reason, else a pending plan's, for what keeps the space from current
    const decided = SPACE_RESOURCES.flatMap((resource) => {
        const decision = allowed[resource];

        return decision === undefined ? [] : [{ resource, ...decision }];
    });
    const pending = decided.find((decision) => decision.status === "unknown");
    const waiting = placed.status !== "true" ? placed : pending;
    const exceeded = Object.fromEntries(
        decided
            .filter((decision) => decision.status === "false")
            .map((decision) => [decision.resource, decision.message]),
    );

    // decide the limit condition true once nothing keeps the space waiting
    const decision: Decision =
        waiting === undefined
            ? { status: "true", reason: SYNCED, message: "" }
            : { status: waiting.status, reason: waiting.reason, message: waiting.message };

    return { decision, fields: { exceeded } };
}

/** Record a space's status at the universe, then wait for its replica. */
async function send(
    remote: ObjectRemote,
    row: Space,
    report: Report,
    store: ObjectStore,
    signal: AbortSignal,
): Promise<void> {
    // decide under the limit condition
    const call = Report.call(space, row, report, ADMITTED_CONDITION);
    const { watermark } = await ObjectRemote.mutate(
        remote,
        row.scope,
        { id: RequestId.create(store.environment), calls: [call] },
        Caller.of(principal.space.reference(Scope.universe.id, row.id)),
    );

    // wait for the replica to have the report
    await store.waitWatermarks([watermark], signal);
}

/** The projections of a space on its primary machine. */
export class SpaceProjector {
    /** The hosted space identifier. */
    readonly #spaceId: Identifier<"space">;
    /** The hosting machine identifier. */
    readonly #machineId: Identifier<"machine">;
    /** The space's database connection. */
    readonly #database: DatabaseConnection;
    /** The machine's environment. */
    readonly #environment: Environment;

    /** Create the projector of one hosted space partition. */
    constructor(options: {
        readonly spaceId: Identifier<"space">;
        readonly machineId: Identifier<"machine">;
        readonly database: DatabaseConnection;
        readonly environment: Environment;
    }) {
        // store the partition's identity, database and environment
        this.#spaceId = options.spaceId;
        this.#machineId = options.machineId;
        this.#database = options.database;
        this.#environment = options.environment;
    }

    /** Declare the projection instantiating the space once placed here. */
    placement(store: ObjectStore, main: ReturnType<typeof defineDatabase>): Projection {
        const here = { id: this.#spaceId };

        return {
            name: "destack.space.place",
            key: "id",
            result: "process",
            all: [{ table: accountObject.space.table, column: "id", where: here }],
            reads: [
                // take the space's row and its placement
                {
                    table: accountObject.space.table,
                    where: here,
                    fields: ["scope", "deletedAt"],
                },
                {
                    table: accountObject.placement.table,
                    fields: ["machineId"],
                    on: { id: "spaceId" },
                },
                // take the space again once its account's scope and hostnames arrive
                { table: Scope.table, where: { type: "account" }, fields: [], isListing: true },
                { table: accountObject.hostname.table, fields: ["name"], isListing: true },
            ],
            project: async (key) => this.#place(key, store, main),
        };
    }

    /** Declare the projection assigning the space's work to other machines doing it. */
    assignment(remote: ObjectRemote): Projection {
        return {
            name: "destack.space.assign",
            key: "id",
            result: "process",
            all: [{ table: accountObject.space.table, column: "id" }],
            reads: [
                // take a placement's space and the space of an assignment's placement
                {
                    table: accountObject.placement.table,
                    fields: ["machineId", "epoch"],
                    on: { id: "spaceId" },
                },
                {
                    table: accountObject.assignment.table,
                    fields: ["machineId"],
                    path: [ASSIGNMENT_PLACEMENT],
                    on: { id: "spaceId" },
                },
                // take the space of a placed job or deployment
                {
                    table: job.table,
                    fields: ["runnerId", "completedAt"],
                    on: { id: "scope" },
                },
                { table: deployment.table, fields: ["status", "machineId"], on: { id: "scope" } },
                // take the space of an installation selecting a machine's checkout
                {
                    table: installation.table,
                    fields: ["machineId", "deletedAt"],
                    on: { id: "scope" },
                },
            ],
            project: async (key) => this.#assign(key, remote),
        };
    }

    /** Instantiate the space once its placement and parent scope have arrived. */
    async #place(
        key: string,
        store: ObjectStore,
        main: ReturnType<typeof defineDatabase>,
    ): Promise<void> {
        // leave a space not placed here, deleting, or not yet replicated
        const spaceId = accountObject.space.identifier(key);
        const [placed] = await this.#database
            .select({ instantiated: Scope.table.scope, parent: accountObject.space.table.scope })
            .from(accountObject.placement.table)
            .innerJoin(
                accountObject.space.table,
                eq(accountObject.space.table.id, accountObject.placement.table.spaceId),
            )
            .leftJoin(Scope.table, eq(Scope.table.scope, accountObject.space.table.id))
            .where(
                and(
                    eq(accountObject.placement.table.spaceId, spaceId),
                    eq(accountObject.placement.table.machineId, this.#machineId),
                    isNull(accountObject.space.table.deletedAt),
                ),
            );
        if (placed === undefined || placed.instantiated !== null) {
            return;
        }

        // wait until the parent's scope has arrived
        const [parent] = await this.#database
            .select({ ancestors: Scope.table.ancestors })
            .from(Scope.table)
            .where(eq(Scope.table.scope, placed.parent));
        if (parent === undefined) {
            return;
        }

        // instantiate below the parent's ancestors in one transaction
        await this.#database.commit(async (transaction) => {
            await this.#receive(store, spaceId, [placed.parent, ...parent.ancestors], transaction);
            await this.#createMain(store, main, spaceId, transaction);
            await this.#install(store, spaceId, transaction);
        });
    }

    /** Receive a placed space at its primary below its ancestors. */
    async #receive(
        store: ObjectStore,
        spaceId: Identifier<"space">,
        ancestors: readonly string[],
        transaction: Transaction,
    ): Promise<void> {
        // read the account the space lives in and record its scope
        const [row] = await transaction
            .view()
            .read(accountObject.space.table)
            .findMany({ where: { id: spaceId } });
        const replicated = present(row, `the row of ${spaceId}`);
        const now = store.clock.now();
        const scope = accountObject.space.reference(replicated.scope, spaceId);
        const authorization = new Authorization(
            store.authorizer,
            transaction,
            () => AccessContext.of(Caller.of(store.principal), now),
            store.environment,
            { within: async () => [] },
        );
        await authorization.receive(scope, ancestors);
    }

    /** Create a space's main database in its own storage. */
    async #createMain(
        store: ObjectStore,
        main: ReturnType<typeof defineDatabase>,
        spaceId: Identifier<"space">,
        transaction: Transaction,
    ): Promise<void> {
        await store.mutate(
            store.as(installationObject.database),
            {
                id: RequestId.create(store.environment),
                calls: [
                    installationObject.database.call("create", {
                        ...installationObject.database.in(spaceId),
                        owner: Subject.object(
                            principal.space.reference(Scope.universe.id, spaceId),
                        ),
                        name: MAIN_DATABASE,
                        ...main.provision({
                            placement: { provider: SPACE_PROVIDER },
                            retention: "forever",
                        }),
                    }),
                ],
            },
            { transaction, scope: spaceId },
        );
    }

    /** Install the packages the space's row lists. */
    async #install(
        store: ObjectStore,
        spaceId: Identifier<"space">,
        transaction: Transaction,
    ): Promise<void> {
        // read the installations from the space row and install each
        const [row] = await transaction
            .view()
            .read(accountObject.space.table)
            .findMany({ where: { id: spaceId } });
        const { installations } = present(row, `the row of ${spaceId}`);
        await store.mutate(
            store.as(installation),
            {
                id: RequestId.create(store.environment),
                calls: installations.map(({ name, packageId, source }) =>
                    installation.call("create", {
                        ...installation.in(spaceId),
                        packageId,
                        source,
                        name,
                        trust: "trusted",
                    }),
                ),
            },
            { transaction, scope: spaceId },
        );
    }

    /** Assign machines with work in a space this machine serves and withdraw others. */
    async #assign(key: string, remote: ObjectRemote): Promise<void> {
        // act only for spaces placed on this machine
        const spaceId = accountObject.space.identifier(key);
        const [placed] = await this.#database
            .select()
            .from(accountObject.placement.table)
            .where(
                and(
                    eq(accountObject.placement.table.spaceId, spaceId),
                    eq(accountObject.placement.table.machineId, this.#machineId),
                ),
            );
        if (placed === undefined) {
            return;
        }

        // diff working machines against currently assigned machines
        const working = new Set(await this.#working(spaceId));
        working.delete(placed.machineId);
        const assigned = new Set(await this.#assigned(spaceId));
        const work = (name: "assign" | "unassign", machine: Identifier<"machine">) =>
            accountObject.placement.call(name, {
                accountId: placed.scope,
                id: placed.id,
                epoch: placed.epoch,
                machine,
            });

        // submit assign and unassign calls in one mutation
        const calls = [
            ...[...working.difference(assigned)].map((machine) => work("assign", machine)),
            ...[...assigned.difference(working)].map((machine) => work("unassign", machine)),
        ];
        if (calls.length > 0) {
            await ObjectRemote.mutate(remote, placed.scope, {
                id: RequestId.create(this.#environment),
                calls,
            });
        }
    }

    /** List machines currently assigned work for a space. */
    async #assigned(spaceId: Identifier<"space">): Promise<Identifier<"machine">[]> {
        // read the space's placement and its assigned machines
        const reader = this.#database.snapshot();
        const placed = await reader
            .read(accountObject.placement.table)
            .findFirst({ where: { space: { id: spaceId } } });
        const rows =
            placed === undefined
                ? []
                : await reader
                      .read(accountObject.assignment.table)
                      .findMany({ where: { placement: { id: placed.id } } });

        return rows.map((row) => row.machine.id);
    }

    /** List machines actively running jobs, deployments or checkouts in a space. */
    async #working(scope: Identifier<"space">): Promise<Identifier<"machine">[]> {
        const [jobs, deployments, developers] = await Promise.all([
            this.#database
                .select({ runnerId: job.table.runnerId })
                .from(job.table)
                .where(and(eq(job.table.scope, scope), isNull(job.table.completedAt))),
            this.#database
                .select({ machineId: deployment.table.machineId })
                .from(deployment.table)
                .where(
                    and(
                        eq(deployment.table.scope, scope),
                        Condition.render(Deployment.live(), deployment.table),
                        isNotNull(deployment.table.machineId),
                    ),
                ),
            this.#database
                .select({ machineId: installation.table.machineId })
                .from(installation.table)
                .where(
                    and(
                        eq(installation.table.scope, scope),
                        isNotNull(installation.table.machineId),
                    ),
                ),
        ]);

        return [
            ...jobs.map((row) =>
                schema.identifier("machine").parse(present(row.runnerId, "a placed job's runner")),
            ),
            ...[...deployments, ...developers].flatMap((row) =>
                row.machineId === null ? [] : [row.machineId],
            ),
        ];
    }

    /** Declare the projection of the shares with an address to the person who proves it. */
    claims(store: ObjectStore): Projection {
        return {
            name: "destack.space.claim",
            key: "id",
            result: "process",
            version: store.version,
            all: [{ table: accountObject.space.table, column: "id" }],
            reads: [
                // read the shares with addresses
                {
                    table: relationship.table,
                    where: { subjectType: principal.contact.name },
                    fields: ["subjectId", "expiresAt"],
                    on: { id: "scope" },
                },
                // read the addresses of the people with a session
                {
                    table: accountObject.spaceSession.table,
                    fields: ["email", "expiresAt", "revokedAt"],
                    on: { id: "spaceId" },
                },
            ],
            project: async (key) => this.#claim(key, store),
        };
    }

    /** Relate the people with a session to what the space shares with their address. */
    async #claim(key: string, store: ObjectStore): Promise<void> {
        // act only for the hosted space
        if (key !== this.#spaceId) {
            return;
        }

        // read the shares with addresses
        const reader = this.#database.snapshot();
        const scope = this.#spaceId;
        const relationships = reader.read(relationship.table);
        const shared = await relationships.findMany({
            where: {
                scope,
                roleId: { isNotNull: true },
                subject: { type: principal.contact.name },
            },
        });
        if (shared.length === 0) {
            return;
        }

        // read the current sessions with one of the addresses
        const now = store.clock.now();
        const emails = shared.map(({ subject }) => Contact.read(subject.id).address);
        const sessions = await reader.read(accountObject.spaceSession.table).findMany({
            where: {
                space: { id: scope },
                email: { in: emails },
                revokedAt: { isNull: true },
                OR: [{ expiresAt: { isNull: true } }, { expiresAt: { gt: now } }],
            },
        });

        // skip the types that the space does not serve yet
        const { authorizer } = store;
        const known = shared.filter(({ object }) => authorizer.schema.find(object) !== undefined);

        // relate each person the same way as their address
        const people = new Map(sessions.map((session) => [session.scope, session.email]));
        for (const [person, email] of people) {
            const subject = principal.user.reference(Scope.universe.id, person);
            const contact = Contact.key(Contact.email(present(email, "the session's address")));
            const owned = await relationships.findMany({ where: { scope, subject } });
            const calls = Addressee.claim(
                known.filter((each) => each.subject.id === contact),
                owned,
                subject,
                now,
            ).flat();
            if (calls.length > 0) {
                const id = RequestId.create(this.#environment);
                await store.mutate(store.as(relationship, now), { id, calls }, { scope });
            }
        }
    }

    /** Declare the projection of the space's collaborators and addressees. */
    collaborators(store: ObjectStore, remote: ObjectRemote): Projection {
        return {
            name: "destack.space.collaborator",
            key: "id",
            result: "process",
            all: [{ table: accountObject.space.table, column: "id" }],
            reads: [
                // read the relationships on its objects
                {
                    table: relationship.table,
                    fields: ["relation", "roleId", "subjectType", "subjectId", "expiresAt"],
                    on: { id: "objectScope" },
                },
                // read the relationships on the space
                {
                    table: relationship.table,
                    fields: ["relation", "subjectType", "subjectId", "expiresAt"],
                    on: { id: "objectId" },
                },
            ],
            project: async (key, { signal }) => this.#collaborator(key, signal, store, remote),
        };
    }

    /** Match the space's collaborators and addressees to whom its objects are shared with. */
    async #collaborator(
        key: string,
        signal: AbortSignal,
        store: ObjectStore,
        remote: ObjectRemote,
    ): Promise<void> {
        // act only for the hosted space
        if (key !== this.#spaceId) {
            return;
        }

        // read the space's row
        const reader = this.#database.snapshot();
        const row = await reader
            .read(accountObject.space.table)
            .findFirst({ where: { id: this.#spaceId } });

        // wait for the space's row to replicate
        if (row === undefined) {
            return;
        }

        // read the people and addresses with a role on something in the space
        const object = accountObject.space.reference(row.scope, row.id);
        const { schema: declared } = store.authorizer;
        const types = { in: [principal.user.name, principal.contact.name] };
        const found = await reader
            .read(relationship.table)
            .findMany({ where: { object: { scope: row.id }, subject: { type: types } } });

        // select the relation to the space that accepts each, and the share that ends last
        const shared = found.flatMap(({ roleId, subject, expiresAt }) => {
            const relation = SHARE_RELATIONS.find((each) =>
                declared.accepts({ object, relation: each, subject }),
            );

            return roleId === null || relation === undefined
                ? []
                : [{ relation, subject, expiresAt }];
        });
        const now = store.clock.now();
        const shares = SpaceProjector.#latest(shared, ({ subject }) => Subject.key(subject), now);

        // read the space's collaborators and addressees
        const known = await reader.read(relationship.table).findMany({
            where: {
                object: { type: accountObject.space.name, id: row.id },
                relation: { in: SHARE_RELATIONS },
                subject: { type: types },
            },
        });
        const current = new Map(known.map((each) => [Subject.key(each.subject), each]));

        // relate each new person or address, and each whose last share ends at another time
        const related = [...shares].flatMap(([share, { relation, subject, until }]) => {
            // compare the end with the one before
            const before = current.get(share);
            const isSame = before !== undefined && Relationship.until(before) === until;

            // relate it to the space until then
            const call = relationship.call("touch", {
                object,
                relation,
                subject,
                ...(Number.isFinite(until) ? { expiresAt: until } : {}),
            });

            return isSame
                ? []
                : [{ call, isNewAddress: before === undefined && principal.contact.is(subject) }];
        });

        // remove each person or address without a share
        const removed = known
            .filter((each) => !shares.has(Subject.key(each.subject)))
            .map((each) =>
                relationship.call("delete", { ...relationship.in(each.scope), id: each.id }),
            );

        // write each new address apart, as a day limits them
        const [together = [], apart = []] = [false, true].map((isNewAddress) =>
            related.filter((each) => each.isNewAddress === isNewAddress).map(({ call }) => call),
        );
        const writes = [[...together, ...removed], ...apart.map((call) => [call])];
        for (const calls of writes.filter((each) => each.length > 0)) {
            const { watermark } = await ObjectRemote.mutate(
                remote,
                row.scope,
                { id: RequestId.create(this.#environment), calls },
                Caller.of(principal.space.reference(Scope.universe.id, row.id)),
            );

            // wait for the replica to have the changes
            await store.waitWatermarks([watermark], signal);
        }
    }

    /** Declare the projection of the guests of the space's installations. */
    guests(store: ObjectStore): Projection {
        return {
            name: "destack.installation.guest",
            key: "id",
            result: "process",
            all: [{ table: accountObject.space.table, column: "id" }],
            reads: [
                // read the relationships on its objects
                {
                    table: relationship.table,
                    fields: [
                        "relation",
                        "roleId",
                        "subjectType",
                        "subjectId",
                        "expiresAt",
                        "linkDigest",
                    ],
                    on: { id: "objectScope" },
                },
                // read its installations
                {
                    table: installation.table,
                    fields: ["packageId", "deletedAt"],
                    on: { id: "scope" },
                },
            ],
            project: async (key) => this.#guests(key, store),
        };
    }

    /** Select the current share of each key that ends last. */
    static #latest<Share extends { readonly expiresAt: number | null }>(
        shares: readonly Share[],
        keyOf: (share: Share) => string,
        now: number,
    ): Map<string, Share & { readonly until: number }> {
        const latest = new Map<string, Share & { readonly until: number }>();
        for (const share of shares) {
            const key = keyOf(share);
            const until = Relationship.until(share);
            if (until > (latest.get(key)?.until ?? now)) {
                latest.set(key, { ...share, until });
            }
        }

        return latest;
    }

    /** Key a guest by the installation, the subject and the link. */
    static #key(
        id: string,
        share: { readonly subject: Subject; readonly linkDigest: string | null },
    ): string {
        return `${id} ${Subject.key(share.subject)} ${share.linkDigest ?? ""}`;
    }

    /** Match the guests of the space's installations to whom their objects are shared with. */
    async #guests(key: string, store: ObjectStore): Promise<void> {
        // act only for the hosted space
        if (key !== this.#spaceId) {
            return;
        }

        // read the installations, with the shares of the space's objects and the guests
        const reader = this.#database.snapshot();
        const installations = await reader
            .read(installation.table)
            .findMany({ where: { scope: this.#spaceId } });
        const related = await reader.read(relationship.table).findMany({
            where: {
                object: { scope: this.#spaceId },
                OR: [{ roleId: { isNotNull: true } }, { relation: GUEST }],
            },
        });

        // select a guest of the package's installation for each share, until the last one expires
        const now = store.clock.now();
        const packages = new Map(installations.map((row) => [row.packageId, row.id]));
        const accepts = (id: Identifier<"installation">, subject: Subject) => {
            const object = installation.reference(this.#spaceId, id);

            return store.authorizer.schema.accepts({ object, relation: GUEST, subject });
        };
        const shares = related.flatMap(({ object, roleId, subject, linkDigest, expiresAt }) => {
            // skip an object without an installation, and a subject that the relation refuses
            const id = packages.get(object.packageId);

            return id === undefined || roleId === null || !accepts(id, subject)
                ? []
                : [{ id, subject, linkDigest, expiresAt }];
        });
        const wanted = SpaceProjector.#latest(
            shares,
            (share) => SpaceProjector.#key(share.id, share),
            now,
        );

        // read the guests by the same key
        const guests = new Map(
            related
                .filter(({ object, relation }) => relation === GUEST && installation.is(object))
                .map((each) => [SpaceProjector.#key(each.object.id, each), each]),
        );

        // relate each new guest or changed expiry, and remove each without a share
        const changed = [...wanted].filter(([guest, { until }]) => {
            const before = guests.get(guest);

            return before === undefined || Relationship.until(before) !== until;
        });
        const removed = [...guests].filter(([guest]) => !wanted.has(guest));
        if (changed.length + removed.length === 0) {
            return;
        }

        // write the changes as the space
        const caller = Caller.of(principal.space.reference(Scope.universe.id, this.#spaceId));
        await this.#database.commit(async (transaction) => {
            const authorization = new Authorization(
                store.authorizer,
                transaction,
                () => AccessContext.of(caller, now),
                this.#environment,
                { within: async () => [] },
            );
            for (const [, { id, subject, linkDigest, until }] of changed) {
                const guest = {
                    object: installation.reference(this.#spaceId, id),
                    relation: GUEST,
                    subject,
                    ...(linkDigest === null ? {} : { link: { digest: Digest.parse(linkDigest) } }),
                    ...(Number.isFinite(until) ? { expiresAt: until } : {}),
                };
                await Relationship.touch(guest, authorization);
            }
            for (const [, { object, id }] of removed) {
                await Relationship.revoke(object, id, authorization);
            }
        });
    }
}
