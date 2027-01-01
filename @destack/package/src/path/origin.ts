import { schema } from "@destack/schema";

/** The paths every installation origin reserves below `/.destack`, beside its scope paths. */
export const OriginPath = {
    /** The root of the reserved paths. */
    root: "/.destack",

    /** Finish a sign-in its authorization server returns to with a code (RFC 6749 3.1.2). */
    callback: "/.destack/callback",
    /** Authorize an app of the space for the person as its Home (RFC 6749 3.1). */
    authorize: "/.destack/authorize",
    /** Exchange the person's session for an app's session as its space's Home (RFC 8693). */
    token: "/.destack/token",
    /** Ask for a permission or a fresh sign-in, then return to the page. */
    request: "/.destack/request",
    /** Register the browser as the person's client. */
    session: "/.destack/session",
    /** Describe the pages a person can open offline. */
    page: "/.destack/page",
    /** Clear what the browser stored at the origin once its person signed out, then return. */
    end: "/.destack/session/end",
    /** Bind the origin's session to the browser's key. */
    bind: "/.destack/session/bind",
    /** Register the client's key. */
    key: "/.destack/session/key",

    /** Stream a change event once the origin serves another build than the page's. */
    reload: "/.destack/reload",
    /** Take the page's OTLP exports, each signal below at `/v1/<signal>`. */
    telemetry: "/.destack/telemetry",
    /** Show one scenario of a development build, which the query gives. */
    scenario: "/.destack/scenario",

    /** Serve the build's content-addressed files, each below its digest. */
    build: "/.destack/build",
    /** Serve an image's modules. */
    module: "/.destack/module",
    /** Serve the chunks and files of the platform's bundle. */
    chunk: "/.destack/chunk",
    /** Serve an app's bundle, the path before its image and the platform's bundle. */
    bundle: "/.destack/bundle",
    /** Serve the service worker of the pages, a module of the platform's views. */
    service: "/.destack/service.js",
    /** Serve the files the installation's own server output emits. */
    asset: "/.destack/asset",
    /** Serve the catalogs a page asks for together, each `path` of the query. */
    catalog: "/.destack/catalog",
    /** Serve the development server of the checkout an installation runs. */
    development: "/.destack/development",
} as const;

/** The type of an access token in a token exchange (RFC 8693 3). */
const ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";

/** An app's session, as an origin answers its exchange at the token path (RFC 8693 2.2.1). */
export const SessionToken = Object.assign(
    schema.looseObject({
        /** The app's session. */
        access_token: schema.string().min(1),
        /** The type of the session. */
        issued_token_type: schema.literal(ACCESS_TOKEN_TYPE),
        /** How a request presents the session. */
        token_type: schema.literal("Bearer"),
        /** The seconds the session lasts. */
        expires_in: schema.int().positive(),
    }),
    {
        /** Answer a session that lasts some seconds. */
        of(session: string, seconds: number): SessionToken {
            return {
                access_token: session,
                issued_token_type: ACCESS_TOKEN_TYPE,
                token_type: "Bearer",
                expires_in: seconds,
            };
        },
    },
);
/** An app's session, as an origin answers its exchange at the token path. */
export type SessionToken = schema.Infer<typeof SessionToken>;

/** The paths below an origin's development path that a module runner calls. */
export const DevelopmentPath = {
    /** Invoke an environment, by its name. */
    invoke: "@invoke/",
    /** Stream an environment's updates, by its name. */
    events: "@events/",
    /** The prefix of the module an output emits for an entrypoint. */
    entry: "destack:entry:",
} as const;
