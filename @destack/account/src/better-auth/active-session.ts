import { user, User } from "../object/user.ts";
import { client } from "../object/client.ts";
import { and, eq, gt, isNull, isNotNull, or } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import type { AuthenticationAssurance } from "@destack/access";
import { schema } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { factor } from "../object/factor.ts";
import { passkey } from "../object/passkey.ts";
import { session, type Session } from "../object/session.ts";
import { AccountError } from "../error/error.ts";
import { SUDO_MILLISECONDS } from "../authentication/sudo.ts";

/** The assurance level each verified method proves. */
const ASSURANCE_LEVELS: Readonly<Record<NonNullable<Session["authenticationMethod"]>, 1 | 2 | 3>> =
    {
        "email-otp": 1,
        oauth: 1,
        totp: 2,
        recovery: 2,
        webauthn: 3,
    };

/** A live session of an active user on an active client. */
export class ActiveSession {
    /** The session. */
    readonly id: Session["id"];
    /** The signed-in user. */
    readonly userId: Session["user"]["id"];
    /** The session expiry time. */
    readonly expiresAt: number;
    /** The last completed authentication ceremony. */
    readonly authenticatedAt: number | null;
    /** The verified method of the last ceremony. */
    readonly authenticationMethod: Session["authenticationMethod"];
    /** The user's email address. */
    readonly email: string;
    /** Whether the user verified the email address. */
    readonly emailVerified: boolean;

    /** The reference to the session, in its user's scope. */
    get reference(): ObjectReference & { readonly id: Session["id"] } {
        return session.reference(this.userId, this.id);
    }

    /** Store a read session. */
    private constructor(
        row: Omit<ActiveSession, "assurance" | "reachable" | "reference" | "requireAuthentication">,
    ) {
        // take the session's and its user's columns
        this.id = row.id;
        this.userId = row.userId;
        this.expiresAt = row.expiresAt;
        this.authenticatedAt = row.authenticatedAt;
        this.authenticationMethod = row.authenticationMethod;
        this.email = row.email;
        this.emailVerified = row.emailVerified;
    }

    /** Read an active session with its user's standing. */
    static async read(
        sessionId: string,
        database: DatabaseConnection,
        now: number,
    ): Promise<ActiveSession> {
        // read the session, its user and its client together
        const [active] = await database
            .select({
                id: session.table.id,
                userId: session.table.userId,
                expiresAt: session.table.expiresAt,
                authenticatedAt: session.table.authenticatedAt,
                authenticationMethod: session.table.authenticationMethod,
                email: user.table.email,
                emailVerified: user.table.emailVerified,
            })
            .from(session.table)
            .innerJoin(user.table, eq(user.table.id, session.table.userId))
            .leftJoin(client.table, eq(client.table.id, session.table.clientId))
            .where(
                and(
                    eq(session.table.id, schema.identifier("session").parse(sessionId)),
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
        if (active === undefined) {
            throw AccountError.of(
                "SESSION_UNAUTHENTICATED",
                "authentication required: the session is no longer authorized",
            );
        }

        // require the user's private fields
        const { email, emailVerified } = active;
        if (email === null || emailVerified === null) {
            throw AccountError.of(
                "FIELDS_BROKEN",
                "the active user has its private fields concealed",
            );
        }

        return new ActiveSession({ ...active, email, emailVerified });
    }

    /** Rate the last ceremony from 1 to 3, none before one completed. */
    get assurance(): AuthenticationAssurance | undefined {
        // rate only a completed ceremony
        const method = this.authenticationMethod;
        if (this.authenticatedAt === null || method === null) {
            return undefined;
        }

        return { level: ASSURANCE_LEVELS[method], authenticatedAt: this.authenticatedAt };
    }

    /** Read the highest assurance the person's enrolled sign-in methods reach. */
    async reachable(database: DatabaseConnection): Promise<1 | 2 | 3> {
        // read an enrolled passkey and a verified factor
        const [credential] = await database
            .select({ id: passkey.table.id })
            .from(passkey.table)
            .where(eq(passkey.table.userId, this.userId))
            .limit(1);
        const [verified] = await database
            .select({ id: factor.table.id })
            .from(factor.table)
            .where(and(eq(factor.table.userId, this.userId), eq(factor.table.status, "verified")))
            .limit(1);

        return credential !== undefined
            ? ASSURANCE_LEVELS.webauthn
            : verified !== undefined
              ? ASSURANCE_LEVELS.totp
              : ASSURANCE_LEVELS["email-otp"];
    }

    /** Report whether a method proves an enrolled factor. */
    static isEnrolledFactor(method: NonNullable<Session["authenticationMethod"]>): boolean {
        return ASSURANCE_LEVELS[method] >= 2;
    }

    /** Require a recent ceremony with the user's enrolled factor. */
    async requireAuthentication(database: DatabaseConnection, now: number): Promise<void> {
        // require a completed ceremony within the sensitive-operation window
        const method = this.authenticationMethod;
        const time = this.authenticatedAt;
        if (method === null || time === null || time > now || now - time > SUDO_MILLISECONDS) {
            throw AccountError.of(
                "REAUTHENTICATION_DENIED",
                "this call is forbidden: recent authentication is required",
            );
        }

        // require an enrolled factor
        const isEnrolled = (await this.reachable(database)) >= ASSURANCE_LEVELS.totp;
        if (isEnrolled && !ActiveSession.isEnrolledFactor(method)) {
            throw AccountError.of(
                "REAUTHENTICATION_DENIED",
                "this call is forbidden: recent authentication with an enrolled factor is required",
            );
        }
    }
}
