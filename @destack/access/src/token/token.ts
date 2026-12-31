import { Bearer } from "./bearer.ts";
import { PackageId } from "@destack/package";
import type { Environment } from "@destack/environment";
import { IdentityError, Jwk, Jwks, type JwkSet, Jwt, type KeyLookup } from "@destack/identity";
import { schema } from "@destack/schema";
import { Scope, Subject } from "@destack/sync";
import {
    type Authentication,
    Caller,
    ClientId,
    CLOCK_TOLERANCE_MILLISECONDS,
    Credential,
} from "../context/index.ts";
import { isPrincipal, principal } from "../declare/index.ts";
import { AccessError } from "../error/index.ts";
import { Grant } from "../grant/grant.ts";
import { AuthorizationDetail } from "../grant/detail.ts";
import { TelemetryScope } from "@destack/telemetry";

/** The lifetime of a token whose caller asks for none: a minute. */
export const TOKEN_LIFETIME_MILLISECONDS = 60000;

/** The longest lifetime a caller may ask for: ten minutes, as a machine's tunnel token lasts. */
export const MAX_TOKEN_LIFETIME_MILLISECONDS = 10 * 60_000;

/** The longest access token an issuer signs: nginx's 8 KiB header line, less other subprotocols. */
export const MAX_TOKEN_BYTES = 7680;

/** The verified bearer tokens cached per verifier, oldest evicted first. */
const VERIFIED_TOKENS = 256;
/** The credential kind of a machine's key. */
export const MACHINE_KEY = "machine-key";
/** The credential kind of an installation's key. */
export const INSTALLATION_KEY = "installation-key";
/** The credential kind of a space's key. */
export const SPACE_KEY = "space-key";
/** The credential kind of a token an OIDC issuer signs for a workload an account trusts. */
export const FEDERATED_TOKEN = "federated-token";
/** A partition a token is bound to: a space, an account, a machine or a device. */
export const PartitionId = schema.union([
    schema.identifier("space"),
    schema.identifier("account"),
    schema.identifier("machine"),
    schema.identifier("device"),
]);
/** A partition a token is bound to. */
export type PartitionId = schema.Infer<typeof PartitionId>;

/** The schema of the verified identity an access token signs. */
const tokenIdentity = Caller.schema.pick({ subject: true, groups: true, contacts: true }).extend({
    /** The credential the caller presented to the token's issuer. */
    credential: Credential.pick({
        kind: true,
        id: true,
        assurance: true,
        runs: true,
        release: true,
        attributes: true,
        watermarks: true,
        access: true,
    }),
});

/** The verified identity an access token signs: subject, its groups, and what it proved. */
export const TokenIdentity = Object.assign(tokenIdentity, {
    /** Write an authentication's claims: identity, actors, grants, what they give and partition. */
    claims(authentication: Authentication) {
        const { caller, credential } = authentication;
        const identity = tokenIdentity.parse(
            schema.defined({
                subject: caller.subject,
                groups: caller.groups,
                contacts: caller.contacts,
                credential: schema.defined({
                    kind: credential.kind,
                    id: credential.id,
                    assurance: credential.assurance,
                    runs: credential.runs,
                    release: credential.release,
                    attributes: credential.attributes,
                    watermarks: credential.watermarks,
                    access: credential.access,
                }),
            }),
        );

        return {
            caller: identity,
            ...(caller.actors.length === 0 ? {} : { act: [...caller.actors] }),
            ...(caller.grants.length === 0 ? {} : { grants: [...caller.grants] }),
            ...(Caller.isLimited(caller)
                ? { authorization_details: AuthorizationDetail.group(caller.permissions) }
                : {}),
            ...(credential.scope === undefined
                ? {}
                : { partition: PartitionId.parse(credential.scope) }),
        };
    },
});
/** The verified identity an access token signs. */
export type TokenIdentity = schema.Infer<typeof tokenIdentity>;

/** The JWT type of an access token (RFC 9068 2.1). */
export const ACCESS_TOKEN_TYPE = "at+jwt";

/** Any partition of a token, or none, for a caller that checks the token's binding itself. */
export const ANY_PARTITION = "any";

