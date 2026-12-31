import {
    AccessContext,
    accessGrant,
    type Authentication,
    type AuthenticationAssurance,
    Caller,
    type Contact,
    Credential,
    Grant,
    principal,
    Authorization,
    GrantPermission,
} from "@destack/access";
import { Access, type Authorizer } from "@destack/access/authorizer";
import { and, eq, isNull } from "@destack/db";
import { type DatabaseConnection, type Snapshot, Transaction } from "@destack/db/database";
import { CallError } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { PackageId } from "@destack/package";
import { type Identifier, nth, schema } from "@destack/schema";
import {
    ANY_PARTITION,
    Exchange,
    PartitionId,
    PersonCredential,
    SignInCredential,
    TokenVerifier,
} from "@destack/access/token";
import { Scope, Subject } from "@destack/sync";
import { AccountAuthentication } from "../better-auth/authentication.ts";
import { account, type Account } from "../object/account.ts";
import { agent } from "../object/agent.ts";
import { Session, session } from "../object/session.ts";
import { type Client, client } from "../object/client.ts";
import { Revocation } from "../credential/revocation.ts";
import { User, user } from "../object/user.ts";
import { Placement } from "../object/placement.ts";
import { machine } from "../object/machine.ts";
import { space } from "../object/space.ts";
import { SpaceSession, spaceSession } from "../object/space-session.ts";
import accountPackage from "../package.ts";
import { OAuthError } from "../authentication/token.ts";
import { ConsentRequest } from "../authentication/request.ts";
import { TokenEndpoint, type GrantType } from "./token.ts";
import { TokenResource } from "./resource.ts";
import type { Environment } from "@destack/environment";
import { AccountError } from "../error/error.ts";

/** The grant type of a token exchanged for another (RFC 8693 2.1). */
export const TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange";

/** The type of a subject token that is an access token the token endpoint issued (RFC 8693 3). */
export const ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";

/** The type of a subject token that is a person's personal access token. */
export const PERSONAL_ACCESS_TOKEN_TYPE =
    "urn:destack:params:oauth:token-type:personal-access-token";

/** The kinds of token a person's client exchanges for a package's (RFC 8693 3). */
export const SubjectTokenType = schema.enum([ACCESS_TOKEN_TYPE, PERSONAL_ACCESS_TOKEN_TYPE]);
/** A kind of token a person's client exchanges. */
export type SubjectTokenType = schema.Infer<typeof SubjectTokenType>;

/** A token a client exchanges and its kind (RFC 8693 2.1: subject_token and subject_token_type). */
export interface SubjectToken {
    /** The token. */
    readonly token: string;
    /** Its kind. */
    readonly type: SubjectTokenType;
}

/** A token exchange request: the subject token, the package and partition, and whom to act for. */
const ExchangeRequest = schema.looseObject({
    /** The token exchanged. */
    subject_token: schema.string().min(1),
    /** The kind of the token exchanged. */
    subject_token_type: SubjectTokenType,
    /** The package the token is for, as its resource (RFC 8707). */
    resource: schema.string().min(1),
    /** The partition the token acts in, absent toward a universe package. */
    partition: PartitionId.exactOptional(),
    /** The person to act as or for, as a subject key. */
    subject: schema.string().min(1).exactOptional(),
    /** The credential of the person the token ends with. */
    credential: PersonCredential.exactOptional(),
    /** The grant the installation asks its person for. */
    authorization_details: schema
        .string()
        .min(1)
        .transform((value): unknown => JSON.parse(value))
        .pipe(schema.array(ConsentRequest).max(1))
        .exactOptional(),
    /** The chain of grants to act under, space-delimited. */
    grants: schema
        .string()
        .min(1)
        .transform((value) => value.split(" "))
        .pipe(schema.array(schema.identifier("grant")))
        .exactOptional(),
    /** What the token allows: read only, else what the subject token allows. */
    access: schema.literal("read").exactOptional(),
});

/** What the token exchange reads and verifies with. */
export interface ExchangeOptions {
    /** The account database with the people, grants and placements. */
    readonly database: DatabaseConnection;
    /** The policies expanding memberships. */
    readonly authorizer: Authorizer;
    /** The universe's issuer of the access tokens. */
    readonly issuer: string;
    /** The clock, WebCrypto and network to verify tokens with. */
    readonly environment: Environment;
    /** The account objects, which merge the grants a person consents to implicitly. */
    readonly objects: Pick<ObjectStore, "mutate" | "typeOf" | "as" | "environment">;
}

