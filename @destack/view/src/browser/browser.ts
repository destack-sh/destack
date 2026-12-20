import { IconSprite } from "@destack/icon";
import { type Accessor, createComponent, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { TelemetryScope } from "@destack/telemetry";
import type { Environment } from "@destack/environment";
import type { BrowserCapability, BrowserEnvironment } from "@destack/environment/browser";
import "../styles/styles.ts";
import { Catalog, Locale, Localization, SOURCE_LOCALE } from "@destack/locale";
import { present, Version } from "@destack/schema";
import { OriginPath, PackageId } from "@destack/package";
import type { ChannelReplica } from "@destack/object/client/browser";
import { Scope } from "@destack/sync";
import { principal } from "@destack/access";
import { type Endpoint, ObjectConnection, type ObjectReplica } from "@destack/object/client";
import { LineExporter } from "@destack/environment/line";
import { startTelemetry } from "@destack/telemetry/browser";
import { OtlpExporter, type OtlpSend } from "@destack/telemetry/otlp";
import { TelemetryMeterProvider } from "@destack/telemetry/sdk";
import { CONTEXT_SCOPES, LOG_PARAMETER, type ViewContext } from "../declare/context.ts";
import { PageDevice } from "./device.ts";
import { ObjectDescription, ObjectType, ScopePath } from "@destack/object";
import { user } from "@destack/account/object";
import type { View } from "../declare/view.ts";
import { type ViewAttach, ViewHost, ViewModule, type ViewMount } from "../page/context.ts";
import { INTERACTIVE_MARK } from "../static/mark.ts";
import { ViewPage } from "../static/page.ts";
import type { PersonStyle } from "../page/mount.ts";
import { appendFaces } from "../document/font.tsx";
import { destackFonts } from "../document/typeface.ts";
import { recordVisits } from "./visit.ts";
import { DeviceRole } from "./request.ts";
import { mountPackages } from "../page/view.ts";
import { PageAuthorization } from "./authorization.ts";
import { PaletteContext, Palette } from "../palette/palette.ts";
import { ActionRegistry } from "../page/action.ts";
import { ViewError } from "../error/error.ts";
import { ReloadStream } from "./reload.ts";
import { IconSpriteDocument } from "../page/sprite.ts";
import { Language } from "../page/locale.ts";
import { ViewPerson } from "../scope/person.ts";

/** The scopes opened for a mounted view over its page device. */
interface MountedScopes {
    /** The context scopes' replicas, by scope identifier. */
    readonly scopes: Map<string, ChannelReplica>;
    /** Open another scope over the device while a caller needs it. */
    readonly open: ViewMount["open"];
    /** Describe the space's store once for the window. */
    readonly describe: ViewMount["describe"];
    /** Reconnect the device's sockets. */
    readonly reconnect: () => Promise<void>;
    /** Settles once every context scope's access replica and the person's profile are ready. */
    readonly ready: Promise<void>;
    /** Close the scopes this mount opened. */
    readonly close: () => Promise<void>;
}

/** A view mounted on a page, with its device's scopes and its connections. */
class BrowserMount {
    /** The mount the view renders with. */
    readonly mount: ViewMount;
    /** The device's scopes, once opened. */
    readonly scopes: Promise<MountedScopes>;
    /** The connections, by path. */
    readonly #connections: Map<string, ObjectConnection>;
    /** The page device this mount runs on. */
    readonly #device: PageDevice;
    /** Whether this mount owns the device and closes it on unmount. */
    readonly #isOwner: boolean;

    /** Create a page's mount. */
    constructor(
        mounted: ViewMount,
        scopes: Promise<MountedScopes>,
        connections: Map<string, ObjectConnection>,
        device: PageDevice,
        isOwner: boolean,
    ) {
        // keep the mount, its scopes and what closes with it
        this.mount = mounted;
        this.scopes = scopes;
        this.#connections = connections;
        this.#device = device;
        this.#isOwner = isOwner;
    }

    /** Open a view's mount until the signal aborts. */
    static open(
        module: ViewModule,
        device: PageDevice,
        context: ViewContext,
        authorization: PageAuthorization,
        host: ViewHost | null,
        isOwner: boolean,
        signal: AbortSignal,
        isOutdated: Accessor<boolean>,
        environment: Environment<"workers" | BrowserCapability>,
        personStyle?: () => PersonStyle | undefined,
    ): BrowserMount {
        // open the view's scopes over the page's device
        const { view } = module;
        const { root, session } = authorization;
        const instruments = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
        const scopes = instruments.span("destack.page.tabs", {}, () =>
            BrowserMount.#openScopes(view, device, context, environment),
        );
        const [clients, setClients] = createSignal<ReadonlyMap<string, ObjectReplica>>(new Map(), {
            ownedWrite: true,
        });
        scopes.then((opened) => setClients(opened.scopes)).catch(reportError);

        // call the view's origin
        const call = (path: string): Endpoint => ({
            url: `${root}${path}`,
            fetch: (request) =>
                environment.network.fetch(PageAuthorization.authorize(request, session)),
        });
        const authorize = async (request: Request) => PageAuthorization.authorize(request, session);

        // connect to each path once
        const connections = new Map<string, ObjectConnection>();
        const connect = (path: string, scope: string): ObjectConnection => {
            // reuse the path's connection
            const known = connections.get(path);
            if (known !== undefined) {
                return known.at(scope);
            }

            // else open it
            const connection = ObjectConnection.open({
                scope,
                url: ObjectConnection.url(`${root}${path}`),
                homes: (home) => connect(ScopePath.of(home), home),
                authorize,
                environment,
            });
            connections.set(path, connection);

            return connection;
        };

        // take or open the scope's replica
        const mounted: ViewMount = {
            context,
            clients,
            relations: view.relations,
            open: async (scope, closing) => {
                const opened = await scopes;

                return opened.scopes.get(scope) ?? (await opened.open(scope, closing));
            },
            describe: async () => await (await scopes).describe(),
            packages: mountPackages(view.packages, context.space, call),
            origin: call,
            consent: (refusal) => authorization.request(refusal),
            connect,
            signal,
            isOutdated,
            host,
            attach: (url, page, attaching) =>
                attach(url, page, device, attaching, isOutdated, environment, personStyle),
        };

        return new BrowserMount(mounted, scopes, connections, device, isOwner);
    }

    /** Open each scope a view's context needs over the page's device. */
    static async #openScopes(
        view: View,
        device: PageDevice,
        context: ViewContext,
        environment: Environment<"workers" | BrowserCapability>,
    ): Promise<MountedScopes> {
        // list the roles each context scope plays for the view
        const subject = await device.subject;
        const roles = new Map<string, DeviceRole[]>(
            DeviceRole.played(subject).includes("user") ? [[context.user.id, ["user"]]] : [],
        );
        for (const name of CONTEXT_SCOPES) {
            const scope = context[name];
            const role = name === "account" ? "account" : "space";
            if (scope !== undefined && view.isOpening(name)) {
                roles.set(scope, [...(roles.get(scope) ?? []), role]);
            }
        }
        if (view.objects.some((object) => object.isGlobal)) {
            roles.set(Scope.universe.id, [...(roles.get(Scope.universe.id) ?? []), "universe"]);
        }

        // ask the browser to keep the device's database under storage pressure
        const instruments = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
        environment.storage
            .persist()
            .then((isPersisted) =>
                instruments.log.info("destack.device.persisted", {
                    "destack.storage.persisted": isPersisted,
                }),
            )
            .catch((error: unknown) => globalThis.reportError(error));

        // trace each scope's access readiness without blocking local-first reads
        const traced = (replica: ChannelReplica) => {
            const ready = instruments.span(
                "destack.tab.ready",
                { "destack.scope.id": replica.$scope },
                () => replica.$ready,
            );

            return { replica, ready };
        };

        // play the device's part on every scope once the browser has a device
        const everywhere: DeviceRole[] = subject === undefined ? [] : ["device"];

        // open the first scope through the window's single device channel, and each other scope over it
        const [[first, played] = [context.space, []], ...rest] = [...roles];
        const firstOpened = device.open(
            first,
            DeviceRole.objects(view.objects, [...played, ...everywhere]),
            subject,
            environment,
        );
        const base = firstOpened.replica;
        const owned: ChannelReplica[] = firstOpened.isBase ? [] : [base];
        const openScope = (scope: string, plays: readonly DeviceRole[]) => {
            const replica = base.$at(
                scope,
                DeviceRole.objects(view.objects, [...plays, ...everywhere]),
            );
            owned.push(replica);

            return traced(replica);
        };

        // open the context's scopes, each in the roles it plays
        const opened = [
            ...(roles.size === 0 ? [] : [{ scope: first, ...traced(base) }]),
            ...rest.map(([scope, plays]) => ({ scope, ...openScope(scope, plays) })),
        ];
        const scopes = new Map(opened.map(({ scope, replica }) => [scope, replica] as const));

        // open another scope once while any component asks, closing it when the last stops
        const dynamic = new Map<string, { readonly replica: ChannelReplica; count: number }>();
        const open: ViewMount["open"] = async (scope, signal) => {
            // reuse an already-open context scope
            const shared = scopes.get(scope);
            if (shared !== undefined) {
                return shared;
            }

            // reuse an already-open dynamic scope, incrementing its caller count
            let entry = dynamic.get(scope);
            if (entry === undefined) {
                const plays: DeviceRole[] = scope === Scope.universe.id ? ["universe"] : ["space"];
                const replica = base.$at(
                    scope,
                    DeviceRole.objects(view.objects, [...plays, ...everywhere]),
                );
                void traced(replica).ready.catch(() => undefined);
                entry = { replica, count: 0 };
                dynamic.set(scope, entry);
            }
            entry.count += 1;

            // release this caller's reference on abort, closing the replica when none remain
            const current = entry;
            signal.addEventListener(
                "abort",
                () => {
                    current.count -= 1;
                    if (current.count === 0 && dynamic.get(scope) === current) {
                        dynamic.delete(scope);
                        current.replica.$close().catch(reportError);
                    }
                },
                { once: true },
            );

            // return immediately: reads serve from local OPFS and stream reactively
            return current.replica;
        };

        // track readiness for telemetry and startup failure propagation
        const userReplica = opened.find(({ scope }) => scope === context.user.id)?.replica;
        const person =
            userReplica === undefined ? [] : [new ViewPerson(context.user.id).follow(userReplica)];
        const ready = Promise.all([...opened.map((each) => each.ready), ...person]).then(() => {});

        return {
            scopes,
            open,
            describe: async () => await device.describe(context.space, base),
            reconnect: () => base.$reconnect(),
            ready,
            close: async () => {
                await Promise.all([
                    ...owned.map((replica) => replica.$close()),
                    ...[...dynamic.values()].map((entry) => entry.replica.$close()),
                ]);
                dynamic.clear();
            },
        };
    }

    /** Attach a page's actions to the mount's person now, and to its scopes once opened. */
    async follow(actions: ActionRegistry, signal: AbortSignal): Promise<MountedScopes> {
        // attach the person and space before the page renders, opening scopes once opened
        const { context } = this.mount;
        const page = {
            scope: context.space,
            installation: context.installation.id,
            person: context.user,
        };
        actions.attach(
            {
                ...page,
                clients: new Map(),
                open: async (scope, closing) => await (await this.scopes).open(scope, closing),
            },
            signal,
        );

        // attach the clients once the scopes open
        const opened = await this.scopes;
        actions.attach({ ...page, clients: opened.scopes, open: opened.open }, signal);

        return opened;
    }

    /** Close the connections, scopes and device when owned. */
    async close(): Promise<void> {
        for (const connection of this.#connections.values()) {
            connection.close("the browser closed");
        }
        await (await this.scopes).close();
        if (this.#isOwner) {
            await this.#device.close();
        }
    }
}

