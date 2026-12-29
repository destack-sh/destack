import { ObjectReference } from "@destack/sync";
import {
    permission,
    principal,
    relation,
    resource,
    through,
    union,
    universe,
} from "@destack/access";
import { account, space } from "@destack/account/object";
import type { SelectRecord } from "@destack/db";
import { authored, defineObject, field, trashable } from "@destack/object";
import { Lease } from "@destack/resource";
import { present, Retention, schema } from "@destack/schema";
import { GitListing, GitReference } from "@destack/git";
import { RepositoryName } from "@destack/package";
import { RegistryError } from "../error/index.ts";
import { VISIBILITIES } from "./package.ts";
import { argument, plural, t } from "@destack/locale";

/** Where a repository's authoritative history lives. */
const HOSTINGS = ["platform", "git", "machine"] as const;

/** The ways the platform authenticates to a Git remote. */
const AUTHENTICATIONS = ["anonymous", "credential"] as const;

/** The fields of a repository's origin, as callers write them. */
export const ORIGIN_FIELDS = ["hosting", "machine", "remote", "authentication"] as const;

/** The origin fields of a call or a repository, before they are read as an origin. */
type OriginFields = { readonly [Name in (typeof ORIGIN_FIELDS)[number]]?: unknown };

/** Where a repository's authoritative history lives, and how the platform authenticates to it. */
const repositoryOrigin = schema.union([
    schema.object({ hosting: schema.literal("platform") }),
    schema.object({
        hosting: schema.literal("machine"),
        machine: ObjectReference.extend({ id: schema.identifier("machine") }),
    }),
    schema.object({
        hosting: schema.literal("git"),
        remote: schema.url(),
        authentication: schema.literal("anonymous"),
    }),
    schema.object({
        hosting: schema.literal("git"),
        remote: schema.url(),
        authentication: schema.literal("credential"),
    }),
]);
/** Where a repository's authoritative history lives, and how the platform authenticates to it. */
export type RepositoryOrigin = schema.Infer<typeof repositoryOrigin>;

/** Where a repository's authoritative history lives, read from origin fields. */
export const RepositoryOrigin = Object.assign(repositoryOrigin, {
    /** Read the origin from origin fields, refusing invalid combinations. */
    read(fields: OriginFields): RepositoryOrigin {
        // parse the given origin fields
        const given = Object.fromEntries(
            ORIGIN_FIELDS.filter((name) => fields[name] !== undefined && fields[name] !== null).map(
                (name) => [name, fields[name]],
            ),
        );
        const parsed = repositoryOrigin.safeParse(given);
        if (!parsed.success) {
            throw RegistryError.of(
                "ORIGIN_INVALID",
                "repository origin is invalid: must be a platform, git or machine origin",
            );
        }

        return parsed.data;
    },
});

/** The origin fields a repository's update may change: every one but its machine. */
const MOVABLE_ORIGIN_FIELDS = ORIGIN_FIELDS.filter(
    (name): name is Exclude<(typeof ORIGIN_FIELDS)[number], "machine"> => name !== "machine",
);

/** The columns of a repository's origin. */
const originColumns = schema.object({
    /** Where the repository is hosted. */
    hosting: schema.enum(HOSTINGS),
    /** The machine serving a machine repository. */
    machine: ObjectReference.extend({ id: schema.identifier("machine") }).nullable(),
    /** The remote of a Git or platform repository. */
    remote: schema.string().nullable(),
    /** How a Git repository authenticates. */
    authentication: schema.enum(AUTHENTICATIONS).nullable(),
    /** The storage provider of a platform repository. */
    provider: schema.string().nullable(),
});
/** The columns of a repository's origin. */
export type OriginColumns = schema.Infer<typeof originColumns>;

/** The columns of a repository's origin. */
export const OriginColumns = Object.assign(originColumns, {
    /** The origin columns of no origin, which the columns of each origin overwrite. */
    blank: {
        machine: null,
        remote: null,
        authentication: null,
        provider: null,
    } as const satisfies Omit<OriginColumns, "hosting">,

    /** Read a Git repository's remote, which its origin constraint requires. */
    requireRemote(row: Pick<OriginColumns, "remote">): string {
        return present(row.remote, "a remote repository's remote");
    },

    /** Read a repository's origin columns. */
    of(row: OriginColumns): OriginColumns {
        return {
            hosting: row.hosting,
            machine: row.machine,
            remote: row.remote,
            authentication: row.authentication,
            provider: row.provider,
        };
    },
});

/** The origin an update moves to, prepared at the revision the transaction requires. */
export const OriginMove = schema
    .object({
        /** The revision the move was prepared at. */
        revision: schema.int(),
        /** The origin columns the update records. */
        columns: OriginColumns,
    })
    .nullable();
/** The origin an update moves to, prepared at the revision the transaction requires. */
export type OriginMove = schema.Infer<typeof OriginMove>;

/** The user and password a Git remote takes over Basic authentication, never read back. */
export const GitRemoteCredential = schema.object({
    /** The user name. */
    user: schema.string().min(1),
    /** The password or token. */
    password: schema.string().min(1),
});
/** The user and password a Git remote takes over Basic authentication. */
export type GitRemoteCredential = schema.Infer<typeof GitRemoteCredential>;

