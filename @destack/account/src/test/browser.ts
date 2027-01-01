import type { Environment } from "@destack/environment";
import type { Simulation } from "@destack/environment/simulation";
import type { Fetch } from "@destack/object";
import {
    Bookmark,
    ObjectCollection,
    type ObjectClient,
    type ObjectsOf,
} from "@destack/object/client";
import { PackageMount } from "@destack/object";
import accountPackage from "../package.ts";
import { present, schema } from "@destack/schema";
import { AUTHORIZATION_REQUEST_PATH, DEVICE_REQUEST_PATH } from "../authentication/path.ts";
import type { SignUp } from "../authentication/sign-up.ts";
import { UniverseOrigin } from "../address/address.ts";
import { Issuer } from "../client/issuer.ts";
import { authenticatorCode } from "./authenticator.ts";
import { requestCode } from "./code.ts";

/** The redirects a browser follows at most, the Fetch standard's limit. */
const REDIRECTS = 20;

/** A decided request: where the browser goes next. */
const Decided = schema.object({ location: schema.string() });

/** Retain browser cookies across real authentication HTTP requests. */
export class TestBrowser {
    /** The URL the browser's paths are relative to: the issuer's pages and endpoints. */
    readonly base: string;
    /** Send a request to the served origin. */
    readonly send: Fetch;
    /** The languages the browser asks for, as its Accept-Language header. */
    readonly language: string;
    /** The environment the browser's authenticator app reads time in. */
    readonly environment: Environment;
    /** The simulation, which moves its time while a sign-in waits for a code. */
    readonly simulation: Pick<Simulation, "sleep">;
    /** Cookies received from the base's origin. */
    readonly cookies = new Map<string, string>();
    /** The issuer as the browser's pages call it, in the browser's session. */
    readonly issuer: Issuer;
    /** The account package's objects as the browser's pages call them, in the browser's session. */
    readonly objects: ObjectClient<ObjectsOf<typeof accountPackage>>;

    /** Connect a browser asking for some languages to the pages below a URL. */
    constructor(
        base: string,
        send: Fetch,
        language: string,
        environment: Environment,
        simulation: Pick<Simulation, "sleep">,
    ) {
        // send through the page's origin, and call the issuer the same way
        this.base = base;
        this.send = send;
        this.language = language;
        this.environment = environment;
        this.simulation = simulation;
        this.issuer = new Issuer(
            base,
            (request) => this.request(request),
            environment,
            new Bookmark(),
        );
        this.objects = ObjectCollection.http(
            accountPackage,
            {
                url: PackageMount.url(new URL(base).origin, accountPackage.id),
                fetch: (request) => this.request(request),
            },
            environment,
        );
    }

    /** Read the page a redirect response sends a browser to. */
    static location(response: Response): string {
        return present(response.headers.get("location"), "the redirect location");
    }

    /** Send a request to a path below the base or to a URL, posting a JSON body or a form. */
    async fetch(
        path: string,
        body?: object | URLSearchParams,
        method: "GET" | "POST" | "DELETE" = body === undefined ? "GET" : "POST",
    ): Promise<Response> {
        // send a form as it is and any other body as JSON
        const isForm = body instanceof URLSearchParams;
        const payload = isForm || body === undefined ? body : JSON.stringify(body);
        const url = URL.canParse(path) ? path : `${this.base}${path}`;
        const request = new Request(url, {
            method,
            headers: {
                "content-type": isForm ? "application/x-www-form-urlencoded" : "application/json",
            },
            ...(payload === undefined ? {} : { body: payload }),
        });

        return await this.request(request);
    }

    /** Send a request as the browser's page would: with its origin, languages and cookies. */
    async request(request: Request): Promise<Response> {
        // add what the browser sends with every request of its page
        const headers = new Headers(request.headers);
        if (request.method !== "GET") {
            headers.set("origin", new URL(this.base).origin);
        }
        if (new URL(request.url).origin === new URL(this.base).origin) {
            headers.set("sec-fetch-site", "same-origin");
        }
        headers.set("accept-language", this.language);
        headers.set(
            "cookie",
            [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
        );

        return await this.#exchange(new Request(request, { headers }));
    }

    /** Load a page below the base or at a URL as a navigation does, following no redirect. */
    async navigate(path: string): Promise<Response> {
        const url = URL.canParse(path) ? path : `${this.base}${path}`;
        const request = new Request(url, {
            headers: {
                accept: "text/html",
                "sec-fetch-mode": "navigate",
                "sec-fetch-dest": "document",
                "accept-language": this.language,
                cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
            },
        });

        return await this.#exchange(request);
    }

    /** Send a request, reading its whole body and storing the cookies it sets. */
    async #exchange(request: Request): Promise<Response> {
        // send the request
        const sent = await this.send(request);

        // read the whole body like a browser to end the request
        const bytes = await sent.arrayBuffer();
        const response = new Response(bytes.byteLength === 0 ? null : bytes, sent);

        // replace or expire cookies as a browser would
        for (const cookie of response.headers.getSetCookie()) {
            const end = cookie.indexOf(";");
            const assignment = end === -1 ? cookie : cookie.slice(0, end);
            const separator = assignment.indexOf("=");
            const name = assignment.slice(0, separator);
            const value = assignment.slice(separator + 1);

            // forget an expired cookie
            if (/max-age=0(?:;|$)/iu.test(cookie)) {
                this.cookies.delete(name);
            }
            // set any other
            else {
                this.cookies.set(name, value);
            }
        }

        return response;
    }

