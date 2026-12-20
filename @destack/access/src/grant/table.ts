import { ObjectReference } from "@destack/sync";
import {
    check,
    defineTable,
    identifier,
    index,
    integer,
    json,
    text,
    textEnum,
    uniqueIndex,
} from "@destack/db";
import { schema } from "@destack/schema";
import { GrantPermission } from "./permission.ts";

/** For whom a grant lets its delegate act: its delegator, a space's actors, or an agent's owner. */
export const DELEGATIONS = ["self", "actors", "agent"] as const;
/** A delegator's one grant of permissions to a delegate acting for it, in the delegator's scope. */
export const accessGrant = defineTable(
    "grant",
    {
        /** The immutable grant identifier. */
        id: identifier("id", "grant").primaryKey(),
        /** Creation time in UTC epoch milliseconds. */
        createdAt: integer("created_at").notNull(),
        /** The revision that conditional revocations compare against. */
        revision: integer("revision").notNull().default(1),
        /** The delegator's scope the grant lives in and routes changes to. */
        scope: text("scope").notNull(),
        /** The package of the principal whose authority the grant gives. */
        delegatorPackageId: identifier("delegator_package_id", "package").notNull(),
        /** The type of the delegator. */
        delegatorType: text("delegator_type").notNull(),
        /** The scope of the delegator. */
        delegatorScope: text("delegator_scope").notNull(),
        /** The identifier of the delegator. */
        delegatorId: text("delegator_id").notNull(),
        /** The package of the principal acting for the delegator. */
        delegatePackageId: identifier("delegate_package_id", "package").notNull(),
        /** The type of the delegate. */
        delegateType: text("delegate_type").notNull(),
        /** The scope of the delegate. */
        delegateScope: text("delegate_scope").notNull(),
        /** The identifier of the delegate. */
        delegateId: text("delegate_id").notNull(),
        /** The space the delegate acts in: its own or an installation's, none for others. */
        delegateSpaceId: text("delegate_space_id"),
        /** The package an installation delegate runs, as consented to, null for others. */
        appPackageId: identifier("app_package_id", "package"),
        /** The permissions the delegate may use for the delegator. */
        permissions: json("permissions", schema.array(GrantPermission.schema)).notNull(),
        /** The exclusive time the grant lapses, in Unix milliseconds, null for none. */
        expiresAt: integer("expires_at"),
        /** The delegator's session the grant ends with, null for none. */
        sessionId: identifier("session_id", "session"),
        /** For whom the delegate acts: the delegator, or the actors of the space's changes. */
        delegation: textEnum("delegation", DELEGATIONS).notNull().default("self"),
    },
    {
        log: { retention: "history" },
        // read each reference as one value over its columns
        composites: {
            delegator: ObjectReference.composite("delegator"),
            delegate: ObjectReference.composite("delegate"),
        },
        constraints: (grant) => [
            // one grant per delegator, delegate and delegation, found by its delegator first
            uniqueIndex("grant_parties").on(
                grant.delegatorPackageId,
                grant.delegatorType,
                grant.delegatorScope,
                grant.delegatorId,
                grant.delegatePackageId,
                grant.delegateType,
                grant.delegateScope,
                grant.delegateId,
                grant.delegation,
            ),
            index("grant_delegate").on(
                grant.delegateScope,
                grant.delegatePackageId,
                grant.delegateType,
                grant.delegateId,
            ),
            index("grant_delegate_space_id").on(grant.delegateSpaceId),
            check("grant_expiry", {
                OR: [
                    { expiresAt: { isNull: true } },
                    { expiresAt: { gt: { field: "createdAt" } } },
                ],
            }),
        ],
    },
);
