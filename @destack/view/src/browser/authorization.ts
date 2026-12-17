import { OriginPath } from "@destack/package";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { Failure } from "@destack/error";
import { ViewState } from "../declare/state.ts";

/** The browser a page reaches its person through: its network and navigation. */
type AuthorizeEnvironment = Pick<BrowserEnvironment, "network" | "navigation">;

/** A page's calls to its origin, and the requests that lift their refusals. */
export class PageAuthorization {
    /** The page's origin with its base, which serves the request. */
    readonly root: string;
    /** The origin's bearer session, null for a cookie. */
    readonly session: string | null;
    /** The browser the page reaches its person through. */
    readonly #environment: AuthorizeEnvironment;

    /** Authorize calls to a page's origin. */
    constructor(root: string, session: string | null, environment: AuthorizeEnvironment) {
        // take the origin and the browser
        this.root = root;
        this.session = session;
        this.#environment = environment;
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

    /** Request what lifts a refusal on the page itself, answering whether the page left. */
    request(refusal: Failure): boolean {
        // leave a refusal the person does not lift
        const { navigation } = this.#environment;
        const current = new URL(navigation.currentEntry.url);
        const back = `${current.pathname}${current.search}`;
        const here = PageAuthorization.url(refusal, this.root, back);
        if (here === undefined) {
            return false;
        }

        // leave a refusal outside the person's gesture, as leaving the page would surprise them
        if (!navigator.userActivation.isActive) {
            return false;
        }

        // request it on the page
        navigation.assign(here);

        return true;
    }
}
