import type { MethodCallOf, NextOf, ObjectReconciliation, ResultOf } from "@destack/object";
import { accessRelationship, principal } from "@destack/access";
import { type Call, Scope } from "@destack/sync";
import type { SelectRecord } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { type DigestCrypto, type Identifier, present, schema } from "@destack/schema";
import { SpaceAddress } from "../address/address.ts";
import { Directory } from "../client/directory.ts";
import { account } from "../object/account.ts";
import { machine } from "../object/machine.ts";
import { Placement, placement } from "../object/placement.ts";
import type { Entitlement } from "./entitlement.ts";
import { decideSchedule } from "./placement.ts";
import { PLACE_CONDITION, Space, space } from "../object/space.ts";
import type { Installations } from "../object/installations.ts";
import type { user } from "../object/user.ts";
import { AccountError } from "../error/error.ts";

/** Implement spaces, each installing the platform's installations unless given others. */
export function implementSpace(
    installations: Installations,
    entitlement: (accountId: Identifier<"account">) => Entitlement,
): typeof space {
    return space.implement({
        methods: {
            create: {
                // make the space the owner of itself
                relate: (_call, created) =>
                    Space.creation({
                        id: schema.identifier("space").parse(created.id),
                        scope: account.identifier(created.scope),
                    }),
                handle: (context, next) => create(context, next, installations, entitlement),
            },
            update: { handle: update },
            address,
            locate,
        },
        controllers: [
            {
                // TODO #Performance: select only pending spaces, once space keeps its machine as Kubernetes' spec.nodeName
                name: PLACE_CONDITION,
                // place a live space without a placement once a machine hosts its account
                when: { deletedAt: { isNull: true } },
                reads: [
                    // place again once a managed machine of the account's region comes or changes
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
                    // place again once a machine hosts a tenant
                    {
                        table: accessRelationship,
                        where: { relation: "tenant", objectType: machine.typeReference.type },
                        fields: ["subjectId"],
                        path: [
                            {
                                table: machine.table,
                                cardinality: "one",
                                on: { kind: "key", column: "id", parent: "objectId" },
                            },
                            {
                                table: account.table,
                                cardinality: "many",
                                on: { kind: "key", column: "regionId", parent: "regionId" },
                            },
                        ],
                        on: { scope: "id" },
                    },
                ],
                reconcile: (reconciliation) => place(reconciliation, entitlement),
            },
        ],
    });
}

/** Read a space's address from its name and its account's handle. */
async function address(
    context: MethodCallOf<typeof space, "address">,
): Promise<ResultOf<typeof space, "address">> {
    const { target } = context;
    const owner = present(
        await context
            .read(account)
            .findFirst({ where: { id: schema.identifier("account").parse(target.scope) } }),
        `the account of ${target.id}`,
    );

    return { address: SpaceAddress.of({ space: target.name, handle: owner.handle }) };
}

/** Locate the space's placement and its machine's URL. */
async function locate(
    context: MethodCallOf<typeof space, "locate">,
): Promise<ResultOf<typeof space, "locate">> {
    const spaceId = space.identifier(context.target.id);

    return await new Directory(context).locate(spaceId, context.environment.clock.now());
}

/** Create a space with its installations, placed at the first epoch once a machine takes it. */
async function create(
    context: MethodCallOf<typeof space, "create">,
    next: NextOf<typeof space, "create">,
    installations: Installations,
    entitlement: (accountId: Identifier<"account">) => Entitlement,
): Promise<ResultOf<typeof space, "create">> {
    // create the space with its installations, the platform's by default
    const accountId = schema.identifier("account").parse(context.scope);
    const spaceId = space.identifier(context.id);
    const { machine: chosen, role } = context.input;
    const requested = chosen === undefined ? undefined : machine.identifier(chosen);
    const { crypto } = context.environment;
    const target = await pickMachine(context, crypto, accountId, spaceId, requested);

    // refuse a local or sandbox space anywhere but on the self-hosted machine it stays on
    const host =
        target === undefined
            ? undefined
            : await context.read(machine.table).findFirst({ where: { id: target } });
    if (role !== undefined && role !== "regular" && host?.kind !== "self") {
        throw AccountError.of(
            "MACHINE_INVALID",
            `role '${role}' is invalid: must name the self-hosted machine the space stays on`,
        );
    }
    const created = await next(
        context.with({
            input: {
                ...context.input,
                installations: context.input.installations ?? installations,
            },
        }),
    );

    // place it in the same transaction, else leave it pending until a machine hosts its account
    if (target !== undefined) {
        await context.mutate(context.self, [
            await placementCall(
                context,
                crypto,
                {
                    space: space.reference(accountId, spaceId),
                    scope: accountId,
                    machine: principal.machine.reference(Scope.universe.id, target),
                },
                entitlement,
            ),
        ]);
    }

    return created;
}

