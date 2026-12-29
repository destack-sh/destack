import * as solid from "solid-js";
import { createComponent, type JSX } from "./component.ts";

/** The properties of a failure boundary. */
export interface ErroredProperties {
    /** Draw the failure in place of the children. */
    readonly fallback: (thrown: () => unknown, reset: () => void) => JSX.Element;
    /** The children, which may fail. */
    readonly children: JSX.Element;
}

/** Render children, or their failure. */
export function Errored(properties: ErroredProperties): JSX.Element {
    return createComponent(solid.Errored, properties);
}