/** Exchange a person's, machine's or installation's token for a token of a package (RFC 8693). */
export function exchangeGrant(options: ExchangeOptions): GrantType {
    // verify subject tokens by the universe's current keys
    const verifier = AccountAuthentication.universe(
        options.database.snapshot(),
        options.issuer,
        options.environment,
    );

    return async ({ body }) => {
        // read the request and the package it asks a token for
        const request = ExchangeRequest.safeParse(body);
        if (!request.success) {
            throw OAuthError.of(
                "REQUEST_INVALID",
                "token exchange request is invalid: does not match its schema",
            );
        }
        const asked = request.data;
        const audience = TokenResource.package(asked.resource);
        if (audience === undefined) {
            throw OAuthError.of(
                "TARGET_INVALID",
                `resource '${asked.resource}' is invalid: missing package`,
            );
        }

        // describe the subject token's caller toward the package
        const now = options.environment.clock.now();
        const exchange = new TokenExchange(options, verifier, asked, audience, now);
        const { authentication, lapse } = await exchange.describe().catch((error: unknown) => {
            // refuse an unauthorized call as an invalid request (RFC 8693 2.2.2, RFC 6749 5.2)
            const refusal = CallError.refusal(error);
            throw refusal?.code === "UNAUTHORIZED"
                ? OAuthError.of("REQUEST_INVALID", refusal.message, { cause: error })
                : error;
        });

        // end the credential with its session or grants, read only when asked
        const access = asked.access ?? authentication.credential.access;
        const ended = {
            ...authentication,
            credential: {
                ...authentication.credential,
                ...(access === undefined ? {} : { access }),
                expiresAt: Math.min(
                    authentication.credential.expiresAt,
                    lapse ?? Number.POSITIVE_INFINITY,
                ),
            },
        };

        return {
            authentication: ended,
            clientId: TokenEndpoint.client(ended),
            scopes: [],
            resource: asked.resource,
        };
    };
}

/** One token exchange: a subject token asking for a token of a package (RFC 8693). */
class TokenExchange {
    /** The token endpoint's options. */
    readonly options: ExchangeOptions;
    /** The verifier of subject tokens by the universe's current keys. */
    readonly verifier: TokenVerifier;
    /** The request. */
    readonly asked: schema.Infer<typeof ExchangeRequest>;
    /** The package the token is for. */
    readonly audience: PackageId;
    /** The time of the request, in UTC epoch milliseconds. */
    readonly now: number;
    /** The person the caller asks to act as, if any. */
    readonly subject: Subject | undefined;
    /** The grant the caller asks for, if any. */
    readonly requested: ConsentRequest | undefined;

    /** Start an exchange. */
    constructor(
        options: ExchangeOptions,
        verifier: TokenVerifier,
        asked: schema.Infer<typeof ExchangeRequest>,
        audience: PackageId,
        now: number,
    ) {
        // take the request
        this.options = options;
        this.verifier = verifier;
        this.asked = asked;
        this.audience = audience;
        this.now = now;
        this.subject = asked.subject === undefined ? undefined : Subject.read(asked.subject);
        this.requested = asked.authorization_details?.[0];
    }

