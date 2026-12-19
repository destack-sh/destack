import type { Crypto, Environment } from "@destack/environment";
import {
    accessGrant,
    type Authentication,
    type AuthenticationAssurance,
    Caller,
    Contact,
    Grant,
    principal,
    ClientId,
} from "@destack/access";
import { and, eq, isNull } from "@destack/db";
import type { Snapshot, DatabaseConnection } from "@destack/db/database";
import type { PackageId } from "@destack/package";
import { Digest } from "@destack/schema";
import { Bearer, type TokenVerification, TokenVerifier } from "@destack/access/token";
import { Scope, Subject } from "@destack/sync";
import { Identity } from "../object/identity.ts";
import { client } from "../object/client.ts";
import { user, User } from "../object/user.ts";
import { Session } from "../object/session.ts";
import { AccountError } from "../error/error.ts";

/** The callers of account's packages: access tokens, and the credentials exchanged for them. */
export const AccountAuthentication = {
    /** Verify the universe's access tokens by its current keys in a reader of its identities. */
    universe(
        reader: DatabaseConnection | Pick<Snapshot, "read">,
        issuer: string,
        environment: Pick<Environment, "crypto" | "telemetry">,
    ): TokenVerifier {
        // cache issuer trust by table commit version when given a database connection
        if ("cacheVersions" in reader) {
            return Identity.verifier(reader, () => issuer, environment, { isUniverseOnly: true });
        }

        return new TokenVerifier({
            issuers: async (name) =>
                name === issuer ? await Identity.trust(reader, name, issuer) : undefined,
            environment,
        });
    },

    /** Verify a request's bearer access token, leaving a request without one to its protocol. */
    async bearer(
        request: Request,
        verifier: TokenVerifier,
        verification: TokenVerification,
    ): Promise<Authentication | undefined> {
        // leave a request without a bearer token, in its header or a WebSocket's subprotocol, to the protocol it speaks
        const token = Bearer.read(request.headers);

        return token === undefined ? undefined : verifier.verify(token, verification);
    },

    /** Authenticate a person signed in through a live session, with its assurance and email. */
    session(
        live: Awaited<ReturnType<typeof Session.read>>,
        audience: PackageId,
        now: number,
    ): Authentication {
        // authenticate the session, with its ceremony's assurance and its user's verified email
        const { session, user: person } = live;
        const assurance = Session.assurance(session);
        const { caller, credential } = authenticationOf(
            "session",
            session.id,
            session.user.id,
            session.expiresAt,
            audience,
            now,
        );

        return {
            caller: person.isEmailVerified
                ? { ...caller, contacts: [Contact.email(person.email)] }
                : caller,
            credential: assurance === undefined ? credential : { ...credential, assurance },
        };
    },

    /** Authenticate a person a client acts for through their live session, lapsing with it. */
    async person(
        database: DatabaseConnection,
        acting: {
            /** The person. */
            readonly userId: string;
            /** The client acting for them. */
            readonly clientId: string;
            /** The session they signed in with. */
            readonly sessionId: string;
        },
        audience: PackageId,
        now: number,
    ): Promise<Authentication> {
        const live = await Session.read(acting.sessionId, database, now);

        return withClient(AccountAuthentication.session(live, audience, now), acting.clientId);
    },

    /** Authenticate a person a client acts for by the client alone, until a lapse. */
    client(
        acting: {
            /** The person. */
            readonly userId: string;
            /** The client acting for them. */
            readonly clientId: string;
            /** How the person authenticated, absent for a device code grant. */
            readonly assurance?: AuthenticationAssurance | undefined;
            /** The person's verified contacts. */
            readonly contacts: readonly Contact[];
        },
        lapse: number,
        audience: PackageId,
        now: number,
    ): Authentication {
        // describe the person through the client, with their contacts and how they authenticated
        const { userId, clientId, assurance, contacts } = acting;
        const authentication = authenticationOf("client", clientId, userId, lapse, audience, now);
        const caller = { ...authentication.caller, contacts: [...contacts] };
        const { credential } = authentication;
        const assured =
            assurance === undefined
                ? { caller, credential }
                : { caller, credential: { ...credential, assurance } };

        return withClient(assured, clientId);
    },

    /** Verify a token client of an active user under the user's live grant to it. */
    async personalToken(
        secret: string,
        database: DatabaseConnection,
        audience: PackageId,
        now: number,
        crypto: Crypto,
    ): Promise<Authentication> {
        // read the unrevoked token client of an active user by its secret's digest
        const table = client.table;
        const [row] = await database
            .select({ id: table.id, userId: user.table.id })
            .from(table)
            .innerJoin(user.table, eq(user.table.id, table.scope))
            .where(
                and(
                    eq(table.digest, await Digest.of(secret, crypto)),
                    isNull(table.revokedAt),
                    User.isActive(),
                ),
            )
            .limit(1);
        if (row === undefined) {
            throw AccountError.of(
                "PERSONAL_TOKEN_UNAUTHENTICATED",
                "authentication required: the personal access token is invalid",
            );
        }

        // read the user's unexpired grant to it
        const delegate = principal.client.reference(Scope.universe.id, row.id);
        const grant = await database
            .snapshot()
            .read(accessGrant)
            .findFirst({
                where: {
                    scope: row.userId,
                    delegate: Subject.object(delegate),
                    expiresAt: { gt: now },
                },
            });
        if (grant === undefined) {
            throw AccountError.of(
                "PERSONAL_TOKEN_UNAUTHENTICATED",
                "authentication required: the personal access token is invalid",
            );
        }

        // act as the user through the token, under the grant until it lapses
        const lapse = grant.expiresAt ?? Number.POSITIVE_INFINITY;
        const { caller, credential } = authenticationOf(
            "personal-access-token",
            row.id,
            row.userId,
            lapse,
            audience,
            now,
        );

        return {
            caller: Grant.caller({ subject: caller.subject, actors: [delegate] }, [grant], now),
            credential,
        };
    },
};

/** Mark the client a person's credential was issued to: a device's, or one its URL identifies. */
function withClient(authentication: Authentication, clientId: string): Authentication {
    const { caller, credential } = authentication;

    const bound = ClientId.safeParse(clientId);

    return bound.success
        ? { caller, credential: { ...credential, client: bound.data } }
        : { caller, credential };
}

/** Authenticate the person of a credential for an audience, until the credential lapses. */
function authenticationOf(
    kind: string,
    id: string,
    userId: string,
    expiresAt: number,
    audience: PackageId,
    now: number,
): Authentication {
    const subject = principal.user.reference(Scope.universe.id, userId);

    return {
        caller: Caller.of(subject),
        credential: { kind, id, audience, verifiedAt: now, expiresAt },
    };
}
