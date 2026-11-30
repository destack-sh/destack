import { none } from "@destack/access";
import { type SelectRecord } from "@destack/db";
import { defineObject, field } from "@destack/object";
import { Digest, type Identifier, present, schema } from "@destack/schema";
import { user } from "./user.ts";
import { expiring } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** A device's sign-in a person approves in a browser by its user code (RFC 8628). */
export const deviceAuthorization = defineObject(
    {
        name: "device-authorization",
        plural: "deviceAuthorizations",
        title: t`${plural(argument("count"), { one: "Device authorization", other: "Device authorizations" })}`,
        scope: "universe",
        fields: {
            /** The SHA-256 digest of the device code the client polls with. */
            deviceDigest: field.string(Digest).sensitive("deterministic"),
            /** The SHA-256 digest of the user code the person enters. */
            userDigest: field.string(Digest).sensitive("deterministic"),
            /** The client asking: an application's public client identifier or a device's. */
            clientId: field.string(),
            /** The asked OAuth scopes. */
            scopes: field.json(schema.array(schema.string())),
            /** The package the tokens are for, as its resource (RFC 8707). */
            resource: field.string().optional(),
            /** The least wait between polls, in milliseconds. */
            interval: field.integer(),
            /** The last poll. */
            polledAt: field.time().optional(),
            /** Whether the person approved, denied or has yet to decide, decided once. */
            status: field.state({
                initial: "pending",
                final: ["approved", "denied"],
                transitions: {
                    approve: {
                        from: ["pending"],
                        to: "approved",
                        permission: "decide",
                        fields: ["user"],
                        visibility: "package",
                    },
                    deny: {
                        from: ["pending"],
                        to: "denied",
                        permission: "decide",
                        visibility: "package",
                    },
                },
            }),
            /** The approving user, set exactly when approved. */
            user: field.reference(user, { delete: "cascade" }).local().optional(),
            /** When the codes lapse. */
            expiresAt: field.time(),
        },
        constraints: {
            deviceDigest: { kind: "unique", on: ["deviceDigest"] },
            userDigest: { kind: "unique", on: ["userDigest"] },
            expiry: { kind: "index", on: ["expiresAt"] },
            decision: {
                kind: "check",
                condition: {
                    OR: [
                        { status: "approved", user: { isNotNull: true } },
                        { status: { ne: "approved" }, user: { isNull: true } },
                    ],
                },
            },
        },
        access: {
            permissions: { issue: none(), poll: none(), decide: none(), redeem: none() },
        },
        traits: [expiring([{ after: { milliseconds: 0 }, from: "expiresAt" }])],
    },
    (method) => ({
        /** Issue a device's codes. */
        create: method.create("issue", {
            fields: [
                "deviceDigest",
                "userDigest",
                "clientId",
                "scopes",
                "resource",
                "interval",
                "expiresAt",
            ],
            visibility: "package",
            isPredicted: false,
        }),
        /** Record a poll, with the wait before the next poll. */
        poll: method.update("poll", {
            fields: ["polledAt", "interval"],
            visibility: "package",
            isPredicted: false,
        }),
        /** Remove the codes once the client takes its tokens. */
        delete: method.delete("redeem", { visibility: "package" }),
    }),
);
/** A stored device authorization. */
export type DeviceAuthorization = SelectRecord<typeof deviceAuthorization.table>;

/** A person's decision on a device's sign-in: pending, approved by a user, or denied. */
export type DeviceDecision =
    | { readonly status: "pending" }
    | { readonly status: "approved"; readonly userId: Identifier<"user"> }
    | { readonly status: "denied" };

/** The device sign-ins people decide on by their user codes (RFC 8628). */
export const DeviceAuthorization = {
    /** Read a stored sign-in's decision. */
    decision(row: Pick<DeviceAuthorization, "status" | "user">): DeviceDecision {
        // read an approval with its user
        if (row.status === "approved") {
            return { status: "approved", userId: present(row.user, "the approving user").id };
        }

        return { status: row.status };
    },
};
