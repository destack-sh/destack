import { Caller, principal, Relationship } from "@destack/access";
import type {
    MethodCall,
    MethodCallOf,
    ObjectReconciliation,
    ObjectServer,
    ResultOf,
} from "@destack/object";
import type { SelectRecord } from "@destack/db";
import type { Snapshot, Watch } from "@destack/db/database";
import { canonicalize, type DigestCrypto, type Identifier, present, schema } from "@destack/schema";
import { Account, account } from "../object/account.ts";
import type { Entitlement } from "./entitlement.ts";
import { Machine, machine } from "../object/machine.ts";
import { key } from "../object/key.ts";
import { assignment, Placement, placement, type Schedule } from "../object/placement.ts";
import { ObjectReference, Scope } from "@destack/sync";
import { space, type Tenancy } from "../object/space.ts";
import { AccountError } from "../error/error.ts";
import { StoreRelationship } from "./relationship.ts";

/** Serve placements, deciding tenancies by the accounts' plans. */
export function placementServer(
    entitlement: (accountId: Identifier<"account">) => Entitlement,
    watches: readonly Watch[],
): ObjectServer<typeof placement> {
    return {
        methods: {
            create: {
                // let the machine it is placed on serve the space and its account
                handle: async (context, next) => {
                    const created = await next();
                    await serve(context, created, created.machine.id);

                    return created;
                },
            },
            place: (context) => place(context, entitlement),
            move,
            decide: (context) => decide(context, entitlement),
            withdraw,
            report,
            assign,
            unassign,
            payer: (context) => Account.payer(context, context.target.scope),
        },
        controllers: [
            {
                name: "decide",
                // decide a placement again after each of its writes, which converges a decision a concurrent change outdated
                reads: [
                    // decide again once a machine comes, goes or changes its standing, for its account
                    {
                        table: machine.table,
                        fields: ["status", "deletedAt", "kind", "regionId"],
                        on: { scope: "scope" },
                    },
                    // TODO #Performance: decide only the machine's own and the waiting placements, once space keeps its machine

                    // decide again for every account of a managed machine's region
                    {
                        table: machine.table,
                        fields: ["status", "deletedAt", "kind", "regionId"],
                        path: [
                            {
                                table: account.table,
                                cardinality: "many",
                                on: { kind: "key", column: "regionId", parent: "regionId" },
                            },
                        ],
                        on: { scope: "id" },
                    },
                    // decide again for an account whose plan changed
                    ...watches,
                ],
                reconcile: (reconciliation) => decideChanged(reconciliation, entitlement),
            },
            {
                name: "suspend",
                // suspend a space once its machine's last key is revoked, as no machine serves it then
                reads: [{ table: key.table, fields: ["revokedAt"], on: { scope: "scope" } }],
                reconcile: suspendRevoked,
            },
        ],
    };
}

/** Serve a space at an epoch as the calling machine, ending any move. */
async function place(
    context: MethodCallOf<typeof placement, "place">,
    entitlement: (accountId: Identifier<"account">) => Entitlement,
): Promise<ResultOf<typeof placement, "place">> {
    // read the calling machine and its epoch
    const caller = schema.identifier("machine").parse(Caller.sender(context.caller).id);
    const { epoch } = context.input;

    // leave the placement at its epoch, advance to N+1 on move, or advance to N+2 on cancel
    const current = context.target;
    const isRetained = current.epoch === epoch && current.machine.id === caller;
    const isAdvanced =
        (current.epoch + 1 === epoch &&
            (current.machine.id === caller || current.target?.id === caller)) ||
        (current.epoch + 2 === epoch && current.machine.id === caller && current.target !== null);

    // refuse any other epoch or machine
    if (!isRetained && !isAdvanced) {
        throw AccountError.of(
            "PLACEMENT_CONFLICT",
            `cannot place this space on '${caller}': not placed on or moving to it at epoch ${epoch}`,
        );
    }

    // end any move and its receiver's access, and hand serving to a machine taking the space over
    await releaseReceivers(context, current, null);
    if (current.machine.id !== caller) {
        await unserve(context, current, current.machine.id);
        await serve(context, current, caller);
    }

    // serve the space at the epoch, decided again for the machine
    const machined = principal.machine.reference(Scope.universe.id, caller);
    const placed = { ...current, machine: machined };
    const decided = await decideSchedule(context, placed, context.environment.crypto, entitlement);

    // keep the status while the same machine serves the space
    return context.update({
        machine: machined,
        epoch,
        target: null,
        transferId: null,
        schedule: decided,
        status: current.machine.id === caller ? current.status : "starting",
    });
}

