import type { UniverseOrigin } from "../address/address.ts";
import type { DatabaseConnection } from "@destack/db/database";
import type { Environment } from "@destack/environment";
import { Failure } from "@destack/error";
import type { ObjectStore } from "@destack/object/server";
import { present, schema } from "@destack/schema";
import { RequestId } from "@destack/sync";
import type { AuthContext } from "better-auth";
import { isAPIError } from "better-auth/api";
import { OAuthError, SECOND_MILLISECONDS } from "../authentication/token.ts";
import { AccountAuthentication } from "../better-auth/authentication.ts";
import { AccountError } from "../error/error.ts";
import { SignUp } from "../authentication/sign-up.ts";
import { Client, client } from "../object/client.ts";
import { factor } from "../object/factor.ts";
import { OAuthConsent } from "../object/oauth-consent.ts";
import { session } from "../object/session.ts";
import { user } from "../object/user.ts";
import { ClientAuthentication, EMAIL_CODE } from "./party.ts";
import { TokenResource } from "./resource.ts";
import { OFFLINE_ACCESS, OPENID, type GrantType } from "./token.ts";

/** The refusal of a mailed code, by Better Auth's email OTP error code. */
const CODE_REFUSALS: Readonly<Record<string, () => Error>> = {
    INVALID_OTP: () => OAuthError.of("GRANT_INVALID", "code is invalid: wrong or spent"),
    OTP_EXPIRED: () => OAuthError.of("TOKEN_INVALID", "code is invalid: expired"),
    TOO_MANY_ATTEMPTS: () => OAuthError.of("TOKEN_INVALID", "code is invalid: too many attempts"),
};

/** The scopes an email code grants: the person's ID token and profile, and a refresh token. */
const CODE_SCOPES = [OPENID, "profile", OFFLINE_ACCESS];

/** An email code request: the email, code and package, and a new person's sign-up. */
const CodeRequest = schema.looseObject({
    /** The email the code was mailed to. */
    email: schema.email(),
    /** The mailed code. */
    code: schema.string().min(1),
    /** The package the token is for, as its resource (RFC 8707). */
    resource: schema.string().min(1),
    /** A new person's display name. */
    name: schema.string().exactOptional(),
    /** A new person's handle, which signs them up. */
    handle: schema.string().exactOptional(),
    /** A new person's region. */
    region_id: schema.string().exactOptional(),
    /** A new person's time zone. */
    time_zone: schema.string().exactOptional(),
    /** A new person's locale. */
    locale: schema.string().exactOptional(),
});

/** Check a mailed sign-in code of an email and spend it, refusing a wrong or expired one. */
export type CodeCheck = (email: string, code: string) => Promise<void>;

/** What the email code grant checks codes with and signs people in with. */
export interface EmailOptions {
    /** The universe, below whose domains installations' clients answer. */
    readonly universe: UniverseOrigin;
    /** The account database with the people and their clients. */
    readonly database: DatabaseConnection;
    /** The account objects, which register the device's client and its consent. */
    readonly objects: Pick<ObjectStore, "mutate" | "as" | "database" | "environment">;
    /** The check of mailed sign-in codes. */
    readonly codes: CodeCheck;
    /** The Better Auth context, which creates the people and sessions the codes sign in. */
    readonly context: Promise<Pick<AuthContext, "internalAdapter" | "sessionConfig">>;
    /** The clock tokens are issued at, and the WebCrypto. */
    readonly environment: Pick<Environment, "clock" | "crypto">;
}

