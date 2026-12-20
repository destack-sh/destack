import { Failure } from "@destack/error";
import { ViewState } from "../declare/state.ts";
import type { ViewErroredProperties } from "../declare/view.ts";
import type { Component } from "solid-js";
import { createComponent, type JSX } from "../solid/component.ts";
import { Errored } from "../solid/flow.ts";
import { ViewError } from "../error/error.ts";
import { useOutdated, useTelemetry } from "./context.ts";

/** The states the whole view resolves, by whether a missing grant goes to the person. */
const VIEW_STATES: Readonly<Record<BoundaryProperties["ungranted"], ReadonlySet<ViewState>>> = {
    ask: new Set(["unauthorized", "ungranted"]),
    show: new Set(["unauthorized"]),
};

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
    const telemetry = useTelemetry();
    const isOutdated = useOutdated();

    return createComponent(Errored, {
        fallback: (thrown: () => unknown, reset: () => void) => {
            // pass on the view's failures
            const state = ViewState.of(Failure.of(thrown()));
            if (VIEW_STATES[properties.ungranted].has(state)) {
                throw thrown();
            }

            // read a module the outdated page cannot load as its build, as the served build drops its chunks
            const error =
                isOutdated() && ViewError.is(thrown(), "MODULE_UNREACHABLE")
                    ? ViewError.of(
                          "BUILD_CONFLICT",
                          "cannot load page module: its origin serves another build",
                          { cause: thrown() },
                      )
                    : thrown();

            // record the failure in place
            const failure = ViewState.record(error, telemetry);

            return createComponent(properties.fallback, { failure, retry: reset });
        },
        get children() {
            return properties.children;
        },
    });
}
