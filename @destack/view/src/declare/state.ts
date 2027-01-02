import { AssuranceDenial } from "@destack/access";
import { Failure } from "@destack/error";
import { type Message, t } from "@destack/locale";
import { GrantDenial, InstallationName } from "@destack/object";
import { schema } from "@destack/schema";
import type { TelemetryScope } from "@destack/telemetry";
import type { PlanetState } from "@destack/theme/planet";
import { ViewError } from "../error/error.ts";
import type { ConfirmationRequest } from "./confirmation.ts";

/** The lowest assurance: one factor. */
export const LOWEST_ASSURANCE = 1;

/** The states a page shows when its view cannot draw. */
export type ViewState =
    | "starting"
    | "unavailable"
    | "offline"
    | "unreachable"
    | "not-found"
    | "forbidden"
    | "unauthorized"
    | "unconfirmed"
    | "ungranted"
    | "outdated"
    | "unsupported"
    | "incompatible"
    | "old-computer"
    | "failed";

/** A refusal for a missing view grant, read for the installation it names. */
const ViewGrantDenial = schema.looseObject({ installation: InstallationName });

/** How each state shows: its planet, its title, and what happened or what to do, if anything. */
const STATES = {
    starting: {
        planet: "whole",
        title: t.context("title")`Starting`,
        description: null,
    },
    unavailable: {
        planet: "whole",
        title: t.context("title")`Not available right now`,
        description: t`Try again in a moment.`,
    },
    offline: {
        planet: "whole",
        title: t.context("title")`This space is offline`,
        description: t`If it runs on your computer, turn that computer on.`,
    },
    unreachable: {
        planet: "whole",
        title: t.context("title")`Cannot reach Destack`,
        description: t`Check your internet connection.`,
    },
    "not-found": {
        planet: "absent",
        title: t.context("title")`Page not found`,
        description: t`The link may be wrong, or the page was deleted.`,
    },
    forbidden: {
        planet: "forbidden",
        title: t.context("title")`No access`,
        description: t`Ask the owner of this space for access.`,
    },
    unauthorized: {
        planet: "whole",
        title: t.context("title")`You are signed out`,
        description: t`Sign in to continue.`,
    },
    unconfirmed: {
        planet: "whole",
        title: t.context("title")`Confirm it’s you`,
        description: t`Sign in again to continue.`,
    },
    ungranted: {
        planet: "whole",
        title: t.context("title")`This app needs your permission`,
        description: t`Allow it to open the page.`,
    },
    outdated: {
        planet: "whole",
        title: t.context("title")`New version`,
        description: t`Reload the page.`,
    },
    unsupported: {
        planet: "whole",
        title: t.context("title")`This app needs an update`,
        description: t`The app was made for an older version of Destack.`,
    },
    incompatible: {
        planet: "broken",
        title: t.context("title")`This app could not be updated`,
        description: null,
    },
    "old-computer": {
        planet: "whole",
        title: t`This computer needs the latest version of Destack`,
        description: t`Choose “Check for Updates” in the Destack menu, or run “destack self update”.`,
    },
    failed: {
        planet: "broken",
        title: t.context("title")`Something went wrong`,
        description: null,
    },
} as const satisfies Readonly<
    Record<
        ViewState,
        {
            readonly planet: PlanetState;
            readonly title: Message;
            readonly description: Message | null;
        }
    >
>;

/** The reasons an outdated page fails for: its worker, a type, its store's format or its plan. */
const OUTDATED_REASONS: ReadonlySet<string> = new Set([
    "DATABASE_UNAVAILABLE",
    "DECLARATION_UNSUPPORTED",
    "PLAN_BLOCKED",
    "STORE_FORMAT_UNSUPPORTED",
]);

/** The failures a page keeps: of its device, and of a module, which Safari imports only once. */
const RELOAD_REASONS: ReadonlySet<string> = new Set(["DATABASE_UNAVAILABLE", "MODULE_UNREACHABLE"]);

/** The description of a failure that the page tries again. */
const RETRYING = t.context("label")`Trying again…`;