    /** Describe the caller and when its credential lapses. */
    async describe(): Promise<{
        readonly authentication: Authentication;
        readonly lapse?: number;
    }> {
        // verify the subject token before the transaction
        const verified = await this.#verify();
        const isAccessToken = this.asked.subject_token_type === ACCESS_TOKEN_TYPE;
        const lapses = isAccessToken ? [] : [verified.credential.expiresAt];

        // grant implicit consent first
        await this.#grantImplicit(verified.caller);

        // open the person's session at the space whose view they ask for
        await this.#open(verified);

        return this.options.database.transaction(async (transaction) => {
            // read the grants
            const chain = await this.#grants(transaction, verified.caller).catch(
                TokenExchange.#refuse,
            );
            const granted = await ConsentRequest.limit(chain, transaction.snapshot());
            const expiries = granted.map((each) => each.expiresAt ?? Number.POSITIVE_INFINITY);
            const { credential } = this.asked;
            const bound =
                credential === undefined
                    ? undefined
                    : await this.#bound(
                          transaction,
                          credential,
                          this.subject ?? verified.caller.subject,
                      ).catch(TokenExchange.#refuse);

            // refuse a token of a revoked device client
            const presented = verified.credential;
            if (presented.client !== undefined && client.identifies(presented.client)) {
                await TokenExchange.#requireClient(
                    transaction,
                    client.identifier(presented.client),
                ).catch(TokenExchange.#refuse);
            }

            // end the token with the session it was issued in
            const issued =
                presented.kind === "session"
                    ? await this.#session(
                          transaction,
                          session.identifier(presented.id),
                          verified.caller.subject,
                      )
                    : undefined;
            const ending = [bound?.lapse, issued?.expiresAt].filter((time) => time !== undefined);

            // act for a person with the assurance of their sign-in
            const { assurance: own, ...unassured } = presented;
            const assurance = Delegate.is(verified.caller.subject) ? bound?.assurance : own;
            const acting = {
                ...verified,
                credential: { ...unassured, ...(assurance === undefined ? {} : { assurance }) },
            };

            // read the person's verified contacts
            const delegator = granted[0]?.delegator;
            const contacts =
                delegator === undefined
                    ? []
                    : await this.#contacts(transaction, verified, delegator);
            const lapse = Math.min(...lapses, ...expiries, ...ending);
            const lapsing = Number.isFinite(lapse) ? { lapse } : {};

            // describe a delegated person
            if (granted.length > 0 && this.asked.partition === undefined) {
                return {
                    authentication: this.#delegation(acting, granted, contacts),
                    ...lapsing,
                };
            }
            // describe the caller
            else if (this.asked.partition === undefined) {
                if (this.subject !== undefined) {
                    throw AccountError.of(
                        "ACTOR_OUTSIDE_SPACE_INVALID",
                        "actor is invalid: a token acting as another person must act in a partition",
                    );
                }
                const { scope: _scope, ...verifiedCredential } = verified.credential;

                return {
                    authentication: {
                        caller: verified.caller,
                        credential: {
                            ...verifiedCredential,
                            audience: this.audience,
                            verifiedAt: this.now,
                        },
                    },
                    ...lapsing,
                };
            }

            // describe the caller in the partition
            const verification = new PartitionVerification(
                this.asked.partition,
                this.audience,
                transaction,
                this.now,
                this.options.environment,
            );
            if (granted.length > 0) {
                return {
                    authentication: await verification.delegation(acting, granted, contacts),
                    ...lapsing,
                };
            } else if (this.subject !== undefined) {
                return {
                    authentication: await verification.impersonation(
                        acting,
                        this.subject,
                        this.options.authorizer,
                    ),
                    ...lapsing,
                };
            }

            return {
                authentication: await verification.authentication(verified),
                ...lapsing,
            };
        });
    }

    /** Verify the subject token of any kind, whose caller gets no more than the token has. */
    async #verify(): Promise<Authentication> {
        // refuse another partition than the token's
        const verified = await this.#authenticate();
        const { caller, credential } = verified;
        const { scope: bound, access } = credential;
        if (bound !== undefined && bound !== this.asked.partition) {
            throw AccountError.of(
                "PARTITION_DENIED",
                `token request is forbidden: the subject token is bound to '${bound}'`,
            );
        }
        // refuse a machine without its assertion
        else if (principal.machine.is(caller.subject)) {
            throw AccountError.of(
                "MACHINE_ASSERTION_DENIED",
                "token request is forbidden: a machine must request its tokens with its assertion",
            );
        }

        // refuse a caller limited to its permissions, which an exchange would lose
        Exchange.require(caller);

        // refuse a caller limited by its grants or to reading that asks for a grant or another caller
        const { subject, grants, credential: within, authorization_details: details } = this.asked;
        const isLimited = caller.actors.length > 0 || access !== undefined;
        const isAsking = [subject, grants, within, details].some((asked) => asked !== undefined);
        if (isLimited && isAsking) {
            throw AccountError.of(
                "DELEGATE_OUTSIDE_GRANTS_DENIED",
                "delegate is forbidden: a delegate can only act under its own grants",
            );
        }

        return verified;
    }

    /** Authenticate the subject token by its kind. */
    async #authenticate(): Promise<Authentication> {
        // authenticate a personal access token against the account's records
        const { subject_token: token, subject_token_type: type } = this.asked;
        if (type === PERSONAL_ACCESS_TOKEN_TYPE) {
            return AccountAuthentication.personalToken(
                token,
                this.options.database,
                accountPackage.id,
                this.now,
                this.options.environment.crypto,
            );
        }

        // authenticate an issued access token
        const origin = new URL(this.options.issuer).origin;

        return await this.verifier.verify(token, {
            audience: accountPackage.id,
            partition: ANY_PARTITION,
            now: this.now,
            resource: [
                PackageId.resource(accountPackage.id),
                `${origin}/mcp`,
                `${origin}/mcp/readonly`,
            ],
        });
    }

    /** Describe a person acting through delegates. */
    #delegation(
        verified: Authentication,
        chain: readonly Grant[],
        contacts: readonly Contact[],
    ): Authentication {
        // lapse with the credential or a grant
        const { credential } = verified;
        const lapse = Math.min(
            credential.expiresAt,
            ...chain.map((each) => each.expiresAt ?? Number.POSITIVE_INFINITY),
        );

        // act as the first grant's delegator
        const delegator = nth(chain, 0).delegator;
        const actors = chain.map((each) => each.delegate);
        const caller = Grant.caller({ subject: delegator, actors }, chain, this.now);

        return {
            caller: { ...caller, contacts: [...contacts] },
            credential: {
                kind: credential.kind,
                id: credential.id,
                ...(credential.assurance === undefined ? {} : { assurance: credential.assurance }),
                ...(credential.access === undefined ? {} : { access: credential.access }),
                ...(credential.release === undefined ? {} : { release: credential.release }),
                audience: this.audience,
                verifiedAt: this.now,
                expiresAt: lapse,
            },
        };
    }

    /** Read the person and the delegate. */
    #parties(
        caller: Caller,
    ): { readonly delegator: Subject; readonly delegate: Subject } | undefined {
        // take a delegate asking for its person
        const { subject, requested } = this;
        if (Delegate.is(caller.subject) && subject !== undefined && principal.user.is(subject)) {
            return { delegator: subject, delegate: caller.subject };
        }
        // take a person asking through a delegate, in a partition through one of its own
        else if (
            principal.user.is(caller.subject) &&
            subject === undefined &&
            requested !== undefined
        ) {
            const { partition } = this.asked;
            if (partition !== undefined && Grant.spaceId(requested.delegate) !== partition) {
                throw OAuthError.of(
                    "REQUEST_INVALID",
                    "request is invalid: the delegate belongs to another space than the partition",
                );
            }

            return { delegator: caller.subject, delegate: requested.delegate };
        }

        return undefined;
    }

    /** Grant a delegate what it asks of a person with implicit consent. */
    async #grantImplicit(caller: Caller): Promise<void> {
        // leave an exchange without a grant to ask
        const { requested } = this;
        const { credential } = this.asked;
        const parties = this.#parties(caller);
        if (
            parties === undefined ||
            requested === undefined ||
            !principal.user.is(parties.delegator) ||
            !Subject.same(requested.delegate, parties.delegate)
        ) {
            return;
        }

        // leave a delegate without a binding
        if (!principal.user.is(caller.subject) && credential === undefined) {
            return;
        }

        // refuse a foreign or ended binding
        if (credential !== undefined) {
            await this.#bound(this.options.database, credential, parties.delegator).catch(
                TokenExchange.#refuse,
            );
        }

        // leave grants that need the person
        const live = await this.#live(this.options.database.snapshot(), parties);
        const [only, ...others] = live;
        const uncovered = this.#uncovered(only);
        const asked = { ...requested, permissions: uncovered };
        const due = await ConsentRequest.due(asked, parties.delegator.id, {
            snapshot: this.options.database.snapshot(),
            find: (type) => this.options.objects.typeOf({ type }),
        });
        const isCovered = only !== undefined && uncovered.length === 0;
        if (others.length > 0 || isCovered || due.permissions.length > 0) {
            return;
        }

        // merge the rest as the person
        await ConsentRequest.merge(asked, parties.delegator.id, {
            objects: this.options.objects,
            environment: this.options.environment,
        });
    }

    /** Open a person's session at the space whose view their own client asks a grant for. */
    async #open({ caller, credential }: Authentication): Promise<void> {
        // leave an exchange of anyone but the person's client, or without a view
        const { partition } = this.asked;
        const signIn = SignInCredential.safeParse(credential.id);
        if (
            !principal.user.is(caller.subject) ||
            this.requested === undefined ||
            partition === undefined ||
            !space.identifies(partition) ||
            !signIn.success
        ) {
            return;
        }

        // open it
        const { objects, database } = this.options;
        await SpaceSession.open(objects, database.snapshot(), {
            user: user.identifier(caller.subject.id),
            space: space.identifier(partition),
            credential: signIn.data,
        });
    }

    /** Read a delegator's live grants to a delegate. */
    async #live(
        snapshot: Snapshot,
        parties: { readonly delegator: Subject; readonly delegate: Subject },
    ): Promise<Grant[]> {
        const grants = await snapshot.read(accessGrant).findMany({
            where: { scope: parties.delegator.id, delegate: Subject.object(parties.delegate) },
        });

        return grants.filter((each) => each.expiresAt === null || each.expiresAt > this.now);
    }

    /** Read the permissions a grant lacks. */
    #uncovered(only: Grant | undefined) {
        return (this.requested?.permissions ?? []).filter(
            (prompt) =>
                only === undefined || !GrantPermission.includes(only.permissions, [prompt.entry]),
        );
    }

    /** Read the chain of grants the exchange acts under. */
    async #grants(transaction: DatabaseConnection, caller: Caller): Promise<Grant[]> {
        // require a person's chain to the caller
        const snapshot = transaction.snapshot();
        const { subject, requested } = this;
        const { grants } = this.asked;
        if (Delegate.is(caller.subject) && subject !== undefined && grants !== undefined) {
            return this.#chain(snapshot, grants, subject, caller.subject);
        }
        // require the person's only live grant to the delegate
        const parties = this.#parties(caller);
        if (parties !== undefined && grants === undefined) {
            const live = await this.#live(snapshot, parties);
            const [only, ...others] = live;

            // refuse another delegate's grant
            if (requested !== undefined && !Subject.same(requested.delegate, parties.delegate)) {
                throw OAuthError.of(
                    "REQUEST_INVALID",
                    "request is invalid: a delegate asks grants for itself alone",
                );
            }

            // ask the person's consent
            const uncovered = this.#uncovered(only);
            const isLacking = only === undefined || uncovered.length > 0;
            if (requested !== undefined && others.length === 0 && isLacking) {
                // list the permissions the grants lack
                const lacking = uncovered.map(({ entry }) =>
                    GrantPermission.name(entry.permission),
                );
                const delegator = parties.delegator.id;
                const delegate = parties.delegate.id;
                const message =
                    lacking.length === 0
                        ? `consent is required: '${delegator}' has not granted '${delegate}' any grant`
                        : `consent is required: '${delegator}' has not granted '${delegate}' '${lacking.join("', '")}'`;
                throw OAuthError.of("CONSENT_REQUIRED", message, {
                    data: {
                        authorization_details: [{ ...requested, permissions: uncovered }],
                    },
                });
            }

            // refuse none or several
            if (only === undefined || others.length > 0) {
                throw AccountError.of(
                    "LIVE_GRANT_DENIED",
                    live.length === 0
                        ? `${parties.delegator.id} has no grant to ${parties.delegate.id}`
                        : `${parties.delegator.id} has ${live.length} grants to ${parties.delegate.id}, name one`,
                );
            }

            return [Grant.require(only, only.id, parties, this.now)];
        }
        // read the caller's own chain
        else if (grants !== undefined) {
            return this.#chain(snapshot, grants, caller.subject, undefined);
        }

        return [];
    }

    /** Read a delegator's proven contacts. */
    async #contacts(
        transaction: DatabaseConnection,
        verified: Authentication,
        delegator: Subject,
    ): Promise<readonly Contact[]> {
        // take the contacts of a person asking themselves
        if (Subject.key(verified.caller.subject) === Subject.key(delegator)) {
            return verified.caller.contacts;
        }
        // read them from the bound session
        else if (this.asked.credential !== undefined) {
            return await User.contacts(transaction, delegator.id);
        }

        // leave them out without a session
        return [];
    }

    /** Require a chain of live grants from a delegator. */
    async #chain(
        snapshot: Snapshot,
        ids: readonly Identifier<"grant">[],
        delegator: Subject,
        delegate: Subject | undefined,
    ): Promise<Grant[]> {
        const chain: Grant[] = [];
        for (const [index, id] of ids.entries()) {
            // link each grant to the prior grant's delegate
            const found = await Grant.read(snapshot, id);
            const from = index === 0 ? delegator : nth(chain, index - 1).delegate;
            const last = index === ids.length - 1 ? delegate : undefined;
            const start = found === undefined ? from : found.delegate;
            chain.push(
                Grant.require(found, id, { delegator: from, delegate: last ?? start }, this.now),
            );
        }

        return chain;
    }

    /** Read when the credential a person acts within lapses, and the assurance of its sign-in. */
    async #bound(
        transaction: DatabaseConnection,
        credential: PersonCredential,
        person: Subject,
    ): Promise<{ readonly lapse: number; readonly assurance?: AuthenticationAssurance }> {
        // lapse with the person's session
        if (session.identifies(credential)) {
            const found = await this.#session(transaction, session.identifier(credential), person);
            const isEnrolled = await Session.isEnrolled(transaction.snapshot(), found.user.id);
            const assurance = Session.assurance(found, isEnrolled);

            return {
                lapse: found.expiresAt,
                ...(assurance === undefined ? {} : { assurance }),
            };
        }
        // lapse with the person's session at a space
        else if (spaceSession.identifies(credential)) {
            const found = await Transaction.reading(transaction)
                .read(spaceSession.table)
                .findFirst({ where: { id: spaceSession.identifier(credential) } });
            const expiresAt = found?.expiresAt ?? Number.POSITIVE_INFINITY;
            if (found?.scope !== person.id || found.revokedAt !== null || expiresAt <= this.now) {
                throw AccountError.of(
                    "SESSION_UNAUTHENTICATED",
                    "authentication required: the person's session at the space ended",
                );
            }

            return {
                lapse: expiresAt,
                ...(found.assurance === null ? {} : { assurance: found.assurance }),
            };
        }
        // refuse a client of a non-person
        else if (!principal.user.is(person)) {
            throw AccountError.of(
                "CLIENT_DENIED",
                "client is forbidden: a client binds only a person's token",
            );
        }
        // never lapse with the person's own client
        else {
            const found = await TokenExchange.#requireClient(transaction, credential);
            if (found.scope !== person.id) {
                throw AccountError.of("CLIENT_DENIED", "client is forbidden: another person's");
            }

            return { lapse: Number.POSITIVE_INFINITY };
        }
    }

    /** Read a person's live session. */
    async #session(
        transaction: DatabaseConnection,
        sessionId: Identifier<"session">,
        person: Subject,
    ): Promise<Session> {
        // require a live session
        const found = await Transaction.reading(transaction)
            .read(session.table)
            .findFirst({ where: { id: sessionId } });
        const isActive =
            found !== undefined &&
            principal.user.is(person) &&
            found.user.id === person.id &&
            found.revokedAt === null &&
            found.expiresAt > this.now;
        if (!isActive) {
            throw AccountError.of(
                "SESSION_UNAUTHENTICATED",
                "authentication required: the person's session ended",
            );
        }

        return found;
    }

    /** Read a live client. */
    static async #requireClient(
        transaction: DatabaseConnection,
        clientId: string,
    ): Promise<Client> {
        // read the client
        const found = await Transaction.reading(transaction)
            .read(client.table)
            .findFirst({ where: { id: client.identifier(clientId) } });
        if (found === undefined) {
            throw AccountError.of("CREDENTIAL_BLOCKED", "cannot bind the client: revoked");
        }
        Revocation.requireUnrevoked(found, "client");

        return found;
    }

    /** Throw a grant refusal as the endpoint's error. */
    static #refuse(this: void, error: unknown): never {
        throw TokenEndpoint.refusal(error);
    }
}

