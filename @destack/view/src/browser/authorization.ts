import { OriginPath } from "@destack/package";
import type { Environment } from "@destack/environment";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { ObjectType } from "@destack/object";
import { ElevatedMutation } from "@destack/object/client";
import type { Failure } from "@destack/error";
import { schema, Uuid } from "@destack/schema";
import { RequestId } from "@destack/sync";
import { CONFIRMATION_PARAMETER } from "../declare/context.ts";
import { ViewState } from "../declare/state.ts";
import type { ConfirmationRequest } from "../declare/confirmation.ts";
import type { RefusedChange } from "../scope/sync.ts";

/** The prefix of an installation's one confirmation in the tab's session storage. */
const CONFIRMATION = "destack.confirmation";

/** The browser a page reaches its person through: its navigation and storage. */
type AuthorizeEnvironment = Pick<Environment, "clock" | "random"> &
    Pick<BrowserEnvironment, "navigation" | "storage">;

/** What a page sends once its person returns with the confirmation it waits for. */
const Confirmation = schema.object({
    /** The identifier the sign-in returns with. */
    id: schema.uuid(),
    /** The elevated mutation with its identifier, or the change the device retains. */
    sending: schema.union([
        ElevatedMutation.extend({ mutation: schema.uuidv7() }),
        schema.object({ scope: schema.string(), change: schema.string() }),
    ]),
});
/** What a page sends once its person returns with the confirmation it waits for. */
type Confirmation = schema.Infer<typeof Confirmation>;

/** A page's calls to its origin, and the requests that lift their refusals. */
export class PageAuthorization {
    /** The page's origin with its base, which serves its calls. */
    readonly root: string;
    /** Read the origin's bearer session, null for a cookie. */
    readonly session: (() => Promise<string>) | null;
    /** The name of the page's installation. */
    readonly installation: string;
    /** The confirmation the person returned with, null for none. */
    readonly returned: Promise<string | null>;
    /** Read the confirmation once the page or its shell has it. */
    readonly #return: (returned: string | null | Promise<string | null>) => void;
    /** Leave the top page for a request, null until a hosted page reaches its shell. */
    #leave: ((request: ConfirmationRequest) => void) | null = null;
    /** The browser the page reaches its person through. */
    readonly #environment: AuthorizeEnvironment;

    /** Authorize calls to a page's origin. */
    constructor(
        root: string,
        session: (() => Promise<string>) | null,
        installation: string,
        environment: AuthorizeEnvironment,
    ) {
        // assign the origin, the installation and the browser
        this.root = root;
        this.session = session;
        this.installation = installation;
        this.#environment = environment;

        // wait for the page's own address or its shell
        const { promise, resolve } = Promise.withResolvers<string | null>();
        this.returned = promise;
        this.#return = resolve;
    }

    /** The key of the installation's confirmation in the tab's session storage. */
    get #key(): string {
        return `${CONFIRMATION}.${this.installation}`;
    }

    /** Write the address of a request at a page's origin, returning to a path. */
    static url(request: ConfirmationRequest, root: string, back: string): string {
        const query = new URLSearchParams({ ...request, return: back });

        return `${root}${OriginPath.request}?${query.toString()}`;
    }

    /** Leave for requests in a way, and return with the confirmation it brings. */
    connect(
        leave: (request: ConfirmationRequest) => void,
        returned: string | null | Promise<string | null>,
    ): void {
        this.#leave = leave;
        this.#return(returned);
    }

    /** Leave and return on the page itself, removing a confirmation from its address. */
    navigate(): void {
        // read the confirmation of the address, then remove it
        const { navigation } = this.#environment;
        const { url, state } = navigation.currentEntry;
        const address = new URL(url);
        const { searchParams } = address;
        const returned = searchParams.get(CONFIRMATION_PARAMETER);
        if (returned !== null) {
            searchParams.delete(CONFIRMATION_PARAMETER);
            navigation.navigate(address.href, { history: "replace", state });
        }

        // leave for a request at the page's origin, returning to its address
        this.connect(
            (request) => {
                const { pathname, search } = new URL(navigation.currentEntry.url);
                navigation.assign(
                    PageAuthorization.url(request, this.root, `${pathname}${search}`),
                );
            },
            schema.uuid().safeParse(returned).data ?? null,
        );
    }

    /** Request what lifts a refusal in the person's gesture, answering whether the page left. */
    request(refusal: Failure, sending?: ElevatedMutation | RefusedChange): boolean {
        // stay for a refusal the person does not lift, and outside their gesture
        const request = ViewState.request(refusal);
        const { random, storage } = this.#environment;
        if (request === undefined || this.#leave === null || !navigator.userActivation.isActive) {
            return false;
        }

        // leave without anything to send
        if (sending === undefined) {
            storage.session.removeItem(this.#key);
            this.#leave(request);
        }
        // store what the page sends in place of an earlier one, then leave
        else {
            const id = Uuid.v4(random);
            const mutation = RequestId.create(this.#environment);
            const stored: Confirmation = {
                id,
                sending: "change" in sending ? sending : { ...sending, mutation },
            };
            storage.session.setItem(this.#key, JSON.stringify(stored));
            this.#leave({ ...request, [CONFIRMATION_PARAMETER]: id });
        }

        return true;
    }

    /** Leave for a hosted view's request in the person's gesture, as its installation. */
    forward(request: ConfirmationRequest, installation: string | null): void {
        // stay outside the gesture, which a press in a frame gives its page too
        if (!navigator.userActivation.isActive) {
            return;
        }

        // replace the request's own installation
        const { installation: _, ...own } = request;
        this.#leave?.(installation === null ? own : { ...own, installation });
    }

    /** Remove what waits for a confirmation, answering it if the person returned with that one. */
    redeem(
        returned: string | null,
        objects: readonly ObjectType[],
    ): Confirmation["sending"] | undefined {
        // remove it before reading or sending it
        const { storage } = this.#environment;
        const stored = storage.session.getItem(this.#key);
        storage.session.removeItem(this.#key);
        if (stored === null || returned === null) {
            return undefined;
        }

        // leave one of an earlier request
        const { id, sending } = Confirmation.parse(JSON.parse(stored));
        if (returned !== id) {
            return undefined;
        }

        // store it again for the installation's view that opens the types
        const isServed =
            "change" in sending ||
            sending.calls.every((call) => ObjectType.find(objects, call) !== undefined);
        if (!isServed) {
            storage.session.setItem(this.#key, stored);

            return undefined;
        }

        return sending;
    }
}
