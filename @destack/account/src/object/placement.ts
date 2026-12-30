import {
    accessRelationship,
    contained,
    none,
    principal,
    relation,
    Relationship,
    through,
    union,
} from "@destack/access";
import { eq, type SelectRecord, sql } from "@destack/db";
import type { ObjectReference } from "@destack/sync";
import type { DatabaseConnection, Snapshot } from "@destack/db/database";
import {
    Decision,
    defineObject,
    field,
    InstallationMount,
    type ObjectOf,
    SpaceMount,
} from "@destack/object";
import { Digest, type DigestCrypto, Identifier, present, schema } from "@destack/schema";
import { account } from "./account.ts";
import { machine } from "./machine.ts";
import { space } from "./space.ts";
import { AccountError } from "../error/error.ts";
import { argument, plural, t } from "@destack/locale";

/** The first placement epoch a newly created space starts at. */
export const INITIAL_PLACEMENT_EPOCH = 1;

/** Where the universe places a space for its tenancy: stay on its machine or move. */
export const Schedule = schema.discriminatedUnion("kind", [
    schema.object({
        /** The space stays on its machine. */
        kind: schema.literal("stay"),
        /** Why it stays: placed, unset, unentitled or without a machine to move to. */
        condition: Decision,
    }),
    schema.object({
        /** The space moves. */
        kind: schema.literal("move"),
        /** The machine it moves to. */
        machine: schema.identifier("machine"),
    }),
]);
/** Where a space's tenancy places it. */
export type Schedule = schema.Infer<typeof Schedule>;

/** Whether a placed space's machine serves it and its installations yet, as the machine reports. */
export const PLACEMENT_STATUSES = ["starting", "serving"] as const;

/** Whether a placed space's machine serves it yet. */
export type PlacementStatus = (typeof PLACEMENT_STATUSES)[number];

