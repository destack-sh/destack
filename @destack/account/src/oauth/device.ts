import { principal } from "@destack/access";
import type { UniverseOrigin } from "../address/address.ts";
import type { AuthContext } from "better-auth";
import { eq, Table } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { type Environment, Random } from "@destack/environment";
import type { ObjectStore } from "@destack/object/server";
import { Digest, schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { OAuthError, SECOND_MILLISECONDS } from "../authentication/token.ts";
import { AccountAuthentication } from "../better-auth/authentication.ts";
import { Session } from "../object/session.ts";
import { AccountError } from "../error/error.ts";
import { Client } from "../object/client.ts";
import { User } from "../object/user.ts";
import {
    DeviceAuthorization,
    type DeviceDecision,
    deviceAuthorization,
} from "../object/device-authorization.ts";
import { OAuthConsent, oauthConsent } from "../object/oauth-consent.ts";
import { ClientAuthentication, DEVICE_CODE, OAuthClient } from "./party.ts";
import { TokenResource } from "./resource.ts";
import { spaceSeparated, type GrantType, TokenEndpoint } from "./token.ts";
import { Credential } from "../credential/credential.ts";
import { requireBody, requireOrigin, requireQuery } from "./authorization.ts";
import {
    DeviceRequestDecision,
    DeviceRequestOutcome,
    DeviceRequestReview,
} from "../authentication/request.ts";

/** How long a device's codes wait for the person, in milliseconds: half an hour (RFC 8628 3.2). */
const DEVICE_MILLISECONDS = 30 * 60_000;

/** The least wait between a device's polls, in milliseconds: five seconds (RFC 8628 3.2). */
const INTERVAL_MILLISECONDS = 5000;

/** The characters of a user code: consonants alone, which spell no words (RFC 8628 6.1). */
const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";

/** The characters of each half of a user code, about 34 bits in all (RFC 8628 6.1). */
const USER_CODE_HALF = 4;

/** A device authorization request: the scopes and package the device asks for (RFC 8628 3.1). */
const DeviceRequest = schema.looseObject({
    /** The asked scopes, space separated. */
    scope: schema.string().exactOptional(),
    /** The package the tokens are for, as its resource. */
    resource: schema.string().min(1).exactOptional(),
});

/** A device's token request: its device code (RFC 8628 3.4). */
const DeviceTokenRequest = schema.looseObject({
    /** The device code. */
    device_code: schema.string().min(1),
});

/** What the device flow reads, stores and pages with. */
export interface DeviceOptions {
    /** The universe, below whose domains installations' clients answer. */
    readonly universe: UniverseOrigin;
    /** The account database. */
    readonly database: DatabaseConnection;
    /** The account objects, which store the codes, consents and devices' clients. */
    readonly objects: Pick<ObjectStore, "mutate" | "as" | "database" | "environment">;
    /** The clock, the randomness of codes, WebCrypto and optional network for CIMD. */
    readonly environment: Pick<Environment, "clock" | "crypto" | "random"> & {
        readonly network?: Pick<Environment["network"], "fetch">;
    };
    /** The page people enter user codes on. */
    readonly verification: URL;
    /** Read the session a browser's request signs in, none for a signed-out browser. */
    readonly session: (headers: Headers) => Promise<string | undefined>;
}

/** A device's sign-in a person reviews: its stored codes, client and decision. */
export interface DeviceReview {
    /** The stored codes. */
    readonly row: DeviceAuthorization;
    /** The client asking. */
    readonly party: OAuthClient;
    /** The person's decision so far. */
    readonly decision: DeviceDecision;
}

/** The device authorization endpoint: issue codes a person approves (RFC 8628 3.1). */
export class DeviceAuthorizationEndpoint {
    /** What the flow reads, stores and pages with. */
    readonly #options: DeviceOptions;

    /** Issue devices' codes. */
    constructor(options: DeviceOptions) {
        this.#options = options;
    }

    /** Answer a device authorization request with its codes and the page to enter them on. */
    async fetch(request: Request): Promise<Response> {
        // authenticate the client and read the request
        const { objects, environment, verification } = this.#options;
        const body = await TokenEndpoint.form(request);
        const { party, asked } = await ClientAuthentication.grant(
            { body, headers: request.headers },
            DEVICE_CODE,
            DeviceRequest,
            this.#options,
        );
        const { scope, resource } = asked;
        party.requireScopes(spaceSeparated(scope));
        party.requireResource(resource);

        // draw the codes and store their digests
        const deviceCode = await Credential.create("device-code", environment);
        const userCode = `${userCodeHalf(environment)}-${userCodeHalf(environment)}`;
        await objects.mutate(objects.as(deviceAuthorization), {
            id: RequestId.create(environment),
            calls: [
                deviceAuthorization.call("create", {
                    ...deviceAuthorization.in(Scope.universe.id),
                    deviceDigest: deviceCode.digest,
                    userDigest: await Digest.of(normalize(userCode), environment.crypto),
                    clientId: party.clientId,
                    scopes: spaceSeparated(scope),
                    resource: resource ?? null,
                    interval: INTERVAL_MILLISECONDS,
                    expiresAt: environment.clock.now() + DEVICE_MILLISECONDS,
                }),
            ],
        });

        // address the verification page, with the user code filled in
        const complete = new URL(verification);
        complete.searchParams.set("user_code", userCode);

        return Response.json({
            device_code: deviceCode.secret,
            user_code: userCode,
            verification_uri: verification.href,
            verification_uri_complete: complete.href,
            expires_in: DEVICE_MILLISECONDS / SECOND_MILLISECONDS,
            interval: INTERVAL_MILLISECONDS / SECOND_MILLISECONDS,
        });
    }

    /** Read the device sign-in a user code asks for, refusing an unknown or lapsed code. */
    async review(userCode: string): Promise<DeviceReview> {
        // read the codes by the user code's digest
        const { database, environment } = this.#options;
        const digest = await Digest.of(normalize(userCode), environment.crypto);
        const [found] = await database
            .select()
            .from(deviceAuthorization.table)
            .where(eq(deviceAuthorization.table.userDigest, digest))
            .limit(1);
        const row =
            found === undefined ? undefined : Table.record(deviceAuthorization.table, found);
        const now = environment.clock.now();
        if (row === undefined || deviceAuthorization.lifecycle.phase(row, now) === "expired") {
            throw AccountError.of(
                "DEVICE_CODE_NOT_FOUND",
                "device code not found: the code is wrong or expired",
            );
        }

        return {
            row,
            party: await OAuthClient.find(
                row.clientId,
                database,
                this.#options.universe,
                this.#options.environment.network,
            ),
            decision: DeviceAuthorization.decision(row),
        };
    }

    /** Approve or deny a pending device sign-in as the signed-in person, after a recent sign-in. */
    async decide(
        userCode: string,
        headers: Headers,
        decision: DeviceRequestDecision["decision"],
    ): Promise<void> {
        // require a person confirmed lately
        const { database, objects, environment } = this.#options;
        const now = environment.clock.now();
        const sessionId = await this.#options.session(headers);
        if (sessionId === undefined) {
            throw AccountError.of(
                "SIGN_IN_UNAUTHENTICATED",
                "authentication required: the person is not signed in",
            );
        }
        const live = await Session.read(sessionId, database, now);
        const { session } = live;
        Session.requireSudo(live, now);

        // refuse a decided sign-in
        const { row, party, decision: reviewed } = await this.review(userCode);
        if (reviewed.status !== "pending") {
            throw AccountError.of(
                "DEVICE_AUTHORIZATION_BLOCKED",
                `cannot review the device sign-in: was ${reviewed.status}`,
            );
        }

        // deny it
        const target = deviceAuthorization.target(row);
        if (decision === "deny") {
            await objects.mutate(objects.as(deviceAuthorization), {
                id: RequestId.create(environment),
                calls: [deviceAuthorization.call("deny", target)],
            });

            return;
        }

        // register a device's client for the person, grant the client the scopes, and approve, in one commit
        await database.commit(async (transaction) => {
            if (party.registration.kind === "device") {
                await Client.register(
                    objects,
                    { id: party.clientId, kind: "native" },
                    session.user.id,
                    now,
                    transaction,
                );
            }
            await OAuthConsent.grant(
                objects,
                {
                    clientId: party.clientId,
                    name: party.name,
                    userId: session.user.id,
                    scopes: row.scopes,
                },
                now,
                transaction,
            );
            await objects.mutate(
                objects.as(deviceAuthorization),
                {
                    id: RequestId.create(environment),
                    calls: [
                        deviceAuthorization.call("approve", {
                            ...target,
                            user: principal.user.reference(Scope.universe.id, session.user.id),
                        }),
                    ],
                },
                { transaction },
            );
        });
    }
}

/** The pending device sign-ins a verification view reads and decides by their user code. */
export class DeviceRequestEndpoint {
    /** The device authorization endpoint storing and deciding the sign-ins. */
    readonly #device: DeviceAuthorizationEndpoint;
    /** Read the session a browser's request signs in, none for a signed-out browser. */
    readonly #session: (headers: Headers) => Promise<string | undefined>;
    /** The origins a decision may come from. */
    readonly #context: Promise<Pick<AuthContext, "isTrustedOrigin">>;

    /** Answer a verification view through the device authorization endpoint. */
    constructor(
        device: DeviceAuthorizationEndpoint,
        session: (headers: Headers) => Promise<string | undefined>,
        context: Promise<Pick<AuthContext, "isTrustedOrigin">>,
    ) {
        this.#device = device;
        this.#session = session;
        this.#context = context;
    }

    /** Read a pending sign-in by its code as a signed-in person, or decide it. */
    async fetch(request: Request): Promise<Response> {
        // read the sign-in's client, scopes and status, refusing a signed-out person
        if (request.method === "GET") {
            if ((await this.#session(request.headers)) === undefined) {
                throw AccountError.of(
                    "SIGN_IN_UNAUTHENTICATED",
                    "authentication required: the person is not signed in",
                );
            }
            const userCode = requireQuery(request, "user_code");
            const { party, row, decision } = await this.#device.review(userCode);

            return Response.json(
                DeviceRequestReview.parse({
                    client: { id: party.clientId, name: party.name },
                    scopes: row.scopes,
                    status: decision.status,
                }),
            );
        }
        // decide it from a trusted origin
        else if (request.method === "POST") {
            await requireOrigin(request, this.#context);
            const { userCode, decision } = await requireBody(request, DeviceRequestDecision);
            await this.#device.decide(userCode, request.headers, decision);
            const status = decision === "approve" ? "approved" : "denied";

            return Response.json(DeviceRequestOutcome.parse({ status }));
        }

        return new Response(null, { status: 405, headers: { allow: "GET, POST" } });
    }
}

/** Redeem a device code for the person's tokens once they approved it (RFC 8628 3.4). */
export function deviceGrant(options: Omit<DeviceOptions, "verification" | "session">): GrantType {
    return async ({ body, headers }) => {
        // authenticate the client and read its device code
        const { database, objects, environment } = options;
        const { party, asked } = await ClientAuthentication.grant(
            { body, headers },
            DEVICE_CODE,
            DeviceTokenRequest,
            options,
        );

        // find the client's codes
        const now = environment.clock.now();
        const digest = await Digest.of(asked.device_code, environment.crypto);
        const [found] = await database
            .select()
            .from(deviceAuthorization.table)
            .where(eq(deviceAuthorization.table.deviceDigest, digest))
            .limit(1);
        const row =
            found === undefined ? undefined : Table.record(deviceAuthorization.table, found);
        if (row === undefined || row.clientId !== party.clientId) {
            throw OAuthError.of(
                "GRANT_INVALID",
                "device code is invalid: unknown or belongs to another client",
            );
        }
        // refuse lapsed codes
        else if (deviceAuthorization.lifecycle.phase(row, now) === "expired") {
            throw OAuthError.of("TOKEN_INVALID", "device code is invalid: expired");
        }

        // record a pending sign-in's poll, slowing a device that polls too soon
        const target = deviceAuthorization.target(row);
        const isEarly = row.polledAt !== null && now - row.polledAt < row.interval;
        const interval = isEarly ? row.interval + INTERVAL_MILLISECONDS : row.interval;
        const decision = DeviceAuthorization.decision(row);
        if (decision.status === "pending") {
            await objects.mutate(objects.as(deviceAuthorization), {
                id: RequestId.create(environment),
                calls: [deviceAuthorization.call("poll", { ...target, polledAt: now, interval })],
            });
            throw isEarly
                ? OAuthError.of("POLLING_INVALID", "polling is invalid: the device polls too often")
                : OAuthError.of(
                      "AUTHORIZATION_INVALID",
                      "authorization is invalid: the person has yet to decide",
                  );
        }
        // spend and refuse a denied sign-in
        else if (decision.status === "denied") {
            await objects.mutate(objects.as(deviceAuthorization), {
                id: RequestId.create(environment),
                calls: [deviceAuthorization.call("delete", target)],
            });
            throw OAuthError.of(
                "CONSENT_INVALID",
                "device sign-in is invalid: denied by the person",
            );
        }

        // issue the approving person's tokens under their consent, refusing one revoked since the approval
        const consent = await database
            .snapshot()
            .read(oauthConsent.table)
            .findFirst({ where: { clientId: party.clientId, scope: decision.userId } });
        if (consent === undefined) {
            throw OAuthError.of(
                "GRANT_INVALID",
                "grant is invalid: the person revoked the device's consent",
            );
        }
        const resource = row.resource ?? undefined;
        const authentication = AccountAuthentication.client(
            {
                userId: decision.userId,
                clientId: party.clientId,
                contacts: await User.contacts(database, decision.userId),
            },
            Number.POSITIVE_INFINITY,
            TokenResource.audience(resource, options.universe),
            now,
        );

        // spend the approved code with the tokens it issues
        return async (transaction) => {
            await objects.mutate(
                objects.as(deviceAuthorization),
                {
                    id: RequestId.create(environment),
                    calls: [deviceAuthorization.call("delete", target)],
                },
                { transaction },
            );

            return {
                authentication,
                clientId: party.clientId,
                scopes: row.scopes,
                ...(resource === undefined ? {} : { resource }),
                consent: { row: consent, family: row.id },
            };
        };
    };
}

/** Draw half a user code. */
function userCodeHalf(environment: Pick<Environment, "random">): string {
    return Array.from({ length: USER_CODE_HALF }, () =>
        USER_CODE_ALPHABET.charAt(Random.int(environment.random, USER_CODE_ALPHABET.length)),
    ).join("");
}

/** Read a typed user code in the form it is stored by: upper case, without separators. */
function normalize(userCode: string): string {
    return userCode.toUpperCase().replaceAll(/[^A-Z]/gu, "");
}
