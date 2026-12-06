import { eq, sql, type SQL, type SQLWrapper, type SelectRecord } from "@destack/db";
import type { DatabaseConnection, Snapshot, Watch } from "@destack/db/database";
import {
    approval,
    defineObject,
    field,
    type KeyFields,
    controlled,
    shareable,
    StackTarget,
    suspendable,
} from "@destack/object";
import { RISKS } from "@destack/resource";
import { type Identifier, present, schema } from "@destack/schema";
import { Scope, replica } from "@destack/sync";
import { Account, account } from "./account.ts";
import { organization } from "./organization.ts";
import { Home } from "./home.ts";
import { sudo } from "../authentication/sudo.ts";
import {
    anyone,
    contained,
    none,
    permission,
    principal,
    relation,
    self,
    through,
    union,
    type Creation,
} from "@destack/access";
import { SPACE_NAME_LENGTH, SpaceName } from "../address/address.ts";
import { Label } from "../address/label.ts";
import { AccountError } from "../error/error.ts";
import { machine } from "./machine.ts";
import { PlacementEndpoint } from "./placement.ts";
import { argument, plural, t } from "@destack/locale";

/** The tenancies: another account's machines, or the account's managed or self-hosted ones. */
export const TENANCIES = ["shared", "dedicated", "self"] as const;

/** Where a space's work runs: another account's machines, or the account's own. */
export const Tenancy = schema.enum(TENANCIES);
/** Where a space's work runs. */
export type Tenancy = schema.Infer<typeof Tenancy>;

/** The roles of a space: a regular one, or a machine's local or sandbox space of an account. */
export const SPACE_ROLES = ["regular", "local", "sandbox"] as const;

/** What a space is for: regular, or the local or sandbox space of the machine it is placed on. */
export const SpaceRole = schema.enum(SPACE_ROLES);
/** What a space is for. */
export type SpaceRole = schema.Infer<typeof SpaceRole>;

/** The condition the universe decides on where it places a space. */
export const PLACE_CONDITION = "place";

/** The condition a space's machine decides on its entitlements. */
export const LIMIT_CONDITION = "limit";

/** The resources an account's plan limits a space's use of. */
export const SPACE_RESOURCES = ["database", "bucket", "compute", "network"] as const;

/** A resource an account's plan limits a space's use of. */
export type SpaceResource = (typeof SPACE_RESOURCES)[number];

/** The longest space title, in characters: a line of a sidebar with room to spare. */
const TITLE_LENGTH = 128;