/** Where a space runs: the machine serving its databases at an epoch. */
const PlacementSchema = schema.object({
    /** The placed space. */
    space: schema.identifier("space"),
    /** The account the space belongs to. */
    scope: schema.identifier("account"),
    /** The machine serving the space's databases. */
    machine: schema.identifier("machine"),
    /** The epoch the machine serves the space at. */
    epoch: schema.number().int().min(1),
});
/** Where a space runs, and the machine a new space goes on. */
export const Placement = Object.assign(PlacementSchema, {
    /** Pick the machine for a space by rendezvous hashing, or none from no machines. */
    async pick(
        spaceId: Identifier<"space">,
        machines: readonly Identifier<"machine">[],
        crypto: DigestCrypto,
    ): Promise<Identifier<"machine"> | undefined> {
        // choose the machine whose digest with the space scores highest
        let best: { readonly machine: Identifier<"machine">; readonly score: string } | undefined;
        for (const candidate of machines) {
            const score = await Digest.of(`${spaceId}:${candidate}`, crypto);
            if (best === undefined || score > best.score) {
                best = { machine: candidate, score };
            }
        }

        return best?.machine;
    },

    /** Read the placements of some spaces in one read, skipping unplaced spaces. */
    async find(
        reader: Pick<Snapshot, "read">,
        spaces: readonly Identifier<"space">[],
    ): Promise<Placement[]> {
        const rows = await reader
            .read(placement.table)
            .findMany({ where: { space: { id: { in: [...spaces] } } } });

        return rows.map((row) => ({
            space: row.space.id,
            scope: row.scope,
            machine: row.machine.id,
            epoch: row.epoch,
        }));
    },

    /** Report whether a placed space has never served yet. */
    isUnserved(row: {
        readonly servedAt: number | null;
        readonly status: PlacementStatus;
    }): boolean {
        return row.servedAt === null && row.status !== "serving";
    },

    /** Report whether a placed space has not yet served on its current machine and epoch. */
    isStarting(row: { readonly status: PlacementStatus }): boolean {
        return row.status === "starting";
    },

    /** Report whether a space is on a machine: it runs there, or moves there now. */
    async isOn(
        reader: Pick<Snapshot, "read">,
        spaceId: Identifier<"space">,
        machineId: Identifier<"machine">,
    ): Promise<boolean> {
        const here = { id: machineId };
        const row = await reader.read(placement.table).findFirst({
            where: { space: { id: spaceId }, OR: [{ machine: here }, { target: here }] },
        });

        return row !== undefined;
    },

    /** List the machines that host an account as a tenant, directly or as every account. */
    async hosts(
        reader: Pick<Snapshot, "read">,
        tenant: Pick<SelectRecord<typeof account.table>, "id" | "scope">,
    ): Promise<SelectRecord<typeof machine.table>["id"][]> {
        // read the machines relating the account or every account as a tenant
        const tenancies = await reader.read(accessRelationship).findMany({
            where: {
                ...Relationship.to([account.reference(tenant.scope, tenant.id)]),
                object: {
                    packageId: machine.typeReference.packageId,
                    type: machine.typeReference.type,
                },
                relation: "tenant",
            },
        });

        return tenancies.map((row) => machine.identifier(row.object.id));
    },

    /** List the machines an account's spaces may be placed on: its region's that host it. */
    async candidates(
        reader: Pick<Snapshot, "read">,
        tenant: Pick<SelectRecord<typeof account.table>, "id" | "scope" | "region">,
    ): Promise<SelectRecord<typeof machine.table>["id"][]> {
        // filter the hosts to the standing ones in the region
        const candidates = await reader.read(machine.table).findMany({
            where: {
                id: { in: await Placement.hosts(reader, tenant) },
                region: { id: tenant.region.id },
                status: "enabled",
                deletedAt: { isNull: true },
            },
            orderBy: { id: "asc" },
        });

        return candidates
            .filter((candidate) => candidate.roles.includes("host"))
            .map((candidate) => candidate.id);
    },

    /** Require a standing machine of the space's account, or one of its candidates. */
    async requireMachine(
        reader: Pick<Snapshot, "read">,
        row: Pick<Placement, "scope">,
        target: Identifier<"machine">,
    ): Promise<Identifier<"machine">> {
        // read the target, allowing only an enabled or draining live host machine
        const found = await reader.read(machine.table).findFirst({ where: { id: target } });
        const isStanding =
            found !== undefined &&
            found.deletedAt === null &&
            found.status !== "disabled" &&
            found.roles.includes("host");

        // allow a machine of the account, one in its region hosting it, or a self-hosted one hosting it
        const isAccountMachine = isStanding && found.scope === row.scope;
        const owner = present(
            await reader.read(account.table).findFirst({ where: { id: row.scope } }),
            `the account ${row.scope}`,
        );
        const isCandidate =
            isStanding && (await Placement.candidates(reader, owner)).includes(target);
        const isSelfHost =
            isStanding &&
            found.kind === "self" &&
            (await Placement.hosts(reader, owner)).includes(target);
        if (!isAccountMachine && !isCandidate && !isSelfHost) {
            throw AccountError.of(
                "MACHINE_INVALID",
                `machine '${target}' is invalid: not a standing machine of the space's account or one hosting it`,
            );
        }

        return target;
    },

    /** Refuse a call at an epoch other than the space's current epoch. */
    requireServed(
        row: Pick<SelectRecord<typeof placement.table>, "space" | "epoch">,
        epoch: number,
    ): void {
        if (row.epoch !== epoch) {
            throw AccountError.of(
                "EPOCH_CONFLICT",
                `cannot place this space at epoch ${epoch}: not placed at that epoch`,
            );
        }
    },

    /** Replace `fromMachine` with `toMachine` across its spaces, raising each epoch by 1. */
    async replace(
        database: DatabaseConnection,
        fromMachine: Identifier<"machine">,
        toMachine: Identifier<"machine">,
    ): Promise<readonly { readonly space: Identifier<"space">; readonly epoch: number }[]> {
        // refuse no-op self-reassignment before opening a transaction
        if (fromMachine === toMachine) {
            throw AccountError.of(
                "MACHINE_INVALID",
                `machine '${toMachine}' is invalid: replacement must differ from lost machine`,
            );
        }

        // validate the replacement host and raise each affected placement's epoch atomically
        return await database.transaction(async (transaction) => {
            // require an enabled, non-deleted host machine in the same region as the lost machine
            const [[lost], [replacement]] = await Promise.all([
                transaction
                    .select({
                        id: machine.table.id,
                        regionId: machine.table.regionId,
                    })
                    .from(machine.table)
                    .where(eq(machine.table.id, fromMachine)),
                transaction
                    .select({
                        id: machine.table.id,
                        regionId: machine.table.regionId,
                        status: machine.table.status,
                        roles: machine.table.roles,
                        deletedAt: machine.table.deletedAt,
                    })
                    .from(machine.table)
                    .where(eq(machine.table.id, toMachine)),
            ]);
            const isStandingHost =
                replacement !== undefined &&
                replacement.deletedAt === null &&
                replacement.status === "enabled" &&
                replacement.roles.includes("host");
            if (!isStandingHost) {
                throw AccountError.of(
                    "MACHINE_INVALID",
                    `machine '${toMachine}' is invalid: must be an enabled host machine`,
                );
            }
            if (lost === undefined) {
                throw AccountError.of(
                    "MACHINE_INVALID",
                    `machine '${fromMachine}' is invalid: lost machine does not exist`,
                );
            }
            if (lost.regionId !== replacement.regionId) {
                throw AccountError.of(
                    "MACHINE_INVALID",
                    `machine '${toMachine}' is invalid: replacement must be in the same region as '${fromMachine}'`,
                );
            }

            // cancel any in-flight move targeting the lost machine (its source stays primary)
            await transaction
                .update(placement.table)
                .set({ targetId: null, transferId: null })
                .where(eq(placement.table.targetId, fromMachine));

            // reassign every space on the lost machine in one atomic UPDATE
            return await transaction
                .update(placement.table)
                .set({
                    machineId: toMachine,
                    epoch: sql`${placement.table.epoch} + 1`,
                    targetId: null,
                    transferId: null,
                    status: "starting",
                })
                .where(eq(placement.table.machineId, fromMachine))
                .returning({ space: placement.table.spaceId, epoch: placement.table.epoch });
        });
    },
});
/** Where a space runs. */
export type Placement = schema.Infer<typeof PlacementSchema>;

