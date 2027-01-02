import { TokenCache } from "@destack/access/token";
import { Failure } from "@destack/error";
import { Backoff, type Environment, OUTAGE_RETRY, RetryPolicy } from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import { TelemetryScope } from "@destack/telemetry";
import * as style from "@destack/style";
import { present, schema } from "@destack/schema";
import { InstallationOrigin, SpaceAddress } from "@destack/account/address";
import { HOME_INSTALLATION } from "@destack/account/object";
import type { Address } from "@destack/object";
import { OriginPath, SessionToken, type ViewCategory } from "@destack/package";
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
import { type Frame, type FrameRegistry, type FrameShown, useFrames } from "./frame.ts";
import { PageCache } from "../device/page.ts";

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
    // leave the shell's ground until the app shows
    hidden: {
        visibility: "hidden",
    },
});

/** An app's token exchange answer: its session and optional mount head (RFC 8693). */
const Token = SessionToken.extend({
    head: PageHead.exactOptional(),
    mount_blocked: schema.boolean().exactOptional(),
});

/** A page's import map. */
const PageImports = schema.looseObject({
    /** The address each import resolves to, by the address it names. */
    imports: schema.record(schema.string(), schema.string()).exactOptional(),
});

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

/** Show an installation's view: mounted in the page when the space trusts it, else framed. */
export function FrameElement(properties: FrameElementProperties): JSX.Element {
    // open the view until the element goes
    const closing = new AbortController();
    onCleanup(() => closing.abort());
    const frame = untrack(() => properties.frame);
    const frames = useFrames()();
    const source = untrack(() => ({
        installation:
            properties.address instanceof URL
                ? null
                : (ViewAddress.from(properties.address)?.installation ?? HOME_INSTALLATION),
        panel: properties.panel ?? null,
    }));
    frames.adopt(frame, source, closing.signal);
    const mount = useMount();
    frame.authorize(untrack(mount).authorization, source.installation);
    const actions = useActions();
    const environment = useEnvironment();
    const { log } = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    const opened = useView(properties, frames, closing.signal, log);
    const [element, setElement] = createSignal<HTMLElement>();

    // attach a mounted view until the signal aborts
    const attach = async (
        shown: Extract<FrameShown, { readonly kind: "mount" }>,
        into: HTMLElement,
        signal: AbortSignal,
    ) => {
        // link its files while it shows
        const { head, session, location } = shown;
        const context = present(head.context, "the context of a mounted view");
        await loadFiles(head, frames, signal);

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
                    frame.lose(ViewState.report(error), log);
                }
            });

            return () => attaching.abort();
        },
    );

    // draw nothing once the app failed for good, as the kit draws the failure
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
        </Show>
    );
}

