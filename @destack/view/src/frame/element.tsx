import { Failure } from "@destack/error";
import { TelemetryScope } from "@destack/telemetry";
import * as style from "@destack/style";
import { present, schema } from "@destack/schema";
import type { JSX } from "../solid/component.ts";
import type { Address } from "@destack/object";
import { OpenPath } from "../declare/address.ts";
import { ComponentDefaultsContext } from "../declare/component.ts";
import { OriginPath, type ViewCategory } from "@destack/package";
import { CATEGORY_PARAMETER, ViewContext } from "../declare/context.ts";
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
    stylesheets: schema.array(schema.url()),
});

/** The styles of a framed view: it fills its box, without the frame's own border. */
const styles = style.create({
    frame: {
        blockSize: "100%",
        borderWidth: 0,
        display: "block",
        inlineSize: "100%",
    },
});

/** A view launched through the page's origin. */
interface Launch {
    /** The view's address at its origin, in the category it opens in. */
    readonly location: string;
    /** The signal that ends the launch, at the next launch or once the element goes. */
    readonly signal: AbortSignal;
    /** Show a failure of the launched view in its place, with a retry. */
    readonly fail: (error: unknown) => void;
}

/** Frame an installation's view on its own origin, opened through the page's open path. */
export function FrameElement(properties: {
    /** The address of the view. */
    readonly address: Address;
    /** The category the frame opens the view in. */
    readonly category: ViewCategory;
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

    return (
        <Launcher
            address={properties.address}
            category={properties.category}
            revision={properties.revision}
            title={properties.title}
            xstyle={properties.xstyle}
        >
            {(launched) => (
                <iframe
                    ref={(framing) => properties.frame.attach(framing, closing.signal)}
                    src={launched().location}
                    title={properties.title}
                    allow="clipboard-read; clipboard-write; fullscreen"
                    {...style.attrs(styles.frame)}
                />
            )}
        </Launcher>
    );
}

/** Mount an installation's built view in the page. */
export function MountElement(properties: {
    /** The address of the view. */
    readonly address: Address;
    /** The category the element opens the view in. */
    readonly category: ViewCategory;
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

    // show the frame among the view's until it goes
    useFrames()().adopt(properties.frame, closing.signal);

    // open a launched view in the element
    const open = async (element: HTMLElement, launched: Launch) => {
        // read the launch's session, refusing the origin's failure
        const { signal } = launched;
        const json = { accept: "application/json" };
        const at = new URL(launched.location);
        const answered = await environment.network.fetch(
            new Request(at, { headers: json, signal }),
        );
        if (!answered.ok) {
            throw Failure.error(await Failure.read(answered));
        }
        const { session } = Launched.parse(await answered.json());

        // read the view's page, refusing the origin's failure
        at.search = "";
        const authorized = { ...json, authorization: `Bearer ${session}` };
        const page = await environment.network.fetch(
            new Request(at, { headers: authorized, signal }),
        );
        if (!page.ok) {
            throw Failure.error(await Failure.read(page));
        }
        const { context, module, stylesheets } = Mounted.parse(await page.json());

        // link its stylesheets
        const links = stylesheets.map((href) =>
            Object.assign(document.createElement("link"), { rel: "stylesheet", href }),
        );
        document.head.append(...links);
        signal.addEventListener("abort", () => links.forEach((link) => link.remove()), {
            once: true,
        });

        // attach it over a port, loading its chunks from the page's origin to share its runtime
        const attach = present(mount().attach, "a browser page mounting the view");
        const chunk = mount().origin(`${OriginPath.chunk}/${module}`).url;
        const { port1, port2 } = new MessageChannel();
        properties.frame.connect(port1, signal);
        const { origin } = new URL(environment.navigation.currentEntry.url);
        await attach(
            chunk,
            {
                context,
                address: at.href,
                root: `${at.origin}${context.base}`,
                session,
                host: {
                    kind: "mount",
                    origin,
                    port: port2,
                    element,
                    category: untrack(() => properties.category),
                },
                actions,
                locale: () => localization.tag,
                timeZone: () => localization.timeZone,
                components,
            },
            signal,
        );
    };

    return (
        <Launcher
            address={properties.address}
            category={properties.category}
            title={properties.title}
            xstyle={properties.xstyle}
        >
            {(launched) => (
                <Show when={launched()} keyed>
                    {(each) => (
                        <div
                            ref={(element) => {
                                open(element, each).catch(each.fail);
                            }}
                            {...style.attrs(styles.frame)}
                        />
                    )}
                </Show>
            )}
        </Launcher>
    );
}

/** Launch a view through the page's origin into one box: the view, or its failure with a retry. */
function Launcher(properties: {
    /** The address of the view. */
    readonly address: Address;
    /** The category the view opens in. */
    readonly category: ViewCategory;
    /** The revision the installation serves, whose change launches the view again. */
    readonly revision?: string | undefined;
    /** The box's accessible name, such as the installation's title. */
    readonly title: string;
    /** Styles beside the box's own, which hold in every state. */
    readonly xstyle?: style.Styles;
    /** Show the launched view. */
    readonly children: (launched: () => Launch) => JSX.Element;
}): JSX.Element {
    // keep the launched view, else how it failed, each launch ending the one before it
    const mount = useMount();
    const closing = new AbortController();
    onCleanup(() => closing.abort());
    const [launched, setLaunched] = createSignal<Launch>();
    const [failure, setFailure] = createSignal<Failure>();
    let launching = new AbortController();
    const { telemetry } = useEnvironment();
    const load = (trigger: "revision" | "consent" | "retry") => {
        // log each launch with what started it
        const revision = untrack(() => properties.revision);
        TelemetryScope.of(import.meta.destack.package, telemetry).log.info("destack.view.launch", {
            "destack.view.title": untrack(() => properties.title),
            ...(revision === undefined ? {} : { "destack.view.revision": revision }),
            "destack.launch.trigger": trigger,
        });

        // end the launch before, and launch under a signal of its own
        launching.abort();
        launching = new AbortController();
        const signal = AbortSignal.any([closing.signal, launching.signal]);
        const fail = (error: unknown) => {
            // show it in the view's place, reporting an undeclared one, unless a later launch ended this one
            if (!signal.aborted) {
                if (!Failure.isDeclared(error)) {
                    globalThis.reportError(error);
                }
                setLaunched(undefined);
                setFailure(Failure.of(error));
            }
        };

        // keep the launch at its location in the view's category, else its failure
        launch(
            mount().origin,
            untrack(() => properties.address),
            signal,
        ).then((location) => {
            // name the category the view opens in
            const at = new URL(location);
            at.searchParams.set(
                CATEGORY_PARAMETER,
                untrack(() => properties.category),
            );
            setFailure(undefined);
            setLaunched({ location: at.href, signal, fail });
        }, fail);
    };

    // launch once, and again at each new revision the installation serves,
    //  the app moving itself and its shell moving it through the frame in between
    createEffect(
        () => properties.revision,
        () => load("revision"),
    );

    // launch a view the page has not launched yet again at each consent its person gives
    untrack(mount).consents.addEventListener(
        CONSENT_EVENT,
        () => {
            if (untrack(launched) === undefined) {
                load("consent");
            }
        },
        { signal: closing.signal },
    );

    // show the view, or each failure in a fallback of its own, in one box styled in every state
    return (
        <div
            role="region"
            aria-label={properties.title}
            {...style.attrs([styles.frame, properties.xstyle])}
        >
            <Show
                when={failure()}
                keyed
                fallback={<Show when={launched()}>{properties.children}</Show>}
            >
                {(refused) => <ErrorFallback failure={refused} retry={() => load("retry")} />}
            </Show>
        </div>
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
