import {
    AccessContext,
    anyone,
    Authorization,
    Caller,
    contained,
    none,
    permission,
    principal,
    relation,
    through,
    union,
    universe,
    type Creation,
} from "@destack/access";
import { ObjectReference, RequestId, Scope, type Subject } from "@destack/sync";
import { type RelationalQueryBuilder, type Row, type SelectRecord, Table } from "@destack/db";
import type { Snapshot, Transaction } from "@destack/db/database";
import type { ObjectStore } from "@destack/object/server";
import {
    Claim,
    claimTable,
    defineObject,
    field,
    grant,
    type MethodCall,
    trashable,
    shareable,
} from "@destack/object";
import { Identifier, Retention, schema } from "@destack/schema";
import { Hue } from "@destack/style";
import { Label } from "../address/label.ts";
import { AccountHandle, HANDLE_LENGTH, type HandleAvailability } from "../address/handle.ts";
import { organization } from "./organization.ts";
import { Region, region, type RegionCode } from "./region.ts";
import { User, user } from "./user.ts";
import { sudo } from "../authentication/sudo.ts";
import { DisplayName } from "./display-name.ts";
import { AccountError } from "../error/error.ts";
import { Animal } from "./animal.ts";
import { argument, plural, t } from "@destack/locale";

/** The name of every account's home space. */
export const HOME_SPACE = "home";

/** The installation a person lands in after signing in, which every space installs. */
export const HOME_INSTALLATION = "home";

/** An account, the scope of its spaces. */
export const account = defineObject(
    {
        name: "account",
        plural: "accounts",
        title: t`${plural(argument("count"), { one: "account", other: "accounts" })}`,
        scope: [user, organization],
        fields: {
            /** The globally unique handle scoping the account's package names. */
            handle: field.string(AccountHandle).labeled(t.context("label")`handle`),
            /** The display name. */
            name: field.string(DisplayName).labeled(t.context("label")`name`),
            /** The jurisdiction the account's spaces store data in. */
            region: field.reference(region, { delete: "restrict" }),
            /** Whether the account is its user's personal account or a shared one. */
            kind: field.enum(["personal", "shared"]).default("shared"),
        },
        key: { on: "handle", renamed: "former" },
        indexes: {
            handle: { on: ["handle"], across: () => universe, renamed: "former" },
            lookalike: { on: ["handle"], across: () => universe, fold: "hyphens" },
        },
        retention: "history",
        constraints: {
            handle: { kind: "index", on: ["handle"] },
            scope: { kind: "index", on: ["scope"] },
            personal: { kind: "index", on: ["scope"], unique: true, where: { kind: "personal" } },
            kind: {
                kind: "check",
                condition: { OR: [{ kind: "shared" }, { scope: { startsWith: "user-" } }] },
            },
            handleForm: { kind: "check", condition: { handle: Label.condition(HANDLE_LENGTH) } },
        },
        container: "scope",
        access: {
            attributes: { kind: "string" },
            relations: {
                merchant: { subjects: [region.members("sell")], grantedBy: "place" },
                server: { subjects: [principal.machine], grantedBy: "place" },
                home: { subjects: [principal.space] },
                publisher: {
                    subjects: [principal.user, principal.client],
                    grantedBy: "manage",
                    open: true,
                },
                member: {
                    subjects: [principal.user, principal.agent, principal.group.members("member")],
                    grantedBy: "manage",
                },
                public: { subjects: [anyone.all()] },
            },
            permissions: {
                member: union(relation("member"), through("organization", "member")),
                read: union(
                    through("user", "act"),
                    contained(principal.space, principal.machine),
                    permission("member"),
                    relation("merchant"),
                    permission("serve"),
                ),
                comment: through("organization", "manage"),
                manage: union(through("user", "act"), through("organization", "manage")),
                bill: union(permission("manage"), through("organization", "bill")),
                list: union(permission("read"), relation("public")),
                sell: relation("merchant"),
                replicate: union(contained(principal.space), relation("merchant")),
                serve: union(relation("home"), contained(principal.machine), relation("server")),
                claim: contained(principal.space),
                create: union(through("user", "act"), through("organization", "manage")),
                write: none(),
                delete: permission("manage"),
                restore: permission("manage"),
                publish: union(permission("manage"), relation("publisher")),
                administer: permission("manage"),
                impersonate: permission("manage"),
                verify: permission("manage"),
                place: none(),
                provision: relation("home"),
            },
            guard: {
                read: "read",
                except: ["handle", "name", "kind", "region", "revision", "deletedAt"],
            },
            descriptions: {
                manage: t.context("option")`Members, spaces, apps and billing`,
            },
            reserved: ["administer", "replicate", "serve", "sell", "claim", "place", "provision"],
            elevated: { delete: sudo, administer: sudo, impersonate: sudo },
        },
        traits: [
            trashable({ within: Retention.month, by: "delete", restore: "restore" }),
            shareable({}),
        ],
    },
    (method) => ({
        list: method.list(),
        create: method.create({
            fields: ["handle", "name", "kind", "region"],
            isPredicted: false,
        }),
        update: method.update({ fields: ["handle", "name"] }),
    }),
);
/** A persisted account record. */
export type Account = SelectRecord<typeof account.table>;