/** An access token as RFC 9068 shapes it, with RFC 8693's `act` and Destack's claims. */
const accessToken = schema
    .object({
        /** The issuer: the token endpoint's issuer URL, or a space signing for itself. */
        iss: schema.string(),
        /** The represented subject's identifier. */
        sub: schema.string(),
        /** The receiving packages, each as its resource URI. */
        aud: schema.union([schema.string(), schema.array(schema.string()).min(1)]),
        /** The client the token was issued to: the sender, a user's client, or a client's URL. */
        client_id: schema.union([
            ClientId,
            schema.identifier("machine"),
            schema.identifier("installation"),
            schema.identifier("space"),
            schema.identifier("token"),
            schema.literal(Scope.universe.id),
        ]),
        /** The granted scopes, space separated. */
        scope: schema.string().exactOptional(),
        /** The session the token was issued in, absent for one resting on its client (OIDC sid). */
        sid: schema.string().exactOptional(),
        /** The token's unique identifier. */
        jti: schema.string().min(1),
        /** The issue time, in UTC epoch seconds. */
        iat: schema.number().int(),
        /** The expiry time, in UTC epoch seconds. */
        exp: schema.number().int(),
        /** The principals acting for the subject in order, the last sending the call. */
        act: schema.array(Subject).min(1).exactOptional(),
        /** The grants each actor acts under, from the one before it. */
        grants: schema.array(schema.identifier("grant")).min(1).exactOptional(),
        /** The permissions that limit the caller, always set with grants (RFC 9396 2). */
        authorization_details: schema.array(AuthorizationDetail).exactOptional(),
        /** The partition the token is bound to, absent for a call to a universe package. */
        partition: PartitionId.exactOptional(),
        /** The space claim of older tokens, refused so none reads as unbound. */
        space: schema.never().exactOptional(),
        /** The verified identity. */
        caller: TokenIdentity,
    })
    .loose();

/** An access token as RFC 9068 shapes it, and the size a signed one may take. */
export const AccessToken = Object.assign(accessToken, {
    /** Require a signed token to fit a header, refusing a grant that gives too much for one. */
    require(token: string): string {
        if (token.length > MAX_TOKEN_BYTES) {
            throw AccessError.of(
                "TOKEN_SIZE_INVALID",
                `token is invalid: ${token.length} bytes exceed ${MAX_TOKEN_BYTES}, grant fewer permissions`,
            );
        }

        return token;
    },
});
/** An access token as RFC 9068 shapes it. */
export type AccessToken = schema.Infer<typeof AccessToken>;

/** Verify partition-bound access tokens from the issuers it trusts, for any audience. */
export class TokenVerifier {
    /** The verifier configuration. */
    readonly options: TokenVerifierOptions;
    /** The verifier's spans and measures. */
    readonly #scope: TelemetryScope;
    /** Each issuer's last key set and its lookup, importing each key once per set. */
    readonly #lookups = new Map<
        string,
        { readonly set: string; readonly lookup: Promise<KeyLookup> }
    >();
    /** Serialized key sets by object reference so cached issuers skip JSON serialization. */
    readonly #serialized = new WeakMap<JwkSet, string>();
    /** Verified bearer tokens by audience and token string, keyed to the issuer's key set. */
    readonly #verified = new Map<
        string,
        {
            readonly issuer: string;
            readonly keys: string;
            readonly partition: string | undefined;
            readonly authentication: Authentication;
        }
    >();

    /** Create the verifier. */
    constructor(options: TokenVerifierOptions) {
        this.options = options;
        this.#scope = TelemetryScope.of(import.meta.destack.package, options.environment.telemetry);
    }

    /** Verify a request's bearer token. */
    async authenticate(request: Request, verification: TokenVerification): Promise<Authentication> {
        return this.verify(Bearer.require(request.headers), verification);
    }

