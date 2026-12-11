import { installation, installationRevision, Installation } from "@destack/installation/object";
import {
    LIMIT_CONDITION,
    Space,
    space,
    SPACE_RESOURCES,
    type SpaceResource,
} from "@destack/account/object";
import { Entitlement } from "@destack/finance/object";
import { enforceSpace } from "./entitlement.ts";
import { eq } from "@destack/db";
import {
    type Decision,
    type ObjectController,
    type ObjectReconciliation,
    Report,
    SYNCED,
} from "@destack/object";
import { present } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { ObjectRemote } from "@destack/object/client";
import type { ObjectStore } from "@destack/object/server";
import { AccessContext, Caller, principal, Authorization } from "@destack/access";
import { Failure } from "@destack/error";
import { Scheduler } from "../machine/scheduler.ts";
import type { TelemetryScope } from "@destack/telemetry";

/** A space's role on a machine: placed here, moving here, or leaving. */
export type SpaceRole = "primary" | "standby" | "leaving";

/** Control the replicas of the spaces this machine serves: place, limit and delete each. */
export function implementSpace(options: {
    /** The remote toward the universe, receiving the space's status as the space. */
    readonly remote: ObjectRemote;
    /** Whether the machine checks its spaces' use against their accounts' entitlements. */
    readonly isEnforcingEntitlements: boolean;
    /** The machine's telemetry. */
    readonly scope: TelemetryScope;
}) {
    return space.implement({ methods: {}, controllers: [limit(options)] });
}

/** Limit each served space: its deletion, suspension, entitlements and schedule. */
function limit(options: Parameters<typeof implementSpace>[0]): ObjectController<typeof space> {
    const { isEnforcingEntitlements } = options;

    return {
        name: LIMIT_CONDITION,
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
            const allowed = isEnforcingEntitlements ? await enforceSpace(row, database, now) : {};
            const placed = await Scheduler.schedule(row, store);
            const report = observe(placed, allowed);

            // record the pass's decision, and whether its row has it already
            const isRecorded = Report.isRecorded(row, report, LIMIT_CONDITION);
            options.scope.span.current()?.setAttributes({
                "destack.space.reason": report.decision?.reason ?? "",
                "destack.space.is_recorded": isRecorded,
            });

            // report the status to the universe as the space itself, unless its row has it already
            if (!isRecorded) {
                await send(options.remote, row, report, store, signal);
            }
        },
    };
}

/** Suspend or resume the scope of a space at its home here, as the space's row asks. */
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
    options: Pick<Parameters<typeof implementSpace>[0], "remote">,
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

    // remove its row at the universe as this machine, which a repeated removal finds gone
    const finalize = space.call("finalize", {
        accountId: row.scope,
        id: row.id,
        finalizer: LIMIT_CONDITION,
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
    // take the placement's reason, else a pending plan's, as what keeps the space from current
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
    const call = Report.call(space, row, report, LIMIT_CONDITION);
    const { watermark } = await ObjectRemote.mutate(
        remote,
        row.scope,
        { id: RequestId.create(store.environment), calls: [call] },
        Caller.of(principal.space.reference(Scope.universe.id, row.id)),
    );

    // wait for the replica to have the report
    await store.waitWatermarks([watermark], signal);
}