/** Open an element's view at each revision and trust. */
function useView(
    properties: FrameElementProperties,
    frames: FrameRegistry,
    signal: AbortSignal,
    log: TelemetryScope["log"],
): {
    readonly shown: Accessor<FrameShown | undefined>;
    readonly failure: Accessor<Failure | undefined>;
} {
    // open the view
    const mount = useMount();
    const environment = useEnvironment();
    const { clock, network } = environment;
    const frame = untrack(() => properties.frame);
    const [shown, setShown] = createSignal<FrameShown>();
    const failure = () => (frame.wait() === null ? (frame.failure() ?? undefined) : undefined);

    // replace what the element shows, or take it away
    const replace = (next: FrameShown | undefined) => {
        setShown(next);
        frame.hide();
    };

    // read each value a load shows
    const address = createMemo(() => properties.address);
    const trust = createMemo(() => properties.installation?.trust);
    const revision = createMemo(() => properties.installation?.revision);
    const category = createMemo(() => properties.category);
    const panel = createMemo(() => properties.panel);
    const isFailing = () => untrack(frame.failure) !== null || untrack(frame.wait) !== null;
    const isKept = () => untrack(frame.wait) !== null && untrack(frame.isShown);
    let loading = new AbortController();
    const load = (reason: FrameLoad) => {
        // end the last load, and take away what failed
        loading.abort();
        if (isFailing() && !isKept()) {
            replace(undefined);
        }
        frame.reset();
        loading = new AbortController();
        const loadSignal = AbortSignal.any([signal, loading.signal]);

        // log the load and its reason
        const target = untrack(() => ({
            address: address(),
            category: category(),
            panel: panel(),
        }));
        const trusted = untrack(trust);
        const installation: FrameInstallation | undefined =
            trusted === undefined ? undefined : { trust: trusted, revision: untrack(revision) };
        log.info("destack.frame.loading", {
            "destack.frame.category": target.category,
            "destack.frame.panel": target.panel ?? "",
            "destack.frame.reason": reason,
            "destack.frame.revision": installation?.revision ?? "",
            "destack.frame.trust": installation?.trust ?? "own",
        });

        // open the view, else show its refusal
        const open = async () => {
            // find it
            const opened: FrameShown =
                target.address instanceof URL
                    ? { kind: "frame", location: target.address.href }
                    : await show(
                          mount(),
                          frames,
                          target.address,
                          installation,
                          reason,
                          environment,
                          loadSignal,
                      );

            // add the host, category and panel
            const at = new URL(opened.location);
            at.searchParams.set(HOST_PARAMETER, new URL(mount().origin("/").url).origin);
            at.searchParams.set(CATEGORY_PARAMETER, target.category);
            if (target.panel !== undefined) {
                at.searchParams.set(PANEL_PARAMETER, target.panel);
            }

            // compare the build of the mounted view
            const current = untrack(shown);
            const isSame =
                current?.kind === "mount" &&
                opened.kind === "mount" &&
                current.location === at.href &&
                current.head.context?.link === opened.head.context?.link;

            // leave a trusted view mounted until the outdated page reloads
            const isBlocked =
                current?.kind === "mount" && opened.kind === "frame" && trusted === "trusted";
            if (reason === "revision" && (isSame || isBlocked)) {
                frame.open("mount");
                if (untrack(frame.isShown)) {
                    frame.reveal();
                }

                return;
            }

            // load every file before the last view goes
            if (opened.kind === "mount") {
                await loadFiles(opened.head, frames, loadSignal);
            }
            frame.open(opened.kind);
            replace({ ...opened, location: at.href });
        };
        open().catch((error: unknown) => {
            // leave a load that another one replaced
            if (loadSignal.aborted) {
                return;
            }

            // take the view away, unless it shows and waits for its update's server
            const failed = ViewState.report(error);
            const isUpdate = reason === "revision" && untrack(frame.isShown);
            if (!isUpdate || !Failure.isOutage(failed)) {
                replace(undefined);
            }
            frame.lose(failed, log);
        });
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
                (previous.revision !== undefined || isFailing())
            ) {
                load("revision");
            }
        },
    );

    // reopen a failed frame at a new address
    createEffect(address, (next, previous) => {
        const isMoved = previous !== undefined && String(next) !== String(previous);
        if (isMoved && isFailing()) {
            load("address");
        }
    });

    // open it again after a wait while its server gives no answer
    const losses = new Backoff(OUTAGE_RETRY, clock, network, (failures) =>
        RetryPolicy.draw(`${String(untrack(address))} ${String(failures)}`),
    );
    createEffect(frame.wait, (waiting) => {
        // forget the losses once it shows or fails for good
        if (waiting === null) {
            losses.reset();

            return undefined;
        }

        // wait for the server, until another load
        losses.fail();
        const ending = new AbortController();
        losses.wait(AbortSignal.any([signal, loading.signal, ending.signal])).then(
            () => load(isKept() ? "revision" : "retry"),
            (error: unknown) => {
                if (!Failure.isAbort(error)) {
                    reportError(error);
                }
            },
        );

        return () => ending.abort();
    });

    // open it again on each retry
    //  NOTE #Cleanup: retries pass an event as state; reload through the element instead
    createEffect(
        () => frame.retries(),
        (retries) => {
            if (retries > 0) {
                load(isKept() ? "revision" : "retry");
            }
        },
    );

    return { shown, failure };
}

/** Load a view's files before its import, as Safari never repeats a failed import. */
async function loadFiles(
    head: PageHead,
    frames: FrameRegistry,
    signal: AbortSignal,
): Promise<void> {
    // register the unmapped modules in an import map
    const remaining = mapImports(head.imports ?? {});
    const modules = new Set([head.script, ...head.preloads, ...remaining]);
    await Promise.all([
        ...head.stylesheets.map((href) => frames.load("stylesheet", href, signal)),
        ...[...modules].map((href) => frames.load("modulepreload", href, signal)),
    ]);
    signal.throwIfAborted();
}

/** Find how a page shows an address's view. */
async function show(
    mount: ViewMount,
    frames: FrameRegistry,
    address: Address,
    installation: FrameInstallation | undefined,
    reason: FrameLoad,
    environment: Environment<BrowserCapability>,
    signal: AbortSignal,
): Promise<FrameShown> {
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

    // deduplicate exchanges per path and replace older revisions
    const { pathname } = new URL(at);
    const path = new URL(pathname, origin).href;
    const embedded = reason === "start" ? readEmbeddedMount(at) : undefined;
    const pages = new PageCache(mount.origin("").url, environment);
    const load = async (): Promise<FrameShown> => {
        // take the session in the page
        if (embedded !== undefined) {
            return { kind: "mount", ...embedded, session: async () => embedded.session };
        }

        // exchange for a session, and open the stored page offline
        const exchanged = await exchangeMount(mount, at, context.link, environment, signal).catch(
            async (error: unknown) => {
                // leave an update to the server
                const isLost = Failure.isOutage(Failure.of(error)) && !signal.aborted;
                const head =
                    isLost && reason !== "revision"
                        ? await pages.head(page.installation, pathname)
                        : undefined;
                if (head === undefined) {
                    throw error;
                }

                return storedMount(mount, at, head, environment);
            },
        );

        // store the pages again for a build the device lacks
        if (exchanged.kind === "mount" && exchanged.head.context !== undefined) {
            const { installation: mounted, link, user } = exchanged.head.context;
            const build = { installation: mounted.name, link, user };
            pages.renew(build, mount.signal).catch((error: unknown) => {
                if (!mount.signal.aborted) {
                    reportError(error);
                }
            });
        }

        return exchanged;
    };
    const revision = installation?.revision ?? "";
    const shown = await frames.mount(path, revision, load, reason === "retry");

    return { ...shown, location: at };
}

