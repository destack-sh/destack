import { eq, sql, type SQL, type SQLWrapper, type SelectRecord } from "@destack/db";
import type { DatabaseConnection, Snapshot, Watch } from "@destack/db/database";
import {
    approval,
    defineObject,
    field,
    type KeyFields,
    type MethodCall,
    controlled,
    shareable,
    StackTarget,
    suspendable,
    presentable,
} from "@destack/object";
import type { Risk } from "@destack/resource";
import { type Identifier, present, schema } from "@destack/schema";
import { Scope, replica } from "@destack/sync";
import { Account, account } from "./account.ts";
import { organization } from "./organization.ts";
import { Installations } from "./installations.ts";
import { sudo } from "../authentication/sudo.ts";
import {
    anyone,
    assignee,
    contained,
    member,
    none,
    permission,
    principal,
    relation,
    Role,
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
import { argument, plural, t, type Message } from "@destack/locale";

/** The tenancies: another account's machines, or the account's managed or self-hosted ones. */
export const TENANCIES = ["shared", "dedicated", "self"] as const;

/** Where a space's work runs: another account's machines, or the account's own. */
export const Tenancy = schema.enum(TENANCIES);
/** Where a space's work runs. */
export type Tenancy = schema.Infer<typeof Tenancy>;

/** The title of each hosting option. */
const HOSTINGS = {
    automatic: { title: t.context("option")`Automatic` },
    shared: { title: t.context("option")`Shared computers` },
    dedicated: { title: t.context("option")`Managed computers of your own` },
    self: { title: t.context("option")`Your own computers` },
} as const satisfies Record<Tenancy | "automatic", { readonly title: Message }>;

/** What waits for approval at each risk. */
const APPROVALS = {
    safe: { title: t.context("option")`Every change` },
    fallible: { title: t.context("option")`Changes that can fail` },
    "backward-incompatible": { title: t.context("option")`Breaking changes` },
    destructive: { title: t.context("option")`Changes that delete data` },
    privileged: { title: t.context("option")`Changes to access` },
} as const satisfies Record<Risk, { readonly title: Message }>;

/** The roles of a space: a regular one, or a machine's local or sandbox space of an account. */
export const SPACE_ROLES = ["regular", "local", "sandbox"] as const;

/** What a space is for: regular, or the local or sandbox space of the machine it is placed on. */
export const SpaceRole = schema.enum(SPACE_ROLES);
/** What a space is for. */
export type SpaceRole = schema.Infer<typeof SpaceRole>;

/** Whether the universe placed a space on a machine. */
export const SCHEDULED_CONDITION = "scheduled";

/** The universe's controller placing spaces. */
export const PLACE_CONTROLLER = "place";

/** Whether a space stays within its account's entitlements. */
export const ADMITTED_CONDITION = "admitted";

/** The machine's controller limiting a space, releasing a deleted one. */
export const LIMIT_CONTROLLER = "limit";

/** Whether a space's machine serves it and its installations. */
export const READY_CONDITION = "ready";

/** The machine serving a space. */
export const SERVE_CONTROLLER = "serve";

/** The resources an account's plan limits a space's use of. */
export const SPACE_RESOURCES = ["database", "bucket", "compute", "network"] as const;

/** A resource an account's plan limits a space's use of. */
export type SpaceResource = (typeof SPACE_RESOURCES)[number];

/** The longest space title, in characters: a line of a sidebar with room to spare. */
const TITLE_LENGTH = 128;

/** The relation of a person with a share of something in the space. */
export const COLLABORATOR = "collaborator";

/** An isolated place for installations and their data. */
export const space = defineObject(
    {
        name: "space",
        plural: "spaces",
        title: t`${plural(argument("count"), { one: "space", other: "spaces" })}`,
        scope: account,
        fields: {
            /** The unique address within the account. */
            name: field.string(SpaceName).labeled(t.context("label")`address`),
            /** The display text. */
            title: field
                .string(schema.string().min(1).max(TITLE_LENGTH))
                .labeled(t.context("label")`title`),
            /** The least risk a resource plan waits for approval at. */
            approval: field
                .enum(APPROVALS)
                .default("destructive")
                .labeled(t.context("label")`approval`)
                .described(t`These changes and riskier ones need approval.`),
            /** The packages the space installs at its creation, Home among them. */
            installations: field.json(Installations),
            /** Where the space's apps and data run. */
            tenancy: field
                .enum(HOSTINGS)
                .default("automatic")
                .labeled(t.context("label")`hosting`)
                .described(t`Where the space’s apps and data run.`),
            /** What the space is for: a local or sandbox space stays on its machine. */
            role: field
                .enum(SPACE_ROLES)
                .default("regular")
                .labeled(t.context("label")`role`),
            /** The resources whose entitlement the space exceeds, with why. */
            exceeded: field
                .json(schema.partialRecord(schema.enum(SPACE_RESOURCES), schema.string()))
                .default({}),
        },
        indexes: { name: { on: ["name"], across: () => account, renamed: "former" } },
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
            contributes: [{ object: () => approval, relation: "approver", members: "manage" }],
            relations: {
                guest: { subjects: [principal.user, anyone.all()], grantedBy: "manage" },
                [COLLABORATOR]: { subjects: [principal.user], grantedBy: "control" },
                receiver: { subjects: [principal.machine], grantedBy: "receive" },
                machine: { subjects: [principal.machine], grantedBy: "receive" },
                home: { subjects: [principal.space], grantedBy: "receive" },
            },
            permissions: {
                read: union(permission("manage"), permission("serve"), contained(principal.space)),
                list: union(
                    permission("read"),
                    relation("guest"),
                    relation(COLLABORATOR),
                    contained(),
                ),
                locate: union(permission("read"), through("account", "publish")),
                create: permission("write"),
                manage: through("account", "manage"),
                delete: permission("manage"),
                rotate: permission("manage"),
                provision: none(),
                receive: none(),
                replicate: union(contained(), relation("receiver"), permission("serve")),

                members: union(
                    permission("manage"),
                    permission("serve"),
                    relation("collaborator"),
                    member(),
                    assignee(),
                ),
                observe: permission("manage"),
                analyze: permission("read"),
                reveal: permission("manage"),
                serve: union(relation("machine"), relation("home")),
                control: union(self(), permission("serve")),
                email: self(),
            },
            guard: { read: "read", except: ["name", "title", "icon", "color", "revision"] },
            relationships: { read: "members" },
            reserved: ["replicate", "receive", "serve", "provision", "email"],
            elevated: { delete: sudo, rotate: sudo },
            suspended: ["read", "list", "manage"],
        },
        traits: [
            controlled({
                conditions: {
                    [SCHEDULED_CONDITION]: {
                        controller: PLACE_CONTROLLER,
                        title: t.context("label")`Location`,
                        reasons: {
                            NoMachine: t`The account has no computer that can run it.`,
                            NoSharedMachine: t`No shared computer can run it.`,
                            Ambiguous: t`Choose the computer that runs it.`,
                        },
                    },
                    [ADMITTED_CONDITION]: {
                        controller: LIMIT_CONTROLLER,
                        title: t.context("label")`Limits`,
                    },
                    [READY_CONDITION]: {
                        controller: SERVE_CONTROLLER,
                        title: t.context("label")`Start`,
                        reasons: { Starting: t`Starting the space.` },
                    },
                },
                finalizers: [LIMIT_CONTROLLER],
            }),
            shareable({ isPublic: true }),
            suspendable({ by: "manage" }),
            presentable({
                title: "title",
                icon: true,
                color: true,
                card: ["name", "tenancy"],
                properties: ["name", "tenancy"],
            }),
        ],
    },
    (method) => ({
        list: method.list(),
        // make a new space the owner of itself, since its code acts in it
        create: method.create({
            fields: ["name", "title", "color", "installations", "role"],
            filled: ["installations"],
            input: schema.object({
                /** The machine to place it on, by its identifier or its name. */
                machine: StackTarget.on(
                    schema.lazy(() => machine.addressSchema),
                    () => machine,
                ).exactOptional(),
            }),
        }),
        update: method.update({
            permission: "manage",
            fields: ["title", "icon", "color", "approval", "tenancy"],
        }),

        /** Move a space to another address within its account. */
        rename: method.mutation({
            title: t.context("action")`Change address`,
            success: t`Address of ${argument("objects")} changed`,
            failure: t`Could not change the address of ${argument("objects")}`,
            icon: "pencil",
            permission: "manage",
            input: schema.object({
                /** The new address. */
                name: SpaceName,
            }),
        }),

        delete: method.delete(),

        /** Count an email to an address, and answer the links that stop the space's emails. */
        allowEmail: method.mutation({
            title: t.context("action")`Allow email`,
            isHidden: true,
            permission: "email",
            input: schema.object({
                /** The address. */
                address: schema.sensitive(schema.email(), "personal"),
            }),
            output: schema.object({
                /** The title of the space. */
                title: schema.string(),
                /** The page on which a person stops them. */
                page: schema.url(),
                /** The address at which a mail program stops them (RFC 8058). */
                post: schema.url(),
            }),
            isPredicted: false,
        }),

        /** Locate the space's placement and its machine's URL. */
        locate: method.query({
            title: t.context("action")`Locate`,
            isHidden: true,
            permission: "locate",
            output: schema.lazy(() => PlacementEndpoint),
        }),
    }),
);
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

        // open the space to its account's members as viewers
        const members = {
            role: Role.VIEWER.id,
            subject: { ...account.reference(Scope.universe.id, row.scope), relation: "member" },
        };

        return {
            owner: principal.space.reference(Scope.universe.id, row.id),
            relationships: [served, ...open, members],
        };
    },

    /** Take a preferred space name, or its first free numbered variant in the account. */
    async uniqueName(
        context: Pick<MethodCall, "read">,
        accountId: Identifier<"account">,
        preferred: string,
    ): Promise<string> {
        // read the names of the account's live spaces
        const rows = await context.read(space).findMany({ where: { scope: accountId } });

        return SpaceName.free(preferred, new Set(rows.map((row) => row.name)));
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

    /** The spaces whose writes live in a database: born here, unfenced, without a replica here. */
    primary: {
        /** Match a primary space by its identifier, inside a statement. */
        where(id: SQLWrapper = space.table.id): SQL {
            return sql`EXISTS (SELECT 1 FROM ${Scope.table} WHERE ${Scope.table.scope} = ${id} AND ${Scope.table.fencedAt} IS NULL) AND NOT EXISTS (SELECT 1 FROM ${replica} WHERE ${replica.scope} = ${id})`;
        },

        /** Read the primary spaces. */
        async read(view: Pick<Snapshot, "read">): Promise<Identifier<"space">[]> {
            // read the unfenced scopes that are spaces
            const scopes = await view
                .read(Scope.table)
                .findMany({ where: { fencedAt: { isNull: true } } });
            const spaces = scopes.flatMap((row) => {
                const parsed = schema.identifier("space").safeParse(row.scope);

                return parsed.success ? [parsed.data] : [];
            });

            // leave out the spaces with a replica here
            const replicas = await view
                .read(replica)
                .findMany({ where: { scope: { in: spaces } } });
            const replicated = new Set(replicas.map((row) => row.scope));

            return spaces.filter((id) => !replicated.has(id));
        },

        /** Report whether a space is primary here. */
        async has(view: Pick<Snapshot, "read">, spaceId: Identifier<"space">): Promise<boolean> {
            // read the space, its scope and a replica of it
            const [row, scope, existing] = await Promise.all([
                view.read(space.table).findFirst({ where: { id: spaceId } }),
                view.read(Scope.table).findFirst({ where: { scope: spaceId } }),
                view.read(replica).findFirst({ where: { scope: spaceId } }),
            ]);

            return row !== undefined && scope?.fencedAt === null && existing === undefined;
        },

        /** The rows the reads watch beside the space's own: its scope and its replicas. */
        watches: [
            { table: Scope.table, fields: ["fencedAt"], on: { id: "scope" } },
            { table: replica, fields: [], on: { id: "scope" } },
        ] satisfies Watch[],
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