/** Mount a client view's page in an element until the signal aborts. */
async function attach(
    url: string,
    page: Parameters<ViewAttach>[1],
    parentDevice: PageDevice,
    signal: AbortSignal,
    isOutdated: Accessor<boolean>,
    environment: Environment<"workers" | BrowserCapability>,
    personStyle?: () => PersonStyle | undefined,
): Promise<void> {
    // import the page module
    const imported: unknown = await import(/* @vite-ignore */ url);
    const module =
        typeof imported === "object" && imported !== null && "view" in imported
            ? imported.view
            : undefined;
    if (!(module instanceof ViewModule)) {
        throw new TypeError(`page module '${url}' is invalid: must export a view of this runtime`);
    }

    // reuse the window's device when sharing the same grant, else host inside the user's running worker
    const { view, declared } = module;
    const { context, root, host } = page;
    const isShared = parentDevice.sharesGrant(context, page.session);
    let device: PageDevice;
    let releaseDevice: (() => Promise<void>) | undefined;
    if (isShared) {
        device = parentDevice;
    } else if (context.user.id === parentDevice.context.user.id) {
        const types = view.objects.map((object) => object.typeReference);
        const descriptions = describeTypes(view.objects);
        const hosted = parentDevice.acquireHosted(
            context,
            { root, session: page.session },
            types,
            descriptions,
            environment,
        );
        device = hosted.device;
        releaseDevice = hosted.release;
    } else {
        device = PageDevice.start(
            module.worker,
            context,
            { root, session: page.session },
            parentDevice.subject,
            environment,
        );
        releaseDevice = () => device.close();
    }
    const opened = BrowserMount.open(
        module,
        device,
        context,
        new PageAuthorization(root, page.session, environment),
        host,
        false,
        signal,
        isOutdated,
        environment,
        personStyle,
    );
    signal.addEventListener(
        "abort",
        () => {
            opened
                .close()
                .then(() => releaseDevice?.())
                .catch(reportError);
        },
        { once: true },
    );

    // run its actions in its own registry, attached before it renders
    const { consent } = opened.mount;
    const actions = page.actions.adopt(
        host.element,
        { keys: view.keys, environment, consent, errors: view.errors },
        signal,
    );
    const attaching = opened.follow(actions, signal);

    // render the view in the context's language, loading only its root component before rendering
    const loaded = new ViewPage(view, declared);
    const [catalogs] = await Promise.all([
        fetchCatalogs(context, root, view.package.id, environment),
        view.component.preload(),
    ]);
    const [localization, setLocalization] = createSignal(
        Localization.of(context.locale, catalogs, { timeZone: context.timeZone }),
    );
    relocalize(
        attaching,
        context,
        root,
        view.package.id,
        setLocalization,
        signal,
        environment,
    ).catch(reportError);
    const inheritedStyle =
        context.user.id === parentDevice.context.user.id ? personStyle?.() : undefined;
    const dispose = render(
        () =>
            loaded.content(opened.mount, {
                actions,
                localization,
                environment,
                theme: loaded.theme,
                sprite: new IconSprite(loaded.icons, new IconSpriteDocument(document)),
                ...(inheritedStyle === undefined ? {} : { personStyle: inheritedStyle }),
            }),
        host.element,
    );
    signal.addEventListener("abort", dispose, { once: true });
    for (const action of module.actions()) {
        actions.offer(action);
    }

    // let the view render and stream queries without blocking on access readiness
    const { ready } = await attaching;
    ready.catch((error: unknown) => {
        if (!signal.aborted) {
            reportError(error);
        }
    });
}