    /** Verify an access token for an audience at a time, bound to one partition or to none. */
    verify(token: string, verification: TokenVerification): Promise<Authentication> {
        // trace the audience and partition the token must name
        const attributes = {
            "destack.package.id": verification.audience,
            ...(verification.partition === undefined
                ? {}
                : { "destack.partition.id": verification.partition }),
        };

        return this.#scope.span("destack.access.token.verify", attributes, () =>
            this.#verify(token, verification),
        );
    }

    /** Verify a token's signature, claims, partition and client. */
    async #verify(token: string, verification: TokenVerification): Promise<Authentication> {
        // resolve the token's issuer and reuse a prior verification under the same key set
        const { audience, now, partition, resource } = verification;
        const { name, issuer, keys } = await this.#resolveIssuer(token);
        const expected = resource === undefined ? audience : [resource].flat().join("\0");
        const cacheKey = `${expected}\0${token}`;
        const cached = this.#verified.get(cacheKey);
        if (cached !== undefined && cached.issuer === name && cached.keys === keys) {
            if (partition !== ANY_PARTITION && cached.partition !== partition) {
                throw AccessError.of(
                    "TOKEN_UNAUTHENTICATED",
                    "authentication required: access token claims do not verify",
                );
            }
            Credential.requireCurrent(
                cached.authentication.credential,
                audience,
                now,
                cached.partition,
            );
            TokenIssuerAuthority.require(issuer.authority, cached.authentication);

            return cached.authentication;
        }

        // verify the signature and registered claims by the token's trusted issuer
        const payload = await this.#verifySignature(token, name, issuer, verification);

        // parse the claims and check the partition and the client
        const result = AccessToken.safeParse(payload);
        const client = result.success ? clientOf(result.data) : undefined;
        if (
            !result.success ||
            client === undefined ||
            (partition !== ANY_PARTITION && result.data.partition !== partition) ||
            result.data.sub !== result.data.caller.subject.id ||
            !isLimitStated(result.data) ||
            result.data.exp <= result.data.iat
        ) {
            throw AccessError.of(
                "TOKEN_UNAUTHENTICATED",
                "authentication required: access token claims do not verify",
            );
        }

        // refuse a token outliving the longest lifetime an issuer grants
        const claims = result.data;
        const { credential: presented, ...identity } = claims.caller;
        const verifiedAt = claims.iat * 1000;
        if ((claims.exp - claims.iat) * 1000 > MAX_TOKEN_LIFETIME_MILLISECONDS) {
            throw AccessError.of(
                "TOKEN_UNAUTHENTICATED",
                "authentication required: access token claims do not verify",
            );
        }

        // verify it for this audience in the partition it calls
        const caller: Caller = {
            ...identity,
            actors: claims.act ?? [],
            grants: claims.grants ?? [],
            permissions: (claims.authorization_details ?? []).flatMap((detail) =>
                AuthorizationDetail.permissions(detail),
            ),
        };
        const credential: Credential = {
            ...presented,
            ...client,
            audience,
            ...(claims.partition === undefined ? {} : { scope: claims.partition }),
            verifiedAt,
            expiresAt: Math.min(claims.exp * 1000, verifiedAt + MAX_TOKEN_LIFETIME_MILLISECONDS),
            tokenId: claims.jti,
        };
        const authentication: Authentication = { caller, credential };

        // cache the verified token under its issuer's key set, keeping the map bounded
        this.#verified.set(cacheKey, {
            issuer: name,
            keys,
            partition: claims.partition,
            authentication,
        });
        if (this.#verified.size > VERIFIED_TOKENS) {
            const oldest = this.#verified.keys().next().value;
            if (oldest !== undefined) {
                this.#verified.delete(oldest);
            }
        }

        // require it current and within its issuer's authority
        Credential.requireCurrent(credential, audience, now, claims.partition);
        TokenIssuerAuthority.require(issuer.authority, authentication);

        return authentication;
    }

    /** Resolve a token's trusted issuer and serialised key set, refusing an untrusted issuer. */
    async #resolveIssuer(
        token: string,
    ): Promise<{ readonly name: string; readonly issuer: TokenTrust; readonly keys: string }> {
        try {
            const name = Bearer.issuer(token);
            const issuer = name === undefined ? undefined : await this.options.issuers(name);
            if (name === undefined || issuer === undefined) {
                throw IdentityError.of(
                    "ISSUER_UNAUTHENTICATED",
                    "authentication required: the token's issuer is not trusted",
                );
            }

            return { name, issuer, keys: this.#serialize(issuer.keys) };
        } catch (error) {
            throw Bearer.refusal(error, "TOKEN_UNAUTHENTICATED", "invalid access token");
        }
    }

    /** Find an issuer's lookup of a key set, importing a changed set's keys once. */
    #lookup(issuer: string, keys: JwkSet): Promise<KeyLookup> {
        // reuse the lookup of an unchanged set
        const set = this.#serialize(keys);
        const known = this.#lookups.get(issuer);
        if (known?.set === set) {
            return known.lookup;
        }

        // identify each key by its thumbprint unless it has an identifier, then look up the set
        const { crypto } = this.options.environment;
        const identified = keys.keys.map(async (jwk) =>
            jwk.kid === undefined ? { ...jwk, kid: await Jwk.thumbprint(jwk, crypto) } : jwk,
        );
        const lookup = Promise.all(identified).then((each) => Jwks.local({ keys: each }, crypto));
        this.#lookups.set(issuer, { set, lookup });

        return lookup;
    }

    /** Serialize a key set once per object reference. */
    #serialize(keys: JwkSet): string {
        // reuse the serialized form when the same key set object repeats
        const cached = this.#serialized.get(keys);
        if (cached !== undefined) {
            return cached;
        }
        const serialized = JSON.stringify(keys);
        this.#serialized.set(keys, serialized);

        return serialized;
    }

    /** Verify a token's signature and registered claims by its trusted issuer. */
    async #verifySignature(
        token: string,
        name: string,
        issuer: TokenTrust,
        { audience, now, resource }: TokenVerification,
    ): Promise<unknown> {
        try {
            // verify the signature and registered claims by its keys
            const { claims } = await Jwt.verify(
                token,
                async (header) => (await this.#lookup(name, issuer.keys))(header),
                {
                    typ: ACCESS_TOKEN_TYPE,
                    issuer: name,
                    audience: resource ?? PackageId.resource(audience),
                    algorithms: ["ES256"],
                    requiredClaims: ["iss", "aud", "sub", "client_id", "iat", "exp", "jti"],
                    maxTokenAge: MAX_TOKEN_LIFETIME_MILLISECONDS / 1000,
                    clockTolerance: CLOCK_TOLERANCE_MILLISECONDS / 1000,
                    now,
                },
                this.options.environment.crypto,
            );

            return claims;
        } catch (error) {
            throw Bearer.refusal(error, "TOKEN_UNAUTHENTICATED", "invalid access token");
        }
    }
}

