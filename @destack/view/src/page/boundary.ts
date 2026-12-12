import { Failure } from "@destack/error";
import { ViewState } from "../declare/state.ts";
import type { ErrorFallbackProperties } from "../declare/view.ts";
import type { Component } from "solid-js";
import { createComponent, isServer, type JSX } from "../solid/component.ts";
import { Errored } from "../solid/flow.ts";

/** The states only the whole view resolves. */
const VIEW_STATES: ReadonlySet<ViewState> = new Set(["unauthorized", "ungranted"]);

/** The properties of a view's error boundary. */
export interface BoundaryProperties {
    /** The part drawn in place of the failed children. */
    readonly fallback: Component<ErrorFallbackProperties>;
    /** The children. */
    readonly children: JSX.Element;
}

/** Render children, with their failure in place. */
export function Boundary(properties: BoundaryProperties): JSX.Element {
    return createComponent(Errored, {
        fallback: (thrown: () => unknown, reset: () => void) => {
            // pass on the view's failures, and report unexpected ones
            const failure = Failure.of(thrown());
            const state = ViewState.of(failure);
            if (VIEW_STATES.has(state)) {
                throw thrown();
            } else if (!isServer && state === "failed") {
                globalThis.reportError(thrown());
            }

            return createComponent(properties.fallback, { failure, retry: reset });
        },
        get children() {
            return properties.children;
        },
    });
}
