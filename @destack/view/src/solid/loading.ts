import * as solid from "solid-js";
import { ShellContext } from "../frame/shell.tsx";
import { createComponent, dynamic, type JSX } from "./component.ts";

/** The wait before a loading state shows in milliseconds, as the styles' `loading.delay`. */
export const LOADING_DELAY = 300;

/** The slot of what marks a page as loading. */
const LOADING_SLOT = "loading";

/** The element marking a fallback as loading and busy, which lays out as its children do. */
const Busy = dynamic(() => "span");

/** The properties of a loading boundary. */
export interface LoadingProperties {
    /** What shows while the children load, null for a decoration that nothing waits for. */
    readonly fallback: JSX.Element;
    /** The value whose change shows the fallback again, as Solid's `on` does. */
    readonly on?: unknown;
    /** The children, which may load. */
    readonly children: JSX.Element;
}

/** Render children, showing their fallback marked busy while they load, as `aria-busy` marks. */
export function Loading(properties: LoadingProperties): JSX.Element {
    // mark the fallback busy
    const shell = solid.useContext(ShellContext);
    const busy = () => {
        // hold the first content back
        const { fallback } = properties;
        if (fallback !== null) {
            shell?.startLoading();
        }

        // mark what shows meanwhile
        return createComponent(Busy, {
            "data-slot": LOADING_SLOT,
            "aria-busy": "true",
            style: { display: "contents" },
            children: fallback,
        });
    };

    // draw the children, or the busy fallback while they load
    const show = () =>
        createComponent(solid.Loading, {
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

    // place a decoration inside a boundary that never waits, outside any order around
    return isDecoration(properties)
        ? createComponent(solid.Loading, {
              get children() {
                  return show();
              },
          })
        : show();
}

/** Report whether a boundary's caller gives null itself, without drawing another fallback. */
export function isDecoration(properties: { readonly fallback?: JSX.Element }): boolean {
    return Object.getOwnPropertyDescriptor(properties, "fallback")?.value === null;
}
