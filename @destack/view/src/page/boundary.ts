import { Failure } from "@destack/error";
import { ViewState } from "../declare/state.ts";
import type { ViewErroredProperties } from "../declare/view.ts";
import type { Component } from "solid-js";
import { createComponent, type JSX } from "../solid/component.ts";
import { Errored } from "../solid/flow.ts";
import { ViewError } from "../error/error.ts";
import { useMount, useTelemetry } from "./context.ts";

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
    const mount = useMount();

    return createComponent(Errored, {
        fallback: (thrown: () => unknown, reset: () => void) => {
            // pass on the view's failures
            const state = ViewState.of(Failure.of(thrown()));
            if (VIEW_STATES[properties.ungranted].has(state)) {
                throw thrown();
            }

            // read a failure of an outdated page as its build, as the served build drops its chunks
            const error = mount().isOutdated()
                ? ViewError.of(
                      "BUILD_CONFLICT",
                      `cannot run page build '${mount().context.build}': its origin serves another`,
                      {
                          cause: thrown(),
                      },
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
