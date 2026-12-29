import { Failure } from "@destack/error";
import { ViewState } from "../declare/state.ts";
import type { ViewErroredProperties } from "../declare/view.ts";
import type { Component } from "solid-js";
import { createComponent, type JSX } from "../solid/component.ts";
import { Errored } from "../solid/flow.ts";
import { useOutdated } from "./context.ts";

/** The properties of a view's error boundary. */
export interface BoundaryProperties {
    /** Whether a missing grant goes to the view to ask the person, or shows in place. */
    readonly ungranted: "ask" | "show";
    /** The part drawn in place of the failed children. */
    readonly fallback: Component<ViewErroredProperties>;
    /** The children. */
    readonly children: JSX.Element;
}

/** Render children, with their failure in place. */
export function Boundary(properties: BoundaryProperties): JSX.Element {
    const isOutdated = useOutdated();

    return createComponent(Errored, {
        fallback: (thrown: () => unknown, reset: () => void) => {
            // pass on page-wide failures and asked grants
            const state = ViewState.of(Failure.of(thrown()));
            const isAsked = properties.ungranted === "ask" && state === "ungranted";
            if (ViewState.isPageWide(state) || isAsked) {
                throw thrown();
            }

            // draw the failure in place
            const failure = Failure.of(ViewState.error(thrown(), isOutdated()));

            return createComponent(properties.fallback, {
                failure,
                retry: ViewState.isRecovering(thrown()) ? null : reset,
            });
        },
        get children() {
            return properties.children;
        },
    });
}