/** A space's placement and the URL its machine answers at now. */
export const PlacementEndpoint = Object.assign(
    schema.object({
        /** Where the space runs. */
        placement: PlacementSchema,
        /** The URL the placement's machine answers at. */
        url: schema.string(),
        /** Whether the machine serves the space yet. */
        status: schema.enum(PLACEMENT_STATUSES),
    }),
    {
        /** Read the host of the space's packages, or of an installation's in it. */
        host(
            endpoint: Pick<PlacementEndpoint, "placement" | "url">,
            installation?: string,
        ): { readonly partition: Identifier<"space">; readonly url: string } {
            const partition = endpoint.placement.space;
            const url =
                installation === undefined
                    ? SpaceMount.url(endpoint.url, partition)
                    : InstallationMount.url(endpoint.url, partition, installation);

            return { partition, url };
        },

        /** Read the placed space, as its account holds it. */
        space(endpoint: {
            readonly placement: { readonly scope: string; readonly space: string };
        }): ObjectReference {
            const { scope, space: spaceId } = endpoint.placement;

            return { ...space.typeReference, scope, id: spaceId };
        },
    },
);
/** A space's placement and the URL its machine answers at now. */
export type PlacementEndpoint = schema.Infer<typeof PlacementEndpoint>;

/** The epoch the calling machine serves a space at, which fences a previous machine. */
const Serving = schema.object({
    /** The epoch the calling machine serves the space at. */
    epoch: schema.number().int().min(1),
});

/** The machine to give work in a space, with the serving machine's epoch. */
const Worker = Serving.extend({
    /** The machine the work is for. */
    machine: schema.identifier("machine"),
});

