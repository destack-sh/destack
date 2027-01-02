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
import { PackageId } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import {
    CollectionAccount,
    CollectionRecord,
    Listing,
    Unreadable,
    Watch,
} from "../declare/collection.ts";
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

/**
 * The time after which a source gets one wake back.
 *
 * A provider that reports without end causes 288 listings a day and the burst.
 * An account without reports costs the same, as it is listed every five minutes.
 */
export const WAKE_INTERVAL = 5 * 60_000;

/** The listings that reports start at once, enough for a new email every minute over 25 minutes. */
export const WAKE_BURST = 20;

/** What wakes a source: an open view, its provider, or the client that its account uses. */
const SourceCause = schema.enum(["poll", "report", "client"]);
/** What wakes a source: an open view, its provider, or the client that its account uses. */
export type SourceCause = schema.Infer<typeof SourceCause>;

/** The shortest time between two listings of a watched source. */
export const WATCHED_INTERVAL = 6 * 60 * 60_000;

/** The shortest time between two listings of a source that a client watches: 48 a day. */
export const CLIENT_INTERVAL = 30 * 60_000;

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
    /** The package of the bridge. */
    packageId: PackageId,
    /** The installation that borrows an account. */
    borrower: ObjectReference,
    /** The installation whose sources follow the collections. */
    follower: ObjectReference,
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
    /** The loans of the caller for the follower, null for a sender who may not see them. */
    loans: schema
        .array(
            schema.object({
                /** The loan. */
                loan: ObjectReference,
                /** The title of the account. */
                title: schema.string().min(1),
            }),
        )
        .nullable(),
});
/** A provider that a space can use. */
export type ProviderDescription = schema.Infer<typeof ProviderDescription>;

/** A bridge that a space can add for an app's records. */
export const BridgePackage = ProviderAppearance.omit({ installation: true }).extend({
    /** The package of the bridge. */
    package: ObjectReference,
    /** The handle of the publisher. */
    publisher: schema.string().min(1),
    /** What it does in one sentence, absent where the package does not say. */
    description: Message.or(schema.string().min(1)).exactOptional(),
    /** Whether it reads public addresses alone. */
    isPublic: schema.boolean(),
});
/** A bridge that a space can add for an app's records. */
export type BridgePackage = schema.Infer<typeof BridgePackage>;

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

/** What a source reads with its cursor. */
export const SourceFormat = schema.object({
    /** The format of the collection. */
    collection: schema.number().int().positive(),
    /** The keys of the record types that the app maps, in order. */
    types: schema.array(schema.string().min(1)),
});
/** What a source reads with its cursor. */
export type SourceFormat = schema.Infer<typeof SourceFormat>;

/** How a provider reports the changes of a source. */
export const SourceWatch = Object.assign(
    schema.object({
        /** What ends the watch, null where the provider refused one. */
        state: Watch.shape.state.nullable(),
        /** The end of the watch or the refusal in UTC epoch milliseconds, null until an update. */
        endsAt: schema.number().int().nullable(),
        /** The loan whose account watches, null for a public address. */
        loanId: schema.string().nullable(),
    }),
    {
        /** Report whether the provider reports changes at a time. */
        isLive(watch: SourceWatch | null, now: number): boolean {
            return watch !== null && watch.state !== null && (watch.endsAt ?? 0) > now;
        },
    },
);
/** How a provider reports the changes of a source. */
export type SourceWatch = schema.Infer<typeof SourceWatch>;

/** The providers for an app's records. */
const Providers = schema.object({
    /** The providers. */
    providers: schema.array(ProviderDescription),
});

/** The bridges that a space can add for an app's records. */
const Bridges = schema.object({
    /** The bridges, by name. */
    bridges: schema.array(BridgePackage),
});

/** A calendar or list at a provider that a person follows. */
export const source = defineObject(
    {
        name: "source",
        plural: "sources",
        title: t`${plural(argument("count"), { one: "source", other: "sources" })}`,
        icon: "database",
        restore: "owned",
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
            /** What the source reads with the cursor, absent for a cursor of format 1. */
            format: field.json(SourceFormat).optional().hidden(),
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
            unreadable: field
                .json(schema.array(Unreadable))
                .default([])
                .guard({ read: "write" })
                .hidden(),
            /** The time of the last full synchronization, absent before the first. */
            readAt: field
                .time()
                .optional()
                .labeled(t.context("label")`last update`),
            /** The watch at the provider, absent for none. */
            watch: field.json(SourceWatch).optional().guard({ read: "write" }).hidden(),
            /** The time when the provider last reported a change, absent before the first. */
            wokenAt: field.time().optional().hidden(),
            /** The time when all wakes are free again, absent before the first listing. */
            refilledAt: field.time().optional().hidden(),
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
        poll: method.query({
            title: t.context("action")`Check for changes`,
            isHidden: true,
            permission: "read",
            output: schema.object({}),
            prepared: schema.object({}),
        }),
        /** Bring the next listing forward, for an open view or after a report of the provider. */
        wake: method.mutation({
            input: schema.object({ cause: SourceCause }),
            permission: "control",
            visibility: "package",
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
            icon: "refresh-cw-off",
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
        /** List the bridges that the space can add for an app, by verified publishers. */
        bridges: method.query({
            title: t.context("action")`List bridges to add`,
            permission: "preview",
            target: "scope",
            authorization: "server",
            input: schema.object({
                /** The parent, absent for a new object. */
                parent: ObjectReference.exactOptional(),
                /** The app's source declaration. */
                definition: DeclarationReference,
            }),
            output: Bridges,
            prepared: Bridges,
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
                unreadable: schema.array(Unreadable),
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

/** Find when a provider's report lists a source. */
export function wakeAt({ refilledAt }: Pick<Source, "refilledAt">, now: number): number {
    return Math.max(now, (refilledAt ?? now) - (WAKE_BURST - 1) * WAKE_INTERVAL);
}
