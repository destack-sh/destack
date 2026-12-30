import { Hue } from "@destack/style";
import {
    type Decision,
    Limits,
    type MethodCallOf,
    type NextOf,
    type ObjectReconciliation,
    type ObjectServer,
    Report,
    type ResultOf,
    SYNCED,
} from "@destack/object";
import { accessRelationship, Contact, principal } from "@destack/access";
import { type Call, Scope } from "@destack/sync";
import type { SelectRecord } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { type DigestCrypto, type Identifier, schema } from "@destack/schema";
import { Directory } from "../client/directory.ts";
import { account } from "../object/account.ts";
import { identity } from "../object/identity.ts";
import { machine } from "../object/machine.ts";
import { INITIAL_PLACEMENT_EPOCH, Placement, placement } from "../object/placement.ts";
import type { Entitlement } from "./entitlement.ts";
import { decideSchedule } from "./placement.ts";
import {
    PLACE_CONTROLLER,
    READY_CONDITION,
    SERVE_CONTROLLER,
    Space,
    space,
    type SpaceRole,
} from "../object/space.ts";
import type { Installations } from "../object/installations.ts";
import { Suppression } from "../object/suppression.ts";
import { STOP_PATH } from "../authentication/path.ts";
import type { AccountOptions } from "./server.ts";
import { AccountError } from "../error/error.ts";

/** The emails a space sends one address a day: a booking, its change and its reminder. */
const EMAILS_PER_ADDRESS = 3;

/** The emails a space sends addresses a day: the 30 bookings of a small shop, three each. */
const EMAILS_PER_SPACE = 100;

/** The readiness of a space its machine serves. */
const SERVING: Decision = { status: "true", reason: SYNCED, message: "" };

/** The readiness of a space while its machine starts it. */
const STARTING: Decision = {
    status: "unknown",
    reason: "Starting",
    message: "its machine starts it",
};
/** Serve spaces, each installing the platform's installations. */
export function spaceServer(
    options: Pick<AccountOptions, "installations" | "entitlement" | "universe" | "keyring">,
): ObjectServer<typeof space> {
    const { installations, entitlement } = options;

    return {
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
            allowEmail: (context) => allowEmail(context, options),
            locate,
        },
        controllers: [
            {
                // TODO #Performance: select only pending spaces, once space keeps its machine as Kubernetes' spec.nodeName
                name: PLACE_CONTROLLER,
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
            {
                name: SERVE_CONTROLLER,
                // decide a live space ready once its machine reports serving it
                when: { deletedAt: { isNull: true } },
                reads: [{ table: placement.table, fields: ["status"], on: { id: "spaceId" } }],
                reconcile: ready,
            },
        ],
    };
}

