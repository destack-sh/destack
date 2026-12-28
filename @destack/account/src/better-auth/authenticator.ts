import { betterAuth, type BetterAuthOptions } from "better-auth/minimal";
import { Journal, type ObjectStore } from "@destack/object/server";
import type { CallKey, Fetch } from "@destack/object";
import type { DatabaseConnection } from "@destack/db/database";
import type { EventStore } from "@destack/event/store";
import { emailOTP } from "better-auth/plugins";
import { passkey } from "@better-auth/passkey";
import type { IdentityKeystore } from "../identity/index.ts";
import type { Keyring, KeySet } from "@destack/identity";
import { Scope } from "@destack/sync";
import { betterAuthAdapter } from "./adapter.ts";
import { betterAuthSessionPolicy } from "./session-policy.ts";
import { betterAuthSecondFactor } from "./second-factor.ts";
import { APIError, isAPIError } from "better-auth/api";
import { BetterAuthAudit } from "./audit.ts";
import { HomeLocator } from "./home.ts";
import { betterAuthSignOut } from "./sign-out.ts";
import { BetterAuthRefusal, refusing } from "./refusal.ts";
import { MailError } from "@destack/email/error";
import {
    CODE_PATH,
    CODE_SIGN_IN_PATH,
    HANDLE_CHECK_PATH,
    HOME_LOCATION_PATH,
    JWKS_PATH,
} from "../authentication/path.ts";
import { Identity } from "../object/identity.ts";
import type { CodeCheck } from "../oauth/email.ts";
import { AuthorizationServer } from "../oauth/server.ts";
import { Session, type UserSession } from "../object/session.ts";
import { User } from "../object/user.ts";
import { SignUp } from "./sign-up.ts";
import { CODE_ROUTES, CODE_TRIES, EmailCode, NETWORK_RATE } from "./code.ts";
import { type ProviderClients, SignInProvider } from "./provider.ts";
import { Identifier, type UuidEnvironment } from "@destack/schema";
import { LocaleTag } from "@destack/locale";
import {
    type Clock,
    type Environment,
    HostAddress,
    Random,
    type Scheduler,
} from "@destack/environment";
import { AccountError } from "../error/error.ts";
import { AccountAuthentication } from "./authentication.ts";
import {
    isPageLoad,
    PAGE_LOAD_HEADERS,
    requireNavigation,
    requireOrigin,
} from "../oauth/authorization.ts";
import type { Authentication, GrantPermission } from "@destack/access";
import type { PartitionId } from "@destack/access/token";
import { PackageId } from "@destack/package";
import type { UniverseOrigin } from "../address/address.ts";

/** The limit of a sign-up form's reads, Better Auth's general rule: 100 requests per 10 seconds. */
const FORM_READ_LIMIT = { window: 10, max: 100 } as const;

/** The label that derives the cookie and provider token secret from the process's root key. */
const SESSION_SECRET_LABEL = { label: "@destack/account/session-secret", context: "" } as const;

/** The prefix of a mailed sign-in code's verification identifier, Better Auth's email OTP's. */
const SIGN_IN_CODE = "sign-in-otp-";

/** The random bytes of a session token: 192 bits, as many as Better Auth's 32 alphanumerics. */
const SESSION_TOKEN_BYTES = 24;

/** The digits of a mailed code, Better Auth's email OTP default. */
const CODE_DIGITS = 6;

/** The code Better Auth refuses a valid sign-in code of an email no person has with. */
const USER_NOT_FOUND = "USER_NOT_FOUND";

/** The Better Auth routes the account package serves as objects. */
const OBJECT_ROUTES = [
    "/update-user",
    "/list-sessions",
    "/revoke-session",
    "/revoke-sessions",
    "/revoke-other-sessions",
];

/** The identifier prefixes of Better Auth's models. */
const MODEL_PREFIXES: Readonly<Record<string, string>> = {
    user: "user",
    account: "user-login",
    session: "session",
    verification: "verification",
    rateLimit: "rate-limit",
    passkey: "passkey",
    factor: "factor",
    challenge: "challenge",
};

