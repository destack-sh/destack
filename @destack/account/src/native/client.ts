import { type AssuranceDenial, principal, type StepUp } from "@destack/access";
import type { DeviceClient } from "@destack/object/device";
import { Digest, Identifier, schema, Uuid } from "@destack/schema";
import { Scope } from "@destack/sync";
import { abortable, Once } from "@destack/environment";
import { client, type ClientRegistration } from "../object/client.ts";
import {
    DEVICE_SCOPES,
    type DeviceAuthorization,
    type DevicePoll,
    type Issuer,
    type SignedIn,
    TokenSet,
} from "../client/issuer.ts";
import type { MachineKey } from "../client/machine-key.ts";
import { type Login, login, type LoginCredential } from "./login.ts";
import { TokenCache } from "@destack/access/token";
import type { ClientKey } from "./client-key.ts";
import type { Keychain } from "@destack/identity";
import type { SignUp } from "../authentication/sign-up.ts";
import type { Environment, Listener, Server } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import { Credential } from "../credential/credential.ts";
import { AccountError } from "../error/error.ts";
import { OAuthError } from "../authentication/token.ts";

/** The keychain service storing the refresh tokens of the clients on a computer, by client. */
export const SESSIONS = "app.destack.login";

/** The loopback path a browser sign-in returns to (RFC 8252 7.3). */
const REDIRECT_PATH = "/callback";

/** The loopback address the redirect listens on (RFC 8252 7.3). */
const LOOPBACK = "127.0.0.1";

/** How much longer each slow down makes a device flow wait: five seconds (RFC 8628 3.5). */
const SLOW_DOWN_MILLISECONDS = 5000;

/** The issuer's refusals of a refresh that end its login (RFC 6749 5.2). */
const ENDING_REFUSALS = ["GRANT_INVALID", "CLIENT_UNAUTHENTICATED"] as const;

/** The refresh token of a client as the keychain stores it. */
const refreshSecretSchema = schema.object({
    /** The token that renews. */
    token: schema.string().min(1),
    /** The next token, drawn before a renewal asks for it. */
    next: schema.string().min(1).exactOptional(),
});
/** The refresh token of a client as the keychain stores it. */
type RefreshSecret = schema.Infer<typeof refreshSecretSchema>;

/** The refresh token of a client as the keychain stores it. */
const RefreshSecret = {
    /** Read a stored secret, one stored as the token alone among them. */
    read(stored: string): RefreshSecret {
        return stored.startsWith("{")
            ? refreshSecretSchema.parse(JSON.parse(stored))
            : { token: stored };
    },
};

/** The local logins of a native device, which its sign-ins write. */
export type LoginClient = DeviceClient<{ readonly login: typeof login }>;

/** What a native device signs people in with. */
export interface NativeClientOptions {
    /** The issuer people sign in with. */
    readonly issuer: Issuer;
    /** The keychain storing the refresh tokens of the clients sign-ins register, by client. */
    readonly sessions: Keychain;
    /** The keys of the clients sign-ins register, proving them to this computer's machine. */
    readonly keys: ClientKey;
    /** The native device's local logins. */
    readonly logins: LoginClient;
    /** The clock sign-ins are timed by and the server their redirects listen on. */
    readonly environment: Environment<"server">;
    /** Read the computer's machine, whose removal ends its logins. */
    readonly machine: () => Promise<Identifier<"machine">>;
    /** Read the key of the computer's machine, absent before the machine enrolled. */
    readonly identity: () => Promise<Pick<MachineKey, "request"> | undefined>;
    /** What the client a sign-in registers in the person's account reports about itself. */
    readonly client: Omit<ClientRegistration, "id"> & {
        /** The processor architecture, such as arm64. */
        readonly architecture: string;
        /** The version of the distribution registering the client. */
        readonly version: string;
    };
}

/** A device sign-in in progress. */
export interface DeviceSignIn {
    /** The page the person opens. */
    readonly url: string;
    /** The code the person enters there. */
    readonly userCode: string;
    /** Poll the issuer once, and return the delay before the next poll or the granted login. */
    readonly poll: () => Promise<number | Login["row"]>;
}

