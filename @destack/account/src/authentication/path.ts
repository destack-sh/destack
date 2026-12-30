/** The path of the issuer's key set below its URL (RFC 8414 jwks_uri). */
export const JWKS_PATH = "/.well-known/jwks.json";

/** The paths of the issuer's metadata below its URL (OIDC Discovery 4, RFC 8414 3). */
export const METADATA_PATHS = [
    "/.well-known/openid-configuration",
    "/.well-known/oauth-authorization-server",
] as const;

/** The path of the authorization endpoint below the issuer's URL (RFC 6749 3.1). */
export const AUTHORIZATION_PATH = "/oauth2/authorize";

/** The path of the pushed authorization request endpoint below the issuer's URL (RFC 9126 2). */
export const PUSHED_AUTHORIZATION_PATH = "/oauth2/par";

/** The path of the token endpoint below the issuer's URL (RFC 6749 3.2). */
export const TOKEN_PATH = "/oauth2/token";

/** The path of the device authorization endpoint below the issuer's URL (RFC 8628 3.1). */
export const DEVICE_AUTHORIZATION_PATH = "/oauth2/device_authorization";

/** The path of the revocation endpoint below the issuer's URL (RFC 7009 2). */
export const REVOCATION_PATH = "/oauth2/revoke";

/** The path of the introspection endpoint below the issuer's URL (RFC 7662 2). */
export const INTROSPECTION_PATH = "/oauth2/introspect";

/** The path of the userinfo endpoint below the issuer's URL (OIDC Core 5.3). */
export const USER_INFO_PATH = "/oauth2/userinfo";

/** The path of the stored authorization requests a consent view reads and decides (Ory Hydra's). */
export const AUTHORIZATION_REQUEST_PATH = "/oauth2/requests/authorization";

/** The path of the pending device sign-ins a verification view reads and decides. */
export const DEVICE_REQUEST_PATH = "/oauth2/requests/device";
/** The path of the approvals an approval view reads and decides, answered by the universe. */
export const APPROVAL_REQUEST_PATH = "/oauth2/requests/approval";
/** The path that stops a space's emails to an address, answered by the universe. */
export const STOP_PATH = "/email/stop";
/** The path of a sign-up's handle check below the issuer's URL. */
export const HANDLE_CHECK_PATH = "/sign-up/handle";
/** The path of where a signed-in person's Home answers, below the issuer's URL. */
export const HOME_LOCATION_PATH = "/home";
/** The query parameter of a call that waits until the Home serves. */
export const HOME_WAIT = "wait";
/** The path of the providers the issuer signs people in through, below the issuer's URL. */
export const SIGN_IN_PROVIDERS_PATH = "/sign-in/providers";
/** The path that mails a person a sign-in code, below the issuer's URL. */
export const CODE_PATH = "/email-otp/send-verification-otp";
/** The path of a sign-in or sign-up by a mailed code, below the issuer's URL. */
export const CODE_SIGN_IN_PATH = "/sign-in/email-otp";
/** The path that ends the browser's session, below the issuer's URL. */
export const SIGN_OUT_PATH = "/sign-out";
/** The path of a sign-in through a provider, below the issuer's URL. */
export const PROVIDER_SIGN_IN_PATH = "/sign-in/social";
/** The path below which a provider's sign-in returns, below the issuer's URL. */
export const CALLBACK_PATH = "/callback/";
/** The path that begins a new factor of the signed-in person, below the issuer's URL. */
export const FACTOR_ENROLLMENT_PATH = "/factor/enroll";
/** The path that adds the begun factor by its first answer, below the issuer's URL. */
export const FACTOR_PATH = "/factor/create";
/** The path that asks for a passkey's answer, below the issuer's URL. */
export const FACTOR_REQUEST_PATH = "/factor/request";
/** The path that confirms a person by a factor or a recovery code, below the issuer's URL. */
export const FACTOR_VERIFICATION_PATH = "/factor/verify";
/** The path that replaces a person's recovery codes, below the issuer's URL. */
export const RECOVERY_CODES_PATH = "/recovery-code/renew";
/** The path of the browser's current session below the issuer's URL. */
export const SESSION_PATH = "/get-session";