/** Mount a stored head, and exchange for a session once online. */
function storedMount(
    mount: ViewMount,
    at: string,
    head: PageHead,
    { clock }: Pick<Environment, "clock">,
): FrameShown {
    const sessions = new TokenCache();
    const exchange = async () => (await exchangeToken(mount, at, {}, mount.signal)).access_token;

    return {
        kind: "mount",
        location: at,
        session: async () => await sessions.token(at, clock.now(), exchange),
        head,
    };
}

/** Exchange the page's session for that of a sibling app's page (RFC 8693). */
async function exchangeToken(
    mount: ViewMount,
    resource: string,
    parameters: Readonly<Record<string, string>>,
    signal: AbortSignal,
): Promise<schema.Infer<typeof Token>> {
    // ask the origin of the page
    const exchange = mount.origin(OriginPath.token);
    const body = new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        resource,
        ...parameters,
    });
    const request = new Request(exchange.url, { method: "POST", body, signal });
    const exchanged = await exchange.fetch(request);
    if (!exchanged.ok) {
        throw Failure.error(await Failure.read(exchanged));
    }

    return Token.parse(await exchanged.json());
}

/** Exchange the page's session for a sibling app's mount head in one round-trip when supported. */
async function exchangeMount(
    mount: ViewMount,
    at: string,
    link: string,
    { network }: Pick<Environment, "network">,
    signal: AbortSignal,
): Promise<FrameShown> {
    // exchange the page's session for the app's, requesting the mount head inline
    const token = await exchangeToken(mount, at, { [BUILD_PARAMETER]: link }, signal);
    if (token.mount_blocked === true) {
        return { kind: "frame", location: at };
    } else if (token.head !== undefined) {
        const session = async () => token.access_token;

        return { kind: "mount", location: at, session, head: token.head };
    }

    // fall back to fetching the view's head separately for origins without inline mount heads
    const asked = new URL(at);
    asked.searchParams.set(BUILD_PARAMETER, link);
    const answered = await network.fetch(
        new Request(asked, {
            headers: { accept: "application/json", authorization: `Bearer ${token.access_token}` },
            signal,
        }),
    );
    const refused = answered.ok ? undefined : await Failure.read(answered);
    if (refused?.reason === "MOUNT_BLOCKED") {
        return { kind: "frame", location: at };
    } else if (refused !== undefined) {
        throw Failure.error(refused);
    }

    // mount the head of the answer
    const head = PageHead.parse(await answered.json());

    return { kind: "mount", location: at, session: async () => token.access_token, head };
}

/** Add unmapped host addresses to a supplemental import map, returning any the browser ignored. */
function mapImports(imports: Readonly<Record<string, string>>): string[] {
    // collect every address already mapped across existing import map scripts
    const mapped = new Set<string>();
    for (const element of document.querySelectorAll<HTMLScriptElement>("script[type=importmap]")) {
        const parsed = PageImports.parse(JSON.parse(element.textContent)).imports ?? {};
        for (const address of Object.keys(parsed)) {
            mapped.add(address);
        }
    }

    // append an import map for the addresses not mapped yet
    const missing = Object.entries(imports).filter(([address]) => !mapped.has(address));
    if (missing.length === 0) {
        return [];
    }
    const script = document.createElement("script");
    script.type = "importmap";
    script.textContent = JSON.stringify({ imports: Object.fromEntries(missing) });
    document.head.append(script);

    // preload shims in a browser without import map support
    const [first] = missing;
    if (first !== undefined && isImportMapped(first[0], first[1])) {
        return [];
    }

    return missing.map(([address]) => address);
}

/** Report whether the browser's module resolver maps an address to its target chunk. */
function isImportMapped(address: string, target: string): boolean {
    if (typeof import.meta.resolve !== "function") {
        return false;
    }
    try {
        const resolved = new URL(import.meta.resolve(address), document.baseURI).href;
        const expected = new URL(target, document.baseURI).href;

        return resolved === expected;
    } catch {
        return false;
    }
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
