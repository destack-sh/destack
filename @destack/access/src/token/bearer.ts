import { IdentityError, Jwt } from "@destack/identity";
import { BearerProtocol } from "@destack/environment";
import { Failure } from "@destack/error";
import { SyncError } from "@destack/sync";
import { AccessError } from "../error/index.ts";

/** The shape of an authorization header with one bearer token, per RFC 6750 2.1. */
const BEARER = /^Bearer (\S+)$/u;

/** A JSON Web Token: three base64url segments. */
const SIGNED = /^[\w-]+\.[\w-]+\.[\w-]+$/u;

/** The bearer token of an authorization header, per RFC 6750. */
export const Bearer = {
    /** Read the one bearer token of an authorization header, absent for none or an invalid one. */
    token(authorization: string | null): string | undefined {
        return authorization === null ? undefined : BEARER.exec(authorization)?.[1];
    },

    /** Report whether a bearer token is signed, a JSON Web Token (RFC 7519 7.2). */
    isSigned(token: string): boolean {
        return SIGNED.test(token);
    },

    /** Read the one bearer token of a request without cookies, or of its WebSocket subprotocols. */
    read(headers: Headers): string | undefined {
        // refuse a bearer beside cookies
        if (headers.has("cookie")) {
            return undefined;
        }

        // read the authorization header, else the one bearer subprotocol
        const authorization = headers.get("authorization");

        return authorization === null ? BearerProtocol.read(headers) : Bearer.token(authorization);
    },

    /** Require the one bearer token of a request without cookies. */
    require(headers: Headers): string {
        const token = Bearer.read(headers);
        if (token === undefined) {
            throw AccessError.of(
                "BEARER_UNAUTHENTICATED",
                "authentication required: bearer credential does not verify",
            );
        }

        return token;
    },

    /** Read a token's issuer without verifying it, absent for a token that is not a JWT. */
    issuer(token: string): string | undefined {
        try {
            return Jwt.claims(token).iss;
        } catch (error) {
            if (!IdentityError.is(error, "TOKEN_UNAUTHENTICATED")) {
                throw error;
            }

            return undefined;
        }
    },

    /** Answer a failed verification of a signed token. */
    refusal(
        error: unknown,
        reason: "ASSERTION_UNAUTHENTICATED" | "TOKEN_UNAUTHENTICATED",
        message: string,
    ): Error {
        // answer unavailable keys as such
        if (IdentityError.is(error, "KEY_SET_UNAVAILABLE")) {
            return AccessError.of(
                "KEYS_UNAVAILABLE",
                "authentication key set is unavailable: the keys did not load",
                {
                    cause: error,
                },
            );
        }
        // refuse an expired token as a lapse, which a fresh one cures
        else if (IdentityError.is(error, "EXPIRED_TOKEN_UNAUTHENTICATED")) {
            return SyncError.of(
                "CREDENTIAL_UNAUTHENTICATED",
                "authentication required: the caller's credential lapsed",
                { cause: error },
            );
        }
        // refuse a token that fails its checks
        else if (IdentityError.is(error)) {
            return AccessError.of(reason, message, { cause: error });
        }
        // pass on a refusal the key source answered
        else if (Failure.isRefusal(error)) {
            return error;
        }
        // answer any other failure as unavailable keys
        else {
            return AccessError.of(
                "KEYS_UNAVAILABLE",
                "authentication key set is unavailable: the keys did not load",
                {
                    cause: error,
                },
            );
        }
    },
};