/** Better Auth's models mapped onto the account tables. */
const MODELS = {
    user: {
        modelName: "user",
        additionalFields: {
            login: { type: "string", input: false, required: false },
            timeZone: { type: "string", input: true, required: true },
            locale: { type: "string", input: true, required: true },
            // pass the personal account's handle and region to the adapter
            handle: { type: "string", input: true, required: true, returned: false },
            regionId: { type: "string", input: true, required: true, returned: false },
        },
    },
    account: {
        modelName: "userLogin",
        fields: { accountId: "providerUserId", scope: "providerScope" },
        encryptOAuthTokens: true,
        accountLinking: {
            enabled: true,
            disableImplicitLinking: true,
            allowDifferentEmails: false,
            allowUnlinkingAll: false,
        },
    },
    session: {
        modelName: "session",
        cookieCache: { enabled: false },
        additionalFields: {
            authenticatedAt: { type: "number", input: false, required: false },
            authenticationMethod: { type: "string", input: false, required: false },
        },
    },
    // leave lapsed challenges to the verification table's controller, not to each lookup
    verification: { modelName: "verification", disableCleanup: true },
} satisfies Pick<BetterAuthOptions, "user" | "account" | "session" | "verification">;

/** A code that signs a person in, which the universe mails. */
export interface SignInCode {
    /** The email address of the person. */
    readonly address: string;
    /** The language the person reads. */
    readonly locale: LocaleTag;
    /** The code. */
    readonly code: string;
    /** The page that enters the code. */
    readonly link: URL;
}

/** Deployment inputs for Destack platform sign-in. */
export interface BetterAuthAuthenticatorOptions {
    /** The universe, whose issuer the oauth adapter answers below. */
    universe: UniverseOrigin;
    /** The universe's identifier, which its issuer's metadata publishes. */
    universeId: Identifier<"universe">;
    /** Proxy and address headers trusted by the deployment's HTTP ingress. */
    ipAddress: NonNullable<NonNullable<BetterAuthOptions["advanced"]>["ipAddress"]>;
    /** The universe's keystore, whose identity signs the universe's tokens. */
    keystore: IdentityKeystore;
    /** The migrated account database. */
    database: DatabaseConnection;
    /** Read the deployment's key that sensitive call inputs are fingerprinted under. */
    callKey: CallKey;
    /** The deployment's applications at the providers people sign in with. */
    providers: ProviderClients;
    /** The account objects, which create a new person's personal account and decide access. */
    objects: Pick<
        ObjectStore,
        | "mutate"
        | "directory"
        | "authorizer"
        | "database"
        | "as"
        | "environment"
        | "watermark"
        | "typeOf"
    >;
    /** The event log the journal stores audited calls in. */
    events: EventStore;
    /** Mail a person a sign-in code. */
    mailCode: (code: SignInCode) => Promise<void>;
}

/** The universe's sign-in through Better Auth, answering below the issuer's URL. */
export class BetterAuthAuthenticator {
    /** The Better Auth instance storing sessions, codes and provider sign-ins. */
    readonly auth: BetterAuth;
    /** The authoritative database for sessions and account permissions. */
    readonly database: DatabaseConnection;
    /** The environment sign-in reads time at and draws identifiers from, its objects'. */
    readonly environment: Environment;
    /** The keys of the universe's identity, which sign its tokens. */
    readonly keystore: IdentityKeystore;
    /** The issuer's URL, below which every request is answered. */
    readonly issuer: string;
    /** The universe whose pages a page load goes to. */
    readonly universe: UniverseOrigin;
    /** The authorization server, whose endpoints answer before Better Auth's protocol. */
    readonly #server: AuthorizationServer;
    /** The audited authorization server. */
    readonly #authorization: Fetch;
    /** The audited Better Auth protocol. */
    readonly #protocol: Fetch;

    /** The clock sign-in reads time at, its environment's. */
    get clock(): Clock {
        return this.environment.clock;
    }

    /** Sign people in through Better Auth, its authorization server and its audited protocol. */
    private constructor(
        options: BetterAuthAuthenticatorOptions,
        auth: BetterAuth,
        server: AuthorizationServer,
        authorization: Fetch,
        protocol: Fetch,
    ) {
        // store the deployment's database, clock, keys and issuer
        this.database = options.database;
        this.environment = options.objects.environment;
        this.keystore = options.keystore;
        this.issuer = options.universe.issuer;
        this.universe = options.universe;

        // answer through the instance, the authorization server and the protocol
        this.auth = auth;
        this.#server = server;
        this.#authorization = authorization;
        this.#protocol = protocol;
    }