/** The configuration of a token verifier. */
export interface TokenVerifierOptions {
    /** Resolve an issuer to the verifier's trust in it, absent for an untrusted issuer. */
    readonly issuers: (issuer: string) => Promise<TokenTrust | undefined>;
    /** The WebCrypto verifying, and the telemetry tracing each verify. */
    readonly environment: Pick<Environment, "crypto" | "telemetry">;
}

/** The trust in an issuer: the identities it may assert and its current keys. */
export interface TokenTrust {
    /** The identities the issuer's keys may assert. */
    readonly authority: TokenIssuerAuthority;
    /** The issuer's current keys, identified by thumbprint when they have no identifier. */
    readonly keys: JwkSet;
}

/** What one verify checks a token for. */
export interface TokenVerification {
    /** The receiving package. */
    readonly audience: PackageId;
    /** The time of the verify. */
    readonly now: number;
    /** The partition the token must be bound to, any for a caller that checks it, else none. */
    readonly partition?: PartitionId | typeof ANY_PARTITION;
    /** Optional RFC 8707 resource identifier(s) accepted in the token's `aud` claim. */
    readonly resource?: string | readonly string[];
}

/** The identities an issuer's keys may assert. */
export type TokenIssuerAuthority =
    | {
          /** The universe's account authority. */
          readonly kind: "universe";
      }
    | {
          /** The authority of one space over itself and its installations. */
          readonly kind: "space";
          /** The space. */
          readonly space: string;
      };

/** The identities an issuer's keys may assert, and the check of a caller against them. */
export const TokenIssuerAuthority = {
    /** Require an authentication's claims within an issuer's authority. */
    require(authority: TokenIssuerAuthority, authentication: Authentication): void {
        // limit a space's key to the space and its installations
        const { caller, credential } = authentication;
        const subjects = [caller.subject, ...caller.groups];
        if (authority.kind === "space") {
            requireSpaceSubjects(authority.space, caller, subjects);
        }

        // bind each asserted installation to what it runs
        requireRuns(caller, credential, subjects);

        // require an acyclic chain of principals
        requireDelegation(caller, credential.scope);
    },
};

