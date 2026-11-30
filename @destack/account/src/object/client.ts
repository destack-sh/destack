import { AccessContext, Caller, GrantPermission, none, principal, through } from "@destack/access";
import type { SelectRecord } from "@destack/db";
import type { DatabaseConnection, Transaction } from "@destack/db/database";
import type { ObjectStore } from "@destack/object/server";
import { RequestId, Scope } from "@destack/sync";
import { defineObject, field, propagated } from "@destack/object";
import { Digest, Instant, schema } from "@destack/schema";
import { CompactProof, ProofRequest } from "@destack/identity";
import { key } from "./key.ts";
import { machine } from "./machine.ts";
import { Platform, PLATFORMS } from "./platform.ts";
import { user } from "./user.ts";
import { account } from "./account.ts";
import { DisplayName } from "./display-name.ts";
import { sudo } from "../authentication/sudo.ts";
import { PushSubscription } from "./recipient.ts";
import type {} from "@destack/package/import-meta";
import { AccountError } from "../error/error.ts";
import { argument, plural, t } from "@destack/locale";

/** The name a device's client starts with, which its program renames once it signs in. */
export const DEVICE_CLIENT_NAME = "Destack app";

/** The longest operating system version, in characters, such as 14.5.0. */
const VERSION_LENGTH = 64;

/** The kinds of clients: programs with keys, tokens, and programs an issuer vouches for. */
export const CLIENT_KINDS = ["native", "browser", "mobile", "token", "federated"] as const;

/** The managers of the account a client acts for, none for a person's client. */
const MANAGERS = through("account", "manage");

/** The most permissions a token's grant gives, 32 of 150 bytes below 8 KiB headers. */
const MAX_PERMISSIONS = 32;

/** A browser profile a machine registers for the person signed in on it. */
export const ClientRegistration = schema.object({
    /** The client's identifier, which the browser generated with its key on its first visit. */
    id: schema.identifier("client"),
    /** The person's name for the client. */
    name: DisplayName,
    /** The operating system. */
    platform: Platform.exactOptional(),
});
/** A browser profile a machine registers for the person signed in on it. */
export type ClientRegistration = schema.Infer<typeof ClientRegistration>;

