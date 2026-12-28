import { none, through } from "@destack/access";
import { type SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, presentable } from "@destack/object";
import { schema } from "@destack/schema";
import { sudo } from "../authentication/sudo.ts";
import { user } from "./user.ts";

/** The kinds of factor a person confirms it is them with. */
export const FACTOR_KINDS = ["passkey", "authenticator"] as const;

/** The transports a browser reaches a passkey over (WebAuthn AuthenticatorTransport). */
export const PasskeyTransport = schema.enum([
    "ble",
    "cable",
    "hybrid",
    "internal",
    "nfc",
    "smart-card",
    "usb",
]);

/** What a passkey's answer is checked against. */
export const PasskeyCredential = schema.object({
    /** The kind of the factor. */
    kind: schema.literal("passkey"),
    /** The public key in COSE, as base64url. */
    publicKey: schema.string(),
    /** The signature counter of the last accepted answer. */
    counter: schema.number().int().min(0),
    /** The transports a browser reaches it over. */
    transports: schema.array(PasskeyTransport),
});
/** What a passkey's answer is checked against. */
export type PasskeyCredential = schema.Infer<typeof PasskeyCredential>;

/** What an authenticator app's code is checked against. */
export const AuthenticatorCredential = schema.object({
    /** The kind of the factor. */
    kind: schema.literal("authenticator"),
    /** The TOTP secret, sealed by the keyring under the factor label and the user. */
    secret: schema.string(),
    /** The step of the last accepted code, which no later code may reuse. */
    lastStep: schema.number().int().min(0),
});
/** What an authenticator app's code is checked against. */
export type AuthenticatorCredential = schema.Infer<typeof AuthenticatorCredential>;

/** What a factor's answer is checked against. */
export const FactorCredential = schema.discriminatedUnion("kind", [
    PasskeyCredential,
    AuthenticatorCredential,
]);
/** What a factor's answer is checked against. */
export type FactorCredential = schema.Infer<typeof FactorCredential>;

/** A passkey or an authenticator app a person confirms it is them with. */
export const factor = defineObject(
    {
        name: "factor",
        plural: "factors",
        title: t`${plural(argument("count"), { one: "factor", other: "factors" })}`,
        scope: user,
        fields: {
            /** The kind of the factor. */
            kind: field
                .enum({
                    passkey: { title: t.context("option")`Passkey`, icon: "key" },
                    authenticator: {
                        title: t.context("option")`Authenticator app`,
                        icon: "smartphone",
                    },
                })
                .labeled(t.context("label")`kind`),
            /** The title the person knows it by, such as their device's. */
            title: field.string().labeled(t.context("label")`title`),
            /** The identifier a passkey's device gave it, absent for an authenticator app. */
            credentialId: field.string().optional().hidden(),
            /** What an answer is checked against. */
            credential: field.json(FactorCredential).sensitive(),
            /** The last accepted answer. */
            usedAt: field.time().labeled(t.context("label")`last used`),
        },
        constraints: {
            scope: { kind: "index", on: ["scope"] },
            credentialId: { kind: "unique", on: ["credentialId"] },
            authenticator: {
                kind: "index",
                on: ["scope"],
                unique: true,
                where: { kind: "authenticator" },
            },
            passkey: {
                kind: "check",
                condition: {
                    OR: [
                        { kind: "passkey", credentialId: { isNotNull: true } },
                        { kind: "authenticator", credentialId: { isNull: true } },
                    ],
                },
            },
        },
        access: {
            permissions: {
                read: through("scope", "act"),
                list: through("scope", "act"),
                write: through("scope", "act"),
                delete: through("scope", "act"),
                create: none(),
                use: none(),
            },
            elevated: { delete: sudo },
        },
        traits: [presentable({ title: "title", icon: { choice: "kind" } })],
    },
    (method) => ({
        list: method.list(),
        /** Add a factor once its first answer is accepted. */
        create: method.create({
            fields: ["kind", "title", "credentialId", "credential", "usedAt"],
            visibility: "package",
            isPredicted: false,
        }),
        update: method.update({ fields: ["title"] }),
        /** Record an accepted answer. */
        use: method.update({
            permission: "use",
            fields: ["credential", "usedAt"],
            visibility: "package",
            isPredicted: false,
        }),
        delete: method.delete({
            title: t.context("action")`Remove`,
            question: t`Remove ${argument("objects")}?`,
            success: t`${argument("objects")} removed`,
            failure: t`Could not remove ${argument("objects")}`,
            isPredicted: false,
        }),
    }),
);
/** A person's factor. */
export type Factor = SelectRecord<typeof factor.table>;