/** Count an email to an address, and answer the links that stop the space's emails. */
async function allowEmail(
    context: MethodCallOf<typeof space, "allowEmail">,
    { universe, keyring }: Pick<AccountOptions, "universe" | "keyring">,
): Promise<ResultOf<typeof space, "allowEmail">> {
    // refuse an address that stopped the space's emails
    const { database } = context.transaction;
    const { address } = Contact.email(context.input.address);
    const correspondence = { address, space: space.identifier(context.target.id) };
    if (await Suppression.has(database, correspondence)) {
        throw AccountError.of("ADDRESS_BLOCKED", "cannot email the address: it stopped the emails");
    }

    // count the email for the address, by its digest, then for the space
    const digest = await Suppression.digest(correspondence, keyring);
    const limits = [
        { name: "address", key: digest, count: EMAILS_PER_ADDRESS },
        { name: "space", key: correspondence.space, count: EMAILS_PER_SPACE },
    ];
    for (const { name, key, count } of limits) {
        const label = `@destack/account/email/${name}`;
        const rate = { count, every: { days: 1 } };
        const retryAfter = await Limits.take(database, label, key, rate, context.now);
        if (retryAfter !== undefined) {
            throw AccountError.of(
                "EMAIL_EXHAUSTED",
                `email exceeds the limit of ${count} a day per '${name}'`,
                { retryAfter },
            );
        }
    }

    // write the token into the address of the page and of the endpoint
    const token = await Suppression.token(correspondence, keyring);
    const query = new URLSearchParams({ token });

    return {
        title: context.target.title,
        page: `${universe.page("stop").href}?${query}`,
        post: `${universe.issuer}${STOP_PATH}?${query}`,
    };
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
    // refuse the identifier of a present or deleted space, whose identity has other keys
    const spaceId = space.identifier(context.id);
    const former = await context.read(identity.table).findFirst({ where: { subject: spaceId } });
    if (former !== undefined) {
        throw AccountError.of("SPACE_EXISTS", `space '${spaceId}' already exists`);
    }

    // create the space with the platform's installations
    const accountId = schema.identifier("account").parse(context.scope);
    const { machine: chosen, role } = context.input;
    const requested = chosen === undefined ? undefined : machine.identifier(chosen);
    const { crypto } = context.environment;
    const target = await pickMachine(context, crypto, accountId, spaceId, requested);

    // create a machine's local or sandbox space once, under a free name
    const { name: preferred } = context.input;
    let name = preferred;
    if (role !== undefined && role !== "regular") {
        await requireRoleFree(context, accountId, target, role);
        name = await Space.uniqueName(context, accountId, preferred);
    }

    // store the hue its id picks when the caller picks no color
    const color = context.input.color ?? Hue.of(context.id);
    const created = await next(
        context.with({
            input: { ...context.input, name, color, installations },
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

/** Refuse a role but on a self-hosted machine without a live space of it in the account. */
async function requireRoleFree(
    reader: Pick<Snapshot, "read">,
    accountId: Identifier<"account">,
    machineId: Identifier<"machine"> | undefined,
    role: SpaceRole,
): Promise<void> {
    // refuse any machine but a self-hosted one, where the space stays
    const host =
        machineId === undefined
            ? undefined
            : await reader.read(machine.table).findFirst({ where: { id: machineId } });
    if (host?.kind !== "self") {
        throw AccountError.of(
            "MACHINE_INVALID",
            `role '${role}' is invalid: must name the self-hosted machine the space stays on`,
        );
    }

    // refuse a second space of the role on the machine
    const placements = await reader
        .read(placement.table)
        .findMany({ where: { scope: accountId, machine: { id: host.id } } });
    const existing = await reader.read(space.table).findFirst({
        where: {
            id: { in: placements.map((each) => each.space.id) },
            role,
            deletedAt: { isNull: true },
        },
    });
    if (existing !== undefined) {
        throw AccountError.of("SPACE_EXISTS", `space '${existing.id}' already exists`);
    }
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
    const placements = await reader.read(placement.table).findMany({
        where: { space: { id: { in: reconciliation.rows.map((row) => row.id) } } },
    });
    const isPlaced = new Set<string>(placements.map((entry) => entry.space.id));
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

/** Decide each space ready once its machine serves it, else starting. */
async function ready(reconciliation: ObjectReconciliation<typeof space>): Promise<void> {
    // read the placements of the spaces
    const placements = await reconciliation.database
        .snapshot()
        .read(placement.table)
        .findMany({ where: { space: { id: { in: reconciliation.rows.map((row) => row.id) } } } });
    const serving = new Set<string>(
        placements.filter((row) => row.status === "serving").map((row) => row.space.id),
    );

    // record each decision once
    const calls = reconciliation.rows.flatMap((row) => {
        const report = { decision: serving.has(row.id) ? SERVING : STARTING };

        return Report.isRecorded(row, report, READY_CONDITION)
            ? []
            : [Report.call(space, row, report, READY_CONDITION)];
    });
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
        epoch: INITIAL_PLACEMENT_EPOCH,
        schedule: decided,
    });
}
