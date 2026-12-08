/** The paths every installation origin reserves below `/.destack`, beside its scope paths. */
export const OriginPath = {
    /** The root of the reserved paths. */
    root: "/.destack",

    /** Open an address, or finish a sign-in the issuer returns to with its code. */
    open: "/.destack/open",
    /** Ask for a permission or a fresh sign-in, then return to the page. */
    request: "/.destack/request",
    /** Close the window a request opened, telling the page that opened it. */
    close: "/.destack/request/close",
    /** Register the browser as the person's client. */
    session: "/.destack/session",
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
    /** Serve bundle chunks, source maps and assets. */
    chunk: "/.destack/chunk",
    /** Serve the files the installation's own server output emits. */
    asset: "/.destack/asset",
    /** Serve the development server of the checkout an installation runs. */
    development: "/.destack/development",
} as const;

/** The paths below an origin's development path that a module runner calls. */
export const DevelopmentPath = {
    /** Invoke an environment, by its name. */
    invoke: "@invoke/",
    /** Stream an environment's updates, by its name. */
    events: "@events/",
    /** The prefix of the module an output emits for an entrypoint. */
    entry: "destack:entry:",
} as const;