    /** Decide the stored request a consent view shows, answering where the browser goes next. */
    async consent(view: string, decision: "approve" | "deny"): Promise<string> {
        const requestUri = present(
            new URL(view).searchParams.get("request_uri"),
            "the request's reference",
        );
        const decided = await this.fetch(AUTHORIZATION_REQUEST_PATH, { requestUri, decision });

        return Decided.parse(await decided.json()).location;
    }

    /** Decide a device's pending sign-in by its code, as the verification view does. */
    async verify(userCode: string, decision: "approve" | "deny"): Promise<Response> {
        return this.fetch(DEVICE_REQUEST_PATH, { userCode, decision });
    }

    /** Sign in by a mailed code as the views do, reporting whether the second step is due. */
    async signIn(email: string, code: () => Promise<string>): Promise<boolean> {
        // mail a code, then sign in with it
        await requestCode(() => this.issuer.sendCode(email), this.simulation);

        return (await this.issuer.signIn(email, await code())) === "second-factor";
    }

    /** Add an authenticator app by its last code, leaving the current one unused. */
    async enroll(): Promise<{ readonly uri: string; readonly recoveryCodes: readonly string[] }> {
        // begin the app
        const begun = await this.issuer.enroll("authenticator");
        if (begun.kind !== "authenticator") {
            throw new TypeError(`the issuer began a ${begun.kind}`);
        }

        // add it by its first code
        const code = await authenticatorCode(begun.uri, this.environment, -1);
        const codes = await this.issuer.addFactor("Phone", { kind: "authenticator", code });

        return { uri: begun.uri, recoveryCodes: codes ?? [] };
    }

    /** Sign a new person up by a mailed code as the views do. */
    async signUp(email: string, code: () => Promise<string>, signUp: SignUp): Promise<void> {
        // mail a code, then sign up with it
        await requestCode(() => this.issuer.sendCode(email), this.simulation);
        await this.issuer.signUp(email, await code(), signUp);
    }

    /** Follow the issuer until it leaves, signing in and consenting on its views. */
    async authorize(
        url: string,
        person: {
            /** The email the code goes to. */
            readonly email: string;
            /** Read the code the issuer mailed last. */
            readonly code: () => Promise<string>;
            /** Read the authenticator's current code, absent without a second factor. */
            readonly authenticator?: () => Promise<string>;
        },
        isLeft: (url: URL) => boolean,
    ): Promise<string> {
        let next = url;
        for (let passed = 0; !isLeft(new URL(next)); passed += 1) {
            // refuse an issuer that never leaves
            if (passed >= REDIRECTS) {
                throw new TypeError(`the sign-in redirected more than ${REDIRECTS} times`);
            }

            // sign in on a sign-in view, approve a consent view, and follow any other page
            const page = new URL(next);
            if (page.pathname.endsWith(UniverseOrigin.page("signIn"))) {
                next = await this.#continue(page, person);
            } else if (page.pathname.endsWith(UniverseOrigin.page("confirm"))) {
                next = await this.#confirm(page, person);
            } else if (page.pathname.endsWith(UniverseOrigin.page("consent"))) {
                next = await this.consent(next, "approve");
            } else {
                next = TestBrowser.location(await this.fetch(next));
            }
        }

        return next;
    }

    /** Sign in on a sign-in view, answering the stored request it continues. */
    async #continue(view: URL, person: Parameters<TestBrowser["authorize"]>[1]): Promise<string> {
        // sign in by the mailed code, answering the second step with the authenticator's code where due
        const isChallenged = await this.signIn(person.email, person.code);
        if (isChallenged && person.authenticator !== undefined) {
            const code = await person.authenticator();
            await this.issuer.verify({ kind: "authenticator", code });
        }

        return this.issuer.continuation(view.searchParams);
    }

    /** Confirm the person on a confirm view, by their authenticator or else a mailed code. */
    async #confirm(view: URL, person: Parameters<TestBrowser["authorize"]>[1]): Promise<string> {
        // read whether they have an authenticator
        const { id: scope } = present(await this.issuer.person(), "the session's person");
        const factors = await this.objects.factor.findMany({ scope });
        const isEnrolled = factors.some(({ kind }) => kind === "authenticator");

        // answer with its code, else with a mailed one
        if (isEnrolled && person.authenticator !== undefined) {
            const code = await person.authenticator();
            await this.issuer.verify({ kind: "authenticator", code });
        } else {
            await requestCode(() => this.issuer.sendCode(person.email), this.simulation);
            await this.issuer.verify({ kind: "email", code: await person.code() });
        }

        return this.issuer.continuation(view.searchParams);
    }
}