/** A program acting for a person or an account, proven by keys, a secret or its issuer. */
export const client = defineObject(
    {
        name: "client",
        plural: "clients",
        title: t`${plural(argument("count"), { one: "Client", other: "Clients" })}`,
        scope: [user, account],
        attachments: [key.attach({ by: "rotate" })],
        fields: {
            /** The owner's name for the client. */
            name: field.string(DisplayName),
            /** What the client is. */
            kind: field.enum(CLIENT_KINDS),
            /** The machine the client runs on, absent where none runs Destack. */
            machine: field.reference(machine, { delete: "null" }).optional(),
            /** The operating system. */
            platform: field.enum(PLATFORMS).optional(),
            /** The operating system's version. */
            platformVersion: field.string(schema.string().min(1).max(VERSION_LENGTH)).optional(),
            /** The processor architecture, such as arm64. */
            architecture: field.string().optional(),
            /** The hardware model. */
            model: field.string().optional(),
            /** The version of the Destack program that registered the client. */
            version: field.string().optional(),
            /** The SHA-256 digest of a token's secret, absent for a client with keys. */
            digest: field.string(Digest).sensitive("deterministic").optional(),
            /** The OIDC issuer vouching for a federated client, such as GitHub Actions'. */
            issuer: field.string(schema.url()).optional(),
            /** A federated client's subject at its issuer, such as a repository's environment. */
            subject: field.string(schema.string().min(1)).optional(),
            /** The Web Push subscription of a browser client, absent until it subscribes. */
            push: field.json(PushSubscription).sensitive().optional(),
            /** The last time the client proved itself. */
            lastActiveAt: field.time().optional(),
            /** The time the person withdrew the client. */
            revokedAt: field.time().optional(),
        },
        constraints: {
            scope: { kind: "index", on: ["scope"] },
            digest: { kind: "unique", on: ["digest"] },
            token: {
                kind: "check",
                condition: {
                    OR: [
                        { kind: "token", digest: { isNotNull: true } },
                        { kind: { ne: "token" }, digest: { isNull: true } },
                    ],
                },
            },
            push: {
                kind: "check",
                condition: { OR: [{ push: { isNull: true } }, { kind: "browser" }] },
            },
            // let each issuer's subject act for one owner alone, while its client stands
            workflow: {
                kind: "index",
                on: ["issuer", "subject"],
                unique: true,
                where: { revokedAt: { isNull: true } },
            },
            federated: {
                kind: "check",
                condition: {
                    OR: [
                        {
                            kind: "federated",
                            issuer: { isNotNull: true },
                            subject: { isNotNull: true },
                        },
                        {
                            kind: { ne: "federated" },
                            issuer: { isNull: true },
                            subject: { isNull: true },
                        },
                    ],
                },
            },
        },
        access: {
            represents: principal.client,
            permissions: {
                // the person's clients, through roles on their scope, and an account's through its managers
                read: MANAGERS,
                list: MANAGERS,
                trust: MANAGERS,
                declare: none(),
                create: none(),
                issue: none(),
                update: none(),
                verify: none(),
                rotate: none(),
                // the person's home too, dropping a browser its push service forgot (RFC 8030 410 Gone)
                unsubscribe: through("user", "recipient"),
                revoke: MANAGERS,
                report: none(),
            },
            elevated: { issue: sudo },
        },
        traits: [
            // replicate a user's clients into the scopes inside the user's scope
            propagated({}),
        ],
    },
    (method) => ({
        list: method.list("list"),
        create: method.create("create", {
            fields: [
                "name",
                "kind",
                "machine",
                "platform",
                "platformVersion",
                "architecture",
                "model",
                "version",
            ],
            isPredicted: false,
            onConflict: { key: "id" },
        }),
        /** Trust a program to act for the account by its issuer's tokens, such as a CI workflow. */
        trust: method.create("trust", {
            fields: ["name", "issuer", "subject"],
            isPredicted: false,
        }),
        /** Declare a federated client of the account, keeping one its issuer and subject have. */
        declare: method.create("declare", {
            visibility: "package",
            fields: ["name", "issuer", "subject"],
            onConflict: { key: "workflow" },
        }),
        /** Issue a bearer token acting for the person under their grant of its permissions. */
        issue: method.create("issue", {
            fields: ["name", "digest"],
            input: schema.object({
                /** The permissions the token's grant gives. */
                permissions: schema.array(GrantPermission.schema).max(MAX_PERMISSIONS),
                /** The time the token's grant lapses, in UTC epoch milliseconds. */
                expiresAt: Instant,
            }),
            isPredicted: false,
        }),
        update: method.update("update", {
            fields: ["name", "platform", "platformVersion", "architecture", "model", "version"],
        }),
        /** Prove the caller holds one of the client's keys, recording its proven contact. */
        prove: method.mutation({
            title: t.context("action")`Prove`,
            permission: "verify",
            input: schema.object({
                /** The proof of one of the client's keys. */
                proof: CompactProof,
                /** The request the proof authenticates (RFC 9449), absent for possession. */
                request: ProofRequest.exactOptional(),
            }),
        }),
        /** Link the calling session to a client by a proof of one of its keys. */
        link: method.mutation({
            title: t.context("action")`Link`,
            permission: "update",
            input: schema.object({ proof: CompactProof }),
        }),
        /** Store a browser client's Web Push subscription. */
        subscribe: method.mutation({
            title: t.context("action")`Subscribe`,
            permission: "update",
            input: schema.object({ push: PushSubscription }),
        }),
        /** Forget a client's Web Push subscription, as its push service no longer knows it. */
        unsubscribe: method.mutation({
            title: t.context("action")`Unsubscribe`,
            permission: "unsubscribe",
        }),
        /** Withdraw a client with its keys and sessions. */
        revoke: method.mutation({ title: t.context("action")`Revoke`, permission: "revoke" }),
        /** Record the client's proven contact now. */
        report: method.mutation({
            title: t.context("action")`Report`,
            permission: "report",
            visibility: "package",
        }),
    }),
).implement({
    methods: {
        unsubscribe: (call) => call.update({ push: null }),
        report: (call) => call.update({ lastActiveAt: call.now }),
    },
});
/** A persisted client record. */
export type Client = SelectRecord<typeof client.table>;

/** The reads and registrations of clients. */
export const Client = {
    /** Report whether a client may sign in: a client identifier no person withdrew. */
    async isAdmissible(database: DatabaseConnection, clientId: string): Promise<boolean> {
        // refuse an identifier of anything but a client
        const id = schema.identifier("client").safeParse(clientId);
        if (!id.success) {
            return false;
        }

        // refuse a withdrawn client
        const row = await database
            .snapshot()
            .read(client.table)
            .findFirst({ where: { id: id.data } });

        return row === undefined || row.revokedAt === null;
    },

    /** Register a device's client for a person once, refusing another person's client. */
    async register(
        objects: Pick<ObjectStore, "mutate" | "environment">,
        clientId: string,
        userId: string,
        now: number,
        transaction: Transaction,
    ): Promise<void> {
        // reuse a client the person registered before, refusing another person's
        const id = client.identifier(clientId);
        const row = await transaction.view().read(client.table).findFirst({ where: { id } });
        if (row !== undefined && row.scope !== userId) {
            throw AccountError.of(
                "CLIENT_DENIED",
                `client '${id}' is forbidden: it belongs to another person`,
            );
        } else if (row !== undefined) {
            return;
        }

        // register it as the person
        const person = principal.user.reference(Scope.universe.id, userId);
        await objects.mutate(
            AccessContext.of(Caller.of(person), now),
            {
                id: RequestId.create(objects.environment),
                calls: [
                    client.call("create", {
                        ...client.target({ scope: user.identifier(userId), id }),
                        name: DEVICE_CLIENT_NAME,
                        kind: "native",
                    }),
                ],
            },
            { transaction },
        );
    },
};
