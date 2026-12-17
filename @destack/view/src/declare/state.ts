import { AssuranceDenial } from "@destack/access";
import { Failure } from "@destack/error";
import { type Message, t } from "@destack/locale";
import { GrantDenial, InstallationName } from "@destack/object";
import { schema } from "@destack/schema";
import { isServer } from "../solid/component.ts";

/** The states a page shows when its view cannot draw. */
export type ViewState =
    | "unavailable"
    | "not-found"
    | "forbidden"
    | "unauthorized"
    | "ungranted"
    | "outdated"
    | "unsupported"
    | "failed";

/** A refusal for a missing view grant, read for the installation it names. */
const ViewGrantDenial = schema.looseObject({ installation: InstallationName });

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
    ungranted: {
        title: t.context("title")`Allow to continue`,
        description: t`This needs your approval.`,
    },
    outdated: {
        title: t.context("title")`A newer version is open`,
        description: t`Reload to continue with it.`,
    },
    unsupported: {
        title: t.context("title")`This app needs an update`,
        description: t`Its version no longer runs here.`,
    },
    failed: {
        title: t.context("title")`Something went wrong`,
        description: t`Try again in a moment.`,
    },
};

/** The states a failure leaves a page in. */
export const ViewState = {
    /** Read a view's failure, reporting an unexpected one in a browser. */
    report(error: unknown): Failure {
        // report an unexpected failure in a browser
        const failure = Failure.of(error);
        if (!isServer && ViewState.of(failure) === "failed") {
            globalThis.reportError(error);
        }

        return failure;
    },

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

    /** Write the request that lifts a refusal from the page's person, if any. */
    request(refusal: Pick<Failure, "reason" | "data">): Record<string, string> | undefined {
        // ask for a permission a grant lacks by its package, type and name
        const grant = GrantDenial.safeParse(refusal.data);
        const stepUp = AssuranceDenial.safeParse(refusal.data);
        const view = ViewGrantDenial.safeParse(refusal.data);
        if (refusal.reason === "GRANT_DENIED" && grant.success) {
            const { packageId, type, name } = grant.data.permission;

            return { package: packageId, type, name };
        }
        // ask for a fresh sign-in at an assurance, within an age
        else if (refusal.reason === "ASSURANCE_UNAUTHENTICATED" && stepUp.success) {
            const { assurance, maxAge } = stepUp.data;
            const age = maxAge === undefined ? {} : { "max-age": String(maxAge) };

            return { assurance: String(assurance), ...age };
        }
        // ask for the missing grant of an installation's view
        else if (refusal.reason === "VIEW_GRANT_DENIED" && view.success) {
            return { installation: view.data.installation };
        }
        // leave any other failure
        else {
            return undefined;
        }
    },

    /** Read the state a failure leaves a page in. */
    of(failure: Pick<Failure, "code" | "reason" | "data">): ViewState {
        // read a grant first, then a version, then the error code
        const isRequestable = ViewState.request(failure) !== undefined;
        if (isRequestable && failure.code === "FORBIDDEN") {
            return "ungranted";
        } else if (
            failure.reason === "BUILD_CONFLICT" ||
            failure.reason === "FRAME_FORMAT_CONFLICT"
        ) {
            return "outdated";
        } else if (
            failure.reason === "FRAME_FORMAT_UNSUPPORTED" ||
            failure.reason === "BUNDLE_UNSUPPORTED"
        ) {
            return "unsupported";
        } else if (failure.code === "SERVICE_UNAVAILABLE") {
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