    /** Configure platform sessions and provider sign-in through Better Auth at the issuer's URL. */
    static async create(options: BetterAuthAuthenticatorOptions): Promise<BetterAuthAuthenticator> {
        // audit the protocol below the issuer's URL
        const { keystore } = options;
        const issuer = new URL(options.universe.issuer);
        const pages = resolvePages(options.universe);
        const audit = new BetterAuthAudit(
            new Journal(options.database, options.callKey, {
                events: options.events,
                environment: options.objects.environment,
            }),
            issuer.pathname,
        );

        // check and spend a mailed sign-in code for the email code grant
        const codes: CodeCheck = async (email, code) => {
            // check the code, accepting it for an email nobody signed up with yet
            await auth.api
                .checkVerificationOTP({ body: { email, type: "sign-in", otp: code } })
                .catch((error: unknown) => {
                    // accept the refusal that follows a checked code: no such person yet
                    if (!isAPIError(error) || error.body?.code !== USER_NOT_FOUND) {
                        throw error;
                    }
                });

            // spend it
            const context = await auth.$context;
            await context.internalAdapter.deleteVerificationByIdentifier(
                `${SIGN_IN_CODE}${email.toLowerCase()}`,
            );
        };

        // configure Better Auth with audited sessions over the account tables
        const secrets = await sessionSecrets(keystore.keyring);
        const auth = configure(options, audit, pages, secrets);

        // serve the authorization server, reading browsers' sessions without refreshing them
        const { environment } = options.objects;
        const server = new AuthorizationServer({
            universe: options.universe,
            universeId: options.universeId,
            database: options.database,
            objects: options.objects,
            environment,
            authorizer: options.objects.authorizer,
            sign: (claims, header) =>
                keystore.sign(options.database, Scope.universe.id, claims, header),
            keys: () =>
                Identity.keys(options.database.snapshot(), Scope.universe.id, environment.crypto),
            session: async (headers) =>
                (await readBrowserSession(auth, headers, environment.scheduler))?.session.id,
            codes,
            context: auth.$context,
            pages: {
                signIn: pages.signIn,
                consent: pages.consent,
                verification: pages.verification,
            },
        });

        // serve the audited protocol and the audited authorization server
        const protocol = auditedProtocol(auth, audit, environment.scheduler);
        const authorization = audited(
            audit,
            server.paths,
            (headers) => readBrowserSession(auth, headers, environment.scheduler),
            (request) => environment.scheduler.task(() => server.fetch(request)),
        );

        return new BetterAuthAuthenticator(options, auth, server, authorization, protocol);
    }

    /** Read the key set the universe's tokens verify against: its identity's signing keys. */
    keys(): Promise<KeySet> {
        return Identity.keys(this.database.snapshot(), Scope.universe.id, this.environment.crypto);
    }

    /** Authenticate a call from the universe's own pages by the browser's session, if any. */
    async authenticate(request: Request, audience: PackageId): Promise<Authentication | undefined> {
        // leave a request without a session to its other credentials
        const { scheduler, clock } = this.environment;
        const presented = await readBrowserSession(this.auth, request.headers, scheduler);
        if (presented === null) {
            return undefined;
        }

        // take a session only from a trusted origin, as a cookie goes along from any page
        await requireOrigin(request, this.auth.$context);
        const now = clock.now();
        const live = await Session.read(presented.session.id, this.database, now);

        return AccountAuthentication.session(live, audience, now);
    }

    /** Authenticate a top-level page load by the browser's session, if any. */
    async navigate(request: Request, audience: PackageId): Promise<Authentication | undefined> {
        // read the page load's session
        const live = await this.#visit(request);

        return live === undefined
            ? undefined
            : AccountAuthentication.session(live, audience, this.clock.now());
    }