/** Update a space, deciding its placement again when its tenancy changes. */
async function update(
    context: MethodCallOf<typeof space, "update">,
    next: NextOf<typeof space, "update">,
): Promise<ResultOf<typeof space, "update">> {
    // update the space
    const updated = await next(context);
    if (updated.tenancy === context.target.tenancy) {
        return updated;
    }

    // decide its placement again for the new tenancy
    const { scope, id } = context.target;
    await context.mutate(context.self, [placement.call("decide", placement.target({ scope, id }))]);

    return updated;
}

/** Read the machine a new space of an account runs on, none while no machine hosts it. */
async function pickMachine(
    reader: Pick<Snapshot, "read">,
    crypto: DigestCrypto,
    accountId: Identifier<"account">,
    spaceId: Identifier<"space">,
    machineId: Identifier<"machine"> | undefined,
): Promise<Identifier<"machine"> | undefined> {
    // place it on the given machine the account may use
    if (machineId !== undefined) {
        return Placement.requireMachine(reader, { scope: accountId }, machineId);
    }

    // place it on the candidate scoring highest for it
    const owner = await reader.read(account.table).findFirst({ where: { id: accountId } });
    if (owner === undefined) {
        throw AccountError.of("ACCOUNT_NOT_FOUND", "account not found");
    }
    const shared = await Placement.candidates(reader, owner);
    const picked = await Placement.pick(spaceId, shared, crypto);

    return picked === undefined ? undefined : schema.identifier("machine").parse(picked);
}

/** Place each live space without a placement on a candidate, leaving the rest waiting. */
async function place(
    reconciliation: ObjectReconciliation<typeof space>,
    entitlement: (accountId: Identifier<"account">) => Entitlement,
): Promise<void> {
    // read which spaces have no placement yet
    const reader = reconciliation.database.snapshot();
    const placed = await reader.read(placement.table).findMany({
        where: { space: { id: { in: reconciliation.rows.map((row) => row.id) } } },
    });
    const isPlaced = new Set<string>(placed.map((entry) => entry.space.id));
    const pending = reconciliation.rows.filter((row) => !isPlaced.has(row.id));

    // place each on the machine that scores highest for it
    const { crypto } = reconciliation.store.environment;
    const calls: Call[] = [];
    for (const row of pending) {
        const accountId = schema.identifier("account").parse(row.scope);
        const spaceId = space.identifier(row.id);
        const target = await pickMachine(reader, crypto, accountId, spaceId, undefined);
        if (target !== undefined) {
            const taken = {
                space: space.reference(accountId, spaceId),
                scope: accountId,
                machine: principal.machine.reference(Scope.universe.id, target),
            };
            calls.push(await placementCall(reader, crypto, taken, entitlement));
        }
    }
    if (calls.length > 0) {
        await reconciliation.mutate(calls);
    }
}

/** Read the call placing a space on a machine at the first epoch, decided for that machine. */
async function placementCall(
    reader: Pick<Snapshot, "read">,
    crypto: DigestCrypto,
    placed: Pick<SelectRecord<typeof placement.table>, "space" | "scope" | "machine">,
    entitlement: (accountId: Identifier<"account">) => Entitlement,
): Promise<Call> {
    const decided = await decideSchedule(reader, placed, crypto, entitlement);

    return placement.call("create", {
        ...placement.in(placed.scope),
        space: placed.space,
        machine: placed.machine,
        epoch: 1,
        schedule: decided,
    });
}

/** List the spaces a user can open, in their accounts and others', by address. */
export async function spaces(
    context: MethodCallOf<typeof user, "spaces">,
): Promise<ResultOf<typeof user, "spaces">> {
    // read the user's own accounts, and the spaces they have a role in
    const person = principal.user.reference(Scope.universe.id, context.target.id);
    const owned = await context.read(account).findMany({ where: { scope: context.target.id } });
    const held = await context.read(accessRelationship).findMany({
        where: {
            subject: person,
            object: { packageId: space.typeReference.packageId, type: space.name },
        },
    });
    const ids = [...new Set(held.map((row) => space.identifier(row.object.id)))];

    // read the spaces of either, then their accounts' handles
    const rows = await context.read(space).findMany({
        where: { OR: [{ scope: { in: owned.map((each) => each.id) } }, { id: { in: ids } }] },
    });
    const accounts = await context
        .read(account)
        .findMany({ where: { id: { in: rows.map((each) => each.scope) } } });
    const handles = new Map<string, string>(accounts.map((each) => [each.id, each.handle]));

    // write each space's address beside its account and identifier, sorted by address
    const items = rows.map((each) => {
        const handle = present(handles.get(each.scope), `the handle of account '${each.scope}'`);
        const written = SpaceAddress.of({ space: each.name, handle });

        return { address: written, account: each.scope, id: each.id };
    });

    return { items: items.toSorted((left, right) => left.address.localeCompare(right.address)) };
}
