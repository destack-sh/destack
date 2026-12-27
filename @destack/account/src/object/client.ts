import {
    AccessContext,
    Caller,
    GrantPermission,
    none,
    principal,
    relation,
    through,
    union,
} from "@destack/access";
import type { SelectRecord } from "@destack/db";
import type { DatabaseConnection, Transaction } from "@destack/db/database";
import type { ObjectStore } from "@destack/object/server";
import { RequestId, Scope } from "@destack/sync";
import {
    defineObject,
    EVERY_SCOPE,
    field,
    type MethodCall,
    propagated,
    type Shape,
} from "@destack/object";
import { Digest, type Identifier, Instant, schema } from "@destack/schema";
import { CompactProof, ProofRequest } from "@destack/identity";
import { key } from "./key.ts";
import { Platform, PLATFORMS } from "./platform.ts";
import { user } from "./user.ts";
import { account } from "./account.ts";
import { DisplayName } from "./display-name.ts";
import { sudo } from "../authentication/sudo.ts";
import { PushSubscription } from "./recipient.ts";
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
        title: t`${plural(argument("count"), { one: "client", other: "clients" })}`,
        scope: [user, account],
        attachments: [key.attach({ by: "rotate" })],
        fields: {
            /** The owner's name for the client. */
            name: field.string(DisplayName).labeled(t.context("label")`name`),
            /** What the client is. */
            kind: field.enum(CLIENT_KINDS),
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
            /** The computer whose people the client signs in, absent for any other client. */
            machine: field.reference(principal.machine).optional(),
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
            machine: { kind: "index", on: ["machine"] },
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
            relations: { machine: { subjects: [principal.machine] } },
            permissions: {
                read: MANAGERS,
                list: union(MANAGERS, relation("machine")),
                manage: MANAGERS,
                declare: none(),
                create: none(),
                issue: none(),
                write: none(),
                verify: none(),
                rotate: none(),
                unsubscribe: through("user", "contact"),
                revoke: MANAGERS,
            },
            elevated: { issue: sudo },
            suspended: ["list"],
        },
        traits: [propagated({})],
    },
    (method) => ({
        list: method.list(),
        create: method.create({
            fields: [
                "name",
                "kind",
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
        trust: method.create({
            permission: "manage",
            fields: ["name", "issuer", "subject"],
            isPredicted: false,
        }),
        /** Declare a federated client of the account, keeping one its issuer and subject have. */
        declare: method.create({
            permission: "declare",
            visibility: "package",
            fields: ["name", "issuer", "subject"],
            onConflict: { key: "workflow" },
        }),
        /** Issue a bearer token acting for the person under their grant of its permissions. */
        issue: method.create({
            permission: "issue",
            fields: ["name", "digest"],
            input: schema.object({
                /** The permissions the token's grant gives. */
                permissions: schema.array(GrantPermission.schema).max(MAX_PERMISSIONS),
                /** The time the token's grant lapses, in UTC epoch milliseconds. */
                expiresAt: Instant,
            }),
            isPredicted: false,
        }),
        update: method.update({
            fields: [
                "name",
                "platform",
                "platformVersion",
                "architecture",
                "model",
                "version",
                "machine",
            ],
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
                /** The person's session at a space to link to the client, ending with it. */
                spaceSession: schema.identifier("space-session").exactOptional(),
            }),
        }),
        /** Link the calling session to a client by a proof of one of its keys. */
        link: method.mutation({
            title: t.context("action")`Link`,
            icon: "link",
            permission: "write",
            input: schema.object({ proof: CompactProof }),
        }),
        /** Store a browser client's Web Push subscription. */
        subscribe: method.mutation({
            title: t.context("action")`Subscribe`,
            icon: "bell-ring",
            permission: "write",
            input: schema.object({ push: PushSubscription }),
        }),
        /** Forget a client's Web Push subscription, as its push service no longer knows it. */
        unsubscribe: method.mutation({
            title: t.context("action")`Unsubscribe`,
            icon: "bell-off",
            permission: "unsubscribe",
        }),
        /** Withdraw a client with its keys and sessions. */
        revoke: method.mutation({
            title: t.context("action")`Revoke`,
            icon: "ban",
            permission: "revoke",
        }),
        /** Record the client's proven contact now. */
        report: method.mutation({
            title: t.context("action")`Report`,
            permission: "write",
            visibility: "package",
        }),
    }),
);
/** A persisted client record. */
export type Client = SelectRecord<typeof client.table>;

/** The reads and registrations of clients. */
export const Client = {
    /** The clients that sign people in on a machine, which the machine follows. */
    shape(machineId: Identifier<"machine">): Shape {
        return {
            scope: Scope.universe.id,
            queries: [client.query({ scope: EVERY_SCOPE, where: { machine: { id: machineId } } })],
        };
    },

    /** Revoke the computers' clients of a person or a machine, signing people out there. */
    async revoke(
        context: Pick<MethodCall, "read" | "mutate" | "self">,
        where:
            | { readonly scope: Identifier<"user"> }
            | { readonly machine: { readonly id: Identifier<"machine"> } },
    ): Promise<void> {
        const rows = await context.read(client).findMany({
            where: { AND: [where, { machine: { isNotNull: true }, revokedAt: { isNull: true } }] },
        });
        await context.mutate(
            context.self,
            rows.map((row) => client.call("revoke", client.target(row))),
        );
    },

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
                `client '${id}' is forbidden: belongs to another person`,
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