/** An email sign-in in progress: a code mailed to the person. */
export interface EmailSignIn {
    /** The email the code was mailed to. */
    readonly email: string;
    /** Sign the person in with the mailed code. */
    readonly verify: (code: string) => Promise<Login["row"]>;
}

/** Sign people in on a native device and act with the credentials its keychain stores. */
export class NativeClient implements LoginCredential {
    /** What the client signs people in with. */
    readonly #options: NativeClientOptions;
    /** The scope that times the client's refreshes. */
    readonly #scope: TelemetryScope;
    /** The access tokens of each login, by login. */
    readonly #tokens = new Map<string, TokenCache>();
    /** The revocation of each client that signs in here, by client, read from the logins once. */
    readonly #revocations = new Once<Map<string, AbortController>>();

    /** Sign people in with an issuer, the keychain's refresh tokens and the client's logins. */
    constructor(options: NativeClientOptions) {
        this.#options = options;
        this.#scope = TelemetryScope.of(import.meta.destack.package, options.environment.telemetry);
    }

    /** Sign a person in through the browser with PKCE and a loopback redirect. */
    async browser(
        open: (url: string) => Promise<void>,
        stepUp?: StepUp | AssuranceDenial,
        signal?: AbortSignal,
    ): Promise<Login["row"]> {
        // listen for the redirect on a free loopback port
        const { issuer, environment } = this.#options;
        const { clock } = environment;
        await using redirect = LoopbackRedirect.listen(environment.server);

        // create a new client
        const clientId = Identifier.create("client", environment);
        const state = Uuid.v4(environment.random);

        // read the refused call, and the key that signs the request for a step-up
        const denial =
            stepUp !== undefined && "permission" in stepUp
                ? {
                      permission: stepUp.permission,
                      scope: stepUp.scope,
                      objectId: stepUp.objectId,
                  }
                : undefined;
        const identity = stepUp === undefined ? undefined : await this.#options.identity();

        // send the person to the issuer as the new client, and fail once the browser cannot open
        const asked = [clientId, redirect.url, state, DEVICE_SCOPES, clock.now()] as const;
        const authorization =
            identity === undefined
                ? await issuer.authorize(...asked, stepUp)
                : await issuer.authorizeSigned(
                      ...asked,
                      (parameters) =>
                          identity.request(issuer.url, {
                              ...parameters,
                              ...(denial === undefined ? {} : { denial }),
                          }),
                      stepUp,
                  );
        const browserFailure = new AbortController();
        const opening = open(authorization.url);
        opening.catch((error: unknown) => browserFailure.abort(error));

        // wait for the browser to return with this sign-in's state until it expires
        const stop = AbortSignal.any([
            clock.timeout(Math.max(0, authorization.expiresAt - clock.now())),
            browserFailure.signal,
            ...(signal === undefined ? [] : [signal]),
        ]);
        const callback = await redirect.receive(state, stop);

        // end a sign-in the person denied
        const code = callback.url.searchParams.get("code");
        if (callback.url.searchParams.get("error") === "access_denied") {
            callback.answer(200, "Denied. You can close this window.");
            await opening;
            throw AccountError.of(
                "SIGN_IN_DENIED",
                "sign-in is forbidden: the person denied it in the browser",
            );
        }
        // fail a refused sign-in or one another issuer answers
        else if (code === null || callback.url.searchParams.get("iss") !== issuer.url) {
            callback.answer(400, "Sign-in failed. Start it again from Destack.");
            await opening;
            throw AccountError.of(
                "SIGN_IN_UNAUTHENTICATED",
                "authentication required: the sign-in did not complete",
            );
        }

        // redeem the code for the client's tokens and sign the person in
        try {
            const signedIn = await issuer.redeem(
                clientId,
                code,
                authorization.verifier,
                redirect.url,
            );
            const result = await this.#complete(clientId, signedIn);
            callback.answer(200, "Signed in. You can close this window.");
            await opening;

            return result;
        } catch (error) {
            callback.answer(400, "Sign-in failed. Start it again from Destack.");
            throw error;
        }
    }

