import { Failure } from "@destack/error";
import { TelemetryScope } from "@destack/telemetry";
import * as style from "@destack/style";
import { present, schema } from "@destack/schema";
import type { JSX } from "../solid/component.ts";
import type { Address } from "@destack/object";
import { Opened, OpenPath } from "../declare/address.ts";
import { ViewState } from "../declare/state.ts";
import type { ViewCategory } from "@destack/package";
import {
    BUILD_PARAMETER,
    CATEGORY_PARAMETER,
    PANEL_PARAMETER,
    ViewContext,
} from "../declare/context.ts";
import { useActions } from "../page/action.ts";
import { CONSENT_EVENT, useEnvironment, useMount, type ViewMount } from "../page/context.ts";
import { ViewErrored } from "../page/status.tsx";
import { Show } from "../solid/flow.ts";
import {
    type Accessor,
    createEffect,
    createSignal,
    onCleanup,
    untrack,
} from "../solid/reactive.ts";
import { type Frame, useFrames } from "./frame.ts";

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

/** An installation's view as an element opens it. */
interface ElementView {
    /** The address of the view to launch, or the location of a view the page already serves. */
    readonly address: Address | URL;
    /** The category the element opens the view in. */
    readonly category: ViewCategory;
    /** The panel of the view the element opens, its screens when absent. */
    readonly panel?: string;
    /** The revision the installation serves, whose change opens the view again. */
    readonly revision?: string | undefined;
    /** The element's accessible name, such as the installation's title. */
    readonly title: string;
    /** The app as the shell sees it. */
    readonly frame: Frame;
    /** Styles beside the element's own. */
    readonly xstyle?: style.Styles;
}

/** Show an installation's view framed or mounted, as the page's origin answers. */
export function FrameElement(properties: ElementView): JSX.Element {
    // launch the view until the element goes, showing the app among the view's
    const closing = new AbortController();
    onCleanup(() => closing.abort());
    useFrames()().adopt(properties.frame, closing.signal);
    const mount = useMount();
    const actions = useActions();
    const environment = useEnvironment();
    const { log } = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    const launched = useLaunch(properties, closing.signal, log);
    const [element, setElement] = createSignal<HTMLElement>();

    // attach a mounted view at its location until the signal aborts
    const attach = async (at: URL, into: HTMLElement, signal: AbortSignal) => {
        // read the view's session at its location
        const json = { accept: "application/json" };
        const opened = await environment.network.fetch(new Request(at, { headers: json, signal }));
        const { session } = Launched.parse(await opened.json());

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
        const attaching = present(mount().attach, "a browser page mounting the view");
        const { port1, port2 } = new MessageChannel();
        properties.frame.connect(port1, into, signal, log);
        const { origin } = new URL(environment.navigation.currentEntry.url);
        await attaching(
            module,
            {
                context,
                root: `${at.origin}${context.base}`,
                session,
                host: {
                    kind: "mount",
                    origin,
                    port: port2,
                    element: into,
                    url,
                    category: untrack(() => properties.category),
                    panel: untrack(() => properties.panel) ?? null,
                },
                actions,
            },
            signal,
        );
    };
    createEffect(
        () => ({ opened: launched.opened(), into: element() }),
        ({ opened, into }) => {
            // attach a mounted view once placed
            if (opened?.isolation !== "mount" || into === undefined) {
                return;
            }

            // show a failed attach as the app's failure, until the next launch or the element goes
            const attaching = new AbortController();
            const signal = AbortSignal.any([closing.signal, attaching.signal]);
            attach(new URL(opened.location), into, signal).catch((error: unknown) => {
                if (!signal.aborted) {
                    properties.frame.fail(error, log);
                }
            });

            return () => attaching.abort();
        },
    );

    return (
        <Show
            when={launched.failed()}
            keyed
            fallback={
                <Show when={launched.opened()} keyed>
                    {(opened) => (
                        <Show
                            when={opened.isolation === "frame"}
                            fallback={
                                <div
                                    ref={setElement}
                                    role="region"
                                    aria-label={properties.title}
                                    data-slot={properties.frame.isShown() ? undefined : "loading"}
                                    aria-busy={properties.frame.isShown() ? undefined : "true"}
                                    {...style.attrs([
                                        styles.frame,
                                        !properties.frame.isShown() && styles.hidden,
                                        properties.xstyle,
                                    ])}
                                />
                            }
                        >
                            {/* Frame on the view's origin */}
                            <iframe
                                ref={(framing) =>
                                    properties.frame.attach(framing, closing.signal, log)
                                }
                                src={opened.location}
                                title={properties.title}
                                allow="clipboard-read; clipboard-write; fullscreen"
                                data-slot={properties.frame.isShown() ? undefined : "loading"}
                                aria-busy={properties.frame.isShown() ? undefined : "true"}
                                {...style.attrs([
                                    styles.frame,
                                    !properties.frame.isShown() && styles.hidden,
                                    properties.xstyle,
                                ])}
                            />
                        </Show>
                    )}
                </Show>
            }
        >
            {/* Failure, in the element's styles: a panel leaves a missing grant to its screens */}
            {(refused) => (
                <div {...style.attrs(properties.xstyle)}>
                    <Show
                        when={
                            properties.panel === undefined || ViewState.of(refused) !== "ungranted"
                        }
                    >
                        <ViewErrored failure={refused} retry={launched.load} />
                    </Show>
                </div>
            )}
        </Show>
    );
}

