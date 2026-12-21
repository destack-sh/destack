import { AccessContext, accessGrant, type AuthenticationAssurance, Caller } from "@destack/access";
import { and, eq, gt, isNotNull, isNull, or, type SelectRecord, Table } from "@destack/db";
import type { DatabaseConnection, Snapshot } from "@destack/db/database";
import { type MethodCall, defineAuditAction, defineObject, field, grant } from "@destack/object";
import { schema } from "@destack/schema";
import { type Call, type ObjectReference, RequestId } from "@destack/sync";
import type { ObjectStore } from "@destack/object/server";
import { Revocation } from "../credential/revocation.ts";
import { client } from "./client.ts";
import { User, user } from "./user.ts";
import { factor } from "./factor.ts";
import { passkey } from "./passkey.ts";
import { AccountError } from "../error/error.ts";
import { SUDO_MILLISECONDS } from "../authentication/sudo.ts";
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
            /** The approximate country inferred from the observed address. */
            country: field.string().optional(),
            /** The approximate city inferred from the observed address. */
            city: field.string().optional(),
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
            user: { kind: "index", on: ["user"] },
            client: { kind: "index", on: ["client"] },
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
            permissions: ["read", "write", "revoke"],
        },
    },
    (method) => ({
        revoke: method.mutation({ title: t.context("action")`Revoke`, permission: "revoke" }),
        revokeOthers: method.mutation({
            title: t.context("action")`Revoke others`,
            permission: "revoke",
        }),
        link: method.update({ visibility: "package", fields: ["client"] }),
    }),
).implement({
    methods: {
        revoke: async (call) => {
            // withdraw the target now, refusing one withdrawn before
            Revocation.requireUnrevoked(call.target, call.object.name);
            const revoked = await call.update({ revokedAt: call.now });

            // revoke the grants its person gave for this sign-in alone, as the person
            const reader = { read: <Read extends Table>(table: Read) => call.read(table) };
            const calls = await Session.grantRevocations(reader, call.target.id);
            if (calls.length > 0) {
                const person = call.target.user;
                await call.mutate(AccessContext.of(Caller.of(person), call.now), calls);
            }

            return revoked;
        },
        revokeOthers: async (call) => {
            await revokeOthers(call, call.target.id);

            return call.target;
        },
        link: async (call, next) => {
            // refuse linking a revoked session
            Revocation.requireUnrevoked(call.target, call.object.name);

            return next();
        },
    },
});
/** A persisted session record. */
export type Session = SelectRecord<typeof session.table>;

/** A live session with its user's email, as `Session.read` reads it. */
export interface UserSession {
    /** The session. */
    readonly session: Session;
    /** The email of the session's user, and whether they verified it. */
    readonly user: { readonly email: string; readonly isEmailVerified: boolean };
}

/** A person's sign-in, which ends the grants they gave for it alone. */
export const Session = {
    /** Read a live sign-in and its user's email, refusing an ended one. */
    async read(id: string, database: DatabaseConnection, now: number): Promise<UserSession> {
        // read the session, its user and its client together
        const [found] = await database
            .select({
                session: session.table,
                email: user.table.email,
                emailVerified: user.table.emailVerified,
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

        return {
            session: Table.record(session.table, found.session),
            user: { email, isEmailVerified: emailVerified },
        };
    },

    /** Refer to a sign-in in its user's scope. */
    reference(signIn: Session): ObjectReference & { readonly id: Session["id"] } {
        return session.reference(signIn.scope, signIn.id);
    },

    /** Rate a sign-in's last ceremony from 1 to 3, none before one completed. */
    assurance(signIn: Session): AuthenticationAssurance | undefined {
        // rate only a completed ceremony
        const { authenticatedAt, authenticationMethod } = signIn;
        if (authenticatedAt === null || authenticationMethod === null) {
            return undefined;
        }

        return { level: ASSURANCE_LEVELS[authenticationMethod], authenticatedAt };
    },

    /** Read the highest assurance a sign-in's person reaches with their enrolled methods. */
    async reachable(signIn: Session, database: DatabaseConnection): Promise<1 | 2 | 3> {
        // read an enrolled passkey and a verified factor
        const [credential] = await database
            .select({ id: passkey.table.id })
            .from(passkey.table)
            .where(eq(passkey.table.userId, signIn.user.id))
            .limit(1);
        const [verified] = await database
            .select({ id: factor.table.id })
            .from(factor.table)
            .where(
                and(eq(factor.table.userId, signIn.user.id), eq(factor.table.status, "verified")),
            )
            .limit(1);

        return credential !== undefined
            ? ASSURANCE_LEVELS.webauthn
            : verified !== undefined
              ? ASSURANCE_LEVELS.totp
              : ASSURANCE_LEVELS["email-otp"];
    },

    /** Report whether a method proves an enrolled factor. */
    isEnrolledFactor(method: (typeof AUTHENTICATION_METHODS)[number]): boolean {
        return ASSURANCE_LEVELS[method] >= 2;
    },

    /** Require a sign-in's recent ceremony with its person's enrolled factor. */
    async requireAuthentication(
        signIn: Session,
        database: DatabaseConnection,
        now: number,
    ): Promise<void> {
        // require a completed ceremony within the sensitive-operation window
        const { authenticatedAt: time, authenticationMethod: method } = signIn;
        if (method === null || time === null || time > now || now - time > SUDO_MILLISECONDS) {
            throw AccountError.of(
                "REAUTHENTICATION_DENIED",
                "this call is forbidden: recent authentication is required",
            );
        }

        // require an enrolled factor
        const isEnrolled = (await Session.reachable(signIn, database)) >= ASSURANCE_LEVELS.totp;
        if (isEnrolled && !Session.isEnrolledFactor(method)) {
            throw AccountError.of(
                "REAUTHENTICATION_DENIED",
                "this call is forbidden: recent authentication with an enrolled factor is required",
            );
        }
    },

    /** Revoke sessions as their people, each revoking the grants given for it alone. */
    async revoke(
        objects: Pick<ObjectStore, "mutate" | "environment">,
        sessions: readonly Pick<Session, "id" | "scope" | "user">[],
        now: number,
    ): Promise<void> {
        for (const row of sessions) {
            await objects.mutate(AccessContext.of(Caller.of(row.user), now), {
                id: RequestId.create(objects.environment),
                calls: [session.call("revoke", session.target(row))],
            });
        }
    },

    /** List the calls revoking the grants a person gave for one sign-in alone. */
    async grantRevocations(reader: Pick<Snapshot, "read">, id: Session["id"]): Promise<Call[]> {
        const bound = await reader.read(accessGrant).findMany({ where: { sessionId: id } });

        return bound.map((row) => grant.call("revoke", grant.target(row)));
    },
};

/** End every active session of the target's user but the target. */
async function revokeOthers(context: MethodCall, current: Session["id"]): Promise<void> {
    // read the other active sessions
    const others = await context.read(session).findMany({
        where: {
            scope: schema.identifier("user").parse(context.scope),
            id: { ne: current },
            revokedAt: { isNull: true },
        },
    });

    // revoke them in one mutation
    await context.mutate(
        context.caller,
        others.map((other) => session.call("revoke", session.target(other))),
    );
}

/** A session issued after all required authentication ceremonies complete. */
export const sessionCreate = defineAuditAction({
    name: "session.create",
    target: schema.object({ type: schema.literal("session"), id: schema.identifier("session") }),
    details: schema.object({
        /** The path of the endpoint issuing the session. */
        path: schema.string().exactOptional(),
    }),
});
