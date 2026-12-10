import { type Accessor, createSignal, type Setter } from "solid-js";
import { OriginPath } from "@destack/package";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { Failure } from "@destack/error";
import { schema } from "@destack/schema";
import { AUTHORIZE_WINDOW, ViewState } from "../declare/state.ts";

/** The message a request's window sends its opener as it closes. */
const Closing = schema.object({ destack: schema.literal(AUTHORIZE_WINDOW) });

/** The browser a page reaches its person through: its network and navigation. */
type AuthorizeEnvironment = Pick<BrowserEnvironment, "network" | "navigation">;

/** A page's calls, each sent again once its person authorizes what its refusal asks. */
export class PageAuthorization {
    /** The page's origin with its base, which serves the request. */
    readonly root: string;
    /** The origin's bearer session, null for a cookie. */
    readonly session: string | null;
    /** The number of refusals the page's person lifted. */
    readonly lifts: Accessor<number>;
    /** Write the number of lifted refusals. */
    readonly #setLifts: Setter<number>;
    /** The browser the page reaches its person through. */
    readonly #environment: AuthorizeEnvironment;

    /** Authorize calls to a page's origin. */
    constructor(root: string, session: string | null, environment: AuthorizeEnvironment) {
        // keep the origin and the browser, with no refusal lifted yet
        this.root = root;
        this.session = session;
        this.#environment = environment;
        [this.lifts, this.#setLifts] = createSignal(0);
    }

    /** Add a bearer session to a request, if any. */
    static authorize(request: Request, session: string | null): Request {
        // keep the cookie
        if (session === null) {
            return request;
        }

        // send the session as bearer
        const headers = new Headers(request.headers);
        headers.set("authorization", `Bearer ${session}`);

        return new Request(request, { headers });
    }

    /** Write the address requesting what lifts a refusal from the page's person, if any. */
    static url(refusal: Failure, root: string, back: string): string | undefined {
        // leave a refusal the person does not lift
        const request = ViewState.request(refusal);
        if (request === undefined) {
            return undefined;
        }
        const query = new URLSearchParams({ return: back, ...request });

        return `${root}${OriginPath.request}?${query.toString()}`;
    }

    /** Send a call, and again once its person authorized what its refusal asks. */
    async fetch(request: Request): Promise<Response> {
        // send the call, keeping a copy to send again
        const { network } = this.#environment;
        const authorized = PageAuthorization.authorize(request, this.session);
        const again = authorized.clone();
        const response = await network.fetch(authorized);
        const refusal = response.ok ? undefined : await Failure.read(response.clone());
        const isLifted = refusal !== undefined && (await this.request(refusal));

        return isLifted ? network.fetch(again) : response;
    }

    /** Request what lifts a refusal from the page's person, returning whether they gave it. */
    async request(refusal: Failure): Promise<boolean> {
        // leave a refusal the person does not lift
        const { navigation } = this.#environment;
        const current = new URL(navigation.currentEntry.url);
        const back = `${current.pathname}${current.search}`;
        const here = PageAuthorization.url(refusal, this.root, back);
        const closing = PageAuthorization.url(refusal, this.root, OriginPath.close);
        if (here === undefined || closing === undefined) {
            return false;
        }

        // leave a refusal outside the person's gesture to the page, as browsers block its window
        if (!navigator.userActivation.isActive) {
            return false;
        }

        // request it in a window that closes itself after, else in the page itself
        const requesting = window.open(closing, AUTHORIZE_WINDOW, "popup");
        if (requesting === null) {
            navigation.assign(here);

            return false;
        }

        // count a lifted refusal, which opens the page's other refused views again
        const isLifted = await this.#settle(requesting);
        if (isLifted) {
            this.#setLifts((lifts) => lifts + 1);
        }

        return isLifted;
    }

    /** Wait until the request's window closes: by itself once done, or by its person. */
    #settle(requesting: Window): Promise<boolean> {
        // settle once, closing the window and leaving both listeners
        const { promise, resolve } = Promise.withResolvers<boolean>();
        const settle = (isLifted: boolean) => {
            // stop listening, close the window, and resolve
            window.removeEventListener("message", done);
            window.removeEventListener("focus", closed);
            requesting.close();
            resolve(isLifted);
        };

        // settle on the window's message, or once the person closes the window
        const done = (event: MessageEvent) => {
            if (event.source === requesting && Closing.safeParse(event.data).success) {
                settle(true);
            }
        };
        const closed = () => {
            if (requesting.closed) {
                settle(false);
            }
        };
        window.addEventListener("message", done);
        window.addEventListener("focus", closed);

        return promise;
    }
}
