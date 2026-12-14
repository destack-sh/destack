import * as web from "@solidjs/web";
import { isServer } from "../solid/component.ts";
import { onMount } from "../primitives/utils.ts";
import * as head from "./head.ts";
import type { Display } from "@destack/environment/browser";
import { useEnvironment } from "../page/context.ts";
import { requestIdle } from "../primitives/scheduled.ts";

/** When a third-party script loads. */
export type ScriptStrategy = "beforeInteractive" | "afterInteractive" | "lazyOnload";

/** The properties of a third-party script. */
export interface ScriptProperties {
    /** The script's address. */
    readonly src: string;
    /** When it loads. */
    readonly strategy?: ScriptStrategy;
    /** Call back once the script loads. */
    readonly onLoad?: () => void;
    /** Call back once the script loads, and on every later mount while it stays loaded. */
    readonly onReady?: () => void;
    /** Call back when the script fails to load. */
    readonly onError?: (event: Event) => void;
}

/** Load a third-party script once, in the head or once the page is interactive. */
export function Script(properties: ScriptProperties): web.JSX.Element {
    // write a script that loads before the page is interactive into the head
    const strategy = properties.strategy ?? "afterInteractive";
    if (strategy === "beforeInteractive") {
        return <head.Script src={properties.src} />;
    }

    // add the others on the client once the page settles, or once it is idle after load
    if (!isServer) {
        const environment = useEnvironment();
        onMount(() => {
            if (strategy === "afterInteractive") {
                add(properties);

                return undefined;
            } else {
                return whenIdle(() => add(properties), environment.display);
            }
        });
    }

    return null;
}

/** Render the page's hydration bootstrap, deferring form submits until their forms hydrate. */
export function HydrationScript(): web.JSX.Element {
    // read a form as live once Solid completed its nearest hydration key, or hydrated the page
    const live = `const live=(form)=>{let keyed=form;while(keyed instanceof Element&&!keyed.hasAttribute("_hk"))keyed=keyed.parentNode;const hydration=globalThis._$HY;return hydration===undefined||hydration.completed===null||!(keyed instanceof Element)||hydration.completed.has(keyed)};`;

    // stop the native submit of a form that is not live, then submit it once live, once per form
    const defer = `const deferred=new WeakSet();document.addEventListener("submit",(event)=>{const form=event.target;if(!(form instanceof HTMLFormElement)||live(form))return;event.preventDefault();if(deferred.has(form))return;deferred.add(form);const retry=()=>{if(live(form)){deferred.delete(form);form.requestSubmit(event.submitter)}else requestAnimationFrame(retry)};requestAnimationFrame(retry)},true);`;

    return (
        <>
            <web.HydrationScript />
            <script innerHTML={`{${live}${defer}}`} />
        </>
    );
}

/** The addresses of the scripts that finished loading. */
const loaded = new Set<string>();

/** Add a script to the body once per address, telling a later mount it is ready once loaded. */
function add(properties: ScriptProperties): void {
    // tell a later mount the script is ready, and skip a script the page has already
    const added = [...document.scripts].some(
        (script) => script.getAttribute("src") === properties.src,
    );
    if (added) {
        if (loaded.has(properties.src)) {
            properties.onReady?.();
        }

        return;
    }

    // append it, reporting its load or failure
    const element = document.createElement("script");
    element.src = properties.src;
    element.async = true;
    element.addEventListener(
        "load",
        () => {
            loaded.add(properties.src);
            properties.onLoad?.();
            properties.onReady?.();
        },
        { once: true },
    );
    if (properties.onError !== undefined) {
        element.addEventListener("error", properties.onError, { once: true });
    }
    document.body.append(element);
}

/** Run once the page loaded and its display is idle, returning a cancel function. */
function whenIdle(run: () => void, display: Display): () => void {
    // wait for the load event when the page still loads, then for an idle period
    let cancelIdle: (() => void) | undefined;
    const idle = () => {
        cancelIdle = requestIdle(run, undefined, display);
    };
    if (document.readyState === "complete") {
        idle();
    } else {
        window.addEventListener("load", idle, { once: true });
    }

    return () => {
        window.removeEventListener("load", idle);
        cancelIdle?.();
    };
}
