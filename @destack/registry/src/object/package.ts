import { resource, through, union, universe } from "@destack/access";
import { account, space, AccountReference } from "@destack/account/object";
import type { SelectRecord } from "@destack/db";
import { defineObject, field, listed, PackageDescription, presentable } from "@destack/object";
import { Digest, schema, Version } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import {
    graph,
    PACKAGE_ROLES,
    PackageName,
    PackageRelease,
    PackageRole,
    PackageVersion,
} from "@destack/package";
import { Vocabulary } from "@destack/resource";
import { NpmRelease } from "../npm/packument.ts";
import { argument, plural, t } from "@destack/locale";

/** The longest package name in an account: npm's 214 minus a 63 character handle, `@` and `/`. */
const NAME_LENGTH = 149;

/** Who can read a package or a repository: anyone, anyone with its name, or its account alone. */
export const VISIBILITIES = ["public", "unlisted", "private"] as const;

/** Who can read a package or a repository, and whether a package is listed to them. */
export type Visibility = (typeof VISIBILITIES)[number];

/** The specifier of a package's latest release, and the npm dist-tag naming it. */
export const LATEST_TAG = "latest";

/** A pushed image checked for its release, before the release's transaction. */
export const Candidate = schema.object({
    /** The digest of the image. */
    image: Digest,
    /** The commit its root compiled. */
    commit: schema.string(),
    /** The version its root build declares. */
    version: schema.string(),
    /** The role its root build declares: an app, a library or a builtin. */
    role: PackageRole,
    /** Its root build's declarations, with their terms. */
    declarations: schema.array(graph.Declaration).readonly(),
    /** What an npm client lists of the release: install fields and tarball hash. */
    npm: NpmRelease,
    /** The digest of the stored tarball npm clients download. */
    tarball: Digest,
    /** How its root build presents the package, null for a library. */
    presentation: PackageDescription.pick({
        title: true,
        description: true,
        icon: true,
        color: true,
    }).nullable(),
});
/** A pushed image checked for its release, before the release's transaction. */
export type Candidate = schema.Infer<typeof Candidate>;

/** A package a publish releases, checked before its transaction: the package and its release. */
const Publication = schema.object({
    /** The package and the version its build declares. */
    package: PackageVersion,
    /** Who can read the package as its package file asks through npm's access, if it asks. */
    visibility: schema.enum(VISIBILITIES).exactOptional(),
    /** The package's image checked for its release. */
    release: Candidate,
});

/** A package of an account, installed as `@<account handle>/<name>` and keyed by its package id. */
export const packageObject = defineObject(
    {
        name: "package",
        plural: "packages",
        title: t`${plural(argument("count"), { one: "Package", other: "Packages" })}`,
        scope: space,
        owner: "account",
        fields: {
            /** The account publishing the package. */
            account: field.reference(account).relate("account"),
            /** The npm package name within the account's scope. */
            name: field.string(
                schema
                    .string()
                    .max(NAME_LENGTH)
                    .regex(/^[a-z0-9][a-z0-9._-]*$/u),
            ),
            /** Who can read the package, and whether it is listed to them. */
            visibility: field.enum(VISIBILITIES).default("unlisted"),
            /** The role its last published release declares: an app, a library or a builtin. */
            role: field.enum(PACKAGE_ROLES),
            /** The terms of the package's releases. */
            vocabulary: field.json(Vocabulary).default({}),
            /** Its highest published release not yanked, absent before its first. */
            latest: field.string(Version).optional(),
            /** The title its last published release declares, absent for a library. */
            title: field.message().optional(),
            /** What it does in one sentence, as its last release declares, absent for a library. */
            description: field.message().optional(),
        },
        indexes: {
            name: {
                on: ["account", "name"],
                across: () => universe,
            },
            id: { on: ["id"], across: () => universe },
        },
        constraints: {
            name: {
                kind: "check",
                condition: {
                    name: {
                        length: { gte: 1, lte: NAME_LENGTH },
                        characters: "a-z0-9._-",
                        NOT: {
                            OR: [{ startsWith: "." }, { startsWith: "_" }, { startsWith: "-" }],
                        },
                    },
                },
            },
        },
        access: {
            attributes: { visibility: "string" },
            permissions: {
                read: union(
                    resource({ visibility: { in: ["public", "unlisted"] } }),
                    through("account", "read"),
                ),
                discover: resource({ visibility: "public" }),
                publish: through("account", "publish"),
            },
        },
        traits: [
            // present it by its last release's title, description, icon and color
            presentable({ title: "title", subtitle: "description", icon: true }),
            // list its name, latest release and face in the universe's directory while public
            listed({ fields: ["name", "latest", "role", "title", "description", "icon", "color"] }),
        ],
    },
    (method) => ({
        create: method.create("publish", {
            fields: ["account", "name", "visibility", "role"],
            onConflict: { key: "id" },
        }),
        /** Publish an account's packages in a pushed image, required ones first. */
        publish: method.mutation({
            title: t.context("action")`Publish`,
            permission: "publish",
            target: "scope",
            prepared: schema.array(Publication).readonly(),
            input: schema.object({
                /** The account publishing them. */
                account: AccountReference,
                /** Who can read each, else as its package file asks, else unlisted at first. */
                visibility: schema.enum(VISIBILITIES).exactOptional(),
                /** The digest of the pushed image. */
                image: Digest,
                /** The commit its root compiled, which every release is built from. */
                commit: schema.string(),
            }),
            output: schema.object({
                /** The packages' releases, in the order they published. */
                releases: schema.array(PackageRelease).readonly(),
            }),
        }),
        list: method.list("discover"),
        /** Find the package of a global name, `@<account handle>/<name>`. */
        resolve: method.query({
            title: t.context("action")`Resolve`,
            permission: "read",
            target: "scope",
            input: schema.object({
                /** The global name, such as @example/notebooks. */
                name: PackageName,
            }),
            prepared: ObjectReference,
        }),
        /** Read the version the next release of a package name takes, published yet or not. */
        next: method.query({
            title: t.context("action")`Next`,
            permission: "read",
            target: "scope",
            input: schema.object({
                /** The package's global name, such as @example/notebooks. */
                name: PackageName,
            }),
            output: schema.object({
                /** The version the next release takes. */
                version: Version,
            }),
        }),
        advance: method.update("publish", {
            visibility: "package",
            fields: ["vocabulary", "role", "latest", "title", "description", "icon", "color"],
        }),
        update: method.update("publish", { fields: ["visibility"] }),
    }),
);

/** A persisted package record. */
export type Package = SelectRecord<typeof packageObject.table>;
