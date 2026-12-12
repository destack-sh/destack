import * as solid from "solid-js";
import { createComponent, dynamic, type JSX } from "./component.ts";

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

    // load the children, leaving their failures to the boundary that shows them
    return createComponent(solid.Loading, {
        get on() {
            return properties.on;
        },
        get fallback() {
            return busy();
        },
        get children() {
            return properties.children;
        },
    });
}
