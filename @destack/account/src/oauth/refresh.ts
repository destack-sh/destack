import type { UniverseOrigin } from "../address/address.ts";
import type { DatabaseConnection } from "@destack/db/database";
import type { Environment } from "@destack/environment";
import type { ObjectStore } from "@destack/object/server";
import { Digest, schema } from "@destack/schema";
import { OAuthError } from "../authentication/token.ts";
import { AccountAuthentication } from "../better-auth/authentication.ts";
import { RefreshToken } from "../object/refresh-token.ts";
import { User } from "../object/user.ts";
import { ClientAuthentication } from "./party.ts";
import { TokenResource } from "./resource.ts";
import { spaceSeparated, type GrantType } from "./token.ts";

/** A refresh request: the token, and narrower scopes or the package (RFC 6749 6). */
const RefreshRequest = schema.looseObject({
    /** The refresh token. */
    refresh_token: schema.string().min(1),
    /** The scopes asked for, within the granted ones. */
    scope: schema.string().exactOptional(),
    /** The package asked for, the granted one. */
    resource: schema.string().min(1).exactOptional(),
    /** The digest of the next token the client drew, which makes its request repeatable. */
    successor: Digest.exactOptional(),
});

/** What the refresh grant reads tokens from and stores their successors in. */
export interface RefreshOptions {
    /** The universe, below whose domains installations' clients answer. */
    readonly universe: UniverseOrigin;
    /** The account database with the tokens and consents. */
    readonly database: DatabaseConnection;
    /** The account objects, which rotate and revoke tokens. */
    readonly objects: Pick<ObjectStore, "mutate" | "as">;
    /** The clock, WebCrypto, randomness and optional network for CIMD. */
    readonly environment: Pick<Environment, "clock" | "crypto" | "random"> & {
        readonly network?: Pick<Environment["network"], "fetch">;
    };
}

/** Renew a client's tokens with its refresh token, rotating it once (RFC 6749 6). */
export function refreshGrant(options: RefreshOptions): GrantType {
    return async ({ body, headers }) => {
        // authenticate the client and read the request
        const { database, objects, environment } = options;
        const { party, asked } = await ClientAuthentication.grant(
            { body, headers },
            "refresh_token",
            RefreshRequest,
            options,
        );

        // find the client's unexpired token
        const found = await RefreshToken.find(asked.refresh_token, database, environment);
        if (found === undefined || found.consent.clientId !== party.clientId) {
            throw OAuthError.of(
                "GRANT_INVALID",
                "refresh token is invalid: unknown or belongs to another client",
            );
        }
        const { row, consent } = found;

        // refuse scopes beyond the granted ones
        const scopes = asked.scope === undefined ? row.scopes : spaceSeparated(asked.scope);
        if (scopes.some((scope) => !row.scopes.includes(scope))) {
            throw OAuthError.of(
                "SCOPE_INVALID",
                "scope is invalid: the scopes exceed the granted ones",
            );
        }
        // refuse another package than the granted one
        else if (asked.resource !== undefined && asked.resource !== row.resource) {
            throw OAuthError.of(
                "TARGET_INVALID",
                `resource '${asked.resource}' is invalid: was not granted`,
            );
        }

        // refuse a spent token returning without the successor it was spent on, revoking its family
        const { successor } = asked;
        const isSpent = row.status === "rotated";
        if (isSpent && (successor === undefined || successor !== row.successor)) {
            await RefreshToken.revoke(objects, database, row, environment);
            throw OAuthError.of("GRANT_INVALID", "refresh token is invalid: was used before");
        }
        // refuse a late repeat, whose client renewed with the successor since
        else if (
            isSpent &&
            successor !== undefined &&
            !(await RefreshToken.isRepeatable(row, successor, database))
        ) {
            throw OAuthError.of(
                "GRANT_INVALID",
                "refresh token is invalid: its successor was used since",
            );
        }

        // describe the person through the client, until the token lapses, as offline access outlives the session
        const resource = row.resource ?? undefined;
        const authentication = AccountAuthentication.client(
            {
                userId: consent.scope,
                clientId: party.clientId,
                assurance: await RefreshToken.assurance(row, database),
                contacts: await User.contacts(database, consent.scope),
            },
            row.expiresAt,
            TokenResource.audience(resource, options.universe),
            environment.clock.now(),
        );

        return async () => ({
            authentication,
            clientId: party.clientId,
            scopes,
            ...(resource === undefined ? {} : { resource }),
            consent: {
                row: consent,
                family: row.family,
                rotating: row,
                ...(successor === undefined ? {} : { successor }),
            },
        });
    };
}