/** Launch an element's view at each revision and consent, keeping where and how it opens. */
function useLaunch(
    properties: ElementView,
    signal: AbortSignal,
    log: TelemetryScope["log"],
): {
    readonly opened: Accessor<Opened | undefined>;
    readonly failed: Accessor<Failure | undefined>;
    readonly load: () => void;
} {
    // open the address, keeping where its view is and how it runs, or how the page's origin refused it,
    //  each launch ending the one before it
    const mount = useMount();
    const [opened, setOpened] = createSignal<Opened>();
    const [failure, setFailure] = createSignal<Failure>();
    let launching = new AbortController();
    const load = () => {
        // end the launch before, forget the app's failure, and launch under a new signal
        launching.abort();
        properties.frame.clearFailure();
        launching = new AbortController();
        const launchSignal = AbortSignal.any([signal, launching.signal]);

        // keep the launched view's answer, a location the page serves framed, else its refusal
        const address = untrack(() => properties.address);
        const launched: Promise<Opened> =
            address instanceof URL
                ? Promise.resolve({ location: address.href, isolation: "frame" })
                : launch(mount(), address, launchSignal);
        launched.then(
            (answer) => {
                // name the category the view opens in, and the panel it opens where given
                const at = new URL(answer.location);
                at.searchParams.set(
                    CATEGORY_PARAMETER,
                    untrack(() => properties.category),
                );
                const panel = untrack(() => properties.panel);
                if (panel !== undefined) {
                    at.searchParams.set(PANEL_PARAMETER, panel);
                }
                setFailure(undefined);
                setOpened({ location: at.href, isolation: answer.isolation });
            },
            (error: unknown) => {
                // show and log a refused launch
                if (!launchSignal.aborted) {
                    const refusal = Failure.of(error);
                    log.info("destack.frame.refused", Failure.attributes(refusal));
                    setOpened(undefined);
                    setFailure(refusal);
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
            if (untrack(opened) === undefined) {
                load();
            }
        },
        { signal },
    );

    // fail on a refused launch, else on an app that failed to load or connect
    const failed = () => failure() ?? properties.frame.failure() ?? undefined;

    return { opened, failed, load };
}

/** Launch an address through the page's origin, answering where its view opens and how it runs. */
async function launch(mount: ViewMount, address: Address, signal: AbortSignal): Promise<Opened> {
    // call the open path as the page, naming the build it runs
    const build = new URLSearchParams({ [BUILD_PARAMETER]: mount.context.build });
    const endpoint = mount.origin(`${OpenPath.of(address)}&${build.toString()}`);
    const json = { accept: "application/json" };
    const response = await endpoint.fetch(new Request(endpoint.url, { headers: json, signal }));
    if (!response.ok) {
        throw Failure.error(await Failure.read(response));
    }

    return Opened.parse(await response.json());
}
