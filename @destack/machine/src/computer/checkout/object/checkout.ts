import { contained, principal, through, union } from "@destack/access";
import * as accountObject from "@destack/account/object";
import type { Select } from "@destack/db";
import { defineObject, field, PackageDirectory } from "@destack/object";
import { Commit, Digest, schema } from "@destack/schema";
import { GitAuthor } from "@destack/git";
import { Lease } from "@destack/resource";
import { WorkingTree, WorkingTreeSource } from "./tree.ts";
import { argument, plural, t } from "@destack/locale";

/** A checkout's working tree pushed to its reference: the commit and the reference's name. */
export const CheckoutPush = schema.object({
    /** The commit of the working tree as it was: HEAD itself while clean. */
    commit: Commit,
    /** The reference pointed at the commit, refs/checkouts/<machine>/<checkout>. */
    reference: schema.string().min(1),
});
/** A checkout's working tree pushed to its reference. */
export type CheckoutPush = schema.Infer<typeof CheckoutPush>;

/** The path below the machine package at which a computer answers its development builds. */
export const DEVELOPMENT_PATH = "/development";

/** A computer's newest development build of an installation running one of its checkouts. */
export const CheckoutDevelopment = schema.object({
    /** The build, null before its first compile. */
    build: Digest.nullable(),
    /** Each view of its browser output: the entry module and stylesheets below the build. */
    views: schema.record(
        schema.string().min(1),
        schema.object({
            /** The view's entry module. */
            entrypoint: schema.string().min(1),
            /** The stylesheets its pages link. */
            stylesheets: schema.array(schema.string().min(1)),
        }),
    ),
});
/** A computer's newest development build of an installation. */
export type CheckoutDevelopment = schema.Infer<typeof CheckoutDevelopment>;

/** An installation running a checkout, and the person's login on the machine acting for it. */
export const CheckoutFollower = schema.object({
    /** The installation's space. */
    space: schema.identifier("space"),
    /** The installation selecting the checkout. */
    installation: schema.identifier("installation"),
    /** The installation's package directory in the working tree. */
    directory: PackageDirectory,
    /** The repository the machine pushes the working tree to. */
    repository: schema.identifier("repository"),
    /** The home whose forge keeps the repository, which leases its pushes. */
    home: schema.identifier("space"),
    /** The login on this machine whose person the machine pushes and builds as. */
    login: schema.identifier("login"),
});
/** An installation running a checkout. */
export type CheckoutFollower = schema.Infer<typeof CheckoutFollower>;

/** A Git working tree registered on a machine. */
export const checkout = defineObject(
    {
        name: "checkout",
        plural: "checkouts",
        title: t`${plural(argument("count"), { one: "Checkout", other: "Checkouts" })}`,
        scope: accountObject.machine,
        fields: {
            /** The working tree's root, absolute and canonical. */
            directory: field.string(schema.string().min(1)),
            /** The URL of the working tree's origin as registered, absent without one. */
            remote: field.string().optional(),
            /** The installations running the working tree, developed while any do. */
            installations: field.json(schema.array(CheckoutFollower)).default([]),
        },
        constraints: {
            directory: { kind: "unique", on: ["scope", "directory"] },
        },
        access: {
            // let the machine's local client and the people who operate the machine work its checkouts
            permissions: {
                read: union(contained(principal.machine), through("scope", "operate")),
                create: union(contained(principal.machine), through("scope", "operate")),
                relocate: union(contained(principal.machine), through("scope", "operate")),
                delete: union(contained(principal.machine), through("scope", "operate")),
                push: union(contained(principal.machine), through("scope", "operate")),
                follow: union(contained(principal.machine), through("scope", "operate")),
            },
        },
    },
    (method) => ({
        create: method.create("create", {
            fields: ["directory"],
            input: schema.object({
                /** Where the working tree comes from. */
                source: WorkingTreeSource,
            }),
            prepared: WorkingTree,
            isPredicted: false,
            onConflict: { key: "directory", update: ["remote"] },
        }),
        relocate: method.update("relocate", {
            fields: ["directory"],
            prepared: WorkingTree,
            isPredicted: false,
        }),
        delete: method.delete("delete", { prepared: schema.string() }),
        /** List the Destack packages of the workspace at or below the directory. */
        members: method.query({
            title: t.context("action")`List members`,
            permission: "read",
            output: schema.array(schema.string().min(1)),
            prepared: schema.array(schema.string().min(1)),
        }),
        /** Run the working tree in an installation, developed as the login's person. */
        follow: method.mutation({
            title: t.context("action")`Follow`,
            permission: "follow",
            input: CheckoutFollower,
        }),
        /** Stop running the working tree in an installation. */
        unfollow: method.mutation({
            title: t.context("action")`Unfollow`,
            permission: "follow",
            input: CheckoutFollower.pick({ installation: true }),
        }),
        /** Commit the working tree as it is and point the checkout's reference at the commit. */
        push: method.mutation({
            title: t.context("action")`Push`,
            permission: "push",
            input: schema.object({
                /** The lease to write the repository, which the person takes from its forge. */
                lease: Lease,
                /** What to push: the working tree as it is, or HEAD with no uncommitted change. */
                of: schema.enum(["tree", "head"]),
                /** The author of the snapshot commit. */
                author: GitAuthor,
            }),
            output: CheckoutPush,
            prepared: CheckoutPush,
        }),
    }),
);
/** A checkout as its table stores it. */
export type Checkout = Select<typeof checkout.table>;