    /** Sign a person in with a device code. */
    async device(
        show: (started: Pick<DeviceSignIn, "url" | "userCode">) => Promise<void>,
        signal?: AbortSignal,
    ): Promise<Login["row"]> {
        // show the code
        const deviceSignIn = await this.startDevice();
        await show(deviceSignIn);

        // poll at the issuer's pace until it answers
        for (;;) {
            // return the login once granted
            const result = await deviceSignIn.poll();
            if (typeof result !== "number") {
                return result;
            }

            // wait the delay the poll returned
            await this.#options.environment.clock.sleep(result, signal);
        }
    }

    /** Start a device sign-in of a new client, polled once at a time. */
    async startDevice(): Promise<DeviceSignIn> {
        // ask the issuer for the codes
        const clientId = Identifier.create("client", this.#options.environment);
        const authorization = await this.#options.issuer.device(
            clientId,
            this.#options.environment.clock.now(),
        );

        // poll at the issuer's pace, slowing down when asked
        let interval = authorization.interval;
        const poll = async (): Promise<number | Login["row"]> => {
            // sign the person in once granted
            const result = await this.#poll(clientId, authorization);
            if (result.status === "granted") {
                return this.#complete(clientId, result.signedIn);
            }
            // wait while the person decides
            else if (result.status === "pending") {
                return interval;
            }
            // wait longer after each slow down
            else if (result.status === "slow") {
                interval += SLOW_DOWN_MILLISECONDS;

                return interval;
            }
            // fail a refused or expired sign-in
            else {
                throw AccountError.of(
                    "SIGN_IN_UNAUTHENTICATED",
                    "authentication required: the sign-in did not complete",
                );
            }
        };

        return { url: authorization.url, userCode: authorization.userCode, poll };
    }

    /** Sign a person in with a code mailed to their email, or sign a new person up. */
    async email(
        email: string,
        ask: (started: EmailSignIn) => Promise<string>,
        signUp?: schema.Input<typeof SignUp>,
    ): Promise<Login["row"]> {
        const started = await this.startEmail(email, signUp);

        return started.verify(await ask(started));
    }

    /** Start an email sign-in of a new client: mail the person a code. */
    async startEmail(email: string, signUp?: schema.Input<typeof SignUp>): Promise<EmailSignIn> {
        // mail the code
        const { issuer } = this.#options;
        await issuer.sendCode(email);

        // redeem the code as a new client and sign the person in
        const clientId = Identifier.create("client", this.#options.environment);
        const verify = async (code: string) =>
            this.#complete(clientId, await issuer.redeemCode(clientId, email, code, signUp));

        return { email, verify };
    }

    /** Read the cache of a login's access tokens. */
    tokens(row: Login["row"]): TokenCache {
        // reuse the login's cache, else start it
        const known = this.#tokens.get(row.id);
        if (known !== undefined) {
            return known;
        }
        const tokens = new TokenCache();
        this.#tokens.set(row.id, tokens);

        return tokens;
    }

    /** Refresh a login's account token, storing the next refresh token. */
    issue(signedIn: Login): Promise<string> {
        return this.#scope.span("destack.login.refresh", {}, () => this.#refresh(signedIn));
    }

    /** Refresh a login's account token through the client it has now. */
    async #refresh(signedIn: Login): Promise<string> {
        // take the token its client renews
        const clientId = await this.#clientOf(signedIn.row);
        const renewed =
            clientId === undefined ? undefined : await this.#renew(signedIn.user.issuer, clientId);
        if (typeof renewed === "string") {
            return renewed;
        }

        // refresh again through the client another sign-in gave the login meanwhile
        if ((await this.#clientOf(signedIn.row)) !== clientId) {
            return await this.#refresh(signedIn);
        }
        // refuse a signed-out person
        else if (clientId === undefined || renewed === undefined) {
            throw AccountError.of(
                "SESSION_UNAUTHENTICATED",
                "authentication required: the person signed out",
            );
        }
        // end the login, as OAuth clients sign out on invalid_grant and invalid_client
        else {
            await this.end(clientId);
            throw NativeClient.#refusal(renewed);
        }
    }

    /** Refresh every login here, which ends each one the issuer refuses. */
    async refresh(): Promise<void> {
        const { issuer, logins } = this.#options;
        const rows = await logins.login.findMany({ where: { status: "authenticated" } });
        for (const row of rows) {
            const clientId = client.identifier(row.client.id);
            if (typeof (await this.#renew(issuer, clientId)) !== "string") {
                await this.end(clientId);
            }
        }
    }

    /** End the login of a client here that the issuer revoked, unless another sign-in took it. */
    async end(clientId: Identifier<"client">): Promise<void> {
        // find the client's login
        const { logins, sessions } = this.#options;
        const row = await logins.login.findFirst({ where: { client: { id: clientId } } });
        if (row === undefined || row.status !== "authenticated") {
            return;
        }

        // wait for a sign-in of the person
        await using _lock = await sessions.lock(row.subject.id);

        // end the login of the client alone
        if ((await this.#clientOf(row)) === clientId) {
            await logins.login.update({ id: row.id, status: "reauthentication" });
            this.#tokens.get(row.id)?.clear();
            await this.#revoke(clientId);
        }
    }

    /** Read the signal that aborts once a client is revoked here, absent for a client elsewhere. */
    async revocation(clientId: Identifier<"client">): Promise<AbortSignal | undefined> {
        const revocations = await this.#load();

        return revocations.get(clientId)?.signal;
    }

    /** Revoke a client here, ending the calls and streams of its login. */
    async #revoke(clientId: Identifier<"client">): Promise<void> {
        const revocations = await this.#load();
        revocations.get(clientId)?.abort(NativeClient.#refusal());
    }

    /** Read the revocation of each client here, aborted for a login that ended. */
    #load(): Promise<Map<string, AbortController>> {
        return this.#revocations.get(async () => {
            // read the logins, which this client alone writes
            const rows = await this.#options.logins.login.findMany();

            return new Map(
                rows.map((row) => {
                    // abort the revocation of a login that ended
                    const revocation = new AbortController();
                    if (row.status !== "authenticated") {
                        revocation.abort(NativeClient.#refusal());
                    }

                    return [row.client.id, revocation] as const;
                }),
            );
        });
    }

    /** Build the refusal of a login that ended. */
    static #refusal(cause?: Error): Error {
        return AccountError.of(
            "SESSION_UNAUTHENTICATED",
            "authentication required: the login ended",
            ...(cause === undefined ? [] : [{ cause }]),
        );
    }

