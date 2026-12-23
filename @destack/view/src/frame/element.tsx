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
import { EmbeddedMount, MOUNT_ELEMENT, PageHead } from "../declare/render.ts";
import { ViewState } from "../declare/state.ts";
import {
    BUILD_PARAMETER,
    CATEGORY_PARAMETER,
    HOST_PARAMETER,
    PANEL_PARAMETER,
} from "../declare/context.ts";
import { useActions } from "../page/action.ts";
import { useEnvironment, useMount, type ViewMount } from "../page/context.ts";
import { Show } from "../solid/flow.ts";
import {
    type Accessor,
    createEffect,
    createMemo,
    createSignal,
    onCleanup,
    untrack,
} from "../solid/reactive.ts";
import { type Frame, type FrameRegistry, useFrames } from "./frame.ts";

/** The slot of an element a view is mounted in. */
const MOUNT_SLOT = "frame-mount";

/** The styles of a framed view: it fills its box, without the frame's own border. */
const styles = style.create({
    // size a mounted view by its box, as an iframe sizes its page by its viewport
    frame: {
        containerType: "size",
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

/** An app's token exchange answer: its session and optional mount head (RFC 8693). */
const Token = schema.looseObject({
    access_token: schema.string().min(1),
    head: PageHead.exactOptional(),
    mount_blocked: schema.boolean().exactOptional(),
});

/** How the element shows the view. */
type Shown =
    | { readonly kind: "frame"; readonly location: string }
    | {
          readonly kind: "mount";
          readonly location: string;
          readonly session: string;
          readonly head: PageHead;
      };

/** Why an element opens its view. */
type FrameLoad = "start" | "revision" | "trust" | "retry" | "address";

/** An installation's view as an element opens it. */
export interface FrameElementProperties {
    /** The address of the view to open, or the location of a view the page already serves. */
    readonly address: Address | URL;
    /** The category the element opens the view in. */
    readonly category: ViewCategory;
    /** The panel of the view the element opens, its routes when absent. */
    readonly panel?: string;
    /** The installation the address names, absent for the page's own installation. */
    readonly installation?: FrameInstallation;
    /** The element's accessible name. */
    readonly title: string;
    /** The app as the shell sees it. */
    readonly frame: Frame;
    /** Styles beside the element's own. */
    readonly xstyle?: style.Styles;
}

/** Another installation as a frame shows it. */
export interface FrameInstallation {
    /** Whether the space lets its views run in the page, else in their own frame. */
    readonly trust: "trusted" | "untrusted";
    /** The revision it serves; a change opens the view again. */
    readonly revision: string | undefined;
}

/** Find the element whose mounted view an element is in, null for the page's own view. */
export function mountAround(element: Element): HTMLElement | null {
    return element.closest<HTMLElement>(`[data-slot=${MOUNT_SLOT}]`);
}

/** Show an installation's view: mounted in the page when the space trusts it, else framed. */
export function FrameElement(properties: FrameElementProperties): JSX.Element {
    // open the view until the element goes
    const closing = new AbortController();
    onCleanup(() => closing.abort());
    const frame = untrack(() => properties.frame);
    const frames = useFrames()();
    frames.adopt(frame, closing.signal);
    const mount = useMount();
    const actions = useActions();
    const environment = useEnvironment();
    const { log } = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    const opened = useView(properties, frames, closing.signal, log);
    const [element, setElement] = createSignal<HTMLElement>();

    // attach a mounted view until the signal aborts
    const attach = async (
        shown: Extract<Shown, { readonly kind: "mount" }>,
        into: HTMLElement,
        signal: AbortSignal,
    ) => {
        // link stylesheets and modulepreloads not already in the document (deduped by pathname)
        const { head, session, location } = shown;
        const context = present(head.context, "the context of a mounted view");
        appendHeadLinks("stylesheet", head.stylesheets, signal);
        appendHeadLinks("modulepreload", head.preloads, signal);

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
                    frame.fail(ViewState.report(error), log);
                }
            });

            return () => attaching.abort();
        },
    );

    // draw nothing while the app fails, as the kit draws the failure
    return (
        <Show when={opened.failure() === undefined}>
            <Show when={opened.shown()} keyed>
                {(shown) => (
                    <Show
                        when={shown.kind === "frame"}
                        fallback={
                            <div
                                ref={setElement}
                                role="region"
                                data-slot={MOUNT_SLOT}
                                aria-label={properties.title}
                                {...style.attrs([styles.frame, properties.xstyle])}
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
        </Show>
    );
}

/** Fetch the head and code of the page's own views before an element opens them. */
export function useFramePreload(): (address: Address, signal: AbortSignal) => Promise<void> {
    // read what the page opens its views with
    const mount = useMount();
    const frames = useFrames();
    const { network } = useEnvironment();

    return async (address, signal) => {
        // find how the page shows the view, and link the code of a mounted one
        const shown = await show(mount(), frames(), address, undefined, "address", network, signal);
        if (shown.kind === "mount") {
            appendHeadLinks("stylesheet", shown.head.stylesheets, signal);
            appendHeadLinks("modulepreload", [shown.head.script, ...shown.head.preloads], signal);
        }
    };
}

/** Open an element's view at each revision and trust. */
function useView(
    properties: FrameElementProperties,
    frames: FrameRegistry,
    signal: AbortSignal,
    log: TelemetryScope["log"],
): {
    readonly shown: Accessor<Shown | undefined>;
    readonly failure: Accessor<Failure | undefined>;
} {
    // open the view
    const mount = useMount();
    const { network } = useEnvironment();
    const frame = untrack(() => properties.frame);
    const [shown, setShown] = createSignal<Shown>();
    const failure = () => frame.failure() ?? undefined;

    // read each value a load shows
    const address = createMemo(() => properties.address);
    const trust = createMemo(() => properties.installation?.trust);
    const revision = createMemo(() => properties.installation?.revision);
    const title = createMemo(() => properties.title);
    const category = createMemo(() => properties.category);
    const panel = createMemo(() => properties.panel);
    let loading = new AbortController();
    const load = (reason: FrameLoad) => {
        // end the last load and clear the failure
        loading.abort();
        frame.clearFailure();
        loading = new AbortController();
        const loadSignal = AbortSignal.any([signal, loading.signal]);

        // log the load and its reason
        const target = untrack(() => ({
            address: address(),
            title: title(),
            category: category(),
            panel: panel(),
        }));
        const trusted = untrack(trust);
        const installation: FrameInstallation | undefined =
            trusted === undefined ? undefined : { trust: trusted, revision: untrack(revision) };
        log.info("destack.frame.loading", {
            "destack.frame.title": target.title,
            "destack.frame.category": target.category,
            "destack.frame.panel": target.panel ?? "",
            "destack.frame.reason": reason,
            "destack.frame.revision": installation?.revision ?? "",
            "destack.frame.trust": installation?.trust ?? "own",
        });

        // show the view, else its refusal
        const opening: Promise<Shown> =
            target.address instanceof URL
                ? Promise.resolve({ kind: "frame", location: target.address.href })
                : show(mount(), frames, target.address, installation, reason, network, loadSignal);
        opening.then(
            (opened) => {
                // add the host, category and panel
                const at = new URL(opened.location);
                at.searchParams.set(HOST_PARAMETER, new URL(mount().origin("/").url).origin);
                at.searchParams.set(CATEGORY_PARAMETER, target.category);
                if (target.panel !== undefined) {
                    at.searchParams.set(PANEL_PARAMETER, target.panel);
                }
                // keep an already-mounted view of the same build on a revision reload
                const current = untrack(shown);
                if (
                    reason === "revision" &&
                    current?.kind === "mount" &&
                    opened.kind === "mount" &&
                    current.location === at.href &&
                    current.head.context?.build === opened.head.context?.build
                ) {
                    return;
                }
                setShown({ ...opened, location: at.href });
            },
            (error: unknown) => {
                // fail the frame on a refused view, which its shell reads too
                if (!loadSignal.aborted) {
                    setShown(undefined);
                    frame.fail(ViewState.report(error), log);
                }
            },
        );
    };

    // open it first, then again only when revision or trust actually changes
    let last:
        | { readonly revision: string | undefined; readonly trust: string | undefined }
        | undefined;
    createEffect(
        () => ({
            revision: properties.installation?.revision,
            trust: properties.installation?.trust,
        }),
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
            // open it at another revision, or at its first once the open failed
            else if (
                next.revision !== undefined &&
                next.revision !== previous.revision &&
                (previous.revision !== undefined || untrack(frame.failure) !== null)
            ) {
                load("revision");
            }
        },
    );

    // reopen a failed frame at a new address
    createEffect(address, (next, previous) => {
        const isMoved = previous !== undefined && String(next) !== String(previous);
        if (isMoved && untrack(frame.failure) !== null) {
            load("address");
        }
    });

    // open it again on each retry
    //  NOTE #Cleanup: retries pass an event as state; reload through the element instead
    createEffect(
        () => frame.retries(),
        (retries) => {
            if (retries > 0) {
                load("retry");
            }
        },
    );

    return { shown, failure };
}

/** Find how a page shows an address's view. */
async function show(
    mount: ViewMount,
    frames: FrameRegistry,
    address: Address,
    installation: FrameInstallation | undefined,
    reason: FrameLoad,
    network: Environment["network"],
    signal: AbortSignal,
): Promise<Shown> {
    // read the address's page
    const { context } = mount;
    const page = ViewAddress.from(address) ?? {
        space: SpaceAddress.parse(address),
        installation: HOME_INSTALLATION,
        path: "/",
    };

    // frame another space's view through its universe's link
    if (page.space !== context.address) {
        return { kind: "frame", location: `${context.universe}/${ViewAddress.of(page)}` };
    }
    const origin = InstallationOrigin.sibling(new URL(mount.origin("/").url), page.installation);
    const at = new URL(page.path, origin).href;

    // mount the page's own installation, else require another's trust
    const isOwn = page.installation === context.installation.name;
    if (!isOwn && installation === undefined) {
        throw new TypeError(`a frame of installation '${page.installation}' requires its trust`);
    }

    // frame an untrusted view of the page's space
    if (!isOwn && installation?.trust === "untrusted") {
        return { kind: "frame", location: at };
    }

    // use a server-preloaded mount head only on initial load when the document embedded one
    const embedded = reason === "start" ? readEmbeddedMount(at) : undefined;
    if (embedded !== undefined) {
        return { kind: "mount", location: at, session: embedded.session, head: embedded.head };
    }

    // deduplicate concurrent or repeated token exchanges per path and revision, at any query
    const { pathname } = new URL(at);
    const key = `${new URL(pathname, origin).href}\0${installation?.revision ?? ""}`;
    const shown = await frames.mount(
        key,
        () => exchangeMount(mount, at, context.build, network, signal),
        reason === "retry",
    );

    return { ...shown, location: at };
}

/** Exchange the page's session for a sibling app's mount head in one round-trip when supported. */
async function exchangeMount(
    mount: ViewMount,
    at: string,
    build: string,
    network: Environment["network"],
    signal: AbortSignal,
): Promise<Shown> {
    // exchange the page's session for the app's, requesting the mount head inline
    const exchange = mount.origin(OriginPath.token);
    const exchanged = await exchange.fetch(
        new Request(exchange.url, {
            method: "POST",
            body: new URLSearchParams({
                grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
                resource: at,
                [BUILD_PARAMETER]: build,
            }),
            signal,
        }),
    );
    if (!exchanged.ok) {
        throw Failure.error(await Failure.read(exchanged));
    }
    const token = Token.parse(await exchanged.json());
    if (token.mount_blocked === true) {
        return { kind: "frame", location: at };
    } else if (token.head !== undefined) {
        return { kind: "mount", location: at, session: token.access_token, head: token.head };
    }
    const session = token.access_token;

    // fall back to fetching the view's head separately for origins without inline mount heads
    const asked = new URL(at);
    asked.searchParams.set(BUILD_PARAMETER, build);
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

/** Read a server-embedded mount head matching a target URL, absent when none matches. */
function readEmbeddedMount(location: string): EmbeddedMount | undefined {
    // read the embedded script element, ignoring non-browser environments
    if (typeof document === "undefined") {
        return undefined;
    }
    const element = document.getElementById(MOUNT_ELEMENT);
    if (element === null) {
        return undefined;
    }
    const embedded = EmbeddedMount.parse(JSON.parse(element.textContent));
    const expected = new URL(location);
    const actual = new URL(embedded.location);
    if (
        actual.origin !== expected.origin ||
        actual.pathname !== expected.pathname ||
        actual.search !== expected.search
    ) {
        return undefined;
    }

    return embedded;
}

/** Append deduplicated head link elements for a relation and remove them when the signal aborts. */
function appendHeadLinks(
    rel: "stylesheet" | "modulepreload",
    hrefs: readonly string[],
    signal: AbortSignal,
): void {
    // skip hrefs already linked under this relation by pathname
    const loaded = new Set(
        [...document.head.querySelectorAll<HTMLLinkElement>(`link[rel="${rel}"]`)].map(
            (existing) => new URL(existing.href, document.baseURI).pathname,
        ),
    );

    // load them with CORS, so the page reads the rules of an app's origin, as a preview does
    const links = hrefs
        .filter((href) => !loaded.has(new URL(href, document.baseURI).pathname))
        .map((href) =>
            Object.assign(document.createElement("link"), { rel, crossOrigin: "anonymous", href }),
        );
    if (links.length > 0) {
        document.head.append(...links);
        signal.addEventListener("abort", () => links.forEach((link) => link.remove()), {
            once: true,
        });
    }
}
