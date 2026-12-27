import { none, permission, through } from "@destack/access";
import { space } from "@destack/account/object";
import { loan } from "@destack/connection/object";
import type { SelectRecord } from "@destack/db";
import { argument, Message, plural, t } from "@destack/locale";
import {
    controlled,
    defineObject,
    field,
    nested,
    ObjectAppearance,
    suspendable,
    SYNCED,
} from "@destack/object";
import { DeclarationReference } from "@destack/package/declare";
import { schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { CollectionAccount, CollectionRecord, Listing, Refusal } from "../declare/collection.ts";
import type { SourceProblem } from "./problem.ts";

/** Whether a source is up to date. */
export const SYNCED_CONDITION = "synced";

/** The text of each problem of a source. */
export const PROBLEM_MESSAGES: Readonly<Record<SourceProblem, Message<"title">>> = {
    Unreachable: t`Cannot reach ${argument("title")}.`,
    Invalid: t`${argument("title")} sent something Destack cannot read.`,
    Unauthorized: t`${argument("title")} needs a new sign-in.`,
    Forbidden: t`The person who connected ${argument("title")} can no longer change it here.`,
    Missing: t`${argument("title")} no longer exists.`,
    Emptied: t`Most of ${argument("title")} was deleted at its source. Nothing was deleted here.`,
    Uninstalled: t`${argument("title")} needs an app that is not installed.`,
};

/** The controller that synchronizes sources. */
export const SYNCHRONIZE_CONTROLLER = "synchronize";

/** The reason of a source during its first listing. */
export const LOADING = "Loading";

/** The reason of a source with a busy provider, which views do not show. */
export const BUSY = "Busy";

/** The reasons of the `synced` condition. */
export type SourceReason = SourceProblem | typeof LOADING | typeof BUSY | typeof SYNCED;

/** The shortest time between two listings: a public file changes a few times a day. */
export const SHORTEST_INTERVAL = 15 * 60_000;

/** The appearance of a provider. */
export const ProviderAppearance = ObjectAppearance.schema.pick({ icon: true, color: true }).extend({
    /** The installation of the bridge. */
    installation: ObjectReference,
    /** The title. */
    title: Message.or(schema.string().min(1)),
});
/** The appearance of a provider. */
export type ProviderAppearance = schema.Infer<typeof ProviderAppearance>;

/** A provider that a space can use. */
export const ProviderDescription = ProviderAppearance.extend({
    /** The installation that borrows an account. */
    borrower: ObjectReference,
    /** The installation of the app. */
    app: ObjectReference,
    /** The handle of the integration for sign-in. */
    publisher: schema.string().min(1),
    /** The account, null for public addresses. */
    account: CollectionAccount.nullable(),
    /** The collections. */
    collections: schema.array(
        schema.object({
            /** The collection. */
            collection: DeclarationReference,
            /** The collection of the parent records, null for none. */
            of: DeclarationReference.nullable(),
            /** Whether the collection reads public addresses. */
            isPublic: schema.boolean(),
        }),
    ),
    /** The loans of the caller for the app. */
    loans: schema.array(
        schema.object({
            /** The loan. */
            loan: ObjectReference,
            /** The title of the account. */
            title: schema.string().min(1),
        }),
    ),
});
/** A provider that a space can use. */
export type ProviderDescription = schema.Infer<typeof ProviderDescription>;

/** The progress of a listing. */
export const SourceListing = schema.object({
    /** The cursor of the next page, null for the first page. */
    cursor: schema.string().nullable(),
    /** The start time in UTC epoch milliseconds. */
    startedAt: schema.number().int(),
    /** The number of the next page, from 1. */
    page: schema.number().int().positive(),
    /** Whether the listing covers every record. */
    isWhole: schema.boolean(),
    /** The key of a record that waits for another record, null for none. */
    waiting: schema.string().nullable(),
    /** The start time of the second listing, null during the first. */
    againAt: schema.number().int().nullable(),
    /** Whether the listing restarted after an expired cursor. */
    isExpired: schema.boolean(),
});
/** The progress of a listing. */
export type SourceListing = schema.Infer<typeof SourceListing>;

/** The providers for an app's records. */
const Providers = schema.object({
    /** The providers. */
    providers: schema.array(ProviderDescription),
});

/** A calendar or list at a provider that a person follows. */
export const source = defineObject(
    {
        name: "source",
        plural: "sources",
        title: t`${plural(argument("count"), { one: "source", other: "sources" })}`,
        icon: "globe",
        scope: space,
        fields: {
            /** The app's source declaration. */
            definition: field.json(DeclarationReference).immutable().hidden(),
            /** The bridge's collection. */
            collection: field.json(DeclarationReference).immutable().hidden(),
            /** The address, which may contain a secret. */
            address: field
                .string(schema.string().min(1))
                .immutable()
                .guard({ read: "write" })
                .hidden(),
            /** The loan of the account. */
            loan: field.reference(loan, { delete: "keep" }).optional().hidden(),
            /** The host of a public address, or the title of the account. */
            title: field
                .string(schema.string().min(1))
                .optional()
                .labeled(t.context("label")`source`),
            /** The provider's identifier of the account, absent where it gives none. */
            subject: field.string(schema.string().min(1)).optional().hidden(),
            /** The appearance of the provider, absent before its bridge. */
            provider: field.json(ProviderAppearance).optional().hidden(),
            /** The person who follows. */
            delegator: field
                .subject()
                .caller()
                .labeled(t.context("label")`follows for`),

            /** The cursor of the next listing, absent for a full listing. */
            cursor: field.string().optional().guard({ read: "write" }).hidden(),
            /**
             * The progress of the current listing, absent for none.
             *
             * The last cursor stays until the listing ends.
             */
            listing: field.json(SourceListing).optional().guard({ read: "write" }).hidden(),
            /** The number of records in the current listing, absent for none. */
            count: field.integer().optional().hidden(),
            /** Whether the person may create records at the provider. */
            isCreatable: field.boolean().default(true).hidden(),
            /** The latest records that the bridge cannot describe. */
            refusals: field
                .json(schema.array(Refusal))
                .default([])
                .guard({ read: "write" })
                .hidden(),
            /** The time of the last full synchronization, absent before the first. */
            readAt: field
                .time()
                .optional()
                .labeled(t.context("label")`last update`),
            /** The time of the next run, absent for none. */
            dueAt: field
                .time()
                .optional()
                .labeled(t.context("label")`next update`),
            /** The time when a person accepted the deletion of most records. */
            prunedAt: field.time().optional().hidden(),
            /** The time when the person stopped following, absent while active. */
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
                /** Use a source in a parent object. */
                preview: through("parent", "write"),
                control: none(),
            },
        },
        on: [{ trait: "authored" }],
        traits: [
            controlled({
                conditions: {
                    [SYNCED_CONDITION]: {
                        controller: SYNCHRONIZE_CONTROLLER,
                        title: t.context("label")`Sync`,
                        reasons: PROBLEM_MESSAGES,
                    },
                },
                stalls: ["Unauthorized", "Forbidden", "Missing", "Emptied", "Uninstalled"],
            }),
            suspendable({ by: "write" }),
            nested({ in: "any", add: "write", delete: "cascade" }),
        ],
    },
    (method) => ({
        list: method.list(),
        /** Follow an address, or continue an ended source. */
        follow: method.create({
            title: t.context("action")`Follow`,
            permission: "write",
            fields: ["definition", "collection", "address", "loan"],
            isPredicted: false,
        }),
        /** Follow an address in its own object: the one that it filled before, else a new one. */
        add: method.mutation({
            permission: "preview",
            target: "scope",
            authorization: "server",
            input: schema.object({
                /** The app's source declaration. */
                definition: DeclarationReference,
                /** The bridge's collection. */
                collection: DeclarationReference,
                /** The address. */
                address: schema.string().min(1),
                /** The loan, absent for a public address. */
                loan: ObjectReference.exactOptional(),
                /** The values of a new object. */
                values: schema.jsonObject(),
            }),
            output: schema.object({
                /** The object. */
                object: ObjectReference,
            }),
            prepared: schema.object({
                /** The normalized address. */
                address: schema.string().min(1),
                /** The title of the account, or the host of a public address. */
                title: schema.string().min(1),
                /** The provider's identifier of the account, null for none. */
                subject: schema.string().min(1).nullable(),
            }),
            isPredicted: false,
        }),
        /** Synchronize now. */
        refresh: method.mutation({
            title: t.context("action")`Update now`,
            success: t`Update of ${argument("objects")} started`,
            failure: t`Could not update ${argument("objects")}`,
            icon: "refresh-cw",
            permission: "write",
        }),
        /** Synchronize soon, for an open view. */
        poll: method.mutation({
            permission: "read",
            isPredicted: false,
        }),
        /** Delete the objects of missing records. */
        prune: method.mutation({
            title: t.context("action")`Remove here too`,
            success: t`Deleted items of ${argument("objects")} removed`,
            failure: t`Could not remove the deleted items of ${argument("objects")}`,
            icon: "trash",
            permission: "write",
            isDestructive: true,
        }),
        /** Continue a source with the caller's access. */
        connect: method.mutation({
            title: t.context("action")`Sync again`,
            success: t`${argument("objects")} syncing again`,
            failure: t`Could not sync ${argument("objects")} again`,
            icon: "refresh-cw",
            permission: "write",
            input: schema.object({
                /** The loan, absent for a public address. */
                loan: ObjectReference.exactOptional(),
            }),
        }),
        /** Stop following, and keep the objects. */
        unfollow: method.mutation({
            title: t.context("action")`Stop syncing`,
            success: t`${argument("objects")} no longer synced`,
            failure: t`Could not stop syncing ${argument("objects")}`,
            icon: "link-off",
            permission: "write",
        }),
        /** List the providers for an app, with the caller's loans. */
        providers: method.query({
            title: t.context("action")`List providers`,
            permission: "preview",
            target: "scope",
            authorization: "server",
            input: schema.object({
                /** The parent, absent for a new object. */
                parent: ObjectReference.exactOptional(),
                /** The app's source declaration. */
                definition: DeclarationReference,
            }),
            output: Providers,
            prepared: Providers,
        }),
        /** Read the first records of an address. */
        preview: method.query({
            title: t.context("action")`Preview`,
            permission: "preview",
            target: "scope",
            authorization: "server",
            input: schema.object({
                /** The parent, absent for a new object. */
                parent: ObjectReference.exactOptional(),
                /** The app's source declaration. */
                definition: DeclarationReference,
                /** The bridge's collection. */
                collection: DeclarationReference,
                /** The address. */
                address: schema.string().min(1),
                /** The loan, absent for a public address. */
                loan: ObjectReference.exactOptional(),
                /** The values of the parent, such as a calendar's time zone. */
                values: schema.jsonObject(),
            }),
            output: schema.object({
                /** The values of the calendar or list itself, null for none. */
                root: schema.jsonObject().nullable(),
                /** The first records. */
                records: schema.array(CollectionRecord),
                /** The records that the bridge cannot describe. */
                refusals: schema.array(Refusal),
                /** Whether more records follow. */
                hasMore: schema.boolean(),
            }),
            prepared: Listing,
        }),
        delete: method.delete({ permission: "write" }),
    }),
);
/** A row of the source table. */
export type Source = SelectRecord<typeof source.table>;