/** An isolated place for installations and their data. */
export const space = defineObject(
    {
        name: "space",
        plural: "spaces",
        title: t`${plural(argument("count"), { one: "Space", other: "Spaces" })}`,
        scope: account,
        fields: {
            /** The unique address within the account. */
            name: field.string(SpaceName),
            /** The display text, absent to show the name. */
            title: field.string(schema.string().min(1).max(TITLE_LENGTH)).optional(),
            /** The least risk a resource plan waits for approval at. */
            approval: field.enum(RISKS).default("backward-incompatible"),
            /** The app the space installs at its creation and opens at. */
            home: field.json(Home),
            /** Where a person chose the space's work runs, absent to keep it on its machine. */
            tenancy: field.enum(TENANCIES).optional(),
            /** What the space is for: a local or sandbox space stays on its machine. */
            role: field.enum(SPACE_ROLES).default("regular"),
            /** The resources whose entitlement the space exceeds, with why. */
            exceeded: field
                .json(schema.partialRecord(schema.enum(SPACE_RESOURCES), schema.string()))
                .default({}),
        },
        indexes: { name: { on: ["name"], across: () => account, renamed: "former" } },
        presentable: { card: ["name", "tenancy"] },
        // keep each change, as the tracked objects read through a space decide their past reads by it
        retention: "history",
        constraints: {
            account: {
                kind: "foreignKey",
                on: ["scope"],
                references: { object: () => account, on: ["id"] },
                onDelete: "no action",
            },
            scopeId: { kind: "unique", on: ["scope", "id"] },
            name: { kind: "check", condition: { name: Label.condition(SPACE_NAME_LENGTH) } },
        },
        container: "scope",
        access: {
            represents: principal.space,
            // let a change ask the space's managers as one set, as its plans do
            contributes: [{ object: () => approval, relation: "approver", members: "manage" }],
            relations: {
                // the outsiders who find the space without reading it
                guest: { subjects: [principal.user, anyone.all()], grantedBy: "manage" },
                // the machine the space moves to, which its placement relates while the move runs
                receiver: { subjects: [principal.machine], grantedBy: "receive" },
                // the machine the space is placed on, related by its placement
                machine: { subjects: [principal.machine], grantedBy: "receive" },
                // the home of the space's account, related as the space is created
                home: { subjects: [principal.space], grantedBy: "receive" },
            },
            permissions: {
                // let the space's managers, the machines serving it and each space itself read its row
                read: union(permission("manage"), permission("serve"), contained(principal.space)),
                // let the space's readers, its guests and the installations living in it find it
                list: union(permission("read"), relation("guest"), contained()),
                create: permission("write"),
                // let the account's managers manage its spaces, beside the owners its sharing binds
                manage: through("account", "manage"),
                update: permission("manage"),
                delete: permission("manage"),
                rotate: permission("manage"),
                // leave the space's resources to its installations, which declare them
                provision: none(),
                // let the platform relate the machine a move targets
                receive: none(),
                // let the space and its installations and the machines serving it or receiving it replicate its chain
                replicate: union(contained(), relation("receiver"), permission("serve")),

                // let the space's readers read its operational telemetry and product analytics, its managers unmasked
                observe: permission("read"),
                analyze: permission("read"),
                unmask: permission("manage"),
                // let the machine it is placed on and its account's home serve it
                serve: union(relation("machine"), relation("home")),
                // let the space and the machines serving it control it, so a machine finalizes the space it removed
                control: union(self(), permission("serve")),
            },
            reserved: ["replicate", "receive", "serve", "provision"],
            elevated: { delete: sudo, rotate: sudo },
            suspended: ["read", "list", "update", "manage"],
        },
        traits: [
            // report the universe's placing and the serving machine's limits, which releases a deleted space
            controlled({
                conditions: [PLACE_CONDITION, LIMIT_CONDITION],
                finalizers: [LIMIT_CONDITION],
            }),
            shareable({ isPublic: true }),
            suspendable({ by: "update" }),
        ],
    },
    (method) => ({
        list: method.list("list"),
        // make a new space the owner of itself, since its code acts in it
        create: method.create("create", {
            fields: ["name", "title", "home", "role"],
            filled: ["home"],
            input: schema.object({
                /** The machine to place it on, by its identifier or its name. */
                machine: StackTarget.on(
                    schema.lazy(() => machine.addressSchema),
                    () => machine,
                ).exactOptional(),
            }),
        }),
        update: method.update("update", { fields: ["title", "approval", "tenancy"] }),

        /** Move a space to another address within its account. */
        rename: method.mutation({
            title: t.context("action")`Rename`,
            permission: "update",
            input: schema.object({
                /** The new address. */
                name: SpaceName,
            }),
        }),

        delete: method.delete("delete"),

        /** Read the space's address `<name>--<handle>` in its account. */
        address: method.query({
            title: t.context("action")`Read address`,
            permission: "read",
            output: schema.object({
                /** The address. */
                address: schema.string().min(1),
            }),
        }),

        /** Locate the space's placement and the URL its machine answers at now. */
        locate: method.query({
            title: t.context("action")`Locate`,
            permission: "read",
            output: schema.lazy(() => PlacementEndpoint),
        }),
    }),
).implement({ methods: { rename: (call) => call.update({ name: call.input.name }) } });
/** A space row in the space's database. */
export type Space = SelectRecord<typeof space.table>;

/** The resources whose exceeded entitlement throttles a space's requests. */
export const THROTTLED_RESOURCES = [
    "compute",
    "network",
] as const satisfies readonly SpaceResource[];

