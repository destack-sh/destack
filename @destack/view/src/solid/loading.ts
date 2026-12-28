import { isServer } from "@solidjs/web";
import * as solid from "solid-js";
import { useEnvironment } from "../page/context.ts";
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
    /** What shows while the children load, null for a decoration that needs no sign. */
    readonly fallback: JSX.Element;
    /** How long what is around waits for the children too, in milliseconds, none by default. */
    readonly delay?: number | undefined;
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
        // load what is around as well until the delay ends
        const { fallback, delay } = properties;
        const isLate = isServer || delay === undefined ? () => true : createDelay(delay);

        // hold the first content back
        if (fallback !== null) {
            shell?.startLoading();
        }

        return createComponent(Busy, {
            "data-slot": LOADING_SLOT,
            "aria-busy": "true",
            style: { display: "contents" },
            get children() {
                return isLate() ? fallback : null;
            },
        });
    };

    // load the children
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

/** Report that a delay ended, pending until then. */
function createDelay(delay: number): solid.Accessor<boolean> {
    const { clock } = useEnvironment();

    return solid.createMemo(async () => {
        // mark the page as loading
        const mark = document.createElement("span");
        mark.hidden = true;
        mark.ariaBusy = "true";
        mark.dataset["slot"] = LOADING_SLOT;
        document.body.append(mark);

        // stop with the fallback
        const stopping = new AbortController();
        solid.onCleanup(() => {
            mark.remove();
            stopping.abort();
        });
        await clock.sleep(delay, stopping.signal);

        return true;
    });
}
