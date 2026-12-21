import {
    AccessContext,
    accessGrant,
    type Authentication,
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
import { PartitionId, TokenVerifier } from "@destack/access/token";
import { Scope, Subject } from "@destack/sync";
import { AccountAuthentication } from "../better-auth/authentication.ts";
import { account, type Account } from "../object/account.ts";
import { agent } from "../object/agent.ts";
import { session } from "../object/session.ts";
import { type Client, client } from "../object/client.ts";
import { Revocation } from "../credential/revocation.ts";
import { User, user } from "../object/user.ts";
import { Placement } from "../object/placement.ts";
import { machine } from "../object/machine.ts";
import { space } from "../object/space.ts";
import accountPackage from "../package.ts";
import { OAuthError, type OAuthReason } from "../authentication/token.ts";
import { GrantDetail } from "../authentication/request.ts";
import { TokenEndpoint, type GrantType } from "./token.ts";
import { PackageResource } from "./resource.ts";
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
    /** The person's session or client the token ends with. */
    credential: schema
        .union([schema.identifier("session"), schema.identifier("client")])
        .exactOptional(),
    /** The grant the installation asks its person for. */
    authorization_details: schema
        .string()
        .min(1)
        .transform((value): unknown => JSON.parse(value))
        .pipe(schema.array(GrantDetail).max(1))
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
    readonly objects: Pick<ObjectStore, "mutate">;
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
        const audience = PackageResource.package(asked.resource);
        if (audience === undefined) {
            throw OAuthError.of(
                "TARGET_INVALID",
                `resource '${asked.resource}' is invalid: missing package`,
            );
        }

        // describe the subject token's caller toward the package
        const now = options.environment.clock.now();
        const { authentication, lapse } = await describe(
            options,
            verifier,
            asked,
            audience,
            now,
        ).catch(refuseUnauthorized("REQUEST_INVALID"));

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

/** Describe the caller of a token exchange and when its credential lapses. */
async function describe(
    options: ExchangeOptions,
    verifier: TokenVerifier,
    asked: schema.Infer<typeof ExchangeRequest>,
    audience: PackageId,
    now: number,
): Promise<{ readonly authentication: Authentication; readonly lapse?: number }> {
    // verify the subject token before the transaction
    const verified = await subjectOf(options, verifier, asked, now);
    const isAccessToken = asked.subject_token_type === ACCESS_TOKEN_TYPE;
    const lapses = isAccessToken ? [] : [verified.credential.expiresAt];
    const subject = asked.subject === undefined ? undefined : Subject.read(asked.subject);

    // grant what the person consents to implicitly before reading the grants
    const requested = asked.authorization_details?.[0];
    await grantImplicit(
        options,
        verified.caller,
        {
            ...(subject === undefined ? {} : { subject }),
            ...(requested === undefined ? {} : { requested }),
            ...(asked.credential === undefined ? {} : { credential: asked.credential }),
        },
        now,
    );

    return options.database.transaction(async (transaction) => {
        // describe a person acting through a delegate toward a universe package
        const isDelegate = Delegate.is(verified.caller.subject);
        const granted = await readGrants(
            transaction,
            verified.caller,
            {
                ...(subject === undefined ? {} : { subject }),
                ...(asked.grants === undefined ? {} : { grants: asked.grants }),
                ...(asked.authorization_details?.[0] === undefined
                    ? {}
                    : { requested: asked.authorization_details[0] }),
            },
            isDelegate,
            now,
        ).catch(refuseGrant);
        const expiries = granted.map((each) => each.expiresAt ?? Number.POSITIVE_INFINITY);
        const boundEnds =
            asked.credential === undefined
                ? []
                : [
                      await credentialEnd(
                          transaction,
                          asked.credential,
                          subject ?? verified.caller.subject,
                          now,
                      ).catch(refuseGrant),
                  ];

        // refuse a token of a revoked device client
        const presented = verified.credential;
        if (presented.client !== undefined && client.identifies(presented.client)) {
            await requireClient(transaction, client.identifier(presented.client)).catch(
                refuseGrant,
            );
        }

        // end the token with the session it was issued in
        const issuedEnds =
            presented.kind === "session"
                ? [
                      await sessionEnd(
                          transaction,
                          session.identifier(presented.id),
                          verified.caller.subject,
                          now,
                      ),
                  ]
                : [];
        const ending = [...boundEnds, ...issuedEnds];

        // read the person's verified contacts
        const delegator = granted[0]?.delegator;
        const contacts =
            delegator === undefined
                ? []
                : await contactsOf(transaction, verified, delegator, asked.credential);
        const lapse = Math.min(...lapses, ...expiries, ...ending);
        const lapsing = Number.isFinite(lapse) ? { lapse } : {};
        if (granted.length > 0 && asked.partition === undefined) {
            return {
                authentication: describeDelegation(verified, granted, contacts, audience, now),
                ...lapsing,
            };
        }
        // describe the caller toward a universe package
        else if (asked.partition === undefined) {
            if (subject !== undefined) {
                throw AccountError.of(
                    "ACTOR_OUTSIDE_SPACE_INVALID",
                    "actor is invalid: a token acting as another person must act in a partition",
                );
            }
            const { scope: _scope, ...credential } = verified.credential;

            return {
                authentication: {
                    caller: verified.caller,
                    credential: { ...credential, audience, verifiedAt: now },
                },
                ...lapsing,
            };
        }

        // describe the caller in the partition
        const verification = new PartitionVerification(
            asked.partition,
            audience,
            transaction,
            now,
            options.environment,
        );
        if (granted.length > 0) {
            return {
                authentication: await verification.delegation(verified, granted, contacts),
                ...lapsing,
            };
        } else if (subject !== undefined) {
            return {
                authentication: await verification.impersonation(
                    verified,
                    subject,
                    options.authorizer,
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

/** Throw a grant check's refusal as the token endpoint answers it. */
function refuseGrant(error: unknown): never {
    throw TokenEndpoint.refusal(error);
}

/** Refuse an unauthorized call as an OAuth reason (RFC 8693 2.2.2, RFC 6749 5.2). */
function refuseUnauthorized(reason: OAuthReason): (error: unknown) => never {
    return (error) => {
        const refusal = CallError.refusal(error);
        throw refusal?.code === "UNAUTHORIZED"
            ? OAuthError.of(reason, refusal.message, { cause: error })
            : error;
    };
}

/** Verify a subject token: an access token the endpoint issued, or a personal access token. */
async function subjectOf(
    options: ExchangeOptions,
    verifier: TokenVerifier,
    asked: schema.Infer<typeof ExchangeRequest>,
    now: number,
): Promise<Authentication> {
    // verify a personal access token against the account's records
    const { subject_token: token, subject_token_type: type } = asked;
    if (type === PERSONAL_ACCESS_TOKEN_TYPE) {
        return AccountAuthentication.personalToken(
            token,
            options.database,
            accountPackage.id,
            now,
            options.environment.crypto,
        );
    }

    // verify an access token for the account package or universe MCP, refusing a machine's
    const origin = new URL(options.issuer).origin;
    const verified = await verifier.verify(token, {
        audience: accountPackage.id,
        now,
        resource: [
            PackageId.resource(accountPackage.id),
            `${origin}/mcp`,
            `${origin}/mcp/readonly`,
        ],
    });
    if (principal.machine.is(verified.caller.subject)) {
        throw AccountError.of(
            "MACHINE_ASSERTION_DENIED",
            "token request is forbidden: a machine must request its tokens with its assertion",
        );
    }

    return verified;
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
            credential: { ...credential, expiresAt: Math.min(credential.expiresAt, lapse) },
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

/** Describe a person acting through delegates under their grants toward a universe package. */
function describeDelegation(
    verified: Authentication,
    chain: readonly Grant[],
    contacts: readonly Contact[],
    audience: PackageId,
    now: number,
): Authentication {
    // lapse at the earliest of the credential and the grants
    const { credential } = verified;
    const lapse = Math.min(
        credential.expiresAt,
        ...chain.map((each) => each.expiresAt ?? Number.POSITIVE_INFINITY),
    );

    // act as the first grant's delegator through each delegate
    const delegator = nth(chain, 0).delegator;
    const actors = chain.map((each) => each.delegate);

    // act with the person's contacts under the grants
    const caller = Grant.caller({ subject: delegator, actors }, chain, now);

    return {
        caller: { ...caller, contacts: [...contacts] },
        credential: {
            kind: credential.kind,
            id: credential.id,
            audience,
            verifiedAt: now,
            expiresAt: lapse,
        },
    };
}

/** Read the person and the delegate of an exchange: a delegate's person, or a person's delegate. */
function partiesOf(
    caller: Caller,
    subject: Subject | undefined,
    requested: GrantDetail | undefined,
): { readonly delegator: Subject; readonly delegate: Subject } | undefined {
    // take a delegate asking for its person
    if (Delegate.is(caller.subject) && subject !== undefined && principal.user.is(subject)) {
        return { delegator: subject, delegate: caller.subject };
    }
    // take a person asking through a delegate
    else if (
        principal.user.is(caller.subject) &&
        subject === undefined &&
        requested !== undefined
    ) {
        return { delegator: caller.subject, delegate: requested.delegate };
    }

    return undefined;
}

/** Grant a delegate what it asks of a person with implicit consent. */
async function grantImplicit(
    options: ExchangeOptions,
    caller: Caller,
    input: {
        readonly subject?: Subject;
        readonly requested?: GrantDetail;
        readonly credential?: Identifier<"session"> | Identifier<"client">;
    },
    now: number,
): Promise<void> {
    // leave an exchange asking no grant of a person, or for another delegate
    const { requested, credential } = input;
    const parties = partiesOf(caller, input.subject, requested);
    if (
        parties === undefined ||
        requested === undefined ||
        !principal.user.is(parties.delegator) ||
        !Subject.same(requested.delegate, parties.delegate)
    ) {
        return;
    }

    // leave a delegate without the person's session or client
    if (!principal.user.is(caller.subject) && credential === undefined) {
        return;
    }

    // refuse a foreign or ended session or client before granting through it
    if (credential !== undefined) {
        await credentialEnd(options.database, credential, parties.delegator, now).catch(
            refuseGrant,
        );
    }

    // leave several grants, a grant covering the request, or permissions the person must consent to
    const live = await liveGrants(options.database.snapshot(), parties, now);
    const [only, ...others] = live;
    const uncovered = uncoveredBy(only, requested);
    const consented = GrantDetail.consent({ ...requested, permissions: uncovered }).permissions;
    const isCovered = only !== undefined && uncovered.length === 0;
    if (others.length > 0 || isCovered || consented.length > 0) {
        return;
    }

    // merge the rest as the person
    await GrantDetail.merge({ ...requested, permissions: uncovered }, parties.delegator.id, {
        objects: options.objects,
        environment: options.environment,
    });
}

/** Read a delegator's live grants to a delegate. */
async function liveGrants(
    snapshot: Snapshot,
    parties: { readonly delegator: Subject; readonly delegate: Subject },
    now: number,
): Promise<Grant[]> {
    const grants = await snapshot.read(accessGrant).findMany({
        where: { scope: parties.delegator.id, delegate: Subject.object(parties.delegate) },
    });

    return grants.filter((each) => each.expiresAt === null || each.expiresAt > now);
}

/** Read the permissions a request asks beyond a grant, all of them without one. */
function uncoveredBy(only: Grant | undefined, requested: GrantDetail | undefined) {
    return (requested?.permissions ?? []).filter(
        (prompt) =>
            only === undefined || !GrantPermission.includes(only.permissions, [prompt.entry]),
    );
}

/** Read the chain of grants an exchange acts under, from the caller or from a person to it. */
async function readGrants(
    transaction: DatabaseConnection,
    caller: Caller,
    input: {
        readonly subject?: Subject;
        readonly grants?: readonly Identifier<"grant">[];
        readonly requested?: GrantDetail;
    },
    isDelegate: boolean,
    now: number,
): Promise<Grant[]> {
    // require a person's chain of the given grants to the calling delegate
    const snapshot = transaction.snapshot();
    if (isDelegate && input.subject !== undefined && input.grants !== undefined) {
        return requireChain(snapshot, input.grants, input.subject, caller.subject, now);
    }
    // require the person's only live grant to the delegate
    const parties = partiesOf(caller, input.subject, input.requested);
    if (parties !== undefined && input.grants === undefined) {
        const live = await liveGrants(snapshot, parties, now);
        const [only, ...others] = live;

        // refuse a grant asked for another delegate than the caller
        const { requested } = input;
        if (requested !== undefined && !Subject.same(requested.delegate, parties.delegate)) {
            throw OAuthError.of(
                "REQUEST_INVALID",
                "request is invalid: a delegate asks grants for itself alone",
            );
        }

        // ask the person's consent for a missing grant or for permissions it lacks
        const uncovered = uncoveredBy(only, requested);
        const isLacking = only === undefined || uncovered.length > 0;
        if (requested !== undefined && others.length === 0 && isLacking) {
            // list the permissions the grants lack
            const lacking = uncovered.map(({ entry }) => GrantPermission.name(entry.permission));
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

        return [Grant.require(only, only.id, parties, now)];
    }
    // read the caller's own chain
    else if (input.grants !== undefined) {
        if (Caller.isDelegated(caller)) {
            throw AccountError.of(
                "DELEGATE_OUTSIDE_GRANTS_DENIED",
                "delegate is forbidden: a delegate can only act under its own grants",
            );
        }

        return requireChain(snapshot, input.grants, caller.subject, undefined, now);
    }

    return [];
}

/** Read a delegator's verified contacts, proven by their own token or their bound live session. */
async function contactsOf(
    transaction: DatabaseConnection,
    verified: Authentication,
    delegator: Subject,
    credential: Identifier<"session"> | Identifier<"client"> | undefined,
): Promise<readonly Contact[]> {
    // take the contacts of a person asking themselves
    if (Subject.key(verified.caller.subject) === Subject.key(delegator)) {
        return verified.caller.contacts;
    }
    // read them for a person whose live session the exchange is bound to
    else if (credential !== undefined) {
        return await User.contacts(transaction, delegator.id);
    }

    // leave them unproven without the person's session
    return [];
}

/** Require a chain of live grants from a delegator, each from the prior grant's delegate. */
async function requireChain(
    snapshot: Snapshot,
    ids: readonly Identifier<"grant">[],
    delegator: Subject,
    delegate: Subject | undefined,
    now: number,
): Promise<Grant[]> {
    const chain: Grant[] = [];
    for (const [index, id] of ids.entries()) {
        // link each grant to the prior grant's delegate
        const found = await Grant.read(snapshot, id);
        const from = index === 0 ? delegator : nth(chain, index - 1).delegate;
        const last = index === ids.length - 1 ? delegate : undefined;
        const start = found === undefined ? from : found.delegate;
        chain.push(Grant.require(found, id, { delegator: from, delegate: last ?? start }, now));
    }

    return chain;
}

/** Read an unrevoked client, refusing a revoked or deleted one. */
async function requireClient(transaction: DatabaseConnection, clientId: string): Promise<Client> {
    // read the client, refusing a missing or revoked one
    const found = await Transaction.reading(transaction)
        .read(client.table)
        .findFirst({ where: { id: client.identifier(clientId) } });
    if (found === undefined) {
        throw AccountError.of("CREDENTIAL_BLOCKED", "cannot bind the client: revoked");
    }
    Revocation.requireUnrevoked(found, "client");

    return found;
}

/** Read when a person's session or client ends, refusing an ended or foreign one. */
async function credentialEnd(
    transaction: DatabaseConnection,
    credential: Identifier<"session"> | Identifier<"client">,
    person: Subject,
    now: number,
): Promise<number> {
    // end with the person's session
    if (session.identifies(credential)) {
        return sessionEnd(transaction, session.identifier(credential), person, now);
    }
    // refuse a client binding a token of anyone but a person
    else if (!principal.user.is(person)) {
        throw AccountError.of(
            "CLIENT_DENIED",
            "client is forbidden: a client binds only a person's token",
        );
    }
    // end with the person's unrevoked client, refusing another person's
    else {
        const found = await requireClient(transaction, credential);
        if (found.scope !== person.id) {
            throw AccountError.of("CLIENT_DENIED", "client is forbidden: another person's");
        }

        return Number.POSITIVE_INFINITY;
    }
}

/** Read when a person's session ends, refusing an ended or foreign one. */
async function sessionEnd(
    transaction: DatabaseConnection,
    sessionId: Identifier<"session">,
    person: Subject,
    now: number,
): Promise<number> {
    // require the person's session, unrevoked and unexpired
    const found = await Transaction.reading(transaction)
        .read(session.table)
        .findFirst({ where: { id: sessionId } });
    const isActive =
        found !== undefined &&
        principal.user.is(person) &&
        found.user.id === person.id &&
        found.revokedAt === null &&
        found.expiresAt > now;
    if (!isActive) {
        throw AccountError.of(
            "SESSION_UNAUTHENTICATED",
            "authentication required: the person's session ended",
        );
    }

    return found.expiresAt;
}

/** The principals acting for a person under a grant: an installation, or a space as itself. */
const Delegate = {
    /** Report whether a subject acts for people under their grants. */
    is(subject: Subject): boolean {
        return Grant.spaceId(subject) !== null;
    },
};
