import { Failure } from "@destack/error";
import { TelemetryScope } from "@destack/telemetry";
import * as style from "@destack/style";
import { present, schema } from "@destack/schema";
import type { JSX } from "../solid/component.ts";
import type { Address } from "@destack/object";
import { OpenPath } from "../declare/address.ts";
import { ComponentDefaultsContext } from "../declare/component.ts";
import type { ViewCategory } from "@destack/package";
import { CATEGORY_PARAMETER, PANEL_PARAMETER, ViewContext } from "../declare/context.ts";
import { useActions } from "../page/action.ts";
import { CONSENT_EVENT, useEnvironment, useMount, type ViewMount } from "../page/context.ts";
import { ErrorFallback } from "../page/fallback.tsx";
import { useLocale } from "../page/locale.ts";
import { useContext } from "../solid/context.ts";
import { Show } from "../solid/flow.ts";
import { createEffect, createSignal, onCleanup, untrack } from "../solid/reactive.ts";
import { type Frame, useFrames } from "./frame.ts";

/** A page origin's answer to an open call: the view's address at its origin, with its launch. */
const Opened = schema.object({ location: schema.url() });

/** A view origin's answer to a JSON launch. */
const Launched = schema.object({ session: schema.string().min(1) });

/** A view origin's answer to a mounting page. */
const Mounted = schema.object({
    context: ViewContext,
    module: schema.string().min(1),
    stylesheets: schema.array(schema.string()),
});

/** The styles of a framed view: it fills its box, without the frame's own border. */
const styles = style.create({
    frame: {
        blockSize: "100%",
        borderWidth: 0,
        display: "block",
        inlineSize: "100%",
    },
    // leave the shell's ground until the app paints, as a page loading shows nothing yet
    hidden: {
        visibility: "hidden",
    },
});

/** Frame an installation's view on its own origin, opened through the page's open path. */
export function FrameElement(properties: {
    /** The address of the view. */
    readonly address: Address;
    /** The category the frame opens the view in. */
    readonly category: ViewCategory;
    /** The panel of the view the frame opens, its screens when absent. */
    readonly panel?: string;
    /** The revision the installation serves, whose change opens the view again. */
    readonly revision?: string | undefined;
    /** The frame's accessible name, such as the installation's title. */
    readonly title: string;
    /** The framed app as the shell sees it. */
    readonly frame: Frame;
    /** Styles beside the frame's own. */
    readonly xstyle?: style.Styles;
}): JSX.Element {
    // read the framed view's events, and show the frame among the view's, until the frame goes
    const closing = new AbortController();
    onCleanup(() => closing.abort());
    useFrames()().adopt(properties.frame, closing.signal);
    const { log } = TelemetryScope.of(import.meta.destack.package, useEnvironment().telemetry);

    // open the address, keeping where its view is or how the page's origin refused it,
    //  each launch ending the one before it
    const mount = useMount();
    const [location, setLocation] = createSignal<string>();
    const [failure, setFailure] = createSignal<Failure>();
    let launching = new AbortController();
    const load = () => {
        // end the launch before, forget the app's failure, and launch under a new signal
        launching.abort();
        properties.frame.clearFailure();
        launching = new AbortController();
        const signal = AbortSignal.any([closing.signal, launching.signal]);

        // keep the launched view's location, else its refusal
        launch(
            mount().origin,
            untrack(() => properties.address),
            signal,
        ).then(
            (launched) => {
                // name the category the view opens in, and the panel it opens where given
                const at = new URL(launched);
                at.searchParams.set(
                    CATEGORY_PARAMETER,
                    untrack(() => properties.category),
                );
                const panel = untrack(() => properties.panel);
                if (panel !== undefined) {
                    at.searchParams.set(PANEL_PARAMETER, panel);
                }
                setFailure(undefined);
                setLocation(at.href);
            },
            (error: unknown) => {
                // show and log a refused launch
                if (!signal.aborted) {
                    const refused = Failure.of(error);
                    log.info("destack.frame.refused", {
                        "destack.failure.code": refused.code,
                        "destack.failure.reason": refused.reason,
                        "destack.failure.domain": refused.domain,
                        "destack.failure.message": refused.message,
                    });
                    setLocation(undefined);
                    setFailure(refused);
                }
            },
        );
    };

    // open it once, and again at each new revision the installation serves,
    //  the app moving itself and its shell moving it through the frame in between
    createEffect(() => properties.revision, load);

    // open a view the page has not opened yet again at each consent its person gives
    untrack(mount).consents.addEventListener(
        CONSENT_EVENT,
        () => {
            if (untrack(location) === undefined) {
                load();
            }
        },
        { signal: closing.signal },
    );

    // fail on a refused launch, else on an app that failed to load or connect, which stays hidden
    const failed = () => {
        const framed = properties.frame.failure();

        return failure() ?? (framed === null ? undefined : Failure.of(framed));
    };

    return (
        <Show
            when={failed()}
            keyed
            fallback={
                <Show when={location()}>
                    {(at) => (
                        <iframe
                            ref={(framing) => properties.frame.attach(framing, closing.signal, log)}
                            src={at()}
                            title={properties.title}
                            allow="clipboard-read; clipboard-write; fullscreen"
                            {...style.attrs([
                                styles.frame,
                                !properties.frame.isShown() && styles.hidden,
                                properties.xstyle,
                            ])}
                        />
                    )}
                </Show>
            }
        >
            {/* Fallback, drawn anew for each failure */}
            {(refused) => <ErrorFallback failure={refused} retry={load} />}
        </Show>
    );
}