/** An account as references name it: in its user's or organization's scope. */
export const AccountReference = ObjectReference.extend({ id: schema.identifier("account") });
/** An account as references name it: in its user's or organization's scope. */
export type AccountReference = schema.Infer<typeof AccountReference>;

/** The region, relations and payers of accounts. */
export const Account = {
    /** Read the account a handle names, absent for a handle nobody holds. */
    byHandle(reader: Pick<Snapshot, "read">, handle: string): Promise<Account | undefined> {
        return reader.read(account.table).findFirst({ where: { handle } });
    },

    /** Read a scope's account: itself, a person's, an organization's payer, or its parent's. */
    async of(reader: Pick<Snapshot, "read">, scope: string): Promise<Account> {
        // refuse a scope without an account
        const found = await findAccount(reader, scope);
        if (found === undefined) {
            throw AccountError.of("ACCOUNT_NOT_FOUND", `account of '${scope}' not found`);
        }

        return found;
    },

    /** Read the account paying for a scope: an organization's account is paid by its payer. */
    async payer(reader: Pick<Snapshot, "read">, scope: string): Promise<Identifier<"account">> {
        const owned = await Account.of(reader, scope);
        const payer = organization.identifies(owned.scope)
            ? await Account.of(reader, owned.scope)
            : owned;

        return payer.id;
    },

    /** Report whether a handle or a lookalike is free, or claimed, even by a trashed account. */
    async availability(
        claims: RelationalQueryBuilder<typeof claimTable>,
        handle: string,
    ): Promise<HandleAvailability> {
        // refuse a malformed handle
        if (!AccountHandle.safeParse(handle).success) {
            return "invalid";
        }

        // find an account claiming it or a lookalike
        const { index, key } = Claim.key(account, "lookalike", [handle]);
        const claimed = await Claim.claimed(claims, { index, keys: [key] });

        return claimed.has(key) ? "taken" : "available";
    },

    /** Derive the identifier of a personal account's person from the account's UUID. */
    person(accountId: string): Identifier<"user"> {
        return Identifier.derive(
            "user",
            Identifier.uuid(schema.identifier("account").parse(accountId)),
        );
    },

    /** Sign a person up: their row, their scope, their personal account, and its home's grant. */
    async signUp(
        objects: Pick<ObjectStore, "mutate" | "directory" | "authorizer" | "environment">,
        transaction: Transaction,
        person: Row,
        personal: { readonly handle: AccountHandle; readonly region: RegionCode },
        now: number,
    ): Promise<Row> {
        // complete the row
        const userId = schema.identifier("user").parse(person["id"]);
        const accountId = Account.personal(userId);
        const stamped = {
            ...person,
            icon: person["icon"] ?? { icon: Animal.of(userId) },
            color: person["color"] ?? Hue.of(userId),
            homeId: Account.home(accountId),
            createdAt: now,
            updatedAt: now,
        };
        const row = Table.record(user.table, Table.completeRow(user.table, stamped));

        // write it through the log, as the person's replicas follow
        await transaction.write({ table: user.table, before: null, after: row });

        // create its scope, its public profile shown to anyone
        const self = principal.user.reference(Scope.universe.id, userId);
        const caller = AccessContext.of(Caller.of(self), now);
        await new Authorization(
            objects.authorizer,
            transaction,
            () => caller,
            objects.environment,
            { within: async () => [] },
        ).create(self, User.creation());

        // create the account, the home, and the home's follow grant
        const home = principal.space.reference(Scope.universe.id, Account.home(accountId));
        await objects.mutate(
            caller,
            {
                id: RequestId.create(objects.environment),
                calls: [
                    account.call("create", {
                        ...account.target({ scope: userId, id: accountId }),
                        kind: "personal",
                        handle: personal.handle,
                        name: personal.handle,
                        region: Region.reference(personal.region),
                    }),
                    grant.call("create", {
                        ...grant.in(userId),
                        delegate: home,
                        permissions: [{ permission: user.permission("follow"), objectId: userId }],
                    }),
                ],
            },
            { transaction },
        );

        return row;
    },

    /** Derive the identifier of a person's personal account from the person's UUID. */
    personal(userId: string): Identifier<"account"> {
        return Identifier.derive(
            "account",
            Identifier.uuid(schema.identifier("user").parse(userId)),
        );
    },

    /** Read the person whose home a space is: its personal account's owner, absent otherwise. */
    async homeOwner(reader: Pick<Snapshot, "read">, spaceId: string): Promise<Subject | undefined> {
        // read the account the space is the home of, answering a personal account's person
        const id = Account.ofHome(spaceId);
        const owner = await reader.read(account.table).findFirst({ where: { id } });

        return owner?.kind === "personal"
            ? user.reference(Scope.universe.id, owner.scope)
            : undefined;
    },

    /** Derive the identifier of an account's home space from the account's UUID. */
    home(accountId: string): Identifier<"space"> {
        return Identifier.derive(
            "space",
            Identifier.uuid(schema.identifier("account").parse(accountId)),
        );
    },

    /** Derive the identifier of the account a home space belongs to, as `home` derives the home. */
    ofHome(spaceId: string): Identifier<"account"> {
        return Identifier.derive(
            "account",
            Identifier.uuid(schema.identifier("space").parse(spaceId)),
        );
    },

    /** Read the home space of the account a scope belongs to. */
    async homeOf(reader: Pick<Snapshot, "read">, scope: string): Promise<Identifier<"space">> {
        return Account.home((await Account.of(reader, scope)).id);
    },

    /** Relate a new account's owner, home and merchant. */
    async creation(context: MethodCall, object: ObjectReference): Promise<Creation> {
        // read the region the account stores data in
        const regionId = region.identifier(ObjectReference.parse(context.input["region"]).id);

        // relate the merchant and the home
        const merchant = { relation: "merchant", subject: Region.merchant(regionId) };
        const homed = principal.space.reference(Scope.universe.id, Account.home(object.id));
        const home = { relation: "home", subject: homed };
        const shown = { relation: "public", subject: anyone.reference("*", "*") };

        // leave an organization's account to the organization's members
        const scope = await Scope.object(context, context.scope);
        if (organization.is(scope)) {
            return { relationships: [merchant, home, shown] };
        }

        // require a creator of a user's account
        const creator = context.caller.subject;
        if (creator === undefined) {
            throw AccountError.of("CREATOR_REQUIRED", "creator of the account is required");
        }

        return {
            relationships: [{ relation: "owner", subject: creator }, merchant, home, shown],
            owner: { ...object, relation: "owner" },
        };
    },
};

/** Find the account of a scope, absent for a scope without one. */
async function findAccount(
    reader: Pick<Snapshot, "read">,
    scope: string,
): Promise<Account | undefined> {
    // read an account itself
    if (account.identifies(scope)) {
        return reader.read(account.table).findFirst({ where: { id: account.identifier(scope) } });
    }
    // read an organization's payer
    else if (organization.identifies(scope)) {
        const owner = await reader
            .read(organization.table)
            .findFirst({ where: { id: organization.identifier(scope) } });

        return owner === undefined
            ? undefined
            : reader.read(account.table).findFirst({ where: { id: owner.payer } });
    }
    // read a person's personal account
    else if (user.identifies(scope)) {
        return reader.read(account.table).findFirst({
            where: { scope: user.identifier(scope), kind: "personal" },
        });
    }
    // read the account of any other scope's parent, such as a space's
    else {
        const row = await reader.read(Scope.table).findFirst({ where: { scope } });

        return row === undefined ? undefined : findAccount(reader, row.parent);
    }
}
