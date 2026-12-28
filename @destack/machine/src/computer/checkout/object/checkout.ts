import { contained, principal, through, union } from "@destack/access";
import * as accountObject from "@destack/account/object";
import type { SelectRecord } from "@destack/db";
import { controlled, defineObject, field } from "@destack/object";
import { Commit, schema } from "@destack/schema";
import { GitAuthor } from "@destack/git";
import { Lease } from "@destack/resource";
import { WorkingTree, WorkingTreeSource } from "./tree.ts";
import { argument, plural, t } from "@destack/locale";

/** What a push answers: the commit pushed. */
const pushed = schema.object({
    /** The commit pushed: HEAD, or the working tree as it was. */
    commit: Commit,
});

/** How long a burst of saves stays quiet before a sync by default: longer than an editor's save. */
export const DEBOUNCE_MILLISECONDS = 200;

/** The path below the machine package at which a computer serves development. */
export const DEVELOPMENT_PATH = "/development";

/** Whether a checkout synced its working tree. */
export const SYNCED_CONDITION = "synced";

/** A Git working tree registered on a machine. */
export const checkout = defineObject(
    {
        name: "checkout",
        plural: "checkouts",
        title: t`${plural(argument("count"), { one: "checkout", other: "checkouts" })}`,
        scope: accountObject.machine,
        fields: {
            /** The working tree's root, absolute and canonical. */
            directory: field.string(schema.string().min(1)),
            /** The URL of the working tree's origin as registered, absent without one. */
            remote: field.string().optional(),
            /** How long a burst of saves stays quiet before a sync, in milliseconds. */
            debounce: field.integer().default(DEBOUNCE_MILLISECONDS),
        },
        constraints: {
            directory: { kind: "unique", on: ["scope", "directory"] },
        },
        access: {
            permissions: {
                read: union(contained(principal.machine), through("scope", "operate")),
                write: union(contained(principal.machine), through("scope", "operate")),
                push: union(contained(principal.machine), through("scope", "operate")),
            },
        },
        traits: [controlled()],
    },
    (method) => ({
        create: method.create({
            fields: ["directory"],
            input: schema.object({
                /** Where the working tree comes from. */
                source: WorkingTreeSource,
            }),
            prepared: WorkingTree,
            isPredicted: false,
            onConflict: { key: "directory", update: ["remote"] },
        }),
        update: method.update({
            fields: ["directory", "debounce"],
            prepared: WorkingTree,
            isPredicted: false,
        }),
        delete: method.delete({ prepared: schema.string() }),
        /** List the Destack packages of the workspace at or below the directory. */
        members: method.query({
            title: t.context("action")`List members`,
            isHidden: true,
            permission: "read",
            output: schema.array(schema.string().min(1)),
            prepared: schema.array(schema.string().min(1)),
        }),
        /** Push the working tree to the checkout's reference, or HEAD to its branch. */
        push: method.mutation({
            title: t.context("action")`Push`,
            isHidden: true,
            success: t`${argument("objects")} pushed`,
            failure: t`Could not push ${argument("objects")}`,
            permission: "push",
            input: schema.object({
                /** The lease to write the repository, which the person takes from its forge. */
                lease: Lease,
                /** What to push: the working tree as it is, or HEAD with no uncommitted changes. */
                of: schema.enum(["tree", "head"]),
                /** The author of the snapshot commit. */
                author: GitAuthor,
            }),
            output: pushed,
            prepared: pushed,
        }),
    }),
);
/** A checkout as its table stores it. */
export type Checkout = SelectRecord<typeof checkout.table>;