/** Mount an installation's built view in the page. */
export function MountElement(properties: {
    /** The address of the view. */
    readonly address: Address;
    /** The category the element opens the view in. */
    readonly category: ViewCategory;
    /** The panel of the view the element opens, its screens when absent. */
    readonly panel?: string;
    /** The element's accessible name, such as the installation's title. */
    readonly title: string;
    /** The mounted app as the shell sees it. */
    readonly frame: Frame;
    /** Styles beside the element's own. */
    readonly xstyle?: style.Styles;
}): JSX.Element {
    // take the page's actions, language and components
    const mount = useMount();
    const actions = useActions();
    const localization = useLocale();
    const components = useContext(ComponentDefaultsContext);
    const environment = useEnvironment();
    const closing = new AbortController();
    onCleanup(() => closing.abort());
    const { signal } = closing;

    // show the frame among the view's until it goes
    useFrames()().adopt(properties.frame, signal);

    // open the view
    const open = async (element: HTMLElement) => {
        // launch the view for a session
        const json = { accept: "application/json" };
        const address = untrack(() => properties.address);
        const at = new URL(await launch(mount().origin, address, signal));
        const launched = await environment.network.fetch(
            new Request(at, { headers: json, signal }),
        );
        const { session } = Launched.parse(await launched.json());

        // read the view's page, its address the app's first entry
        const url = at.href;
        at.search = "";
        const authorized = { ...json, authorization: `Bearer ${session}` };
        const answered = await environment.network.fetch(
            new Request(at, { headers: authorized, signal }),
        );
        const { context, module, stylesheets } = Mounted.parse(await answered.json());

        // link its stylesheets
        const links = stylesheets.map((href) =>
            Object.assign(document.createElement("link"), { rel: "stylesheet", href }),
        );
        document.head.append(...links);
        signal.addEventListener("abort", () => links.forEach((link) => link.remove()), {
            once: true,
        });

        // attach it over a port
        const attach = present(mount().attach, "a browser page mounting the view");
        const { port1, port2 } = new MessageChannel();
        const { log } = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
        properties.frame.connect(port1, signal, log);
        const { origin } = new URL(environment.navigation.currentEntry.url);
        await attach(
            module,
            {
                context,
                root: `${at.origin}${context.base}`,
                session,
                host: {
                    kind: "mount",
                    origin,
                    port: port2,
                    element,
                    url,
                    category: untrack(() => properties.category),
                    panel: untrack(() => properties.panel) ?? null,
                },
                actions,
                locale: () => localization().tag,
                timeZone: () => localization().timeZone,
                components,
            },
            signal,
        );
    };

    return (
        <div
            ref={(element) => {
                open(element).catch((error: unknown) => {
                    if (!signal.aborted) {
                        globalThis.reportError(error);
                    }
                });
            }}
            role="region"
            aria-label={properties.title}
            {...style.attrs([styles.frame, properties.xstyle])}
        />
    );
}

/** Launch an address through the page's origin, answering its view's address at its origin. */
async function launch(
    origin: ViewMount["origin"],
    address: Address,
    signal: AbortSignal,
): Promise<string> {
    // call the open path as the page
    const endpoint = origin(OpenPath.of(address));
    const json = { accept: "application/json" };
    const response = await endpoint.fetch(new Request(endpoint.url, { headers: json, signal }));
    if (!response.ok) {
        throw Failure.error(await Failure.read(response));
    }

    return Opened.parse(await response.json()).location;
}