/** Mark a space as moving to a target machine, as the machine serving it at its epoch. */
async function move(
    context: MethodCallOf<typeof placement, "move">,
): Promise<ResultOf<typeof placement, "move">> {
    // refuse moving a machine's local or sandbox space, then mark the move at the machine's epoch
    const { target } = context;
    const moved = present(
        await context.read(space.table).findFirst({ where: { id: target.space.id } }),
        `space ${target.space.id}`,
    );
    if (moved.role !== "regular") {
        throw AccountError.of(
            "SPACE_MOVE_BLOCKED",
            `cannot move space '${target.space.id}': it is a space of machine '${target.machine.id}'`,
        );
    }
    Placement.requireServed(target, context.input.epoch);
    await Placement.requireMachine(context, target, context.input.target);

    // relate the target as the space's one receiver, keeping its relationship when it already is one
    await releaseReceivers(context, target, context.input.target);
    await StoreRelationship.touch(context, {
        object: space.reference(target.scope, target.space.id),
        relation: "receiver",
        subject: principal.machine.reference(Scope.universe.id, context.input.target),
    });

    return context.update({
        target: principal.machine.reference(Scope.universe.id, context.input.target),
        transferId: context.input.transferId,
    });
}

/** Let a machine serve a placed space and its account, which the account's sellers meter by. */
async function serve(
    context: MethodCall,
    row: Pick<SelectRecord<typeof placement.table>, "space" | "scope">,
    machineId: Identifier<"machine">,
): Promise<void> {
    const subject = principal.machine.reference(Scope.universe.id, machineId);
    await StoreRelationship.touch(context, {
        object: space.reference(row.scope, row.space.id),
        relation: "machine",
        subject,
    });
    await StoreRelationship.touch(context, {
        object: await accountOf(context, row.scope),
        relation: "server",
        subject,
    });
}

/** End a machine's serving of a placed space, and of its account once it serves none else. */
async function unserve(
    context: MethodCall,
    row: Pick<SelectRecord<typeof placement.table>, "space" | "scope">,
    machineId: Identifier<"machine">,
): Promise<void> {
    // end its serving of the space
    const subject = principal.machine.reference(Scope.universe.id, machineId);
    await StoreRelationship.delete(context, {
        object: space.reference(row.scope, row.space.id),
        relation: "machine",
        subject,
    });

    // end its serving of the account once no other space of it stays placed there
    const others = await context.read(placement).findMany({
        where: {
            scope: row.scope,
            machine: { id: machineId },
            space: { id: { ne: row.space.id } },
        },
    });
    if (others.length === 0) {
        await StoreRelationship.delete(context, {
            object: await accountOf(context, row.scope),
            relation: "server",
            subject,
        });
    }
}

/** Revoke the receivers of a space's moves but a kept machine, as the store. */
async function releaseReceivers(
    context: MethodCall,
    row: Pick<SelectRecord<typeof placement.table>, "space" | "scope">,
    kept: Identifier<"machine"> | null,
): Promise<void> {
    // read the receivers other than the kept machine
    const object = space.reference(row.scope, row.space.id);
    const receivers = await Relationship.read(context, object, { relation: "receiver" });
    const released = receivers.filter((each) => each.subject.id !== kept);

    // revoke each, which ends its replication of the space's chain
    for (const each of released) {
        const subject = each.subject;
        await StoreRelationship.delete(context, { object, relation: "receiver", subject });
    }
}

/** Decide where a space's tenancy places it, recording a changed decision. */
async function decide(
    context: MethodCallOf<typeof placement, "decide">,
    entitlement: (accountId: Identifier<"account">) => Entitlement,
): Promise<ResultOf<typeof placement, "decide">> {
    const { target } = context;
    const decided = await decideSchedule(context, target, context.environment.crypto, entitlement);

    return canonicalize(target.schedule) === canonicalize(decided)
        ? target
        : context.update({ schedule: decided });
}

