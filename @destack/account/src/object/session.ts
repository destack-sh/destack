import {
    AccessContext,
    AccessError,
    accessGrant,
    type AuthenticationAssurance,
    Caller,
    Elevation,
    PermissionReference,
} from "@destack/access";
import { and, eq, gt, isNotNull, isNull, or, type SelectRecord, sql, Table } from "@destack/db";
import type { DatabaseConnection, Snapshot, Transaction } from "@destack/db/database";
import { defineAuditAction, defineObject, field, grant } from "@destack/object";
import { schema } from "@destack/schema";
import { type Call, type ObjectReference, RequestId } from "@destack/sync";
import type { ObjectStore } from "@destack/object/server";
import { client } from "./client.ts";
import { User, user } from "./user.ts";
import { factor } from "./factor.ts";
import { AccountError } from "../error/error.ts";
import { sudo } from "../authentication/sudo.ts";
import { argument, plural, t } from "@destack/locale";

/** The verified methods of an authentication ceremony. */
export const AUTHENTICATION_METHODS = [
    "email-otp",
    "oauth",
    "totp",
    "webauthn",
    "recovery",
] as const;

/** The assurance level each verified method proves. */
const ASSURANCE_LEVELS: Readonly<Record<(typeof AUTHENTICATION_METHODS)[number], 1 | 2 | 3>> = {
    "email-otp": 1,
    oauth: 1,
    totp: 2,
    recovery: 2,
    webauthn: 3,
};

/** A user's signed-in session. */
export const session = defineObject(
    {
        name: "session",
        plural: "sessions",
        title: t`${plural(argument("count"), { one: "session", other: "sessions" })}`,
        scope: user,
        fields: {
            /** The authenticated user. */
            user: field.reference(user, { delete: "cascade" }),
            /** The client the person signed in through; revoking it ends the session. */
            client: field.reference(() => client).optional(),
            /** The session credential stored by Better Auth. */
            token: field.string().sensitive("deterministic"),
            /** The client IP observed through trusted ingress. */
            ipAddress: field.string().optional(),
            /** The reported client user agent. */
            userAgent: field.string().optional(),
            /** The last completed authentication ceremony. */
            authenticatedAt: field.time().optional(),
            /** The verified method used in the last authentication ceremony. */
            authenticationMethod: field.enum(AUTHENTICATION_METHODS).optional(),
            /** The session expiry time. */
            expiresAt: field.time(),
            /** The time access was revoked. */
            revokedAt: field.time().optional(),
        },
        constraints: {
            token: { kind: "unique", on: ["token"] },
            expiry: { kind: "index", on: ["expiresAt"] },
            expiryOrder: {
                kind: "check",
                condition: { expiresAt: { gt: { field: "createdAt" } } },
            },
            authenticationTime: {
                kind: "check",
                condition: {
                    OR: [
                        { authenticationMethod: { isNull: true } },
                        { authenticatedAt: { isNotNull: true } },
                    ],
                },
            },
        },
        access: {
            permissions: ["read", "list", "write", "revoke"],
        },
    },
    (method) => ({
        list: method.list(),
        revoke: method.mutation({
            title: t.context("action")`Sign out`,
            success: t`${argument("objects")} signed out`,
            failure: t`Could not sign out ${argument("objects")}`,
            icon: "ban",
            permission: "revoke",
        }),
        revokeOthers: method.mutation({
            title: t.context("action")`Sign out others`,
            success: t`Other devices signed out`,
            failure: t`Could not sign out the other devices`,
            icon: "ban",
            permission: "revoke",
        }),
        link: method.update({ visibility: "package", fields: ["client"] }),
    }),
);
/** A persisted session record. */
export type Session = SelectRecord<typeof session.table>;

/** A live session with its user's email and assurance, as `Session.read` reads it. */
export interface UserSession {
    /** The session. */
    readonly session: Session;
    /** The email of the session's user, and whether they verified it. */
    readonly user: { readonly email: string; readonly isEmailVerified: boolean };
    /** How strongly and how recently the person was confirmed, absent before a ceremony. */
    readonly assurance: AuthenticationAssurance | undefined;
}