/** Where a space runs. */
export const placement = defineObject(
    {
        name: "placement",
        plural: "placements",
        title: t`${plural(argument("count"), { one: "placement", other: "placements" })}`,
        scope: account,
        key: "space",
        fields: {
            /** The space placed. */
            space: field
                .reference((): ObjectOf<{ identity: "space" }> => space, { delete: "cascade" })
                .local()
                .immutable(),
            /** The machine serving the space. */
            machine: field.reference(principal.machine),
            /** The epoch the machine serves the space at. */
            epoch: field.integer(),
            /** The machine a pending move takes the space to. */
            target: field.reference(principal.machine).optional(),
            /** The transfer moving the space to the target machine. */
            transferId: field.string(schema.identifier("transfer")).optional(),
            /** Where the universe places the space for its tenancy. */
            schedule: field.json(Schedule),
            /** Whether the machine serves the space yet, as the machine reports. */
            status: field.enum(PLACEMENT_STATUSES).default("starting"),
            /** Timestamp when the space first served, absent until it has a database. */
            servedAt: field.integer().optional(),
        },
        constraints: {
            space: { kind: "unique", on: ["space"] },
            epoch: { kind: "check", condition: { epoch: { gt: 0 } } },
            target: {
                kind: "check",
                condition: {
                    OR: [
                        { target: { isNull: true } },
                        { target: { id: { ne: { field: "machine.id" } } } },
                    ],
                },
            },
            transfer: {
                kind: "check",
                condition: {
                    OR: [
                        { target: { isNull: true }, transferId: { isNull: true } },
                        { target: { isNotNull: true }, transferId: { isNotNull: true } },
                    ],
                },
            },
        },
        access: {
            relations: {
                space: { subjects: [principal.space], grantedBy: null },
            },
            permissions: {
                read: union(
                    relation("space"),
                    relation("machine"),
                    relation("target"),
                    through("account", "read"),
                    through("account", "serve"),
                    contained(principal.installation),
                ),
                create: none(),
                place: union(relation("machine"), relation("target")),
                move: relation("machine"),
                write: none(),
                serve: relation("machine"),
            },
            reserved: ["serve", "place", "move"],
        },
    },
    (method) => ({
        create: method.create({
            visibility: "package",
            fields: ["space", "machine", "epoch", "schedule"],
        }),

        /** Serve a space at an epoch. */
        place: method.mutation({
            permission: "place",
            input: Serving,
        }),

        /** Mark a space as moving to a target machine, as the machine serving it at its epoch. */
        move: method.mutation({
            permission: "move",
            input: Serving.extend({
                /** The machine the space moves to. */
                target: schema.identifier("machine"),
                /** The transfer moving it, which hands the target its identifier. */
                transferId: schema.identifier("transfer"),
            }),
        }),

        /** Decide again where the universe places the space for its tenancy, as the store. */
        decide: method.mutation({
            permission: "write",
            visibility: "package",
            input: schema.object({}),
        }),

        /** Report whether the machine serves the space yet, at its epoch. */
        report: method.mutation({
            permission: "serve",
            input: Serving.extend({ status: schema.enum(PLACEMENT_STATUSES) }),
        }),

        /** Read the account paying for the placed space's use, as the machine serving it. */
        payer: method.query({
            title: t.context("action")`Read payer`,
            isHidden: true,
            permission: "serve",
            output: schema.identifier("account"),
        }),

        /** End a space's placement, as the machine serving it at its epoch. */
        withdraw: method.mutation({
            permission: "move",
            input: Serving,
        }),

        /** Give a machine work in the space, as the machine serving it at its epoch. */
        assign: method.mutation({
            permission: "move",
            input: Worker,
        }),

        /** Withdraw a machine's work in the space, as the machine serving it at its epoch. */
        unassign: method.mutation({
            permission: "move",
            input: Worker,
        }),
    }),
);

/** Work a space gives a machine beside its serving machine, such as a checkout build. */
export const assignment = defineObject(
    {
        name: "assignment",
        plural: "assignments",
        title: t`${plural(argument("count"), { one: "assignment", other: "assignments" })}`,
        scope: "universe",
        fields: {
            /** The placement of the space with the work, whose removal ends the work. */
            placement: field.reference(placement, { delete: "cascade" }),
            /** The machine the work is for. */
            machine: field.reference(principal.machine).local(),
        },
        constraints: {
            work: { kind: "unique", on: ["placement", "machine"] },
        },
        access: {
            permissions: {
                read: union(relation("machine"), through("placement", "move")),
                write: none(),
            },
        },
    },
    (method) => ({
        /** Give a machine work in a space, as the machine serving it. */
        create: method.create({
            fields: ["placement", "machine"],
            visibility: "package",
        }),
        /** End a machine's work in a space, as the machine serving it. */
        delete: method.delete({ visibility: "package" }),
    }),
);