/** Mount a view with its package's theme and actions once its scopes' objects are open. */
export async function mount(
    module: ViewModule,
    device: PageDevice,
    browser: Environment<"workers" | BrowserCapability>,
): Promise<() => Promise<void>> {
    // read the page's context and its package's release
    const end = browser.clock.now();
    const { view, declared } = module;
    const { context } = device;
    const release = view.package.version;

    // export the page's telemetry and uncaught failures once its tabs open: through the person's device,
    //  which stores them until its origin takes them, else straight to the origin for a page without tabs
    const { network, navigation } = browser;
    const sending = Promise.withResolvers<OtlpSend>();
    const exporter = new OtlpExporter(
        async (signal, body, abort) => (await sending.promise)(signal, body, abort),
        LineExporter.reportToConsole,
    );

    // print the page's records to its console from its address's level
    const address = new URL(navigation.currentEntry.url);
    const local = LineExporter.at(release, address.searchParams.get(LOG_PARAMETER));
    const telemetry = await startTelemetry(
        exporter.options(
            { name: view.package.name, version: release },
            { local, meters: () => TelemetryMeterProvider.none() },
        ),
        browser,
        window,
    );

    // record the page load from navigation start
    const instruments = TelemetryScope.of(import.meta.destack.package, telemetry);
    const start = performance.timeOrigin;
    instruments.span.record("destack.page.load", {}, { start, end, elapsed: end - start });

    // mount the page in a span per phase
    return await instruments.span(
        "destack.page.mount",
        { "destack.view.name": view.name },
        async () => {
            // create the page in the browser's environment, with the page's telemetry
            const environment = { ...browser, telemetry };
            const page = new ViewPage(view, declared);

            // open the view's scopes below the page's base, a person's own scope on this browser's device
            const origin = new URL(navigation.currentEntry.url).origin;
            const root = `${origin}${context.base}`;
            const stopping = new AbortController();
            const [isOutdated, setOutdated] = createSignal(false, { ownedWrite: true });
            let windowStyle: PersonStyle | undefined;
            const opened = BrowserMount.open(
                module,
                device,
                context,
                new PageAuthorization(root, null, environment),
                ViewHost.read(new URL(navigation.currentEntry.url)),
                true,
                stopping.signal,
                isOutdated,
                environment,
                () => windowStyle,
            );

            // send through a scope replica once they open, else to the origin, failing the exports once they cannot open
            const target = {
                endpoint: `${context.base}${OriginPath.telemetry}`,
                isKeepalive: () => document.visibilityState === "hidden",
                fetch: (request: Request) => network.fetch(request),
                environment: browser,
            };
            opened.scopes.then(
                ({ scopes }) => {
                    const replica = scopes.values().next().value;
                    sending.resolve(
                        replica === undefined
                            ? (signal, body, abort) =>
                                  OtlpExporter.post(target, signal, body, abort)
                            : async (signal, body) => await replica.$export(signal, body),
                    );
                },
                (error: unknown) => sending.reject(error),
            );

            // load Destack's typefaces
            appendFaces(document, destackFonts);

            // follow the build the origin serves
            // NOTE #Robustness: each page and frame holds one stream, a connection apiece on HTTP/1.1
            new ReloadStream(`${root}${OriginPath.reload}`, context.build, environment)
                .follow(stopping.signal)
                .then((ending) => {
                    // leave a stopped page
                    if (ending === "stopped") {
                        return;
                    }
                    // reload a development page at once, as live reload servers do
                    else if (!Version.isRelease(release)) {
                        navigation.reload();
                    }
                    // mark a release page outdated, so its person reloads once their work is safe
                    else {
                        setOutdated(true);
                    }
                })
                .catch(reportError);

            // read the language beside the view's code, loading only its root component before rendering
            //  report a failed load to the view's boundary
            const [catalogs] = await Promise.all([
                fetchCatalogs(context, root, view.package.id, environment),
                view.component.preload().catch(reportError),
            ]);
            const [localization, setLocalization] = createSignal(
                Localization.of(context.locale, catalogs, { timeZone: context.timeZone }),
            );
            const started = page.root(
                environment,
                new IconSpriteDocument(document),
                localization(),
            );
            const { consent } = opened.mount;
            const actions = new ActionRegistry({
                keys: view.keys,
                environment,
                consent,
                errors: view.errors,
            });
            const attaching = opened.follow(actions, stopping.signal);

            // localize the page again each time its person changes their language or time zone
            relocalize(
                attaching,
                context,
                root,
                view.package.id,
                setLocalization,
                stopping.signal,
                environment,
            ).catch(reportError);
            // render once the body exists
            if (document.readyState === "loading") {
                await new Promise((resolve) => {
                    document.addEventListener("DOMContentLoaded", resolve, { once: true });
                });
            }
            // render under the palette, which runs the person's key combinations
            const palette = new Palette({
                actions,
                declared: declared.actions,
                localization,
            });
            const dispose = await instruments.span("destack.page.render", {}, () =>
                render(
                    () =>
                        createComponent(PaletteContext, {
                            value: palette,
                            get children() {
                                return page.content(opened.mount, {
                                    actions,
                                    localization,
                                    environment,
                                    theme: page.theme,
                                    sprite: started.sprite,
                                    onPersonStyle: (next) => {
                                        windowStyle = next;
                                    },
                                });
                            },
                        }),
                    document.body,
                ),
            );
            performance.mark(INTERACTIVE_MARK);

            // offer the package's actions and those the view offers
            for (const action of module.actions()) {
                actions.offer(action);
            }

            // run the person's key combinations
            palette.listen(stopping.signal);

            // record a visit of the view as it loads and each time it moves to another path
            const scope = TelemetryScope.of({ ...view.package, version: release }, telemetry);
            recordVisits(view.name, scope, environment, stopping.signal);

            // release the page's rendering, connections, tabs and telemetry on unmount
            const unmount = async () => {
                stopping.abort();
                dispose();
                try {
                    await opened.close();
                } finally {
                    await telemetry.shutdown();
                }
            };
            window.addEventListener("pagehide", () => void unmount(), { once: true });

            // fail with a device that cannot open
            const { ready } = await attaching;
            await instruments.span("destack.page.ready", {}, () => ready);

            return unmount;
        },
    );
}