    /** Sign a signed-in person's token for a package, limited to permissions in one partition. */
    async token(
        { caller, credential }: Authentication,
        bound: {
            /** The receiving package. */
            readonly audience: PackageId;
            /** The partition it is bound to. */
            readonly partition: PartitionId;
            /** All it allows, of what the person may do. */
            readonly permissions: readonly GrantPermission[];
        },
    ): Promise<string> {
        // refuse a token without a limit
        const { audience, partition, permissions } = bound;
        if (permissions.length === 0) {
            throw new TypeError("a limited token lists its permissions");
        }

        // sign it for the universe's own origin as the client, without the person's contacts
        const clientId = this.universe.origin;
        const { access_token: token } = await this.#server.token.issue({
            authentication: {
                caller: { ...caller, contacts: [], permissions: [...permissions] },
                credential: { ...credential, client: clientId, audience, scope: partition },
            },
            clientId,
            scopes: [],
            resource: PackageId.resource(audience),
        });

        return token;
    }

    /** Read the live session of a page load, refusing any other request. */
    async #visit(request: Request): Promise<UserSession | undefined> {
        // refuse anything but a top-level page load
        requireNavigation(request);

        // read the session from the cookie, as a cross-site load sends no origin
        const presented = await readBrowserSession(
            this.auth,
            request.headers,
            this.environment.scheduler,
        );

        return presented === null
            ? undefined
            : await Session.read(presented.session.id, this.database, this.clock.now());
    }

    /** Send a page load to the person's Home, the start page while it starts, else to sign in. */
    async #home(request: Request): Promise<Response> {
        // send a signed-out person to sign in
        const live = await this.#visit(request);
        if (live === undefined) {
            return redirect(this.universe.page("signIn").href);
        }

        // send a signed-in person to their Home or the start page
        const located = await HomeLocator.locate(
            live.session.user.id,
            this.database,
            this.universe,
            this.clock.now(),
        );

        return redirect(
            located.status === "serving" ? located.url : this.universe.page("start").href,
        );
    }

    /** Answer a request below the issuer: its key set, a page, or an endpoint. */
    async handler(request: Request): Promise<Response> {
        // place the request below the issuer's URL, as Better Auth routes it
        const issuer = new URL(this.issuer);
        const below = new URL(request.url);
        const url = new URL(`${issuer.pathname}${below.pathname}${below.search}`, issuer);
        const placed = new Request(url.href, request);

        // answer the universe's key set
        if (below.pathname === JWKS_PATH) {
            return Response.json(await this.keys());
        }
        // send a page load of the Home location to the person's Home
        else if (below.pathname === HOME_LOCATION_PATH && isPageLoad(request)) {
            return await this.#home(request);
        }
        // answer an endpoint of the authorization server
        else if (this.#server.handles(below.pathname)) {
            return this.#authorization(placed);
        }
        // answer a protocol request, its refusals as call errors
        else {
            return await BetterAuthRefusal.failure(await this.#protocol(placed), below.pathname);
        }
    }
}

/** The Better Auth instance of the universe's sign-in. */
type BetterAuth = ReturnType<typeof configure>;

/** Configure Better Auth with audited sessions over the account tables. */
function configure(
    options: BetterAuthAuthenticatorOptions,
    audit: BetterAuthAudit,
    pages: Pages,
    secrets: Awaited<ReturnType<typeof sessionSecrets>>,
) {
    return betterAuth({
        ...settings(options, audit, secrets),
        ...MODELS,
        plugins: plugins(options, audit, pages),
    });
}

/** Answer Better Auth's protocol requests through the audit as the session's user. */
function auditedProtocol(
    authentication: Pick<ReturnType<typeof betterAuth<typeof MODELS>>, "api" | "handler">,
    audit: BetterAuthAudit,
    scheduler: Scheduler,
): Fetch {
    // list the protocol's routes once
    const routes = Object.values(authentication.api)
        .map((endpoint) => endpoint.path)
        .filter((path): path is string => typeof path === "string");

    // answer requests as the world's work, as the user of the presented session
    return audited(
        audit,
        routes,
        (headers) => readBrowserSession(authentication, headers, scheduler),
        (request) => scheduler.task(() => authentication.handler(request)),
    );
}

/** Answer requests through the audit as the user of the session each presents. */
function audited(
    audit: BetterAuthAudit,
    routes: readonly string[],
    session: (headers: Headers) => Promise<{ readonly user: { readonly id: string } } | null>,
    handler: Fetch,
): Fetch {
    return async (request) => {
        const current = await session(request.headers);

        return audit.invoke(request, BetterAuthAudit.caller(current), routes, handler);
    };
}

/** Read the session a browser's request presents, without refreshing it. */
function readBrowserSession(
    authentication: Pick<ReturnType<typeof betterAuth<typeof MODELS>>, "api">,
    headers: Headers,
    scheduler: Scheduler,
) {
    return readSession(headers, (presented) =>
        scheduler.task(() =>
            authentication.api.getSession({
                headers: presented,
                query: { disableRefresh: true },
            }),
        ),
    );
}

/** Answer a page load with a redirect, never cached or framed. */
function redirect(location: string): Response {
    return new Response(null, { status: 302, headers: { location, ...PAGE_LOAD_HEADERS } });
}