/** A description of callers for one partition and receiving package, under one transaction. */
class PartitionVerification {
    /** The partition the caller acts in: a space or a machine. */
    readonly partition: PartitionId;
    /** The receiving package. */
    readonly audience: PackageId;
    /** The transaction reading the callers' standing. */
    readonly transaction: DatabaseConnection;
    /** The time of the verification, in UTC epoch milliseconds. */
    readonly now: number;
    /** The clock and randomness of the authorizations it decides with. */
    readonly environment: Environment;
    /** The account the partition belongs to, read on first use. */
    #owner: Promise<Account["id"]> | undefined;

    /** Describe callers for a partition and receiving package at a time. */
    constructor(
        partition: PartitionId,
        audience: PackageId,
        transaction: DatabaseConnection,
        now: number,
        environment: Environment,
    ) {
        // store the partition, audience, transaction, time and environment
        this.partition = partition;
        this.audience = audience;
        this.transaction = transaction;
        this.now = now;
        this.environment = environment;
    }

    /** Describe a user, space or installation in the space. */
    async authentication(
        verified: Authentication,
        subject: Subject = verified.caller.subject,
    ): Promise<Authentication> {
        // read the space's account
        const { caller, credential } = verified;
        const acting = caller.subject;
        const accountId = await this.#account();
        if (subject === acting) {
            await this.#requireInAccount(acting, accountId);
        }

        // stamp the verification
        const verifiedAt = this.now;

        // give the caller's actors only to the caller itself
        const isSelf = subject === acting;

        return {
            caller: {
                subject,
                actors: isSelf ? [...caller.actors] : [],
                groups: [],
                contacts: isSelf ? [...caller.contacts] : [],
                grants: isSelf ? [...caller.grants] : [],
                permissions: isSelf ? [...caller.permissions] : [],
            },
            credential: {
                kind: credential.kind,
                id: credential.id,
                ...(credential.client === undefined ? {} : { client: credential.client }),
                audience: this.audience,
                scope: this.partition,
                verifiedAt,
                expiresAt: credential.expiresAt,
                ...(credential.assurance === undefined ? {} : { assurance: credential.assurance }),
                ...(credential.access === undefined ? {} : { access: credential.access }),
                ...(isSelf && credential.runs !== undefined ? { runs: [...credential.runs] } : {}),
            },
        };
    }

