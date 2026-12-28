import { isServer } from "@solidjs/web";
import * as solid from "solid-js";
import { createComponent, type JSX } from "./component.ts";

/** Whether a failure shows in place of what is inside. */
export const FailureContext = solid.createContext<solid.Accessor<boolean>>(() => false);

/** The properties of a failure boundary. */
export interface ErroredProperties {
    /** Draw the failure in place of the children. */
    readonly fallback: (thrown: () => unknown, reset: () => void) => JSX.Element;
    /** The children, which may fail. */
    readonly children: JSX.Element;
}

/** Render children, or their failure. */
export function Errored(properties: ErroredProperties): JSX.Element {
    const isAround = solid.useContext(FailureContext);
    const [isFailed, setFailed] = solid.createSignal(false, { ownedWrite: true });

    return createComponent(solid.Errored, {
        fallback: (thrown: () => unknown, reset: () => void) => {
            // mark the children as failed while the failure shows
            if (!isServer) {
                setFailed(true);
                solid.onCleanup(() => void setFailed(false));
            }

            return properties.fallback(thrown, reset);
        },
        get children() {
            return createComponent(FailureContext, {
                value: () => isAround() || isFailed(),
                get children() {
                    return properties.children;
                },
            });
        },
    });
}