/** Derive the session secrets of every keyring version, newest first. */
async function sessionSecrets(keyring: Keyring) {
    // derive one secret per keyring version
    const derived = await keyring.deriveEach(SESSION_SECRET_LABEL);

    return derived.map(({ version, secret }) => ({ version, value: secret.toHex() }));
}

/** The pages at the universe's origin the issuer sends a browser to: Home's views. */
interface Pages {
    /** Where a person signs in. */
    readonly signIn: URL;
    /** Where a new person signs up. */
    readonly signUp: URL;
    /** Where a person consents to a client. */
    readonly consent: URL;
    /** Where a person approves a device's sign-in. */
    readonly verification: URL;
    /** Where a person completes their second factor: the sign-in page at its second step. */
    readonly secondFactor: URL;
}

/** Resolve the pages at the universe's origin the issuer sends a browser to. */
function resolvePages(universe: UniverseOrigin): Pages {
    const secondFactor = universe.page("signIn");
    secondFactor.searchParams.set("step", "second-factor");

    return {
        signIn: universe.page("signIn"),
        signUp: universe.page("signUp"),
        consent: universe.page("consent"),
        verification: universe.page("verification"),
        secondFactor,
    };
}

/** Configure Better Auth's deployment, storage, hooks and request protection. */
function settings(
    options: BetterAuthAuthenticatorOptions,
    audit: BetterAuthAudit,
    secrets: NonNullable<BetterAuthOptions["secrets"]>,
) {
    const issuer = new URL(options.universe.issuer);

    return {
        appName: "Destack",
        baseURL: issuer.origin,
        basePath: issuer.pathname,
        secrets,
        database: betterAuthAdapter(options.database, options.objects),
        trustedOrigins: [options.universe.origin],
        telemetry: { enabled: false },
        disabledPaths: [...OBJECT_ROUTES, ...CODE_ROUTES],
        logger: { log: (level) => audit.log(level) },
        onAPIError: { onError: (error) => audit.capture(error) },
        databaseHooks: {
            user: {
                create: {
                    before: async (person) => {
                        // read the sign-up the person's fields carry
                        const signUp = SignUp.require(person);

                        return { data: { ...person, ...signUp } };
                    },
                },
            },
            account: {
                create: {
                    before: async (identity) => ({ data: { ...identity, idToken: null } }),
                },
                update: {
                    before: async (identity) => ({ data: { ...identity, idToken: null } }),
                },
            },
            session: {
                create: {
                    before: async (session) => {
                        // refuse a sign-in the user may not make
                        if (!(await User.maySignIn(options.database, session.userId))) {
                            throw new APIError("UNAUTHORIZED", {
                                message: "user is no longer authorized",
                            });
                        }

                        // draw the token from the environment's randomness, replacing Better Auth's ambient one
                        const token = options.objects.environment.random
                            .bytes(SESSION_TOKEN_BYTES)
                            .toBase64({ alphabet: "base64url", omitPadding: true });

                        return { data: { ...session, token } };
                    },
                },
            },
        },
        advanced: {
            disableOriginCheck: false,
            disableCSRFCheck: false,
            database: {
                generateId: ({ model }) => generateIdentifier(model, options.objects.environment),
            },
            crossSubDomainCookies: { enabled: false },
            // name cookies by port on this computer, whose ports share them in a browser
            ...(HostAddress.isLoopbackName(issuer.hostname) && {
                cookiePrefix: `better-auth-${issuer.port}`,
            }),
            ipAddress: options.ipAddress,
        },
        // limit a network's codes, and the sign-up form's reads and Home's location as any other read
        rateLimit: {
            enabled: true,
            storage: "database",
            customRules: {
                [CODE_PATH]: NETWORK_RATE,
                [CODE_SIGN_IN_PATH]: NETWORK_RATE,
                [HANDLE_CHECK_PATH]: FORM_READ_LIMIT,
                [HOME_LOCATION_PATH]: FORM_READ_LIMIT,
            },
        },
    } satisfies BetterAuthOptions;
}