    /** Describe a principal acting as a user or an agent it may impersonate in the space. */
    async impersonation(
        verified: Authentication,
        subject: Subject,
        authorizer: Authorizer,
    ): Promise<Authentication> {
        // require a user or an installation acting as another user or an agent
        const acting = verified.caller.subject;
        const isActing = principal.user.is(acting) || principal.installation.is(acting);
        const isRepresented = principal.user.is(subject) || principal.agent.is(subject);
        if (!isActing || !isRepresented || Subject.same(acting, subject)) {
            throw AccountError.of(
                "ACTOR_DENIED",
                "actor is forbidden: only a user or an installation can act as a user or an agent",
            );
        }

        // describe the represented principal within the space's account
        const represented = await this.authentication(verified, subject);
        const { now } = this;
        Credential.requireCurrent(verified.credential, accountPackage.id, now);
        const reading = Transaction.reading(this.transaction);
        const authorization = new Authorization(
            authorizer,
            reading,
            () => AccessContext.of(verified.caller, now, { credential: verified.credential }),
            this.environment,
            { within: async () => [] },
        );

        // require an agent's impersonate permission
        if (principal.agent.is(subject)) {
            const target = await Scope.object(this.transaction.snapshot(), subject.id);
            const lent = await authorization.check(agent.permission("impersonate"), target);
            if (!lent.isAllowed) {
                throw AccountError.of(
                    "IMPERSONATION_DENIED",
                    "impersonation is forbidden: needs permission 'impersonate'",
                );
            }
        }
        // require a user's lent authority or administration of the member's account
        else {
            const accountId = await this.#account();
            const isMember = await this.#isMember(subject, accountId, authorizer);
            const lent = await authorization.check(
                user.permission("impersonate"),
                principal.user.reference(Scope.universe.id, subject.id),
            );
            const isAdministered =
                isMember &&
                (
                    await authorization.check(
                        account.permission("impersonate"),
                        await Scope.object(this.transaction.snapshot(), accountId),
                    )
                ).isAllowed;
            if (!lent.isAllowed && !isAdministered) {
                throw AccountError.of(
                    "IMPERSONATION_DENIED",
                    "impersonation is forbidden: needs permission 'impersonate'",
                );
            }
        }

        return { ...represented, caller: { ...represented.caller, actors: [acting] } };
    }

