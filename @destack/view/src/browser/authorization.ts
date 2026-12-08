import { OriginPath } from "@destack/package";
import { PermissionReference, StepUp } from "@destack/access";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { Failure } from "@destack/error";
import { schema } from "@destack/schema";

/** The name of the window a page authorizes its person's calls again in, and of its channel. */
export const AUTHORIZE_WINDOW = "destack-authorize";

/** The message an authorization window sends its opener. */
const Answer = schema.object({ destack: schema.literal(AUTHORIZE_WINDOW) });

/** The data of a refusal a grant would lift: the permission the call needs. */
const GrantRefusal = schema.looseObject({ permission: PermissionReference });

/** The browser a page reaches its person through: its network and navigation. */
type AuthorizeEnvironment = Pick<BrowserEnvironment, "network" | "navigation">;

/** A page's calls, each sent again once its person authorizes what its refusal asks. */
export class PageAuthorization {
    /** The page's origin with its base, which serves the request. */
    readonly root: string;
    /** The origin's bearer session, null for a cookie. */
    readonly session: string | null;
    /** The browser the page reaches its person through. */
    readonly #environment: AuthorizeEnvironment;

    /** Authorize calls to a page's origin. */
    constructor(root: string, session: string | null, environment: AuthorizeEnvironment) {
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
        // request a permission a grant lacks by its package, type and name
        const query = new URLSearchParams({ return: back });
        const grant = GrantRefusal.safeParse(refusal.data);
        const stepUp = StepUp.schema.safeParse(refusal.data);
        if (refusal.reason === "GRANT_DENIED" && grant.success) {
            const { packageId, type, name } = grant.data.permission;
            query.set("package", packageId);
            query.set("type", type);
            query.set("name", name);
        }
        // request a fresh sign-in at an assurance, within an age
        else if (refusal.reason === "ASSURANCE_UNAUTHENTICATED" && stepUp.success) {
            query.set("assurance", String(stepUp.data.assurance));
            if (stepUp.data.maxAge !== undefined) {
                query.set("max-age", String(stepUp.data.maxAge));
            }
        }
        // leave any other refusal to the call
        else {
            return undefined;
        }

        return `${root}${OriginPath.request}?${query.toString()}`;
    }

    /** Tell the page its authorization returned, reporting whether this is the window it opened. */
    static answer(): boolean {
        // tell the opener
        const opener: unknown = window.opener;
        if (window.name === AUTHORIZE_WINDOW && isWindow(opener)) {
            opener.postMessage({ destack: AUTHORIZE_WINDOW }, "*");

            return true;
        }

        return false;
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

    /** Request what lifts a refusal from the page's person, answering whether they gave it. */
    async request(refusal: Failure): Promise<boolean> {
        // leave a refusal the person does not lift
        const { navigation } = this.#environment;
        const current = new URL(navigation.currentEntry.url);
        const back = `${current.pathname}${current.search}`;
        const url = PageAuthorization.url(refusal, this.root, back);
        if (url === undefined) {
            return false;
        }

        // request it in a window, else in the page itself
        const requesting = window.open(url, AUTHORIZE_WINDOW, "popup");
        if (requesting === null) {
            navigation.assign(url);

            return false;
        }

        return this.#answered(requesting);
    }

    /** Wait until the authorization's window answers, closing it, or the person closes it. */
    #answered(requesting: Window): Promise<boolean> {
        // settle once, closing the window and leaving both listeners
        const { promise, resolve } = Promise.withResolvers<boolean>();
        const settle = (isAnswered: boolean) => {
            // stop listening, close the window, and answer
            window.removeEventListener("message", answered);
            window.removeEventListener("focus", closed);
            requesting.close();
            resolve(isAnswered);
        };

        // settle on the answer, or once the person closes the window
        const answered = (event: MessageEvent) => {
            if (event.source === requesting && Answer.safeParse(event.data).success) {
                settle(true);
            }
        };
        const closed = () => {
            if (requesting.closed) {
                settle(false);
            }
        };
        window.addEventListener("message", answered);
        window.addEventListener("focus", closed);

        return promise;
    }
}

/** Report whether a value is a window, of this page's realm or another's. */
function isWindow(value: unknown): value is Window {
    return typeof value === "object" && value !== null && "postMessage" in value;
}