    /** Renew a client's tokens, or return the refusal that ends it, absent without a token. */
    async #renew(
        issuer: Issuer,
        clientId: Identifier<"client">,
    ): Promise<string | Error | undefined> {
        // spend each refresh token once, one renewal of the client at a time
        const { sessions, environment } = this.#options;
        await using _lock = await sessions.lock(clientId);
        const stored = await sessions.load(clientId);
        if (stored === undefined) {
            return undefined;
        }

        // store the next token before asking, as a lost answer has the same request sent again
        const { token, next = (await Credential.create("refresh-token", environment)).secret } =
            RefreshSecret.read(stored);
        const renewing = JSON.stringify({ token, next } satisfies RefreshSecret);
        if (!(await sessions.saveIf(clientId, stored, renewing))) {
            return undefined;
        }

        // refresh, failing on anything but a refusal that ends the login
        const successor = await Digest.of(next, environment.crypto);
        const refreshing = issuer.refresh(clientId, token, successor);
        const refreshed = await refreshing.catch((error: unknown) => {
            if (isEnding(error)) {
                return error;
            }
            throw error;
        });

        // forget a refused token
        if (refreshed instanceof Error) {
            await sessions.remove(clientId);

            return refreshed;
        }

        // go on with the next token, unless a sign-out forgot the client meanwhile
        const renewed = JSON.stringify({ token: next } satisfies RefreshSecret);
        await sessions.saveIf(clientId, renewing, renewed);

        return refreshed.accessToken;
    }

    /** Prove a login's client with its private key. */
    async prove(person: Login): Promise<string> {
        // refuse a signed-out person
        const { keys, logins } = this.#options;
        const current = await logins.login.findFirst({ where: { id: person.row.id } });
        if (current === undefined) {
            throw AccountError.of(
                "SESSION_UNAUTHENTICATED",
                "authentication required: the person signed out",
            );
        }
        // refuse a login that ended
        else if (current.status !== "authenticated") {
            throw NativeClient.#refusal();
        }

        return await keys.prove(client.identifier(current.client.id));
    }

    /** Verify a proof of a client this computer registered, returning the client. */
    verify(proof: string): Promise<Identifier<"client">> {
        return this.#options.keys.verify(proof);
    }

    /** Forget a person whose client was withdrawn: their refresh token, key and login here. */
    async forget(current: Login["row"]): Promise<void> {
        // wait for a sign-in of the person
        const { sessions, keys, logins } = this.#options;
        await using _lock = await sessions.lock(current.subject.id);

        // forget the client's refresh token and key
        const clientId = client.identifier(current.client.id);
        await sessions.remove(clientId);
        await keys.forget(clientId);
        await this.#revoke(clientId);

        // remove the login, unless another sign-in took it
        if ((await this.#clientOf(current)) === clientId) {
            await logins.login.delete({ id: current.id });
            this.#tokens.delete(current.id);
        }
    }

    /** Read the client of a login now, which each sign-in replaces, absent once signed out. */
    async #clientOf(row: Pick<Login["row"], "id">): Promise<Identifier<"client"> | undefined> {
        const current = await this.#options.logins.login.findFirst({ where: { id: row.id } });

        return current === undefined ? undefined : client.identifier(current.client.id);
    }

    /** Poll a device code once, and refuse an expired code. */
    #poll(clientId: Identifier<"client">, authorization: DeviceAuthorization): Promise<DevicePoll> {
        // refuse an expired code
        if (authorization.expiresAt <= this.#options.environment.clock.now()) {
            return Promise.resolve({ status: "refused" });
        }

        return this.#options.issuer.poll(clientId, authorization.deviceCode);
    }

    /** Sign in the person a new client's tokens act for, replacing their earlier client here. */
    async #complete(clientId: Identifier<"client">, signedIn: SignedIn): Promise<Login["row"]> {
        // read the ID token's person, and their name as they read it
        const { issuer, sessions, keys, logins } = this.#options;
        const { tokens, userId: sub } = signedIn;
        const accounts = issuer.accounts(tokens.accessToken);
        const { name } = await accounts.user.get(principal.user.reference(Scope.universe.id, sub));
        const person = {
            issuer: issuer.url,
            subject: principal.user.reference(Scope.universe.id, sub),
        };

        // report the client's details
        await this.#describe(accounts, sub, clientId);

        // store the client's refresh token and key before the login has the client
        await using _lock = await sessions.lock(sub);
        const issued = { token: TokenSet.refreshToken(tokens) } satisfies RefreshSecret;
        await sessions.save(clientId, JSON.stringify(issued));
        await keys.generate(clientId);

        // let the client be revoked
        const revocations = await this.#load();
        revocations.set(clientId, new AbortController());

        // give the login the client, and forget the access tokens of an earlier one
        const existing = await logins.login.findFirst({
            where: { issuer: person.issuer, subject: person.subject },
        });
        const row = await this.#upsert(existing, {
            issuer: person.issuer,
            subject: person.subject,
            name,
            status: "authenticated",
            client: principal.client.reference(Scope.universe.id, clientId),
        });
        this.#tokens.get(row.id)?.clear();

        // forget the client an earlier sign-in here registered, reporting a failure to withdraw it
        if (existing !== undefined && existing.client.id !== clientId) {
            const withdrawn = client.identifier(existing.client.id);
            await sessions.remove(withdrawn);
            await keys.forget(withdrawn);
            await this.#revoke(withdrawn);
            await this.#withdraw(accounts, sub, withdrawn).catch((error: unknown) => {
                this.#scope.captureException(error, { level: "error" });
            });
        }

        return row;
    }

    /** Report the client's details the issuer registered it without. */
    async #describe(
        accounts: ReturnType<Issuer["accounts"]>,
        userId: Identifier<"user">,
        clientId: Identifier<"client">,
    ): Promise<void> {
        const { client: described } = this.#options;
        await accounts.client.update({
            scope: userId,
            id: clientId,
            name: described.name,
            ...(described.platform === undefined ? {} : { platform: described.platform }),
            architecture: described.architecture,
            version: described.version,
            machine: principal.machine.reference(Scope.universe.id, await this.#options.machine()),
        });
    }

    /** Withdraw a client an earlier sign-in registered, unless the person withdrew it already. */
    async #withdraw(
        accounts: ReturnType<Issuer["accounts"]>,
        userId: Identifier<"user">,
        clientId: Identifier<"client">,
    ): Promise<void> {
        const registered = await accounts.client.get(client.reference(userId, clientId));
        if (registered.revokedAt === null) {
            await accounts.client.revoke({
                scope: userId,
                id: clientId,
            });
        }
    }

    /** Create the person's login, or update the one an earlier sign-in wrote. */
    async #upsert(
        existing: Login["row"] | undefined,
        fields: Pick<Login["row"], "issuer" | "subject" | "name" | "status" | "client">,
    ): Promise<Login["row"]> {
        // update it or create the first
        const { logins } = this.#options;
        const { issuer, subject, ...changed } = fields;
        const mutation =
            existing === undefined
                ? logins.login.create({ issuer, subject, ...changed })
                : logins.login.update({ id: existing.id, ...changed });
        await mutation;

        // read the login as clients read it
        const { id } = await mutation.predicted;
        const row = await logins.login.findFirst({ where: { id } });
        if (row === undefined) {
            throw AccountError.of("LOGIN_BROKEN", `the sign-in did not write login '${id}'`);
        }

        return row;
    }
}