/** Decide a placement again as its inputs changed, recording a changed decision. */
async function decideChanged(
    reconciliation: ObjectReconciliation<typeof placement>,
    entitlement: (accountId: Identifier<"account">) => Entitlement,
): Promise<void> {
    // find the placements whose decision changed, as the latest commits read
    const reader = reconciliation.database.snapshot();
    const crypto = reconciliation.store.environment.crypto;
    const decided = await Promise.all(
        reconciliation.rows.map(async (row) => ({
            row,
            isChanged:
                canonicalize(row.schedule) !==
                canonicalize(await decideSchedule(reader, row, crypto, entitlement)),
        })),
    );
    const changed = decided.filter(({ isChanged }) => isChanged);

    // decide them again in one transaction, which reads what it decides on
    if (changed.length > 0) {
        await reconciliation.mutate(
            changed.map(({ row }) => placement.call("decide", placement.target(row))),
        );
    }
}

/** Suspend the running spaces whose machine has no unrevoked key left. */
async function suspendRevoked(
    reconciliation: ObjectReconciliation<typeof placement>,
): Promise<void> {
    // find the placements whose machine every key was revoked of
    const reader = reconciliation.database.snapshot();
    const revoked = await Promise.all(
        reconciliation.rows.map(async (row) => {
            const keys = await reader.read(key.table).findMany({
                where: {
                    parent: {
                        packageId: machine.typeReference.packageId,
                        type: machine.name,
                        id: row.machine.id,
                    },
                    revokedAt: { isNull: true },
                },
            });

            return keys.length === 0 ? [row.space.id] : [];
        }),
    );

    // suspend their spaces that still run
    const spaces = await reader
        .read(space.table)
        .findMany({ where: { id: { in: revoked.flat() }, suspendedAt: { isNull: true } } });
    if (spaces.length > 0) {
        await reconciliation.mutate(spaces.map((row) => space.call("suspend", space.target(row))));
    }
}

/** Decide where a space's tenancy places it, by its plan and the machines it may use. */
export async function decideSchedule(
    reader: Pick<Snapshot, "read">,
    row: Pick<SelectRecord<typeof placement.table>, "space" | "scope" | "machine">,
    crypto: DigestCrypto,
    entitlement: (accountId: Identifier<"account">) => Entitlement,
): Promise<Schedule> {
    // read the space's tenancy and the machine serving it
    const placed = present(
        await reader.read(space.table).findFirst({ where: { id: row.space.id } }),
        `space ${row.space.id}`,
    );
    const serving = present(
        await reader.read(machine.table).findFirst({ where: { id: row.machine.id } }),
        `machine ${row.machine.id}`,
    );

    // read the tenancy the space asks for
    const current = Machine.tenancy(serving, row.scope);
    const isAutomatic = placed.tenancy === "automatic";
    const asked = isAutomatic ? current : placed.tenancy;
    const allowed = await entitlement(row.scope).decide({
        kind: "tenancy",
        tenancy: asked,
    });
    const isStanding = serving.status === "enabled" && serving.deletedAt === null;

    // leave a machine's local or sandbox space on it, whatever its tenancy
    if (placed.role !== "regular") {
        const message = `a space of ${row.machine.id}`;

        return { kind: "stay", condition: { status: "true", reason: "Machine", message } };
    }
    // refuse a tenancy a person set that the account's plan does not unlock
    else if (!isAutomatic && allowed.status !== "true") {
        return { kind: "stay", condition: allowed };
    }
    // leave a space on a standing machine of its tenancy, saying whether a person set it
    else if (asked === current && isStanding) {
        const reason = isAutomatic ? "Automatic" : "Placed";
        const message = `placed ${current} on ${row.machine.id}`;

        return { kind: "stay", condition: { status: "true", reason, message } };
    }
    // move it to its tenancy's machine, or leave it where no machine runs the tenancy
    else {
        return await tenancyMachine(reader, row, asked, crypto);
    }
}