/** Build the sign-in plugins. */
function plugins(options: BetterAuthAuthenticatorOptions, audit: BetterAuthAudit, pages: Pages) {
    return [
        passkeys(options),
        SignInProvider.plugin(options.providers, options.objects.environment),
        // count a try before anything reads its code
        EmailCode.plugin(options.database, options.objects.environment.clock),
        SignUp.plugin(options.database, options.objects.environment),
        HomeLocator.plugin(options.database, options.objects.environment.clock, options.universe),
        betterAuthSecondFactor({
            challengeUri: pages.secondFactor.href,
            keyring: options.keystore.keyring,
            environment: options.objects.environment,
        }),
        emailOTP({
            storeOTP: {
                hash: (code) => EmailCode.digest(code, options.objects.environment.crypto),
            },
            allowedAttempts: CODE_TRIES,
            otpLength: CODE_DIGITS,
            generateOTP: () =>
                Random.int(options.objects.environment.random, 10 ** CODE_DIGITS)
                    .toString()
                    .padStart(CODE_DIGITS, "0"),
            sendVerificationOTP: async ({ email, otp }, context) => {
                // link the code to the sign-in page of a known person, else to the sign-up page
                if (context === undefined) {
                    throw new TypeError("better auth sent a sign-in code without its request");
                }
                const person = await context.context.internalAdapter.findUserByEmail(email);
                const link = new URL(person === null ? pages.signUp : pages.signIn);
                link.searchParams.set("email", email);
                link.searchParams.set("code", otp);

                // mail it in the person's language, else in one their browser asks for
                const locale =
                    person === null
                        ? SignUp.locale(context.request?.headers ?? new Headers())
                        : LocaleTag.parse(Reflect.get(person.user, "locale"));
                await refusing(() =>
                    mail(options, audit, { address: email, locale, code: otp, link }),
                );
            },
        }),
        betterAuthSessionPolicy(options.database, options.objects.environment.clock),
        betterAuthSignOut(options.database),
        audit.plugin(),
    ];
}

/** Build the passkey plugin for the platform origin. */
function passkeys(options: BetterAuthAuthenticatorOptions) {
    return passkey({
        rpID: new URL(options.universe.issuer).hostname,
        rpName: "Destack",
        origin: [options.universe.origin],
        authenticatorSelection: { userVerification: "required" },
        registration: {
            afterVerification: ({ verification }) => {
                // refuse a registration without user verification
                if (verification.registrationInfo?.userVerified !== true) {
                    throw new APIError("UNAUTHORIZED", {
                        message: "passkey user verification is required",
                    });
                }
            },
        },
        authentication: {
            afterVerification: ({ verification }) => {
                // refuse a sign-in without user verification
                if (!verification.authenticationInfo.userVerified) {
                    throw new APIError("UNAUTHORIZED", {
                        message: "passkey user verification is required",
                    });
                }
            },
        },
    });
}

/** Read the session a request presents, none without credentials or for a revoked one. */
async function readSession<Session>(
    headers: Headers,
    read: (headers: Headers) => Promise<Session | null>,
): Promise<Session | null> {
    // read no session without credentials
    if (!headers.has("cookie") && !headers.has("authorization")) {
        return null;
    }

    // treat a revoked credential as no actor
    try {
        return await read(headers);
    } catch (error) {
        // rethrow any other failure
        if (!isAPIError(error) || error.statusCode !== 401) {
            throw error;
        }

        return null;
    }
}

/** Generate the identifier required by the shared authentication model. */
function generateIdentifier(model: string, environment: UuidEnvironment): string {
    // refuse an unknown model
    const prefix = Object.hasOwn(MODEL_PREFIXES, model) ? MODEL_PREFIXES[model] : undefined;
    if (prefix === undefined) {
        throw AccountError.of(
            "AUTHENTICATION_MODEL_BROKEN",
            `unknown authentication model: '${model}'`,
        );
    }

    return Identifier.create(prefix, environment);
}

/** Mail a code, refusing one its provider did not send. */
async function mail(
    { mailCode }: Pick<BetterAuthAuthenticatorOptions, "mailCode">,
    audit: BetterAuthAudit,
    code: SignInCode,
): Promise<void> {
    await mailCode(code).catch((error: unknown) => {
        // refuse what the provider answered or failed at, as an invalid email is a fault of ours
        const isRefused =
            MailError.is(error) && (error.code !== "BAD_REQUEST" || error.data !== undefined);
        if (isRefused) {
            audit.capture(error);
            throw AccountError.of(
                "MAIL_UNAVAILABLE",
                `sign-in mail to '${code.address}' is unavailable: its provider refused it`,
                { cause: error },
            );
        }

        throw error;
    });
}