/** A Git repository of an account, which its spaces read and pull, and anyone once public. */
export const repository = defineObject(
    {
        name: "repository",
        plural: "repositories",
        title: t`${plural(argument("count"), { one: "repository", other: "repositories" })}`,
        scope: space,
        owner: "account",
        fields: {
            /** The account owning the repository. */
            account: field
                .reference(account)
                .relate("account")
                .labeled(t.context("label")`account`),
            /** The account-local name. */
            name: field.string(RepositoryName).labeled(t.context("label")`name`),
            /** Who can read and pull it: anyone, anyone with its name, or its account alone. */
            visibility: field
                .enum(VISIBILITIES)
                .default("private")
                .labeled(t.context("label")`visibility`),
            /** Where the authoritative history lives. */
            hosting: field.enum(HOSTINGS).labeled(t.context("label")`hosting`),
            /** The machine that hosts a machine repository and reports its references. */
            machine: field
                .reference(principal.machine)
                .optional()
                .labeled(t.context("label")`machine`),
            /** A platform repository's storage provider, such as local. */
            provider: field
                .string()
                .optional()
                .labeled(t.context("label")`provider`),
            /** The credential-free clone URL. */
            remote: field
                .string()
                .optional()
                .labeled(t.context("label")`remote`),
            /** The branch of the origin's HEAD, including refs/heads/, as last observed. */
            defaultReference: field
                .string()
                .optional()
                .labeled(t.context("label")`default branch`),
            /** How the platform authenticates to a Git remote. */
            authentication: field
                .enum(AUTHENTICATIONS)
                .optional()
                .labeled(t.context("label")`authentication`),
        },
        indexes: {
            name: {
                on: ["account", "name"],
                across: () => universe,
                renamed: "former",
            },
            id: { on: ["id"], across: () => universe },
        },
        constraints: {
            scopeId: { kind: "unique", on: ["scope", "id"] },
            origin: {
                kind: "check",
                condition: {
                    OR: [
                        {
                            hosting: "platform",
                            provider: { isNotNull: true },
                            remote: { isNotNull: true },
                            machine: { isNull: true },
                        },
                        {
                            hosting: "git",
                            provider: { isNull: true },
                            remote: { isNotNull: true },
                            machine: { isNull: true },
                        },
                        {
                            hosting: "machine",
                            machine: { isNotNull: true },
                            provider: { isNull: true },
                            remote: { isNull: true },
                        },
                    ],
                },
            },
            authentication: {
                kind: "check",
                condition: {
                    OR: [
                        {
                            hosting: { in: ["platform", "machine"] },
                            authentication: { isNull: true },
                        },
                        { hosting: "git", authentication: { in: ["anonymous", "credential"] } },
                    ],
                },
            },
            defaultReference: {
                kind: "check",
                condition: {
                    defaultReference: {
                        OR: [{ isNull: true }, { startsWith: GitReference.namespaces.branch }],
                    },
                },
            },
            remote: {
                kind: "check",
                condition: { remote: { OR: [{ isNull: true }, { length: { gt: 0 } }] } },
            },
            provider: {
                kind: "check",
                condition: {
                    provider: { OR: [{ isNull: true }, { length: { gt: 0 } }] },
                },
            },
        },
        access: {
            attributes: { visibility: "string" },
            permissions: {
                read: union(
                    resource({ visibility: { in: ["public", "unlisted"] } }),
                    relation("machine"),
                    through("account", "read"),
                ),
                write: through("account", "manage"),
                refresh: through("account", "serve"),
                report: relation("machine"),
                index: union(permission("refresh"), permission("report")),
                pull: union(
                    resource({ visibility: { in: ["public", "unlisted"] } }),
                    through("account", "read"),
                ),
                push: through("account", "manage"),
            },
            reserved: ["report"],
        },
        traits: [
            authored({ by: "write" }),
            trashable({
                within: Retention.month,
                by: "write",
                prepared: OriginColumns.extend({ id: schema.identifier("repository") }),
            }),
        ],
    },
    (method) => ({
        create: method.create({
            isPredicted: false,
            fields: ["account", "name", "visibility", ...ORIGIN_FIELDS],
            input: schema.object({
                /** The credential of a Git remote authenticating by credential, written once. */
                credential: schema.sensitive(GitRemoteCredential).exactOptional(),
            }),
            prepared: OriginColumns,
        }),
        /** Read the repository's Git address, null while another one has its name. */
        address: method.query({
            title: t.context("action")`Address`,
            isHidden: true,
            permission: "read",
            output: schema.url().nullable(),
        }),
        /** Lease short-lived, direct access to read the repository, as a fetch takes it. */
        pull: method.query({
            title: t.context("action")`Pull`,
            isHidden: true,
            permission: "pull",
            output: Lease,
            prepared: Lease,
            isAudited: true,
        }),
        /** Lease short-lived, direct access to write the repository, as a push takes it. */
        push: method.query({
            title: t.context("action")`Push`,
            isHidden: true,
            permission: "push",
            output: Lease,
            prepared: Lease,
            isWriting: true,
            isAudited: true,
        }),
        /** Observe the origin's references and default branch. */
        refresh: method.mutation({
            title: t.context("action")`Refresh`,
            success: t`${argument("objects")} refreshed`,
            failure: t`Could not refresh ${argument("objects")}`,
            icon: "refresh-cw",
            permission: "refresh",
            prepared: GitListing,
        }),
        /** Record the references the repository's machine observed. */
        report: method.mutation({
            permission: "report",
            input: GitListing,
        }),
        update: method.update({
            fields: ["name", "visibility", ...MOVABLE_ORIGIN_FIELDS],
            input: schema.object({
                /** A new credential of a Git remote authenticating by credential, written once. */
                credential: schema.sensitive(GitRemoteCredential).exactOptional(),
            }),
            prepared: OriginMove,
        }),
    }),
);

/** A persisted repository record. */
export type Repository = SelectRecord<typeof repository.table>;
