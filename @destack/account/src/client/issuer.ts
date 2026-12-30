import {
    Deadline,
    type Environment,
    Once,
    REQUEST_TIMEOUT_MILLISECONDS,
} from "@destack/environment";
import type { ConsentRequest } from "../authentication/request.ts";
import { type Fetch, PackageMount } from "@destack/object";
import type { StepUp } from "@destack/access";
import { PackageId } from "@destack/package";
import { type Digest, type Identifier, present, schema } from "@destack/schema";
import { Subject } from "@destack/sync";
import { Bookmark, BOOKMARK_HEADER, ObjectCollection } from "@destack/object/client";
import { type PartitionId, type PersonCredential, Pkce } from "@destack/access/token";
import {
    APPROVAL_REQUEST_PATH,
    AUTHORIZATION_PATH,
    AUTHORIZATION_REQUEST_PATH,
    CODE_PATH,
    CODE_SIGN_IN_PATH,
    SIGN_OUT_PATH,
    DEVICE_AUTHORIZATION_PATH,
    DEVICE_REQUEST_PATH,
    FACTOR_ENROLLMENT_PATH,
    FACTOR_PATH,
    FACTOR_REQUEST_PATH,
    FACTOR_VERIFICATION_PATH,
    HANDLE_CHECK_PATH,
    STOP_PATH,
    HOME_LOCATION_PATH,
    HOME_WAIT,
    METADATA_PATHS,
    PROVIDER_SIGN_IN_PATH,
    PUSHED_AUTHORIZATION_PATH,
    RECOVERY_CODES_PATH,
    SESSION_PATH,
    SIGN_IN_PROVIDERS_PATH,
    TOKEN_PATH,
} from "../authentication/path.ts";
import {
    type ApprovalRequest,
    type ApprovalRequestDecision,
    ApprovalRequestOutcome,
    ApprovalRequestReview,
    AuthorizationRequestOutcome,
    AuthorizationRequestReview,
    type ConsentDecision,
    type DeviceRequestDecision,
    DeviceRequestOutcome,
    DeviceRequestReview,
    type EmailAnswer,
    type FactorAnswer,
    type FactorRegistration,
    FactorOutcome,
    FactorStart,
    HandleCheck,
    PasskeyChallenge,
    StopReview,
    HomeLocation,
    type ProviderId,
    SessionUser,
    SignInProviders,
} from "../authentication/request.ts";
import { Failure } from "@destack/error";
import { ErrorResponse, TokenResponse, SECOND_MILLISECONDS } from "../authentication/token.ts";
import { DEVICE_CODE, EMAIL_CODE } from "../oauth/party.ts";
import { type SubjectToken, TOKEN_EXCHANGE } from "../oauth/exchange.ts";
import accountPackage from "../package.ts";
import type { Region } from "../object/region.ts";
import type { SignUp } from "../better-auth/sign-up.ts";
import { AccountError } from "../error/error.ts";
import { UniverseOrigin } from "../address/address.ts";

/** The longest wait for an answer, in milliseconds: the server's limit and 5 s for the way back. */
const ANSWER_TIMEOUT_MILLISECONDS = REQUEST_TIMEOUT_MILLISECONDS + 5000;

/** The default wait between device polls, in seconds (RFC 8628 3.2). */
const DEVICE_INTERVAL_SECONDS = 5;

/** How long a browser sign-in may take, in milliseconds: ten minutes for the person to sign in. */
const BROWSER_MILLISECONDS = 10 * 60_000;

/** The origin a callback resolves against, which only a path on the page's own origin keeps. */
const SAME_ORIGIN = "http://callback.invalid";

/** The scopes a device signs in with: the person's profile, and a refresh token (OIDC). */
export const DEVICE_SCOPES = ["openid", "profile", "offline_access"] as const;

/** The issuer's answer to mailing a sign-in code: Better Auth's email OTP's. */
const CodeSent = schema.looseObject({
    /** Whether the code was mailed. */
    success: schema.literal(true),
});