/** Exchange a mailed sign-in code for a person's tokens on a device's new client. */
export function emailGrant(options: EmailOptions): GrantType {
    return async ({ body, headers }) => {
        // identify the device's client and read the request
        const { database, environment } = options;
        const { party, asked } = await ClientAuthentication.grant(
            { body, headers },
            EMAIL_CODE,
            CodeRequest,
            options,
        );
        const { email, code, resource } = asked;
        const audience = TokenResource.package(resource);
        if (audience === undefined) {
            throw OAuthError.of(
                "TARGET_INVALID",
                `resource '${resource}' is invalid: missing package`,
            );
        }

        // spend the code
        await options.codes(email, code).catch((error: unknown) => {
            // refuse it with the check's reason, else rethrow
            const reason = isAPIError(error) ? error.body?.code : undefined;
            const refusal = reason === undefined ? undefined : CODE_REFUSALS[reason];
            throw refusal === undefined ? error : refusal();
        });

        // read the person, or sign a new one up with the request's handle
        const context = await options.context;
        const found = await database
            .snapshot()
            .read(user.table)
            .findFirst({ where: { email: email.toLowerCase() } });
        const person = found ?? (await signUp(context, asked, database));

        // leave a person with an authenticator app to the browser
        const authenticator = await database
            .snapshot()
            .read(factor.table)
            .findFirst({ where: { scope: user.identifier(person.id), kind: "authenticator" } });
        if (authenticator !== undefined) {
            throw OAuthError.of(
                "AUTHENTICATION_INVALID",
                "grant is invalid: a person with a second factor signs in in the browser",
            );
        }

        // prove the email
        const now = environment.clock.now();
        const userId = person.id;
        const { internalAdapter } = context;
        if (!person.emailVerified) {
            await internalAdapter.updateUser(userId, { emailVerified: true });
        }

        // sign the person in on the client with a session the code proved, timed on the store's clock
        const lifetime = context.sessionConfig.expiresIn * SECOND_MILLISECONDS;
        const signedIn = await internalAdapter.createSession(
            userId,
            false,
            {
                authenticatedAt: now,
                authenticationMethod: "email-otp",
                createdAt: new Date(now),
                updatedAt: new Date(now),
                expiresAt: new Date(now + lifetime),
            },
            true,
        );
        // describe the person through the session the code proved
        const authentication = await AccountAuthentication.person(
            database,
            { userId, clientId: party.clientId, sessionId: signedIn.id },
            audience,
            now,
        );

        // register the device's client, grant it the code's scopes and link the session in the request's transaction
        return async (transaction) => {
            // register the client and grant it the scopes
            const { objects } = options;
            await Client.register(
                objects,
                { id: party.clientId, kind: "native" },
                userId,
                now,
                transaction,
            );
            const consent = await OAuthConsent.grant(
                objects,
                {
                    clientId: party.clientId,
                    name: party.name,
                    userId,
                    scopes: CODE_SCOPES,
                },
                now,
                transaction,
            );

            // link the session to the client
            await objects.mutate(
                objects.as(session),
                {
                    id: RequestId.create(objects.environment),
                    calls: [
                        session.call("link", {
                            ...session.target({ scope: userId, id: signedIn.id }),
                            client: client.reference(userId, client.identifier(party.clientId)),
                        }),
                    ],
                },
                { transaction },
            );

            return {
                authentication,
                clientId: party.clientId,
                scopes: CODE_SCOPES,
                resource,
                consent: { row: consent, family: signedIn.id, sessionId: signedIn.id },
            };
        };
    };
}

/** Sign a new person up with a code request's handle, region, name, time zone and locale. */
async function signUp(
    context: Pick<AuthContext, "internalAdapter">,
    request: schema.Infer<typeof CodeRequest>,
    database: DatabaseConnection,
) {
    // refuse a new email without a handle
    if (request.handle === undefined) {
        throw OAuthError.of(
            "REQUEST_INVALID",
            `email '${request.email}' is invalid: unknown, so sign up with a handle`,
        );
    }
    const values = SignUp.safeParse({
        name: request.name,
        handle: request.handle,
        regionId: request.region_id,
        timeZone: request.time_zone,
        locale: request.locale,
    });
    if (!values.success) {
        throw OAuthError.of(
            "REQUEST_INVALID",
            "sign-up is invalid: needs a name, a handle, a region, a time zone and a locale",
        );
    }

    // create the person and their personal account as the browser's sign-up does, the code proving the email
    const created = await context.internalAdapter
        .createUser(
            { email: request.email.toLowerCase(), emailVerified: true, ...values.data },
            { method: "email-otp" },
        )
        .catch((error: unknown) => {
            // refuse a handle another person or organization has
            const refused = isAPIError(error) ? Failure.safeParse(error.body).data : undefined;
            throw refused?.domain === AccountError.domain && refused.reason === "HANDLE_EXISTS"
                ? OAuthError.of(
                      "REQUEST_INVALID",
                      `handle '${values.data.handle}' is invalid: taken, so choose another`,
                  )
                : error;
        });
    const person = await database
        .snapshot()
        .read(user.table)
        .findFirst({ where: { id: user.identifier(created.id) } });

    return present(person, `the signed-up person ${created.id}`);
}
