import { defineErrorFamily, type FamilyError, type ReasonOf } from "@destack/error";
import { t } from "@destack/locale";
import { schema } from "@destack/schema";

/** The OAuth error of a server failing on its own side (RFC 6749 4.1.2.1). */
const SERVER_ERROR = "server_error";

/** The OAuth error of a server overloaded or down for maintenance (RFC 6749 4.1.2.1). */
const TEMPORARILY_UNAVAILABLE = "temporarily_unavailable";

/** An authorization server's refusal: its OAuth error code (RFC 6749 5.2). */
const oauthRefusal = schema.object({
    /** The OAuth error code, such as invalid_grant or authorization_pending. */
    error: schema.string(),
});

/** An authorization server's refusal, and the code a failure carries of one. */
export const OAuthRefusal = Object.assign(oauthRefusal, {
    /** Create the failure of an OAuth error, a server fault or outage as the server's. */
    of(error: string, description: string | undefined): FamilyError {
        // read the description, else the error
        const message = description ?? error;

        // read a fault as unreachable
        if (error === SERVER_ERROR) {
            return ConnectionError.of("SERVER_UNREACHABLE", message);
        }
        // read an outage as unavailable
        else if (error === TEMPORARILY_UNAVAILABLE) {
            return ConnectionError.of("SERVER_UNAVAILABLE", message);
        }
        // read any other error as a denial
        else {
            return ConnectionError.of("AUTHORIZATION_DENIED", message, { data: { error } });
        }
    },

    /** Read the OAuth error code a server refused with, absent for other failures. */
    code(error: unknown): string | undefined {
        return ConnectionError.is(error, "AUTHORIZATION_DENIED") ? error.data.error : undefined;
    },
});
/** An authorization server's refusal. */
export type OAuthRefusal = schema.Infer<typeof oauthRefusal>;

/** The connection package's failures, each reason with the call error code it answers. */
export const ConnectionError = defineErrorFamily({
    reasons: {
        // not found
        AUTHORIZATION_NOT_FOUND: {
            description: t`This sign-in is no longer open. Connect the account again.`,
        },
        CONNECTION_NOT_FOUND: {},
        INSTALLATION_PAGE_NOT_FOUND: {},
        INTEGRATION_NOT_FOUND: {},
        SERVER_NOT_FOUND: {},

        // exists
        ACCOUNT_EXISTS: {
            data: schema.object({
                /** The connection of the account. */
                connection: schema.identifier("connection"),
            }),
            description: t`This account is connected already.`,
        },

        // invalid
        ACCOUNT_INVALID: {
            description: t`This is another account. Sign in with the one you connected first.`,
        },
        AUTHORIZATION_INVALID: {},
        MATERIAL_INVALID: {},
        REDIRECT_URI_INVALID: {},
        SECRET_INVALID: {},
        REPORT_INVALID: {},
        SIGNING_KEY_INVALID: {},

        // required
        CLIENT_SECRET_REQUIRED: {},
        INTEGRATION_REQUIRED: {},
        REDIRECT_URI_REQUIRED: {},
        SCOPES_REQUIRED: { data: schema.object({ scopes: schema.array(schema.string().min(1)) }) },

        // denied
        AUTHORIZATION_DENIED: {
            data: OAuthRefusal,
            description: t`The service did not allow the connection. Connect the account again.`,
        },
        EXCHANGE_SOURCE_DENIED: {},
        RESOURCE_DENIED: {
            description: t`This app cannot use this account.`,
        },
        LOAN_DENIED: {
            description: t`You can only connect your own accounts, to apps in your spaces.`,
        },
        PRIMARY_DENIED: {},
        SESSION_DENIED: {
            description: t`Finish in the browser where you started. Connect the account again.`,
        },

        // blocked
        CONNECTION_BLOCKED: {},
        CREDENTIAL_BLOCKED: {},
        ISSUER_BLOCKED: {},
        REFRESH_TOKEN_BLOCKED: {},
        WATCH_BLOCKED: {},

        // unsupported
        ENDPOINT_UNSUPPORTED: {},
        REGISTRATION_UNSUPPORTED: {},
        WEBHOOK_UNSUPPORTED: {},

        // unavailable
        SERVER_UNAVAILABLE: {},
        TOKEN_UNAVAILABLE: {},

        // unreachable
        SERVER_UNREACHABLE: {},

        // broken
        SERVER_BROKEN: {},
    },
});

/** A stable cause of connection failures. */
export type ConnectionReason = ReasonOf<typeof ConnectionError>;
