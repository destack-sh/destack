import { OriginPath } from "@destack/package";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { RETRY } from "../scope/sync.ts";
import { Failure } from "@destack/error";
import { ViewState } from "../declare/state.ts";

/** The browser a page reaches its person through: its network, navigation and storage. */
type AuthorizeEnvironment = Pick<BrowserEnvironment, "network" | "navigation" | "storage">;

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
    request(refusal: Failure, change?: string): boolean {
        // leave a refusal the person does not lift
        const { navigation, storage } = this.#environment;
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

        // remember the refused change, which the page sends again once the person returns
        if (change !== undefined) {
            storage.session.setItem(RETRY, change);
        }

        // request it on the page
        navigation.assign(here);

        return true;
    }
}