/** A device authorization (RFC 8628 3.2). */
const DeviceResponse = schema.looseObject({
    /** The code the native device polls with. */
    device_code: schema.string().min(1),
    /** The code the person enters. */
    user_code: schema.string().min(1),
    /** The page the person opens. */
    verification_uri: schema.url(),
    /** The page with the user code filled in. */
    verification_uri_complete: schema.url().exactOptional(),
    /** The lifetime of the codes, in seconds. */
    expires_in: schema.number().int().positive(),
    /** How long the device waits between polls, in seconds. */
    interval: schema.number().int().positive().exactOptional(),
});

/** A pushed authorization request's reference (RFC 9126 2.2). */
const PushedResponse = schema.looseObject({
    /** The reference the authorization endpoint continues the request by. */
    request_uri: schema.string().min(1),
    /** The lifetime of the reference, in seconds. */
    expires_in: schema.number().int().positive(),
});

/** The claims of an ID token the native device reads: the signed-in person (OIDC Core 2). */
const IdToken = schema.looseObject({
    /** The person's user. */
    sub: schema.identifier("user"),
});

/** A started browser sign-in: the page the person opens, and the PKCE verifier. */
export interface BrowserAuthorization {
    /** The page the person opens. */
    readonly url: string;
    /** The PKCE code verifier. */
    readonly verifier: string;
    /** The end of the sign-in, in UTC epoch milliseconds. */
    readonly expiresAt: number;
}

/** A started device sign-in: the page and code the person enters, and the device code. */
export interface DeviceAuthorization {
    /** The page the person opens. */
    readonly url: string;
    /** The code the person enters. */
    readonly userCode: string;
    /** The device code the client polls with. */
    readonly deviceCode: string;
    /** How long the client waits between polls, in milliseconds. */
    readonly interval: number;
    /** The end of the sign-in, in UTC epoch milliseconds. */
    readonly expiresAt: number;
}

/** The tokens a sign-in or refresh grants. */
export interface TokenSet {
    /** The access token for the account package. */
    readonly accessToken: string;
    /** When the access token expires, in UTC epoch milliseconds. */
    readonly expiresAt: number;
    /** The refresh token, null for a client that asked none or drew it itself. */
    readonly refreshToken: string | null;
}

/** The tokens of a sign-in. */
export const TokenSet = {
    /** Read the refresh token a device keeps, refusing tokens without one. */
    refreshToken(tokens: TokenSet): string {
        if (tokens.refreshToken === null) {
            throw AccountError.of(
                "ISSUER_UNREACHABLE",
                "could not read a refresh token from the issuer",
            );
        }

        return tokens.refreshToken;
    },
};

/** A completed sign-in: the client's tokens and the person of its ID token. */
export interface SignedIn {
    /** The client's tokens. */
    readonly tokens: TokenSet;
    /** The signed-in person's user. */
    readonly userId: Identifier<"user">;
}

/** The outcome of polling a device code. */
export type DevicePoll =
    | { readonly status: "granted"; readonly signedIn: SignedIn }
    | { readonly status: "pending" | "slow" | "refused" };

/** What a person's package token acts in: a partition, a delegate's grant, both, or neither. */
export interface TokenBinding {
    /** The partition the token acts in, absent toward a universe package. */
    readonly partition?: PartitionId;
    /** The lifetime asked for in milliseconds, which the issuer bounds. */
    readonly lifetime?: number;
    /** The person the token acts as, or for under their grants to the caller. */
    readonly subject?: Subject;
    /** The chain of grants the token acts under. */
    readonly grants?: readonly Identifier<"grant">[];
    /** The grant the calling delegate asks its subject for, refused until a grant gives it. */
    readonly requested?: ConsentRequest;
    /** The credential of the person the token lives within, refused once it ends. */
    readonly credential?: PersonCredential;
    /** What the token lets its caller do: read alone, absent for whatever its caller may. */
    readonly access?: "read";
}

/** The members of the issuer's metadata a client reads: the universe's domains and identifier. */
const IssuerMetadata = schema.looseObject({
    /** The domains the universe serves beside its origin's. */
    domains: UniverseOrigin.schema.shape.domains,
    /** The universe's identifier, which a reset universe draws anew. */
    universe: schema.identifier("universe"),
});