/** Report whether a token states its limit: with grants always, else some and without actors. */
function isLimitStated({ act, grants, authorization_details: details }: AccessToken): boolean {
    // require the permissions of the grants
    if (grants !== undefined) {
        return details !== undefined;
    }

    return details === undefined || (details.length > 0 && act === undefined);
}

/** Read a token's client: none for the sender's key, else a user's client. */
function clientOf(token: AccessToken): { readonly client?: ClientId } | undefined {
    // take the sender's key, the last delegate or else the subject, else require a client
    const sender = token.act?.at(-1)?.id ?? token.sub;
    const client = ClientId.safeParse(token.client_id);
    if (token.client_id === sender) {
        return {};
    } else if (client.success) {
        return { client: client.data };
    }

    return undefined;
}

/** Require a space key's claims to assert only the space or its installations. */
function requireSpaceSubjects(space: string, caller: Caller, subjects: readonly Subject[]): void {
    const isSpaceSubject = (subject: Subject) =>
        (principal.space.is(subject) && subject.id === space) ||
        (principal.installation.is(subject) && subject.scope === space);
    if (caller.contacts.length > 0 || caller.actors.length > 0 || !subjects.every(isSpaceSubject)) {
        throw AccessError.of(
            "TOKEN_OUTSIDE_AUTHORITY_UNAUTHENTICATED",
            "authentication required: token exceeds issuer authority",
        );
    }
}

/** Require one run per asserted installation, at most one per actor, and no other. */
function requireRuns(caller: Caller, credential: Credential, subjects: readonly Subject[]): void {
    // list the asserted installations a run binds, and the actors one may bind
    const { kind } = credential;
    const isKeyed = kind === INSTALLATION_KEY || kind === SPACE_KEY;
    const workloads = subjects.filter(
        (subject) =>
            principal.installation.is(subject) &&
            !(isKeyed && Subject.same(subject, caller.subject)),
    );
    const actors = caller.actors.filter((subject) => principal.installation.is(subject));

    // bind each installation to one run, and each actor to at most one
    const bindings = credential.runs ?? [];
    const matching = (subject: Subject) =>
        bindings.filter((binding) => Subject.same(binding.subject, subject)).length;
    if (
        workloads.some((subject) => matching(subject) !== 1) ||
        actors.some((subject) => matching(subject) > 1)
    ) {
        throw AccessError.of(
            "WORKLOAD_IDENTITY_UNAUTHENTICATED",
            "authentication required: workload token identity must bind each workload to one deployment or revision",
        );
    }

    // reject bindings of no asserted workload or actor
    const bound = [...workloads, ...actors];
    if (
        bindings.some((binding) => !bound.some((subject) => Subject.same(subject, binding.subject)))
    ) {
        throw AccessError.of(
            "WORKLOAD_IDENTITY_UNAUTHENTICATED",
            "authentication required: missing run subject",
        );
    }
}

/** Require an acyclic chain of principals. */
function requireDelegation(caller: Caller, scope: string | undefined): void {
    // list the chain from the subject to the sender
    const { actors } = caller;
    const chain = [caller.subject, ...actors];
    const [actor, ...others] = actors;
    const isUngranted = caller.grants.length === 0 && actor !== undefined;

    // accept a person, or a delegate of the token's space
    const isConfined = actor !== undefined && scope !== undefined && Grant.spaceId(actor) === scope;
    const isAccepted =
        others.length === 0 && actor !== undefined && (principal.user.is(actor) || isConfined);

    // refuse non-principals, repeats, and other actors without a grant
    if (
        actors.some((each) => !isPrincipal(each)) ||
        (isUngranted && !isAccepted) ||
        chain.some((entry, position) =>
            chain.slice(position + 1).some((other) => Subject.same(entry, other)),
        )
    ) {
        throw AccessError.of(
            "DELEGATION_UNAUTHENTICATED",
            "authentication required: token delegation does not verify",
        );
    }
}
