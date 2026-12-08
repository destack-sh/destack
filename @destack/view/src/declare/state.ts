import { Failure } from "@destack/error";
import { type Message, t } from "@destack/locale";

/** The states a page shows when its view cannot draw. */
export type ViewState = "unavailable" | "not-found" | "forbidden" | "unauthorized" | "failed";

/** How each state reads to the person: its title, and what happened or what to do. */
const STATES: Readonly<
    Record<ViewState, { readonly title: Message; readonly description: Message }>
> = {
    unavailable: {
        title: t.context("title")`Not available right now`,
        description: t`It should be back in a moment.`,
    },
    "not-found": {
        title: t.context("title")`Nothing here`,
        description: t`There is no page at this address, or it moved.`,
    },
    forbidden: {
        title: t.context("title")`You don't have access`,
        description: t`Ask whoever runs this space to share it with you.`,
    },
    unauthorized: {
        title: t.context("title")`Sign in to continue`,
        description: t`Your session ended, so sign in again.`,
    },
    failed: {
        title: t.context("title")`Something went wrong`,
        description: t`Try again in a moment.`,
    },
};

/** The states a failure leaves a page in. */
export const ViewState = {
    /** Read a request's navigation from Fetch Metadata, absent for a fetch. */
    navigation(request: Request): "document" | "frame" | undefined {
        // read the navigation
        const destination = request.headers.get("sec-fetch-dest");
        if (request.headers.get("sec-fetch-mode") !== "navigate") {
            return undefined;
        } else if (destination === "iframe" || destination === "frame") {
            return "frame";
        } else {
            return "document";
        }
    },

    /** Read the state a failure leaves a page in, by its call error code. */
    of(failure: Pick<Failure, "code">): ViewState {
        // read a page not served yet, a missing page, a denied or signed out person, and any other failure
        if (failure.code === "SERVICE_UNAVAILABLE") {
            return "unavailable";
        } else if (failure.code === "NOT_FOUND") {
            return "not-found";
        } else if (failure.code === "FORBIDDEN") {
            return "forbidden";
        } else if (failure.code === "UNAUTHORIZED") {
            return "unauthorized";
        } else {
            return "failed";
        }
    },

    /** Read how a state reads to the person: its title and its description. */
    describe(state: ViewState): { readonly title: Message; readonly description: Message } {
        return STATES[state];
    },
};