/** A code sign-in's answer: whether the person's second factor comes next. */
const CodeSignedIn = schema.looseObject({ isFactorDue: schema.boolean().exactOptional() });

/** A provider sign-in's answer: the provider's page the browser goes to. */
const ProviderRedirect = schema.looseObject({ url: schema.string() });

/** Where a sign-in with a mailed code stands: done, or waiting for a second factor. */
export type SignInStep = "signed-in" | "second-factor";

/** A request a person reviews and decides, answering its review and the decision's outcome. */
export interface IssuerRequest<Review, Decision, Outcome> {
    /** Read the request as the person reviews it. */
    readonly review: () => Promise<Review>;
    /** Decide the request. */
    readonly decide: (decision: Decision) => Promise<Outcome>;
}

/** The issuer people sign in with, on devices by redirect or code and on pages by session. */
export class Issuer {
    /** The issuer's URL, the account package's oauth mount. */
    readonly url: string;
    /** The fetch calling the issuer. */
    readonly #fetch: Fetch;
    /** The environment the calls run in. */
    readonly #environment: Environment;
    /** The positions the caller's calls saw, which the issuer's answers add to. */
    readonly #bookmark: Bookmark;
    /** The issuer's metadata, read on first use. */
    readonly #metadata = new Once<schema.Infer<typeof IssuerMetadata>>();

    /** Call an issuer through a fetch, in an environment, keeping the positions it answers. */
    constructor(url: string, fetch: Fetch, environment: Environment, bookmark: Bookmark) {
        // store the issuer's URL, the fetch, the environment and the bookmark
        this.url = url.replace(/\/$/u, "");
        this.#fetch = fetch;
        this.#environment = environment;
        this.#bookmark = bookmark;
    }

    /** Read the universe's address from the issuer's metadata (RFC 8414 3). */
    async universe(): Promise<UniverseOrigin> {
        const { domains } = await this.#metadata.get(() => this.#discover());

        return new UniverseOrigin(new URL(this.url).origin, domains);
    }

    /** Read the universe's identifier from the issuer's metadata. */
    async universeId(): Promise<Identifier<"universe">> {
        return (await this.#metadata.get(() => this.#discover())).universe;
    }

    /** Fetch the issuer's metadata. */
    async #discover(): Promise<schema.Infer<typeof IssuerMetadata>> {
        // fetch the metadata below the issuer's URL
        const [path] = METADATA_PATHS;
        const response = await this.#send(new Request(`${this.url}${path}`));
        if (!response.ok) {
            throw AccountError.peer(
                "ISSUER",
                response.status,
                `could not read the issuer's metadata: status ${response.status}`,
            );
        }

        return IssuerMetadata.parse(await response.json());
    }

    /** Start a browser sign-in returning to a client's redirect, fresh for a step-up. */
    async authorize(
        clientId: string,
        redirect: string,
        state: string,
        scopes: readonly string[],
        now: number,
        stepUp?: StepUp,
    ): Promise<BrowserAuthorization> {
        // ask with the parameters in the address
        const { parameters, verifier } = await this.#authorization(
            clientId,
            redirect,
            state,
            scopes,
            stepUp,
        );
        const url = new URL(`${this.url}${AUTHORIZATION_PATH}`);
        url.search = new URLSearchParams(parameters).toString();

