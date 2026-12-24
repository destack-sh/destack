import { none, permission, through, union } from "@destack/access";
import { space } from "@destack/account/object";
import type { SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { controlled, defineObject, field, nested, suspendable, SYNCED } from "@destack/object";
import { DeclarationReference } from "@destack/package/declare";
import { schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { Entry, Listing } from "../declare/collection.ts";
import type { SourceProblem } from "./problem.ts";

/** Whether a source's objects are equal to the provider's records. */
export const SYNCED_CONDITION = "synced";

/** The controller keeping a source's objects equal to the provider's records. */
export const SYNCHRONIZE_CONTROLLER = "synchronize";

/** The reason of a source whose first records are arriving. */
export const LOADING = "Loading";

/** The reasons of a source's `synced` condition. */
export type SourceReason = SourceProblem | typeof LOADING | typeof SYNCED;

/** One thing at a provider that objects here are kept equal to, such as a calendar. */
export const source = defineObject(
    {
        name: "source",
        plural: "sources",
        title: t`${plural(argument("count"), { one: "source", other: "sources" })}`,
        icon: "globe",
        scope: space,
        fields: {
            /** The app's declaration of what fills the objects. */
            definition: field.json(DeclarationReference).immutable().hidden(),
            /** The collection of the bridge that lists the records. */
            collection: field.json(DeclarationReference).immutable().hidden(),
            /** The address of the followed thing, with any secret in it. */
            address: field
                .string(schema.string().min(1))
                .immutable()
                .guard({ read: "write" })
                .hidden(),
            /** The followed thing as everyone sees it, such as the host of its address. */
            title: field
                .string(schema.string().min(1))
                .immutable()
                .labeled(t.context("label")`source`),
            /** The person it follows for, whose access bounds what it changes. */
            delegator: field
                .subject()
                .caller()
                .labeled(t.context("label")`follows for`),

            /** Where the next listing goes on, absent to list everything. */
            cursor: field.string().optional().guard({ read: "write" }).hidden(),
            /** When it was last up to date, absent until its first records arrived. */
            readAt: field
                .time()
                .optional()
                .labeled(t.context("label")`last update`),
            /** When it is read next, absent while no read is due. */
            dueAt: field
                .time()
                .optional()
                .labeled(t.context("label")`next update`),
            /** When a person let it remove what is gone, absent once it did. */
            acceptedAt: field.time().optional().hidden(),
            /** When a person stopped following, absent while it follows. */
            endedAt: field
                .time()
                .optional()
                .labeled(t.context("label")`ended`),
        },
        constraints: { dueAt: { kind: "index", on: ["dueAt"] } },
        access: {
            permissions: {
                list: permission("read"),
                read: through("parent", "read"),
                write: through("parent", "write"),
                /** List an address for an object, or for a new one in the space. */
                preview: union(through("parent", "write"), through("scope", "write")),
                control: none(),
            },
        },
        on: [{ trait: "authored" }],
        traits: [
            controlled({
                conditions: { [SYNCED_CONDITION]: SYNCHRONIZE_CONTROLLER },
                stalls: ["Unauthorized", "Forbidden", "Missing", "Emptied", "Uninstalled"],
            }),
            suspendable({ by: "write" }),
            nested({ in: "any", add: "write", delete: "cascade" }),
        ],
    },
    (method) => ({
        list: method.list(),
        /** Follow a thing at an address, or again one that is no longer followed. */
        follow: method.create({
            title: t.context("action")`Follow`,
            permission: "write",
            fields: ["definition", "collection", "address"],
            isPredicted: false,
        }),
        /** Read it now. */
        refresh: method.mutation({
            title: t.context("action")`Update now`,
            icon: "refresh-cw",
            permission: "write",
        }),
        /** Remove what the provider no longer has. */
        accept: method.mutation({
            title: t.context("action")`Remove here too`,
            permission: "write",
        }),
        /** Follow with the caller's access from now on. */
        connect: method.mutation({
            title: t.context("action")`Use my access`,
            permission: "write",
        }),
        /** Stop following, and leave the objects to the space. */
        unfollow: method.mutation({
            title: t.context("action")`Stop following`,
            permission: "write",
        }),
        /** List the collections of the installed bridges that fill an app's objects. */
        collections: method.query({
            title: t.context("action")`List collections`,
            permission: "preview",
            target: "scope",
            selected: ["parent"],
            input: schema.object({
                /** The object they are for, absent for a new one. */
                parent: ObjectReference.exactOptional(),
                /** The app's declaration of what fills the objects. */
                definition: DeclarationReference,
            }),
            output: schema.object({
                /** The collections, by bridge and name. */
                collections: schema.array(DeclarationReference),
            }),
        }),
        /** List what an address has before following it. */
        preview: method.query({
            title: t.context("action")`Preview`,
            permission: "preview",
            target: "scope",
            selected: ["parent"],
            input: schema.object({
                /** The object it is for, absent for a new one. */
                parent: ObjectReference.exactOptional(),
                /** The collection of the bridge that lists the records. */
                collection: DeclarationReference,
                /** The address of the followed thing. */
                address: schema.string().min(1),
                /** The values of the object it is for, such as the time zone of a calendar. */
                values: schema.jsonObject(),
            }),
            output: schema.object({
                /** The values of the followed thing itself, null for none. */
                root: schema.jsonObject().nullable(),
                /** Its first entries. */
                entries: schema.array(Entry),
                /** Whether more entries follow. */
                hasMore: schema.boolean(),
            }),
            prepared: Listing,
        }),
        /** Follow again for the caller, reading everything as if for the first time. */
        wake: method.mutation({
            title: t.context("action")`Follow again`,
            permission: "write",
            icon: "refresh-cw",
            isPredicted: false,
        }),
        delete: method.delete({ permission: "write" }),
    }),
);
/** A source as its table stores it. */
export type Source = SelectRecord<typeof source.table>;
