import { PermissionReference, StepUp } from "@destack/access";
import { Failure } from "@destack/error";
import { type Message, t } from "@destack/locale";
import { InstallationName } from "@destack/object";
import { schema } from "@destack/schema";

/** The states a page shows when its view cannot draw. */
export type ViewState =
    | "unavailable"
    | "not-found"
    | "forbidden"
    | "unauthorized"
    | "ungranted"
    | "failed";

// NOTE #Incomplete: an OBJECT_NOT_FOUND for an object other than the addressed one also reads as missing
/** The reasons a page shows as missing: no screen reads its address, or its object is gone. */
const MISSING_REASONS: ReadonlySet<string> = new Set(["SCREEN_NOT_FOUND", "OBJECT_NOT_FOUND"]);

/** The name of the window a page requests its person's authorization in, and of its message. */
export const AUTHORIZE_WINDOW = "destack-authorize";

/** The data of a refusal a grant lifts: the permission the call needs. */
const GrantRefusal = schema.looseObject({ permission: PermissionReference });

/** The data of a refusal a view's grant lifts: the installation whose view the launch opens. */
const ViewGrantRefusal = schema.looseObject({ installation: InstallationName });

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

    /** Write the request that lifts a refusal from the page's person, if any. */
    request(refusal: Pick<Failure, "reason" | "data">): Record<string, string> | undefined {
        // ask for a permission a grant lacks by its package, type and name
        const grant = GrantRefusal.safeParse(refusal.data);
        const stepUp = StepUp.schema.safeParse(refusal.data);
        const view = ViewGrantRefusal.safeParse(refusal.data);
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
        // ask for the grant a launch of an installation's view lacks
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
        // read a grant the person gives first, then the call error code, missing only for the page itself
        const isRequestable = ViewState.request(failure) !== undefined;
        if (isRequestable && failure.code === "FORBIDDEN") {
            return "ungranted";
        } else if (failure.code === "SERVICE_UNAVAILABLE") {
            return "unavailable";
        } else if (failure.code === "NOT_FOUND" && MISSING_REASONS.has(failure.reason)) {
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