/** Report whether an issuer's refusal ends a login. */
function isEnding(error: unknown): error is Error {
    return ENDING_REFUSALS.some((code) => OAuthError.is(error, code));
}

/** A browser returning to the loopback redirect, answered once its sign-in settles. */
interface Callback {
    /** The redirect's URL with its query. */
    readonly url: URL;
    /** Answer the browser with a short page. */
    readonly answer: (status: number, text: string) => void;
}

/** A loopback listener receiving one browser sign-in's redirect (RFC 8252 7.3). */
class LoopbackRedirect implements AsyncDisposable {
    /** The redirect URL the issuer returns the browser to. */
    readonly url: string;
    /** The listener the server opened. */
    readonly #listener: Listener;
    /** The returned browsers that wait to be taken. */
    readonly #callbacks: Callback[] = [];
    /** Wake a waiting receive once a browser returns. */
    #wake: (() => void) | undefined;

    /** Listen on a free loopback port, taking each request to the redirect. */
    private constructor(server: Server) {
        this.#listener = server.http<never>({
            hostname: LOOPBACK,
            port: 0,
            fetch: (request) => this.#take(request),
        });
        this.url = `http://${LOOPBACK}:${this.#listener.url.port}${REDIRECT_PATH}`;
    }

    /** Listen on a free loopback port. */
    static listen(server: Server): LoopbackRedirect {
        return new LoopbackRedirect(server);
    }

    /** Wait for the browser with a sign-in's state until a signal aborts, and turn others away. */
    async receive(state: string, signal: AbortSignal): Promise<Callback> {
        for (;;) {
            // take a browser with the state
            const callback = this.#callbacks.shift();
            if (callback !== undefined && callback.url.searchParams.get("state") === state) {
                return callback;
            }
            // turn away a browser with another state
            else if (callback !== undefined) {
                callback.answer(400, "No sign-in waits for this page.");
                continue;
            }

            // wait for the next browser or the end
            signal.throwIfAborted();
            const next = Promise.withResolvers<void>();
            this.#wake = next.resolve;
            await abortable(next.promise, signal);
        }
    }

    /** Take a request at the redirect path, answering any other with not found. */
    #take(request: Request): Promise<Response> {
        // answer another path at once
        const url = new URL(request.url);
        if (url.pathname !== REDIRECT_PATH) {
            return Promise.resolve(answer(404, "No sign-in waits for this page."));
        }

        // queue it for the waiting sign-in, which answers once at most
        const answered = Promise.withResolvers<Response>();
        this.#callbacks.push({
            url,
            answer: (status, text) => answered.resolve(answer(status, text)),
        });
        this.#wake?.();

        return answered.promise;
    }

    /** Answer the browsers still waiting and stop listening. */
    async [Symbol.asyncDispose](): Promise<void> {
        // turn away the browsers still waiting
        for (const callback of this.#callbacks.splice(0)) {
            callback.answer(400, "No sign-in waits for this page.");
        }

        // stop listening once the answers are sent
        await this.#listener.stop();
    }
}

/** Answer a browser with a short plain page. */
function answer(status: number, text: string): Response {
    return new Response(text, {
        status,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
}