/** Find the machine running a tenancy for a space, a region's or the account's own. */
async function tenancyMachine(
    reader: Pick<Snapshot, "read">,
    row: Pick<SelectRecord<typeof placement.table>, "space" | "scope">,
    asked: Tenancy,
    crypto: DigestCrypto,
): Promise<Schedule> {
    // read the candidates for a shared space, else the account's own machines of the tenancy's kind
    const kind = asked === "self" ? "self" : "managed";
    const owner = present(
        await reader.read(account.table).findFirst({ where: { id: row.scope } }),
        `account ${row.scope}`,
    );
    const regionId = owner.region.id;
    const standing = { status: "enabled", deletedAt: { isNull: true } } as const;
    const ids =
        asked === "shared"
            ? await Placement.candidates(reader, owner)
            : (
                  await reader.read(machine.table).findMany({
                      where: { scope: row.scope, kind, ...standing },
                      orderBy: { id: "asc" },
                  })
              ).map((candidate) => candidate.id);
    const [only] = ids;

    // pick a candidate for a shared space, staying where none serves it
    if (asked === "shared") {
        const picked = await Placement.pick(row.space.id, ids, crypto);
        const message = `no shared machine serves ${regionId}`;

        return picked === undefined
            ? { kind: "stay", condition: { status: "false", reason: "NoSharedMachine", message } }
            : { kind: "move", machine: picked };
    }
    // stay without a machine of the kind
    else if (only === undefined) {
        const message = `the account has no ${kind} machine`;

        return { kind: "stay", condition: { status: "false", reason: "NoMachine", message } };
    }
    // stay rather than choose among several
    else if (ids.length > 1) {
        const message = `transfer the space to one of the account's machines: ${ids.join(", ")}`;

        return { kind: "stay", condition: { status: "false", reason: "Ambiguous", message } };
    }
    // move it to the one machine
    else {
        return { kind: "move", machine: only };
    }
}

/** End a space's placement as the machine serving it, its work with it. */
async function withdraw(
    context: MethodCallOf<typeof placement, "withdraw">,
): Promise<ResultOf<typeof placement, "withdraw">> {
    // remove the placement at the machine's epoch, which removes the work its assignments give
    const { target } = context;
    Placement.requireServed(target, context.input.epoch);
    await unserve(context, target, target.machine.id);
    await context.remove();

    return target;
}

/** Record whether the machine serves the space yet, as the machine serving it at its epoch. */
async function report(
    context: MethodCallOf<typeof placement, "report">,
): Promise<ResultOf<typeof placement, "report">> {
    Placement.requireServed(context.target, context.input.epoch);

    return context.update({
        status: context.input.status,
        ...(context.input.status === "serving" && context.target.servedAt === null
            ? { servedAt: context.now }
            : {}),
    });
}

/** Give a machine work in a space once, as the machine serving it at its epoch. */
async function assign(
    context: MethodCallOf<typeof placement, "assign">,
): Promise<ResultOf<typeof placement, "assign">> {
    // read the machine's work in the space at the machine's epoch
    const { target } = context;
    Placement.requireServed(target, context.input.epoch);
    const work = {
        placement: placement.reference(target.scope, target.id),
        machine: principal.machine.reference(Scope.universe.id, context.input.machine),
    };
    const assigned = await context.read(assignment).findFirst({ where: work });

    // give the work once
    if (assigned === undefined) {
        await context.mutate(context.self, [assignment.call("create", work)]);
    }

    return target;
}

/** Withdraw a machine's work in a space, as the machine serving it at its epoch. */
async function unassign(
    context: MethodCallOf<typeof placement, "unassign">,
): Promise<ResultOf<typeof placement, "unassign">> {
    // end the machine's work at the machine's epoch
    const { target } = context;
    Placement.requireServed(target, context.input.epoch);
    const assigned = await context.read(assignment).findMany({
        where: { placement: { id: target.id }, machine: { id: context.input.machine } },
    });
    if (assigned.length > 0) {
        await context.mutate(
            context.self,
            assigned.map((row) => assignment.call("delete", assignment.target(row))),
        );
    }

    return target;
}

/** Read an account's reference, the object its serving machines relate to. */
async function accountOf(context: MethodCall, accountId: string): Promise<ObjectReference> {
    const owner = await Account.of(context, accountId);

    return account.reference(owner.scope, owner.id);
}
