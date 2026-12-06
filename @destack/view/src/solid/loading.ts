import * as solid from "solid-js";
import { ViewError } from "../error/error.ts";
import { createComponent, dynamic, isServer, type JSX } from "./component.ts";

/** The element marking a fallback as loading and busy, which lays out as its children do. */
const Busy = dynamic(() => "span");

/** The properties of a loading boundary. */
export interface LoadingProperties {
    /** What shows while the children load, nothing when absent. */
    readonly fallback?: JSX.Element;
    /** The value whose change shows the fallback again, as Solid's `on` does. */
    readonly on?: unknown;
    /** The children, which may load. */
    readonly children: JSX.Element;
}

/** Render children, showing their fallback marked busy while they load, as `aria-busy` marks. */
export function Loading(properties: LoadingProperties): JSX.Element {
    // mark the fallback busy
    const busy = () =>
        createComponent(Busy, {
            "data-slot": "loading",
            "aria-busy": "true",
            style: { display: "contents" },
            get children() {
                return properties.fallback;
            },
        });

    // take a failure: the deadline's as the fallback, any other passed on once, then retried
    let raised: unknown;
    const caught = (failure: unknown, reset: () => void): JSX.Element => {
        // show the fallback where the render's deadline passed
        if (ViewError.is(failure, "RENDER_UNAVAILABLE")) {
            return expired(reset, busy);
        }
        // pass a new failure on to the outer boundary
        else if (failure !== raised) {
            raised = failure;
            throw failure;
        }
        // load the children anew once the outer boundary retries
        else {
            reset();

            return undefined;
        }
    };

    // load the children, catching their failures
    return createComponent(solid.Loading, {
        get on() {
            return properties.on;
        },
        get fallback() {
            return busy();
        },
        get children() {
            return createComponent(solid.Errored, {
                fallback: (failure: () => unknown, reset: () => void) => caught(failure(), reset),
                get children() {
                    return properties.children;
                },
            });
        },
    });
}

/** Show the fallback of children the render's deadline passed, loading them in the browser. */
function expired(reset: () => void, busy: () => JSX.Element): JSX.Element {
    // show the fallback the server streamed, before any owner the browser adds
    const shown = busy();

    // load the children anew in the browser once the page hydrated
    if (!isServer) {
        solid.onSettled(reset);
    }

    return shown;
}