        return { url: url.href, verifier, expiresAt: now + BROWSER_MILLISECONDS };
    }

    /** Start a browser sign-in whose parameters the client signs and pushes (RFC 9126). */
    async authorizeSigned(
        clientId: string,
        redirect: string,
        state: string,
        scopes: readonly string[],
        now: number,
        sign: (parameters: Readonly<Record<string, string>>) => Promise<string>,
        stepUp?: StepUp,
    ): Promise<BrowserAuthorization> {
        // write the code flow's parameters
        const { parameters, verifier } = await this.#authorization(
            clientId,
            redirect,
            state,
            scopes,
            stepUp,
        );

        // push the signed request, as a grant's details outgrow a URL (RFC 9126)
        const response = await this.#post(PUSHED_AUTHORIZATION_PATH, {
            client_id: clientId,
            request: await sign(parameters),
        });
        if (!response.ok) {
            throw await TokenResponse.refusal(response, now);
        }
        const pushed = await Issuer.#read(response, PushedResponse);

        // send the browser with the pushed request's reference
        const url = new URL(`${this.url}${AUTHORIZATION_PATH}`);
        url.search = new URLSearchParams({
            client_id: clientId,
            request_uri: pushed.request_uri,
        }).toString();

        return {
            url: url.href,
            verifier,
            expiresAt: now + pushed.expires_in * SECOND_MILLISECONDS,
        };
    }

    /** Write a code flow's parameters and the PKCE verifier its S256 challenge commits to. */
    async #authorization(
        clientId: string,
        redirect: string,
        state: string,
        scopes: readonly string[],
        stepUp?: StepUp,
    ): Promise<{ readonly parameters: Record<string, string>; readonly verifier: string }> {
        const verifier = Pkce.verifier(this.#environment.random);
        const parameters = {
            response_type: "code",
            client_id: clientId,
            redirect_uri: redirect,
            state,
            scope: scopes.join(" "),
            resource: PackageId.resource(accountPackage.id),
            code_challenge: await Pkce.challenge(verifier, this.#environment.crypto),
            code_challenge_method: "S256",
            ...(stepUp === undefined ? {} : { acr_values: `aal${stepUp.assurance}` }),
            ...(stepUp?.maxAge === undefined
                ? {}
                : {
                      prompt: "login",
                      max_age: String(Math.floor(stepUp.maxAge / SECOND_MILLISECONDS)),
                  }),
        };

        return { parameters, verifier };
    }

    /** Redeem a redirect's authorization code for the person's tokens. */
    async redeem(
        clientId: string,
        code: string,
        verifier: string,
        redirect: string,
    ): Promise<SignedIn> {
        return this.#signedIn(await this.#code(clientId, code, verifier, redirect));
    }

    /** Post an authorization code with its verifier to the token endpoint (RFC 6749 4.1.3). */
    async #code(
        clientId: string,
        code: string,
        verifier: string,
        redirect: string,
    ): Promise<TokenResponse> {
        const response = await this.#post(TOKEN_PATH, {
            grant_type: "authorization_code",
            code,
            redirect_uri: redirect,
            client_id: clientId,
            code_verifier: verifier,
        });
        if (!response.ok) {
            throw await TokenResponse.refusal(response, this.#environment.clock.now());
        }

        return Issuer.#read(response, TokenResponse);
    }

    /** Mail a person a sign-in code. */
    async sendCode(email: string): Promise<void> {
        await this.#call(CODE_PATH, CodeSent, { email, type: "sign-in" });
    }

    /** Redeem a mailed code for a new client's tokens, signing a new person up with a sign-up. */
    async redeemCode(
        clientId: Identifier<"client">,
        email: string,
        code: string,
        signUp?: schema.Input<typeof SignUp>,
    ): Promise<SignedIn> {
        // post the code for the account package's resource, with a new person's sign-up
        const response = await this.#post(TOKEN_PATH, {
            grant_type: EMAIL_CODE,
            email,
            code,
            client_id: clientId,
            resource: PackageId.resource(accountPackage.id),
            ...(signUp === undefined
                ? {}
                : {
                      name: signUp.name,
                      handle: signUp.handle,
                      region_id: signUp.regionId,
                      time_zone: signUp.timeZone,
                      locale: signUp.locale,
                  }),
        });
        if (!response.ok) {
            throw await TokenResponse.refusal(response, this.#environment.clock.now());
        }

        return this.#signedIn(await Issuer.#read(response, TokenResponse));
    }

    /** Start a device sign-in of a client. */
    async device(clientId: Identifier<"client">, now: number): Promise<DeviceAuthorization> {
        // ask the issuer for the codes
        const response = await this.#post(DEVICE_AUTHORIZATION_PATH, {
            client_id: clientId,
            scope: DEVICE_SCOPES.join(" "),
            resource: PackageId.resource(accountPackage.id),
        });
        if (!response.ok) {
            throw AccountError.peer(
                "ISSUER",
                response.status,
                `could not get a device code from the issuer: status ${response.status}`,
            );
        }

        // show the page with the code filled in and poll with the device code
        const device = await Issuer.#read(response, DeviceResponse);

        return {
            url: device.verification_uri_complete ?? device.verification_uri,
            userCode: device.user_code,
            deviceCode: device.device_code,
            interval: (device.interval ?? DEVICE_INTERVAL_SECONDS) * SECOND_MILLISECONDS,
            expiresAt: now + device.expires_in * SECOND_MILLISECONDS,
        };
    }

    /** Poll a device code once. */
    async poll(clientId: Identifier<"client">, deviceCode: string): Promise<DevicePoll> {
        // take the granted tokens
        const response = await this.#post(TOKEN_PATH, {
            grant_type: DEVICE_CODE,
            device_code: deviceCode,
            client_id: clientId,
        });
        if (response.ok) {
            return {
                status: "granted",
                signedIn: this.#signedIn(await Issuer.#read(response, TokenResponse)),
            };
        }

        // wait while the person decides
        const body = await response.text();
        const { error } = await Issuer.#read(new Response(body, response), ErrorResponse);
        if (error === "authorization_pending") {
            return { status: "pending" };
        }
        // wait longer when asked to slow down
        else if (error === "slow_down") {
            return { status: "slow" };
        }
        // give up once the person refused or the code expired
        else if (error === "access_denied" || error === "expired_token") {
            return { status: "refused" };
        }
        // fail as the issuer refused on any other error
        else {
            throw await TokenResponse.refusal(
                new Response(body, response),
                this.#environment.clock.now(),
            );
        }
    }

    /** Refresh a client's tokens with its refresh token, repeatably with a successor it drew. */
    refresh(
        clientId: Identifier<"client">,
        refreshToken: string,
        successor?: Digest,
    ): Promise<TokenSet> {
        return this.#tokens({
            grant_type: "refresh_token",
            refresh_token: refreshToken,
            client_id: clientId,
            ...(successor === undefined ? {} : { successor }),
        });
    }

    /** Exchange a person's token for one of a package, in a space or under a grant (RFC 8693). */
    async exchange(
        subject: SubjectToken,
        audience: PackageId,
        bound: TokenBinding,
    ): Promise<{ readonly accessToken: string; readonly expiresAt: number }> {
        // post the person's token for the package's resource
        const response = await this.#post(TOKEN_PATH, {
            grant_type: TOKEN_EXCHANGE,
            subject_token: subject.token,
            subject_token_type: subject.type,
            resource: PackageId.resource(audience),
            ...(bound.partition === undefined ? {} : { partition: bound.partition }),
            ...(bound.subject === undefined ? {} : { subject: Subject.key(bound.subject) }),
            ...(bound.grants === undefined ? {} : { grants: bound.grants.join(" ") }),
            ...(bound.credential === undefined ? {} : { credential: bound.credential }),
            ...(bound.access === undefined ? {} : { access: bound.access }),
            ...(bound.requested === undefined
                ? {}
                : { authorization_details: JSON.stringify([bound.requested]) }),
        });
        if (!response.ok) {
            throw await TokenResponse.refusal(response, this.#environment.clock.now());
        }

        return TokenResponse.granted(
            await Issuer.#read(response, TokenResponse),
            this.#environment.clock.now(),
        );
    }

    /** List the regions a new person's account may store data in. */
    async regions(): Promise<Pick<Region, "code" | "name">[]> {
        const items = await this.accounts().region.findMany();

        return items.map(({ code, name }) => ({ code, name }));
    }

    /** Connect to the account package at the issuer, with an access token when given. */
    accounts(accessToken?: string) {
        return ObjectCollection.http(
            accountPackage,
            {
                url: PackageMount.url(new URL(this.url).origin, accountPackage.id),
                ...(accessToken === undefined
                    ? {}
                    : { headers: { authorization: `Bearer ${accessToken}` } }),
                fetch: this.#fetch,
            },
            this.#environment,
        );
    }

    /** Sign a person in with a mailed code, a second factor following where they set one. */
    async signIn(email: string, code: string): Promise<SignInStep> {
        const answer = await this.#call(CODE_SIGN_IN_PATH, CodeSignedIn, { email, otp: code });

        return answer.isFactorDue === true ? "second-factor" : "signed-in";
    }

    /** Start a sign-in through a provider, answering the provider's page the browser goes to. */
    async signInWith(provider: ProviderId, callback: string, refused: string): Promise<string> {
        const body = { provider, callbackURL: callback, errorCallbackURL: refused };
        const { url } = await this.#call(PROVIDER_SIGN_IN_PATH, ProviderRedirect, body);

        return url;
    }

    /** Sign a new person up with a mailed code and their profile. */
    async signUp(email: string, code: string, signUp: SignUp): Promise<void> {
        await this.#call(CODE_SIGN_IN_PATH, schema.unknown(), { email, otp: code, ...signUp });
    }

    /** Sign the browser's person out, ending its session, and list the origins it signed in to. */
    async signOut(): Promise<readonly string[]> {
        const answer = schema.looseObject({ origins: schema.array(schema.url()) });
        const { origins } = await this.#call(SIGN_OUT_PATH, answer, {});

        return origins;
    }

    /** Begin a new factor of the browser's person. */
    async enroll(kind: FactorStart["kind"]): Promise<FactorStart> {
        return await this.#call(FACTOR_ENROLLMENT_PATH, FactorStart, { kind });
    }

    /** Add the begun factor by its first answer, answering the codes issued with a first one. */
    async addFactor(
        title: string,
        answer: FactorRegistration,
    ): Promise<readonly string[] | undefined> {
        const added = await this.#call(FACTOR_PATH, FactorOutcome, { title, answer });

        return added.recoveryCodes;
    }

    /** Replace the browser's person's recovery codes, answering the new ones. */
    async renewRecoveryCodes(): Promise<readonly string[]> {
        const { recoveryCodes } = await this.#call(RECOVERY_CODES_PATH, FactorOutcome, {});

        return present(recoveryCodes, "the new recovery codes");
    }

    /** Ask for a passkey's answer. */
    async requestPasskey(): Promise<schema.Infer<typeof PasskeyChallenge>> {
        return await this.#call(FACTOR_REQUEST_PATH, PasskeyChallenge, {});
    }

    /** Confirm the person of a session or sign-in by a factor or a recovery code. */
    async verify(answer: FactorAnswer | EmailAnswer): Promise<void> {
        await this.#call(FACTOR_VERIFICATION_PATH, schema.unknown(), answer);
    }

    /** Read the person the browser's session signs in, undefined for a signed-out browser. */
    async person(): Promise<
        { readonly id: Identifier<"user">; readonly email: string } | undefined
    > {
        const user = (await this.#call(SESSION_PATH, SessionUser))?.user;

        return user === undefined ? undefined : { id: user.id, email: user.email };
    }

    /** Open an application's stored authorization request, which a consent page decides. */
    authorization(
        requestUri: string,
    ): IssuerRequest<AuthorizationRequestReview, ConsentDecision, AuthorizationRequestOutcome> {
        const query = new URLSearchParams({ request_uri: requestUri });

        return {
            review: async () =>
                await this.#call(
                    `${AUTHORIZATION_REQUEST_PATH}?${query}`,
                    AuthorizationRequestReview,
                ),
            decide: async (decision) =>
                await this.#call(AUTHORIZATION_REQUEST_PATH, AuthorizationRequestOutcome, {
                    requestUri,
                    decision,
                }),
        };
    }

    /** Open the verification of a device's pending sign-in by the code it shows (RFC 8628). */
    verification(
        userCode: string,
    ): IssuerRequest<DeviceRequestReview, DeviceRequestDecision["decision"], DeviceRequestOutcome> {
        const query = new URLSearchParams({ user_code: userCode });

        return {
            review: async () =>
                await this.#call(`${DEVICE_REQUEST_PATH}?${query}`, DeviceRequestReview),
            decide: async (decision) =>
                await this.#call(DEVICE_REQUEST_PATH, DeviceRequestOutcome, { userCode, decision }),
        };
    }

    /** Open an approval in a space, which an approval view decides. */
    approval(
        asked: ApprovalRequest,
    ): IssuerRequest<
        ApprovalRequestReview,
        ApprovalRequestDecision["decision"],
        ApprovalRequestOutcome
    > {
        const query = new URLSearchParams(asked);

        return {
            review: async () =>
                await this.#call(`${APPROVAL_REQUEST_PATH}?${query}`, ApprovalRequestReview),
            decide: async (decision) =>
                await this.#call(APPROVAL_REQUEST_PATH, ApprovalRequestOutcome, {
                    ...asked,
                    decision,
                }),
        };
    }

    /** Read where the signed-in person's Home answers, starting while no machine serves it. */
    async home(): Promise<HomeLocation> {
        return await this.#call(HOME_LOCATION_PATH, HomeLocation);
    }

    /** Wait until a machine serves the signed-in person's Home, starting once the time is up. */
    async waitHome(): Promise<HomeLocation> {
        return await this.#call(`${HOME_LOCATION_PATH}?${HOME_WAIT}=true`, HomeLocation);
    }

    /** Read whose emails the token of an email stops. */
    async emails(token: string): Promise<StopReview> {
        return await this.#call(`${STOP_PATH}?${new URLSearchParams({ token })}`, StopReview);
    }

    /** Stop the emails the token of an email stops. */
    async stop(token: string): Promise<StopReview> {
        return await this.#call(`${STOP_PATH}?${new URLSearchParams({ token })}`, StopReview, {});
    }

    /** Read whether a handle is free to take. */
    async handle(handle: string): Promise<HandleCheck> {
        const query = new URLSearchParams({ handle });

        return await this.#call(`${HANDLE_CHECK_PATH}?${query}`, HandleCheck);
    }

    /** List the providers people sign in through. */
    async providers(): Promise<readonly ProviderId[]> {
        return (await this.#call(SIGN_IN_PROVIDERS_PATH, SignInProviders)).providers;
    }

    /** Write where a sign-in continues: the stored request, the page that sent it, else Home. */
    continuation(query: URLSearchParams): string {
        // continue a stored authorization request at the authorization endpoint
        const clientId = query.get("client_id");
        const requestUri = query.get("request_uri");
        if (clientId !== null && requestUri !== null) {
            const request = new URLSearchParams({ client_id: clientId, request_uri: requestUri });

            return `${this.url}${AUTHORIZATION_PATH}?${request}`;
        }

        // return to the page that sent the person, else to their Home, where the issuer sends them
        const callback = query.get("callbackURL");

        return callback === null ? `${this.url}${HOME_LOCATION_PATH}` : Issuer.#samePath(callback);
    }

    /** Call a session endpoint with JSON, refusing as the issuer refused. */
    async #call<Definition extends schema.Schema>(
        path: string,
        definition: Definition,
        body?: object,
    ): Promise<schema.Infer<Definition>> {
        // send JSON with the browser's session, omitting content-type on GET to avoid preflight
        const headers: Record<string, string> =
            body === undefined
                ? { accept: "application/json" }
                : { "content-type": "application/json", accept: "application/json" };
        const response = await this.#send(
            new Request(`${this.url}${path}`, {
                method: body === undefined ? "GET" : "POST",
                headers,
                credentials: "include",
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            }),
        );

        // raise a refusal as the failure the issuer declared
        if (!response.ok) {
            throw Failure.error(await Failure.read(response));
        }
        const answer: unknown = response.status === 204 ? null : await response.json();

        return definition.parse(answer);
    }

    /** Read a path on the page's own origin, refusing any other origin or scheme. */
    static #samePath(link: string): string {
        // resolve it against a placeholder origin, which only a path keeps
        const resolved = new URL(link, SAME_ORIGIN);
        if (resolved.origin !== SAME_ORIGIN || !link.startsWith("/") || link.startsWith("//")) {
            throw new TypeError(
                `callbackURL '${link}' is invalid: it must be a path on this origin`,
            );
        }

        return `${resolved.pathname}${resolved.search}${resolved.hash}`;
    }

    /** Post a token request, refusing a refused one as the issuer refused it. */
    async #tokens(form: Readonly<Record<string, string>>): Promise<TokenSet> {
        const response = await this.#post(TOKEN_PATH, form);
        if (!response.ok) {
            throw await TokenResponse.refusal(response, this.#environment.clock.now());
        }

        return this.#granted(await Issuer.#read(response, TokenResponse));
    }

    /** Read granted tokens, refusing a grant without a refresh token. */
    #granted(tokens: TokenResponse): TokenSet {
        const now = this.#environment.clock.now();

        return {
            ...TokenResponse.granted(tokens, now),
            refreshToken: tokens.refresh_token ?? null,
        };
    }

    /** Read a sign-in's tokens and the person of its ID token. */
    #signedIn(granted: TokenResponse): SignedIn {
        return { tokens: this.#granted(granted), userId: Issuer.#subject(granted) };
    }

    /** Read the person of a token response's ID token. */
    static #subject(granted: TokenResponse): Identifier<"user"> {
        // refuse a sign-in without an ID token
        if (granted.id_token === undefined) {
            throw AccountError.of(
                "ISSUER_UNREACHABLE",
                "could not read an ID token from the issuer",
            );
        }

        // refuse an ID token without a payload
        const [, payload] = granted.id_token.split(".");
        if (payload === undefined) {
            throw AccountError.of("ISSUER_UNREACHABLE", "could not parse the issuer's ID token");
        }

        // read the person from its claims, trusted as the token endpoint's answer (OIDC Core 3.1.3.7)
        const claims = new TextDecoder().decode(
            Uint8Array.fromBase64(payload, { alphabet: "base64url" }),
        );
        const { sub } = IdToken.parse(JSON.parse(claims));

        return sub;
    }

    /** Post a form to one of the issuer's endpoints, keeping the position it answers. */
    async #post(path: string, form: Readonly<Record<string, string>>): Promise<Response> {
        // post the form, then keep each position the answer reports
        const response = await this.#send(
            new Request(`${this.url}${path}`, {
                method: "POST",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                body: new URLSearchParams(form),
            }),
        );
        for (const watermark of Bookmark.parse(response.headers.get(BOOKMARK_HEADER)).watermarks) {
            this.#bookmark.observe(watermark);
        }

        return response;
    }

    /** Send a request to the issuer, failing once it does not answer in time. */
    async #send(request: Request): Promise<Response> {
        const signal = this.#environment.clock.timeout(ANSWER_TIMEOUT_MILLISECONDS);
        try {
            return await this.#fetch(new Request(request, { signal }));
        } catch (error) {
            // rethrow a failure that came before the time was up
            if (!Deadline.isPassed(signal)) {
                throw error;
            }

            const seconds = ANSWER_TIMEOUT_MILLISECONDS / SECOND_MILLISECONDS;
            throw AccountError.of(
                "ISSUER_UNREACHABLE",
                `could not reach '${this.url}': it did not answer within ${seconds} seconds`,
                { cause: error },
            );
        }
    }

    /** Read an issuer's JSON answer, failing as a bad gateway on a malformed answer. */
    static async #read<Definition extends schema.Schema>(
        response: Response,
        definition: Definition,
    ): Promise<schema.Infer<Definition>> {
        // parse the body as JSON
        const body = await response.text();
        let value: unknown;
        try {
            value = JSON.parse(body);
        } catch (error) {
            if (!(error instanceof SyntaxError)) {
                throw error;
            }
        }

        // answer a bad gateway for a value outside the schema
        const parsed = definition.safeParse(value);
        if (!parsed.success) {
            throw AccountError.of(
                "ISSUER_UNREACHABLE",
                `could not read the issuer's answer: status ${response.status}`,
            );
        }

        return parsed.data;
    }
}