/** The space checks, reads and replicates of a serving machine. */
export const Space = {
    /** Build a space's creation access: itself as owner, its home as server, a home's guests. */
    creation(row: Pick<Space, "id" | "scope">): Creation {
        // relate the account's home, which serves its spaces
        const home = Account.home(account.identifier(row.scope));
        const served = {
            relation: "home",
            subject: principal.space.reference(Scope.universe.id, home),
        };

        // let anyone find an account's home, whose objects each decide who reads them
        const open =
            row.id === home ? [{ relation: "guest", subject: anyone.reference("*", "*") }] : [];

        return {
            owner: principal.space.reference(Scope.universe.id, row.id),
            relationships: [served, ...open],
        };
    },

    /** List the spaces of the accounts a payer pays for: its accounts and its organizations'. */
    async paidBy(snapshot: Snapshot, payer: Identifier<"account">): Promise<Identifier<"space">[]> {
        // take the payer itself, and the accounts of the organizations it pays for
        const paid = await snapshot.read(organization.table).findMany({ where: { payer } });
        const accounts =
            paid.length === 0
                ? []
                : await snapshot
                      .read(account.table)
                      .findMany({ where: { scope: { in: paid.map((row) => row.id) } } });
        const accountIds = [payer, ...accounts.map((row) => row.id)];

        // list their spaces
        const rows = await snapshot
            .read(space.table)
            .findMany({ where: { scope: { in: accountIds } } });

        return rows.map((row) => row.id);
    },

    /** The rows `isServing` reads beside the space's own: its scope and its replicas. */
    serving: [
        { table: Scope.table, fields: ["fencedAt"], on: { id: "scope" } },
        { table: replica, fields: [], on: { id: "scope" } },
    ] satisfies Watch[],

    /** Report whether a space's database serves the space now. */
    async isServing(view: Pick<Snapshot, "read">, spaceId: Identifier<"space">): Promise<boolean> {
        // read the space, its scope and a replica of it
        const [row, scope, existing] = await Promise.all([
            view.read(space.table).findFirst({ where: { id: spaceId } }),
            view.read(Scope.table).findFirst({ where: { scope: spaceId } }),
            view.read(replica).findFirst({ where: { scope: spaceId } }),
        ]);

        return row !== undefined && scope?.fencedAt === null && existing === undefined;
    },

    /** Select the keys of the spaces within a space or account scope. */
    async within(database: DatabaseConnection, scope: string): Promise<KeyFields[]> {
        // take a space as itself
        const spaceId = schema.identifier("space").safeParse(scope);
        if (spaceId.success) {
            return [{ id: spaceId.data }];
        }

        // select an account's spaces
        const accountId = schema.identifier("account").safeParse(scope);

        return accountId.success
            ? database
                  .select({ id: space.table.id })
                  .from(space.table)
                  .where(eq(space.table.scope, accountId.data))
            : [];
    },

    /** Match the space a database serves by its identifier: born here, unfenced and no replica. */
    served(id: SQLWrapper = space.table.id): SQL {
        return sql`EXISTS (SELECT 1 FROM ${Scope.table} WHERE ${Scope.table.scope} = ${id} AND ${Scope.table.fencedAt} IS NULL) AND NOT EXISTS (SELECT 1 FROM ${replica} WHERE ${replica.scope} = ${id})`;
    },

    /** Match a space a database has not given birth to by its identifier: no scope, no replica. */
    unborn(id: SQLWrapper = space.table.id): SQL {
        return sql`NOT EXISTS (SELECT 1 FROM ${Scope.table} WHERE ${Scope.table.scope} = ${id}) AND NOT EXISTS (SELECT 1 FROM ${replica} WHERE ${replica.scope} = ${id})`;
    },

    /** Read a space's row, refusing an unknown space. */
    async read(snapshot: Pick<Snapshot, "read">, spaceId: string): Promise<Space> {
        const id = schema.identifier("space").parse(spaceId);

        return present(
            await snapshot.read(space.table).findFirst({ where: { id } }),
            `space ${spaceId}`,
        );
    },

    /** Find the first exceeded resource that throttles a space's requests, absent when none is. */
    throttled(row: Pick<Space, "exceeded">): SpaceResource | undefined {
        return THROTTLED_RESOURCES.find((resource) => row.exceeded[resource] !== undefined);
    },

    /** Refuse a resource use beyond a space's entitlement, with why it is exceeded. */
    requireWithin(row: Pick<Space, "id" | "exceeded">, resource: SpaceResource): void {
        // refuse an exceeded resource with why it is exceeded
        const exceeded = row.exceeded[resource];
        if (exceeded !== undefined) {
            throw AccountError.of(
                "ENTITLEMENT_EXHAUSTED",
                `space '${row.id}' exceeds its entitlement: '${exceeded}'`,
            );
        }
    },
};
