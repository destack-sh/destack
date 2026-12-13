import type { JwtClaims } from "@destack/identity";
import { type UuidEnvironment, Uuid } from "@destack/schema";
import { type Authentication, Caller, Credential } from "../context/index.ts";
import { PackageId } from "@destack/package";
import { ACCESS_TOKEN_TYPE, AccessToken, TokenIdentity, TokenIssuerAuthority } from "./token.ts";
import { AccessError } from "../error/index.ts";

/** Issue access tokens for verified callers. */
export class TokenIssuer {
    /** The signing configuration. */
    readonly options: TokenIssuerOptions;

    /** Create the issuer. */
    constructor(options: TokenIssuerOptions) {
        this.options = options;
    }

    /** Sign an access token for a caller until the credential it presented lapses. */
    async issue(authentication: Authentication, now: number, environment: UuidEnvironment) {
        // require an identified caller, with the original verification and lapse
        const { caller, credential } = authentication;
        Credential.requireCurrent(credential, credential.audience, now, credential.scope);
        if (Caller.isAnonymous(caller)) {
            throw AccessError.of(
                "CALLER_UNAUTHENTICATED",
                "authentication required: an anonymous caller cannot get a token",
            );
        }
        const expiresAt = Math.floor(credential.expiresAt / 1000);
        const issuedAt = Math.floor(credential.verifiedAt / 1000);
        if (expiresAt * 1000 <= now || expiresAt <= issuedAt) {
            throw AccessError.of(
                "VERIFICATION_UNAUTHENTICATED",
                "authentication required: the caller's verification expired",
            );
        }

        // require the caller's claims within the issuer's authority
        TokenIssuerAuthority.require(this.options.authority, authentication);

        // issue to the caller's client, else to the sending principal itself
        const sender = Caller.sender(caller);
        const client = AccessToken.shape.client_id.safeParse(credential.client ?? sender.id);
        if (!client.success) {
            throw AccessError.of(
                "CLIENT_UNAUTHENTICATED",
                "authentication required: a user's token needs a client",
            );
        }

        // sign the registered claims with the caller
        const claims = {
            iss: this.options.issuer,
            sub: caller.subject.id,
            aud: PackageId.resource(credential.audience),
            client_id: client.data,
            iat: issuedAt,
            exp: expiresAt,
            jti: Uuid.v7(environment),
            ...TokenIdentity.claims(authentication),
        } satisfies AccessToken;
        const signed = await this.options.sign(claims, { typ: ACCESS_TOKEN_TYPE });
        const accessToken = AccessToken.require(signed);

        return { accessToken, tokenType: "Bearer" as const, expiresAt: expiresAt * 1000 };
    }
}

/** The configuration of a token issuer. */
export interface TokenIssuerOptions {
    /** The issuer URL. */
    readonly issuer: string;
    /** The identity authority of this signer. */
    readonly authority: TokenIssuerAuthority;
    /** Sign claims under a header's type with the authority's active ES256 key. */
    readonly sign: (payload: JwtClaims, header: { readonly typ: string }) => Promise<string>;
}
