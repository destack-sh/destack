import { Failure } from "@destack/error";
import { ViewState } from "../declare/state.ts";
import { createComponent, isServer, type JSX } from "../solid/component.ts";
import { Errored } from "../solid/flow.ts";

/** The states only the whole view answers: signing in again, or granting the view. */
const VIEW_STATES: ReadonlySet<ViewState> = new Set(["unauthorized", "ungranted"]);

/** The properties of a region of a view. */
export interface RegionProperties {
    /** Draw a failure of the children in their place, with a way to draw them again. */
    readonly fallback: (failure: Failure, retry: () => void) => JSX.Element;
    /** The children, which may fail. */
    readonly children: JSX.Element;
}

/** Render children, showing their failure in place unless only the whole view answers it. */
export function Region(properties: RegionProperties): JSX.Element {
    return createComponent(Errored, {
        fallback: (thrown: () => unknown, reset: () => void) => {
            // pass on a failure only the view answers, else report an unexpected one in a browser
            const failure = Failure.of(thrown());
            const state = ViewState.of(failure);
            if (VIEW_STATES.has(state)) {
                throw thrown();
            } else if (!isServer && state === "failed") {
                globalThis.reportError(thrown());
            }

            return properties.fallback(failure, reset);
        },
        get children() {
            return properties.children;
        },
    });
}
