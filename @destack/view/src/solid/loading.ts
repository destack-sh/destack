import { isServer } from "@solidjs/web";
import * as solid from "solid-js";
import { useEnvironment } from "../page/context.ts";
import { ShellContext } from "../frame/shell.tsx";
import { createComponent, dynamic, type JSX } from "./component.ts";
import { FailureContext } from "./errored.ts";

/** The wait before a loading state shows in milliseconds, as the styles' `loading.delay`. */
export const LOADING_DELAY = 300;

/** How long what is around loading boundaries waits for them by default, absent for none. */
export const LoadingDelayContext = solid.createContext<() => number | undefined>(() => undefined);

/** The slot of what marks a page as loading. */
const LOADING_SLOT = "loading";

/** The element marking a fallback as loading and busy, which lays out as its children do. */
const Busy = dynamic(() => "span");

/** The properties of a loading boundary. */
export interface LoadingProperties {
    /** What shows while the children load, null for a decoration that needs no sign. */
    readonly fallback: JSX.Element;
    /** How long what is around waits for the children too, in milliseconds. */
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
    const around = solid.useContext(LoadingDelayContext);
    let wait: LoadingWait | undefined;
    let marked: JSX.Element;
    const busy = () => {
        // load what is around as well until the wait ends
        const { fallback, delay = around() } = properties;
        const current = isServer || delay === undefined ? undefined : new LoadingWait(delay);
        wait = current;

        // hold the first content back
        if (fallback !== null) {
            shell?.startLoading();
        }

        // mark what shows meanwhile
        marked = createComponent(Busy, {
            "data-slot": LOADING_SLOT,
            "aria-busy": "true",
            style: { display: "contents" },
            get children() {
                return current === undefined || current.isOver() ? fallback : null;
            },
        });

        return marked;
    };

    // load the children
    const shown = createComponent(solid.Loading, {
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

    // end the wait once the children are ready
    const read: unknown = shown;
    if (!isServer && typeof read === "function") {
        const watching = solid.runWithOwner(null, () =>
            solid.createRoot((dispose) => {
                solid.createMemo(() => {
                    if (Reflect.apply(read, undefined, []) !== marked) {
                        wait?.end();
                    }
                });

                return dispose;
            }),
        );
        solid.onCleanup(watching);
    }

    return shown;
}

/** A wait before a loading state shows, which marks the page as loading. */
class LoadingWait {
    /** Whether the wait is over, pending until then. */
    readonly isOver: solid.Accessor<boolean>;
    /** End the wait. */
    readonly end: () => void;

    /** Start a wait until its delay or its end. */
    constructor(delay: number) {
        // end on request
        const { clock } = useEnvironment();
        const ended = Promise.withResolvers<true>();
        this.end = () => ended.resolve(true);

        // end after the delay
        const isFailed = solid.useContext(FailureContext);
        this.isOver = solid.createMemo(async () => {
            // mark the page as loading
            const mark = document.createElement("span");
            mark.hidden = true;
            mark.ariaBusy = "true";
            mark.dataset["slot"] = LOADING_SLOT;
            const unwatch = solid.runWithOwner(null, () =>
                solid.createRoot((dispose) => {
                    solid.createMemo(() => {
                        // remove the mark behind a failure
                        if (isFailed()) {
                            mark.remove();
                        }
                        // show it otherwise
                        else {
                            document.body.append(mark);
                        }
                    });

                    return dispose;
                }),
            );

            // stop with the fallback
            const stopping = new AbortController();
            solid.onCleanup(() => {
                unwatch();
                mark.remove();
                stopping.abort();
            });

            return await Promise.race([
                clock.sleep(delay, stopping.signal).then(() => true),
                ended.promise,
            ]);
        });
    }
}
