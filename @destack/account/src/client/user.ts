import { principal, type StepUp } from "@destack/access";
import type { Environment } from "@destack/environment";
import type { PackageId } from "@destack/package";
import { Scope, type Subject } from "@destack/sync";
import { canonicalize, type Identifier } from "@destack/schema";
import type { TokenCache } from "@destack/access/token";
import accountPackage from "../package.ts";
import { ACCESS_TOKEN_TYPE } from "../oauth/exchange.ts";
import { bearer, type Credential } from "./credential.ts";
import type { Issuer, TokenBinding } from "./issuer.ts";
import { OAuthError } from "../authentication/token.ts";
import { AccountError } from "../error/error.ts";

/** Where a user's account tokens come from, and the cache of the tokens exchanged for them. */
export interface TokenSource {
    /** The cache of the user's access tokens, by package and binding. */
    readonly cache: TokenCache;
    /** Issue the user's account access token anew. */
    readonly issue: (stepUp?: StepUp) => Promise<string>;
    /** Exchange a package token through an upstream cache when available. */
    readonly exchange?: (
        audience: PackageId,
        binding: TokenBinding,
        stepUp?: StepUp,
    ) => Promise<string | undefined>;
}

/** A signed-in user's tokens: their account token, exchanged at their issuer for each package. */
export class UserIdentity implements Credential {
    /** The user's identifier. */
    readonly userId: Identifier<"user">;
    /** The issuer that signed the user in. */
    readonly issuer: Issuer;
    /** Where the user's account tokens come from. */
    readonly #tokens: TokenSource;
    /** The environment tokens are reused by. */
    readonly #environment: Environment;
    /** The proof of the user's client and the origin that takes it, absent elsewhere. */
    readonly #proof: { readonly origin: string; readonly prove: () => Promise<string> } | undefined;

    /** Act as a signed-in user at their issuer through their account tokens. */
    constructor(
        userId: Identifier<"user">,
        issuer: Issuer,
        tokens: TokenSource,
        environment: Environment,
        proof?: { readonly origin: string; readonly prove: () => Promise<string> },
    ) {
        // keep the user, their issuer, their tokens, the environment and the proof
        this.userId = userId;
        this.issuer = issuer;
        this.#tokens = tokens;
        this.#environment = environment;
        this.#proof = proof;
    }

    /** Read a refused exchange as an ended session on an invalid grant. */
    static refusal(error: unknown): unknown {
        // end the session on invalid_grant, as OAuth clients sign out
        if (OAuthError.is(error, "GRANT_INVALID")) {
            return AccountError.of(
                "SESSION_UNAUTHENTICATED",
                "authentication required: the person's grant or sign-in ended",
                { cause: error },
            );
        }

        return error;
    }

    /** The user. */
    get subject(): Subject {
        return principal.user.reference(Scope.universe.id, this.userId);
    }

    /** Act as the user on their own computer, whose machine takes the proof of their client. */
    on(origin: string, prove: () => Promise<string>): UserIdentity {
        return new UserIdentity(this.userId, this.issuer, this.#tokens, this.#environment, {
            origin,
            prove,
        });
    }

    /** Add the user's proof to a request to their computer, else or on a step-up their token. */
    async authorize(
        request: Request,
        audience: PackageId,
        binding: TokenBinding,
        stepUp?: StepUp,
    ): Promise<Request> {
        // answer a step-up with a token, which says when the user authenticated
        const proof = this.#proof;
        const isOwn = proof !== undefined && new URL(request.url).origin === proof.origin;
        const isProof = isOwn && stepUp === undefined;

        return bearer(
            request,
            isProof ? await proof.prove() : await this.token(audience, binding, stepUp),
        );
    }

    /** Read the user's token for a package under a binding, answering a step-up. */
    async token(audience: PackageId, binding: TokenBinding = {}, stepUp?: StepUp): Promise<string> {
        // take the account token itself toward the account package outside spaces
        const isUnbound = Object.keys(binding).length === 0;
        if (audience === accountPackage.id && isUnbound) {
            return this.accountToken(stepUp);
        }

        // exchange it for the package's token, cached per package and binding
        return this.#tokens.cache.token(
            canonicalize([audience, binding]),
            this.#environment.clock.now(),
            async () => {
                // reuse an upstream daemon token cache when the credential provides one
                const cached = await this.#tokens.exchange?.(audience, binding, stepUp);
                if (cached !== undefined) {
                    return cached;
                }
                const token = await this.accountToken(stepUp);
                const exchanged = await this.issuer
                    .exchange({ token, type: ACCESS_TOKEN_TYPE }, audience, binding)
                    .catch((error: unknown) => {
                        throw UserIdentity.refusal(error);
                    });

                return exchanged.accessToken;
            },
            stepUp,
        );
    }

    /** Read the user's account token, renewed for a step-up. */
    accountToken(stepUp?: StepUp): Promise<string> {
        return this.#tokens.cache.token(
            accountPackage.id,
            this.#environment.clock.now(),
            () => this.#tokens.issue(stepUp),
            stepUp,
        );
    }
}
