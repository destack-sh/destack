import { Failure } from "@destack/error";
import type { Environment } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import * as style from "@destack/style";
import { present, schema } from "@destack/schema";
import { InstallationOrigin, SpaceAddress } from "@destack/account/address";
import { HOME_INSTALLATION } from "@destack/account/object";
import type { Address } from "@destack/object";
import { OriginPath, type ViewCategory } from "@destack/package";
import type { JSX } from "../solid/component.ts";
import { ViewAddress } from "../declare/address.ts";
import { ViewState } from "../declare/state.ts";
import { PageHead } from "../declare/render.ts";
import {
    BUILD_PARAMETER,
    CATEGORY_PARAMETER,
    HOST_PARAMETER,
    PANEL_PARAMETER,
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

/** The styles of a framed view: it fills its box, without the frame's own border. */
const styles = style.create({
    frame: {
        blockSize: "100%",
        borderWidth: 0,
        display: "block",
        inlineSize: "100%",
    },
    // leave the shell's ground until the app's first render settles
    hidden: {
        visibility: "hidden",
    },
});

/** An app's answer to Home's token exchange: its session (RFC 8693 2.2.1). */
const Token = schema.looseObject({ access_token: schema.string().min(1) });

/** How the element shows the view. */
type Shown =
    | { readonly kind: "frame"; readonly location: string }
    | {
          readonly kind: "mount";
          readonly location: string;
          readonly session: string;
          readonly head: PageHead;
      };

/** Why an element opens its view: first, at a new revision or trust, at consent, or on retry. */
type FrameLoad = "start" | "revision" | "trust" | "consent" | "retry";

/** An installation's view as an element opens it. */
export interface FrameElementProperties {
    /** The address of the view to open, or the location of a view the page already serves. */
    readonly address: Address | URL;
    /** The category the element opens the view in. */
    readonly category: ViewCategory;
    /** The panel of the view the element opens, its screens when absent. */
    readonly panel?: string;
    /** The revision the installation serves; a change opens the view again. */
    readonly revision?: string | undefined;
    /** Whether the space lets the view run in the page, else in its own frame. */
    readonly trust: "trusted" | "untrusted";
    /** The element's accessible name. */
    readonly title: string;
    /** The app as the shell sees it. */
    readonly frame: Frame;
    /** Styles beside the element's own. */
    readonly xstyle?: style.Styles;
}

/** Show an installation's view: mounted in the page when the space trusts it, else framed. */
export function FrameElement(properties: FrameElementProperties): JSX.Element {
    // open the view until the element goes
    const closing = new AbortController();
    onCleanup(() => closing.abort());
    const frame = untrack(() => properties.frame);
    useFrames()().adopt(frame, closing.signal);
    const mount = useMount();
    const actions = useActions();
    const environment = useEnvironment();
    const { log } = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    const opened = useView(properties, closing.signal, log);
    const [element, setElement] = createSignal<HTMLElement>();

    // attach a mounted view until the signal aborts
    const attach = async (
        shown: Extract<Shown, { readonly kind: "mount" }>,
        into: HTMLElement,
        signal: AbortSignal,
    ) => {
        // link its stylesheets
        const { head, session, location } = shown;
        const context = present(head.context, "the context of a mounted view");
        const links = head.stylesheets.map((href) =>
            Object.assign(document.createElement("link"), { rel: "stylesheet", href }),
        );
        document.head.append(...links);
        signal.addEventListener("abort", () => links.forEach((link) => link.remove()), {
            once: true,
        });

        // attach it over a port
        const attaching = present(mount().attach, "a browser page mounting the view");
        const { port1, port2 } = new MessageChannel();
        frame.connect(port1, into, signal, log);
        const { origin } = new URL(environment.navigation.currentEntry.url);
        await attaching(
            head.script,
            {
                context,
                root: `${new URL(location).origin}${context.base}`,
                session,
                host: {
                    kind: "mount",
                    origin,
                    port: port2,
                    element: into,
                    url: location,
                    category: untrack(() => properties.category),
                    panel: untrack(() => properties.panel) ?? null,
                },
                actions,
            },
            signal,
        );
    };
    createEffect(
        () => ({ shown: opened.shown(), into: element() }),
        ({ shown, into }) => {
            // attach a mounted view once placed
            if (shown?.kind !== "mount" || into === undefined) {
                return;
            }

            // show a failed attach as the app's failure
            const attaching = new AbortController();
            const signal = AbortSignal.any([closing.signal, attaching.signal]);
            attach(shown, into, signal).catch((error: unknown) => {
                if (!signal.aborted) {
                    frame.fail(error, log);
                }
            });

            return () => attaching.abort();
        },
    );

    return (
        <Show
            when={opened.failure()}
            keyed
            fallback={
                <Show when={opened.shown()} keyed>
                    {(shown) => (
                        <Show
                            when={shown.kind === "frame"}
                            fallback={
                                <div
                                    ref={setElement}
                                    role="region"
                                    aria-label={properties.title}
                                    data-slot={frame.isShown() ? undefined : "loading"}
                                    aria-busy={frame.isShown() ? undefined : "true"}
                                    {...style.attrs([
                                        styles.frame,
                                        !frame.isShown() && styles.hidden,
                                        properties.xstyle,
                                    ])}
                                />
                            }
                        >
                            {/* Frame on the view's origin */}
                            <iframe
                                ref={(framing) => frame.attach(framing, closing.signal, log)}
                                src={shown.location}
                                title={properties.title}
                                allow="clipboard-read; clipboard-write; fullscreen"
                                data-slot={frame.isShown() ? undefined : "loading"}
                                aria-busy={frame.isShown() ? undefined : "true"}
                                {...style.attrs([
                                    styles.frame,
                                    !frame.isShown() && styles.hidden,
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
                        <ViewErrored failure={refused} retry={() => opened.retry()} />
                    </Show>
                </div>
            )}
        </Show>
    );
}

/** Open an element's view at each revision, trust and consent. */
function useView(
    properties: FrameElementProperties,
    signal: AbortSignal,
    log: TelemetryScope["log"],
): {
    readonly shown: Accessor<Shown | undefined>;
    readonly failure: Accessor<Failure | undefined>;
    readonly retry: () => void;
} {
    // open the view
    const mount = useMount();
    const { network } = useEnvironment();
    const frame = untrack(() => properties.frame);
    const [shown, setShown] = createSignal<Shown>();
    const failure = () => frame.failure() ?? undefined;
    let loading = new AbortController();
    const load = (reason: FrameLoad) => {
        // end the last load and clear the failure
        loading.abort();
        frame.clearFailure();
        loading = new AbortController();
        const loadSignal = AbortSignal.any([signal, loading.signal]);

        // log the load and its reason
        const address = untrack(() => properties.address);
        const trust = untrack(() => properties.trust);
        log.info("destack.frame.loading", {
            "destack.frame.title": untrack(() => properties.title),
            "destack.frame.category": untrack(() => properties.category),
            "destack.frame.panel": untrack(() => properties.panel) ?? "",
            "destack.frame.reason": reason,
            "destack.frame.revision": untrack(() => properties.revision) ?? "",
            "destack.frame.trust": trust,
        });

        // show the view, else its refusal
        const opening: Promise<Shown> =
            address instanceof URL
                ? Promise.resolve({ kind: "frame", location: address.href })
                : show(mount(), address, trust, network, loadSignal);
        opening.then(
            (opened) => {
                // add the host, category and panel
                const at = new URL(opened.location);
                at.searchParams.set(HOST_PARAMETER, new URL(mount().origin("/").url).origin);
                at.searchParams.set(
                    CATEGORY_PARAMETER,
                    untrack(() => properties.category),
                );
                const panel = untrack(() => properties.panel);
                if (panel !== undefined) {
                    at.searchParams.set(PANEL_PARAMETER, panel);
                }
                setShown({ ...opened, location: at.href });
            },
            (error: unknown) => {
                // fail the frame on a refused view, which its shell reads too
                if (!loadSignal.aborted) {
                    setShown(undefined);
                    frame.fail(error, log);
                }
            },
        );
    };

    // open it first, then again only when revision or trust actually changes
    let last: { readonly revision: string | undefined; readonly trust: string } | undefined;
    createEffect(
        () => ({ revision: properties.revision, trust: properties.trust }),
        (next) => {
            // open it the first time
            const previous = last;
            last = next;
            if (previous === undefined) {
                load("start");
            }
            // open it at another trust
            else if (next.trust !== previous.trust) {
                load("trust");
            }
            // open it at another revision
            else if (next.revision !== previous.revision) {
                load("revision");
            }
        },
    );

    // open it again at each consent while it opens or fails
    untrack(mount).consents.addEventListener(
        CONSENT_EVENT,
        () => {
            if (untrack(shown) === undefined || untrack(failure) !== undefined) {
                load("consent");
            }
        },
        { signal },
    );

    // retry a frame only while it still fails, as a consent may have opened it again already
    const retry = () => {
        if (untrack(failure) !== undefined) {
            load("retry");
        }
    };

    return { shown, failure, retry };
}

/** Find how a page shows an address's view. */
async function show(
    mount: ViewMount,
    address: Address,
    trust: FrameElementProperties["trust"],
    network: Environment["network"],
    signal: AbortSignal,
): Promise<Shown> {
    // read the view's parts
    const { context } = mount;
    const parts = ViewAddress.parts(address) ?? {
        space: SpaceAddress.parse(address),
        installation: HOME_INSTALLATION,
        path: "/",
    };

    // frame another space's view through its universe's link
    if (parts.space !== context.address) {
        return { kind: "frame", location: `${context.universe}/${ViewAddress.of(parts)}` };
    }
    const origin = InstallationOrigin.sibling(new URL(mount.origin("/").url), parts.installation);
    const at = ViewAddress.url(parts, origin);

    // frame an untrusted view of the page's space
    if (trust === "untrusted") {
        return { kind: "frame", location: at };
    }

    // exchange the page's session for the app's
    const exchange = mount.origin(OriginPath.token);
    const exchanged = await exchange.fetch(
        new Request(exchange.url, {
            method: "POST",
            body: new URLSearchParams({
                grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
                resource: at,
            }),
            signal,
        }),
    );
    if (!exchanged.ok) {
        throw Failure.error(await Failure.read(exchanged));
    }
    const session = Token.parse(await exchanged.json()).access_token;

    // ask the view's head for the page's build
    const asked = new URL(at);
    asked.searchParams.set(BUILD_PARAMETER, context.build);
    const answered = await network.fetch(
        new Request(asked, {
            headers: { accept: "application/json", authorization: `Bearer ${session}` },
            signal,
        }),
    );
    const refused = answered.ok ? undefined : await Failure.read(answered);
    if (refused?.reason === "MOUNT_BLOCKED") {
        return { kind: "frame", location: at };
    } else if (refused !== undefined) {
        throw Failure.error(refused);
    }

    return { kind: "mount", location: at, session, head: PageHead.parse(await answered.json()) };
}