    /** Report whether a subject is a member of the account, across its scope chain. */
    async #isMember(
        subject: Subject,
        accountId: Account["id"],
        authorizer: Authorizer,
    ): Promise<boolean> {
        // expand the subject across the account's scope chain
        const snapshot = this.transaction.snapshot();
        const chain = await Scope.chain(snapshot, accountId);
        const { subjects } = await Access.expand(
            snapshot,
            [subject],
            { now: this.now, linkSecrets: [] },
            authorizer.schema,
            chain.map((link) => link.object),
        );

        return subjects.some(
            (entry) =>
                entry.packageId === account.typeReference.packageId &&
                entry.type === account.name &&
                entry.id === accountId &&
                entry.relation === "member",
        );
    }

    /** Describe a person acting through a chain of delegates under their grants in the space. */
    async delegation(
        verified: Authentication,
        chain: readonly Grant[],
        contacts: readonly Contact[],
    ): Promise<Authentication> {
        // describe the first delegator in the space's account
        const represented = await this.authentication(verified, nth(chain, 0).delegator);

        // act through the delegates until the first grant lapses
        const { credential } = represented;
        const lapse = Math.min(...chain.map((each) => each.expiresAt ?? credential.expiresAt));
        const actors = chain.map((each) => each.delegate);

        // act with the person's contacts under the grants
        const caller = Grant.caller(
            { subject: represented.caller.subject, actors },
            chain,
            this.now,
        );

        return {
            caller: { ...caller, contacts: [...contacts] },
            credential: {
                ...credential,
                ...(verified.credential.release === undefined
                    ? {}
                    : { release: verified.credential.release }),
                expiresAt: Math.min(credential.expiresAt, lapse),
            },
        };
    }

    /** Require an acting space, or an installation's space, to be a space of the account. */
    async #requireInAccount(acting: Subject, accountId: Account["id"]): Promise<void> {
        // leave every other principal to its credential
        if (!Delegate.is(acting)) {
            return;
        }

        // locate the space within the account
        const [placement] = await Placement.find(this.transaction.snapshot(), [
            schema.identifier("space").parse(Grant.spaceId(acting)),
        ]);
        if (placement?.scope !== accountId) {
            throw AccountError.of(
                "INSTALLATION_DENIED",
                `${acting.type} is forbidden: belongs to another account`,
            );
        }
    }

    /** Read the live account the partition belongs to, once per verification. */
    #account(): Promise<Account["id"]> {
        this.#owner ??= this.#readAccount();

        return this.#owner;
    }

    /** Read the live account of the partition: a space's placement, else a machine's row. */
    async #readAccount(): Promise<Account["id"]> {
        // locate the partition's account
        const owning = await this.#owning();
        const selected = await this.transaction
            .select({ accountId: account.table.id })
            .from(account.table)
            .innerJoin(Scope.table, eq(Scope.table.scope, account.table.id))
            .where(
                and(
                    eq(account.table.id, schema.identifier("account").parse(owning)),
                    isNull(Scope.table.suspendedAt),
                    isNull(account.table.deletedAt),
                ),
            )
            .get();
        if (selected === undefined) {
            throw AccountError.of(
                "ACTIVE_ACCOUNT_DENIED",
                `partition '${this.partition}' is forbidden: missing active account`,
            );
        }

        return selected.accountId;
    }

    /** Read a partition's account from a space's placement or a machine's row. */
    async #owning(): Promise<string> {
        const snapshot = this.transaction.snapshot();
        const { partition } = this;
        // read a space's placement, refusing an unplaced space
        if (space.identifies(partition)) {
            const [placed] = await Placement.find(snapshot, [space.identifier(partition)]);
            if (placed === undefined) {
                throw AccountError.of(
                    "PLACEMENT_NOT_FOUND",
                    `placement of space '${partition}' not found: it is not placed`,
                );
            }

            return placed.scope;
        }
        // take a live account itself, refusing an unknown one
        else if (account.identifies(partition)) {
            const row = await snapshot
                .read(account.table)
                .findFirst({ where: { id: account.identifier(partition) } });
            if (row === undefined) {
                throw AccountError.of("ACCOUNT_NOT_FOUND", `account '${partition}' not found`);
            }

            return row.id;
        }
        // read a machine's row, refusing an unknown machine
        else if (machine.identifies(partition)) {
            const row = await snapshot
                .read(machine.table)
                .findFirst({ where: { id: machine.identifier(partition) } });
            if (row === undefined) {
                throw AccountError.of("MACHINE_NOT_FOUND", `machine '${partition}' not found`);
            }

            return row.scope;
        }
        // refuse a partition without an account
        else {
            throw AccountError.of(
                "PARTITION_DENIED",
                `partition '${partition}' is forbidden: missing account`,
            );
        }
    }
}

/** The principals acting for a person under a grant: an installation, or a space as itself. */
const Delegate = {
    /** Report whether a subject acts for people under their grants. */
    is(subject: Subject): boolean {
        return Grant.spaceId(subject) !== null;
    },
};