/** The states a failure leaves a page in. */
export const ViewState = {
    /** Read a view's failure, reporting an unexpected one in a browser. */
    report(error: unknown): Failure {
        // report an unexpected failure in a browser
        const failure = Failure.of(error);
        if ("document" in globalThis && ViewState.of(failure) === "failed") {
            globalThis.reportError(error);
        }

        return failure;
    },

    /** Record a view's failure: capture an unexpected one, and log any other with its state. */
    record(error: unknown, telemetry: TelemetryScope): Failure {
        // read its state
        const failure = Failure.of(error);
        const state = ViewState.of(failure);

        // capture an unexpected failure
        if (state === "failed") {
            telemetry.captureException(error);
        }
        // log any other with its state
        else {
            telemetry.log.info("destack.view.failed", {
                "destack.view.state": state,
                ...Failure.attributes(failure),
            });
        }

        return failure;
    },

    /** Report whether a failure recovers by itself, as a query of a failing home does. */
    isRecovering(thrown: unknown): boolean {
        return ViewError.is(thrown, "HOME_UNAVAILABLE");
    },

    /** Report whether only a new page recovers from a failure. */
    requiresReload(failure: Pick<Failure, "reason">): boolean {
        return RELOAD_REASONS.has(failure.reason);
    },

    /** Read a thrown value, a lost module, worker or format of an outdated page as its build. */
    error(thrown: unknown, isOutdated: boolean): unknown {
        // read these failures of an older page as its build
        const isOlder =
            isOutdated &&
            (ViewError.is(thrown, "MODULE_UNREACHABLE") ||
                ViewError.is(thrown, "MODULE_BROKEN") ||
                OUTDATED_REASONS.has(Failure.of(thrown).reason));

        return isOlder
            ? ViewError.of(
                  "BUILD_CONFLICT",
                  "cannot draw the page: its origin serves another build",
                  { cause: thrown },
              )
            : thrown;
    },

    /** Make the listener that records each failure a boundary draws, except a cancelled read. */
    recorder(telemetry: TelemetryScope, isOutdated: () => boolean): (thrown: unknown) => void {
        return (thrown) => {
            if (!Failure.isAbort(thrown)) {
                ViewState.record(ViewState.error(thrown, isOutdated()), telemetry);
            }
        };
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
    request(refusal: Pick<Failure, "reason" | "data">): ConfirmationRequest | undefined {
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
        // ask a revoked session for a fresh sign-in
        else if (refusal.reason === "SESSION_UNAUTHENTICATED") {
            return { assurance: String(LOWEST_ASSURANCE) };
        }
        // leave any other failure
        else {
            return undefined;
        }
    },

    /** Tell whether a state covers the whole page rather than one view. */
    isPageWide(state: ViewState): boolean {
        return state === "unauthorized";
    },

    /** Read the state a failure leaves a page in. */
    of(failure: Pick<Failure, "code" | "reason" | "data" | "retryAfter">): ViewState {
        // read a grant first, then a version, then the error code
        const isRequestable = ViewState.request(failure) !== undefined;
        if (isRequestable && failure.code === "FORBIDDEN") {
            return "ungranted";
        }
        // the person's sign-in is too weak or too old for the call
        else if (isRequestable && failure.reason === "ASSURANCE_UNAUTHENTICATED") {
            return "unconfirmed";
        }
        // a newer build, frame format or Home revision is open
        else if (
            failure.reason === "BUILD_CONFLICT" ||
            failure.reason === "FRAME_FORMAT_CONFLICT" ||
            failure.reason === "SESSION_CONFLICT"
        ) {
            return "outdated";
        }
        // the app's build, object types or frame format are too old
        else if (
            failure.reason === "DECLARATION_UNSUPPORTED" ||
            failure.reason === "FRAME_FORMAT_UNSUPPORTED" ||
            failure.reason === "BUNDLE_UNSUPPORTED"
        ) {
            return "unsupported";
        }
        // the app's new release cannot change the space's data
        else if (failure.reason === "MIGRATION_BLOCKED" || failure.reason === "PLAN_BLOCKED") {
            return "incompatible";
        }
        // this computer's store format is too old
        else if (failure.reason === "STORE_FORMAT_UNSUPPORTED") {
            return "old-computer";
        }
        // an unavailable service names when to retry
        else if (failure.code === "SERVICE_UNAVAILABLE" && failure.retryAfter !== undefined) {
            return "starting";
        }
        // the page itself got no answer from its server
        else if (
            failure.reason === "MODULE_UNREACHABLE" ||
            failure.reason === "FETCH_UNAVAILABLE"
        ) {
            return "unreachable";
        }
        // the machine the space runs on is off
        else if (failure.reason === "MACHINE_UNAVAILABLE") {
            return "offline";
        }
        // a service or a precondition waits on something else
        else if (failure.code === "SERVICE_UNAVAILABLE" || failure.code === "PRECONDITION_FAILED") {
            return "unavailable";
        }
        // the address shows nothing
        else if (failure.code === "NOT_FOUND") {
            return "not-found";
        }
        // the person lacks access
        else if (failure.code === "FORBIDDEN") {
            return "forbidden";
        }
        // the person is signed out
        else if (failure.code === "UNAUTHORIZED") {
            return "unauthorized";
        }
        // anything else failed
        else {
            return "failed";
        }
    },

    /** Read how a state shows to the person: its planet, its title and its description. */
    describe<State extends ViewState>(state: State): (typeof STATES)[State] {
        return STATES[state];
    },

    /** Read the description of a state, for a failure that recovers by itself or not. */
    description(
        state: ViewState,
        { isRecovering, isOnline }: { readonly isRecovering: boolean; readonly isOnline: boolean },
    ): Message | null {
        // describe a server without an answer as unavailable while the computer is online
        const cause = state === "unreachable" && isOnline ? "unavailable" : state;
        const isPlain = cause === "failed" || cause === "unavailable";

        return isRecovering && isPlain ? RETRYING : STATES[cause].description;
    },
};