/** A person's sign-in, which ends the grants they gave for it alone. */
export const Session = {
    /** Read a live sign-in and its user's email, refusing an ended one. */
    async read(id: string, database: DatabaseConnection, now: number): Promise<UserSession> {
        // count the user's factors with the session
        const factors = database
            .select({ count: sql<number>`count(*)` })
            .from(factor.table)
            .where(eq(factor.table.scope, session.table.userId));

        // read the session, its user and its client together
        const [found] = await database
            .select({
                session: session.table,
                email: user.table.email,
                emailVerified: user.table.emailVerified,
                factors: sql<number>`(${factors})`.mapWith(Number),
            })
            .from(session.table)
            .innerJoin(user.table, eq(user.table.id, session.table.userId))
            .leftJoin(client.table, eq(client.table.id, session.table.clientId))
            .where(
                and(
                    eq(session.table.id, schema.identifier("session").parse(id)),
                    gt(session.table.expiresAt, now),
                    isNull(session.table.revokedAt),
                    User.isActive(),
                    or(
                        isNull(session.table.clientId),
                        and(isNotNull(client.table.id), isNull(client.table.revokedAt)),
                    ),
                ),
            )
            .limit(1);
        if (found === undefined) {
            throw AccountError.of(
                "SESSION_UNAUTHENTICATED",
                "authentication required: session revoked",
            );
        }

        // require the user's private fields
        const { email, emailVerified } = found;
        if (email === null || emailVerified === null) {
            throw AccountError.of(
                "FIELDS_BROKEN",
                "the active user has its private fields concealed",
            );
        }

        // rate its last ceremony
        const signIn = Table.record(session.table, found.session);

        return {
            session: signIn,
            user: { email, isEmailVerified: emailVerified },
            assurance: Session.assurance(signIn, found.factors > 0),
        };
    },

    /** Refer to a sign-in in its user's scope. */
    reference(signIn: Session): ObjectReference & { readonly id: Session["id"] } {
        return session.reference(signIn.scope, signIn.id);
    },

    /** Rate a sign-in's last ceremony from 1 to 3, none before one completed. */
    assurance(
        signIn: Pick<Session, "authenticatedAt" | "authenticationMethod">,
        isEnrolled: boolean,
    ): AuthenticationAssurance | undefined {
        // rate only a completed ceremony
        const { authenticatedAt, authenticationMethod: method } = signIn;
        if (authenticatedAt === null || method === null) {
            return undefined;
        }

        // let a mailed code confirm a person until they have a factor
        const isConfirmed = method === "email-otp" && !isEnrolled;

        return { level: isConfirmed ? sudo.assurance : ASSURANCE_LEVELS[method], authenticatedAt };
    },

    /** Read whether a person has a factor. */
    async isEnrolled(reader: Pick<Snapshot, "read">, userId: User["id"]): Promise<boolean> {
        const found = await reader.read(factor.table).findFirst({ where: { scope: userId } });

        return found !== undefined;
    },

    /** Read the highest assurance a sign-in's person reaches: 3 with a passkey, 2 without. */
    async reachable(signIn: Session, database: DatabaseConnection): Promise<number> {
        const passkey = await database
            .snapshot()
            .read(factor.table)
            .findFirst({ where: { scope: signIn.user.id, kind: "passkey" } });

        return passkey === undefined ? sudo.assurance : ASSURANCE_LEVELS.webauthn;
    },

    /** Require that a sign-in's person was confirmed lately, as sensitive changes ask. */
    requireSudo(
        { session: signIn, assurance }: Pick<UserSession, "session" | "assurance">,
        now: number,
    ): void {
        if (!Elevation.meets(sudo, assurance, now)) {
            const denial = PermissionReference.denial(
                session.permission("write"),
                Session.reference(signIn),
            );
            throw AccessError.of(
                "ASSURANCE_UNAUTHENTICATED",
                "authentication required: authentication assurance is too low",
                { data: { ...denial, ...sudo } },
            );
        }
    },

    /** Revoke sessions as their people, each revoking the grants given for it alone. */
    async revoke(
        objects: Pick<ObjectStore, "mutate" | "environment">,
        sessions: readonly Pick<Session, "id" | "scope" | "user">[],
        now: number,
        transaction?: Transaction,
    ): Promise<void> {
        for (const row of sessions) {
            await objects.mutate(
                AccessContext.of(Caller.of(row.user), now),
                {
                    id: RequestId.create(objects.environment),
                    calls: [session.call("revoke", session.target(row))],
                },
                transaction === undefined ? {} : { transaction },
            );
        }
    },

    /** List the calls revoking the grants a person gave for one sign-in alone. */
    async grantRevocations(reader: Pick<Snapshot, "read">, id: Session["id"]): Promise<Call[]> {
        const bound = await reader.read(accessGrant).findMany({ where: { sessionId: id } });

        return bound.map((row) => grant.call("revoke", grant.target(row)));
    },
};

/** A session issued after all required authentication ceremonies complete. */
export const sessionCreate = defineAuditAction({
    name: "session.create",
    target: schema.object({ type: schema.literal("session"), id: schema.identifier("session") }),
    details: schema.object({
        /** The path of the endpoint issuing the session. */
        path: schema.string().exactOptional(),
    }),
});
