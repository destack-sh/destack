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

/** Where a user's account tokens come from, and the cache of the tokens exchanged for them. */
export interface TokenSource {
    /** The cache of the user's access tokens, by package and binding. */
    readonly cache: TokenCache;
    /** Issue the user's account access token anew. */
    readonly issue: (stepUp?: StepUp) => Promise<string>;
}

/** A signed-in user's tokens: their account token, exchanged at their issuer for each package. */
export class UserIdentity implements Credential {
    /** The user's identifier. */
    readonly userId: Identifier<"user">;
    /** The issuer that signed the user in. */
    readonly issuer: Issuer;
    /** Where the user's account tokens come from. */
    readonly #tokens: TokenSource;
    /** The proofs the user calls origins with in place of tokens, by origin. */
    readonly #proofs: ReadonlyMap<string, () => Promise<string>>;
    /** The environment tokens are reused by. */
    readonly #environment: Environment;

    /** Act as a signed-in user at their issuer through their account tokens and proofs. */
    constructor(
        userId: Identifier<"user">,
        issuer: Issuer,
        tokens: TokenSource,
        proofs: ReadonlyMap<string, () => Promise<string>>,
        environment: Environment,
    ) {
        // keep the user, their issuer, their tokens, their proofs and the environment
        this.userId = userId;
        this.issuer = issuer;
        this.#tokens = tokens;
        this.#proofs = proofs;
        this.#environment = environment;
    }

    /** The user. */
    get subject(): Subject {
        return principal.user.reference(Scope.universe.id, this.userId);
    }

    /** Act as the user, calling an origin with a proof in place of tokens. */
    withProof(origin: string, prove: () => Promise<string>): UserIdentity {
        const proofs = new Map([...this.#proofs, [origin, prove]]);

        return new UserIdentity(this.userId, this.issuer, this.#tokens, proofs, this.#environment);
    }

    /** Add the user's proof for the request's origin, else their package token, bound as asked. */
    async authorize(
        request: Request,
        audience: PackageId,
        binding: TokenBinding,
        stepUp?: StepUp,
    ): Promise<Request> {
        // prove the user to an origin that takes a proof
        const prove = this.#proofs.get(new URL(request.url).origin);
        if (prove !== undefined) {
            return bearer(request, await prove());
        }

        return bearer(request, await this.token(audience, binding, stepUp));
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
                const token = await this.accountToken(stepUp);
                const exchanged = await this.issuer.exchange(
                    { token, type: ACCESS_TOKEN_TYPE },
                    audience,
                    binding,
                );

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