/** Fetch the catalogs of a page's language and its fallbacks from the page's builds. */
async function fetchCatalogs(
    context: ViewContext,
    root: string,
    owner: PackageId,
    environment: Pick<BrowserEnvironment, "network">,
): Promise<Catalog[]> {
    // fetch the served catalogs of the language's fallback chain
    const chain = Locale.fallback(context.locale, SOURCE_LOCALE);
    const paths = context.catalogs.filter((path) =>
        chain.includes(present(Catalog.at(path), `the catalog at '${path}'`).locale),
    );

    return await Promise.all(
        paths.map(async (path) => {
            // fetch the catalog at its build path, refusing a failed response
            const response = await environment.network.fetch(new Request(`${root}/${path}`));
            if (!response.ok) {
                throw ViewError.peer(
                    "CATALOG",
                    response.status,
                    `could not read the catalog at '${path}': status ${response.status}`,
                );
            }

            return Catalog.of(path, await response.json(), owner);
        }),
    );
}

/** Localize a person's page again on each change of their language or time zone. */
async function relocalize(
    attaching: Promise<MountedScopes>,
    context: ViewContext,
    root: string,
    owner: PackageId,
    set: (localization: Localization) => void,
    signal: AbortSignal,
    environment: Pick<BrowserEnvironment, "network">,
): Promise<void> {
    // leave a visitor's page in the language it rendered in
    if (!principal.user.is(context.user)) {
        return;
    }

    // follow the person's own scope once opened
    const { scopes, open } = await attaching;
    const person = user.identifier(context.user.id);
    const own = scopes.get(person) ?? (await open(person, signal));

    // fetch each new language's catalogs and localize the page in it
    for await (const language of Language.follow(own, person, context, signal)) {
        const catalogs = await fetchCatalogs({ ...context, ...language }, root, owner, environment);
        set(Localization.of(language.locale, catalogs, { timeZone: language.timeZone }));
    }
}

/** Describe a view's object types and every type they reference, for local device registration. */
function describeTypes(objects: readonly ObjectType[]): ObjectDescription[] {
    // describe each object type and the types it refers to
    return [...objects, ...ObjectType.dependencies(objects)].map((type) =>
        ObjectDescription.of(type),
    );
}
