import { HOME_INSTALLATION } from "@destack/account/object";
import { principal } from "@destack/access";
import { IconSprite } from "@destack/icon";
import { Catalog } from "@destack/locale";
import { createComponent, createSignal } from "solid-js";
import { TelemetryScope } from "@destack/telemetry";
import { Level, type Environment } from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import "../styles/styles.ts";
import { OriginPath } from "@destack/package";
import type { ChannelReplica } from "@destack/object/client/browser";
import { Scope } from "@destack/sync";
import { type Endpoint, ObjectConnection, type ObjectReplica } from "@destack/object/client";
import { LineExporter } from "@destack/environment/line";
import { startTelemetry } from "@destack/telemetry/browser";
import { nth, present } from "@destack/schema";
import { OtlpExporter } from "@destack/telemetry/otlp";
import { TelemetryMeterProvider } from "@destack/telemetry/sdk";
import { CONTEXT_SCOPES, LOG_PARAMETER, type ViewContext } from "../declare/context.ts";
import { PageDevice } from "./device.ts";
import { ObjectType, ScopePath } from "@destack/object";
import { ViewState } from "../declare/state.ts";
import { untrack } from "../solid/reactive.ts";
import { ViewError } from "../error/error.ts";
import type { View } from "../declare/view.ts";
import { type ViewAttach, ViewHost, ViewModule, type ViewMount } from "../page/context.ts";
import { INTERACTIVE_MARK } from "../static/mark.ts";
import { ViewPage } from "../static/page.ts";
import { type PersonStyle, renderRoot } from "../page/mount.ts";
import { appendFaces } from "../document/font.tsx";
import { destackFonts } from "../document/typeface.ts";
import { recordVisits } from "./visit.ts";
import { DeviceRequest, DeviceRole } from "./request.ts";
import { mountPackages } from "../page/view.ts";
import { loadIcons } from "../scope/description.ts";
import { refusedChange } from "../scope/sync.ts";
import { PageAuthorization } from "./authorization.ts";
import { PaletteContext, Palette } from "../palette/palette.ts";
import { ActionRegistry } from "../page/action.ts";
import { Reload } from "./reload.ts";
import { IconSpriteDocument } from "../page/sprite.ts";
import { CatalogCache, PageLocalization } from "./localization.ts";
import { ViewPerson } from "../scope/person.ts";
import { PageCache } from "../device/page.ts";

/** The scopes opened for a mounted view over its page device. */
interface MountedScopes {
    /** The context scopes' replicas, by scope identifier. */
    readonly scopes: Map<string, ChannelReplica>;
    /** Open another scope over the device while a caller needs it. */
    readonly open: (scope: string, signal: AbortSignal) => Promise<ChannelReplica>;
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
export class BrowserMount {
    /** The mount the view renders with. */
    readonly mount: ViewMount;
    /** The device's scopes, once opened. */
    readonly scopes: Promise<MountedScopes>;
    /** The connections, by path. */
    readonly #connections: Map<string, ObjectConnection>;
    /** The object types the view opens. */
    readonly #objects: readonly ObjectType[];
    /** The page device this mount runs on. */
    readonly #device: PageDevice;
    /** Whether this mount owns the device and closes it on unmount. */
    readonly #isOwner: boolean;

    /** Create a page's mount. */
    constructor(
        mounted: ViewMount,
        scopes: Promise<MountedScopes>,
        connections: Map<string, ObjectConnection>,
        objects: readonly ObjectType[],
        device: PageDevice,
        isOwner: boolean,
    ) {
        // keep the mount, its scopes and what closes with it
        this.mount = mounted;
        this.scopes = scopes;
        this.#connections = connections;
        this.#objects = objects;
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
        reload: Reload,
        catalogs: CatalogCache,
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
        const authorize = async (request: Request) =>
            DeviceRequest.authorize(request, session === null ? null : await session());
        const call = (path: string): Endpoint => ({
            url: `${root}${path}`,
            fetch: async (request) => await environment.network.fetch(await authorize(request)),
        });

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
            covers: view.covers,
            open: async (scope, closing) => {
                const opened = await scopes;

                return opened.scopes.get(scope) ?? (await opened.open(scope, closing));
            },
            describe: async (...read) => await (await scopes).describe(...read),
            packages: mountPackages(view.packages, context.space, call),
            origin: call,
            consent: (refusal, sending) =>
                authorization.request(refusal, sending ?? refusedChange(clients(), refusal)),
            authorization,
            connect,
            registerClient: async () => {
                // refuse an app beside Home
                if (context.installation.name !== HOME_INSTALLATION) {
                    throw ViewError.of(
                        "SHELL_REQUIRED",
                        `shell is required: '${context.installation.name}' cannot register the browser`,
                    );
                }

                return await device.registerClient(environment);
            },
            signal,
            host,
            attach: (url, page, attaching) =>
                attach(url, page, device, attaching, reload, catalogs, environment, personStyle),
            catalogs: (packageId, locales) =>
                catalogs.register(
                    locales.map((locale) => ({
                        locale,
                        paths: [Catalog.path({ package: packageId, locale }, view.package.id)],
                    })),
                    view.package.id,
                    context.build,
                    root,
                ),
        };

        return new BrowserMount(mounted, scopes, connections, view.objects, device, isOwner);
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

        // open a scope through the window's one device channel, which the device closes itself
        const openScope = (scope: string, plays: readonly DeviceRole[]) => {
            const { replica, isBase } = device.open(
                scope,
                DeviceRole.objects(view.objects, [...plays, ...everywhere]),
                subject,
                environment,
                device.actor(context),
                view.package.id,
            );
            const close = async () => {
                if (!isBase) {
                    await replica.$close();
                }
            };

            return { ...traced(replica), close };
        };

        // open the context's scopes, each in the roles it plays
        const opened = [...roles].map(([scope, plays]) => ({ scope, ...openScope(scope, plays) }));
        const scopes = new Map(opened.map(({ scope, replica }) => [scope, replica] as const));

        // read the store description on open
        const primary = opened[0]?.replica;
        if (primary !== undefined) {
            void device
                .describe(context.space, primary)
                .then((store) => Promise.all(store.packages.map((each) => store.layouts(each))))
                .catch((error: unknown) => {
                    if (!(error instanceof DOMException && error.name === "AbortError")) {
                        globalThis.reportError(error);
                    }
                });
        }

        // open another scope once while any component asks, closing it when the last stops
        const dynamic = new Map<
            string,
            {
                readonly replica: ChannelReplica;
                readonly close: () => Promise<void>;
                count: number;
            }
        >();
        const open: MountedScopes["open"] = async (scope, signal) => {
            // reuse an already-open context scope
            const shared = scopes.get(scope);
            if (shared !== undefined) {
                return shared;
            }

            // reuse an already-open dynamic scope, incrementing its caller count
            let entry = dynamic.get(scope);
            if (entry === undefined) {
                const plays: DeviceRole[] = scope === Scope.universe.id ? ["universe"] : ["space"];
                const { replica, ready, close } = openScope(scope, plays);
                void ready.catch(() => undefined);
                entry = { replica, close, count: 0 };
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
                        current.close().catch(reportError);
                    }
                },
                { once: true },
            );

            // return immediately: reads serve from local OPFS and stream reactively
            return current.replica;
        };

        // track readiness, leaving its failure to its readers
        const userReplica = opened.find(({ scope }) => scope === context.user.id)?.replica;
        const person =
            userReplica === undefined
                ? []
                : [
                      new ViewPerson(context.user.id).follow(userReplica, {
                          space: context.space,
                          installation: context.installation.id,
                      }),
                  ];
        const ready = Promise.all([...opened.map((each) => each.ready), ...person]).then(() => {});
        ready.catch(() => undefined);

        return {
            scopes,
            open,
            describe: async (scope = context.space, options) => {
                const replica =
                    opened[0]?.replica ?? (await open(context.space, new AbortController().signal));

                return await device.describe(scope, replica, options);
            },
            reconnect: async () => {
                const [tab] = [...opened, ...dynamic.values()];
                await tab?.replica.$reconnect();
            },
            ready,
            close: async () => {
                await Promise.all([...opened, ...dynamic.values()].map((each) => each.close()));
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

        // send what the person confirmed
        this.#confirm(opened, actions, signal).catch((error: unknown) => {
            if (!signal.aborted) {
                reportError(error);
            }
        });

        return opened;
    }

    /** Send what waited for the confirmation the person returned with, once. */
    async #confirm(
        { open }: MountedScopes,
        actions: ActionRegistry,
        signal: AbortSignal,
    ): Promise<void> {
        // redeem it for this return alone
        const { authorization } = this.mount;
        const returned = (await authorization?.returned) ?? null;
        const sending = authorization?.redeem(returned, this.#objects);
        if (sending === undefined) {
            return;
        }

        // push a change the device retains
        const replica = await open(sending.scope, signal);
        await replica.$ready;
        if ("change" in sending) {
            await replica.$retry(sending.change);
            return;
        }

        // send elevated calls, and show the person why one failed
        const calls = sending.calls.map((call) => ({
            call,
            object: present(ObjectType.find(this.#objects, call), `type '${call.type.type}'`),
        }));
        const { call: first, object } = nth(calls, 0);
        const submission = replica.$mutation(async (mutation) => {
            for (const { call, object: type } of calls) {
                await mutation.call(type, call.method, call.input, call);
            }
        }, sending.mutation);
        await submission.then(undefined, (error: unknown) => {
            const message = object.message(first.method, "failure", object.amount(calls.length));
            actions.fail({ key: first.method, message: () => message }, error);
        });
    }

    /** Close the connections, scopes and device when owned. */
    async close(): Promise<void> {
        for (const connection of this.#connections.values()) {
            connection.close("the browser closed");
        }

        // close the opened scopes, whose failure to open is reported then
        await this.scopes.then(
            (opened) => opened.close(),
            () => undefined,
        );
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
    reload: Reload,
    catalogs: CatalogCache,
    environment: Environment<"workers" | BrowserCapability>,
    personStyle?: () => PersonStyle | undefined,
): Promise<void> {
    // load the view's module beside its catalogs
    const { context, root, host } = page;
    PageLocalization.preload(context, root, catalogs);
    const imported: unknown = await import(/* @vite-ignore */ url).catch((cause: unknown) => {
        throw ViewError.of("MODULE_UNREACHABLE", "could not load page module", { cause });
    });
    const module =
        typeof imported === "object" && imported !== null && "view" in imported
            ? imported.view
            : undefined;
    if (!(module instanceof ViewModule)) {
        throw new TypeError(`page module '${url}' is invalid: must export a view of this runtime`);
    }

    // open nothing for an element that left meanwhile
    signal.throwIfAborted();

    // share the window's single user device across all mounted trusted apps
    const { view, declared } = module;
    catalogs.register(context.catalogs, view.package.id, context.build, root);
    let device: PageDevice;
    let releaseDevice: (() => Promise<void>) | undefined;
    if (parentDevice.sharesUser(context)) {
        device = parentDevice;
    } else {
        device = PageDevice.of(
            module.worker,
            context,
            { root, session: await page.session() },
            parentDevice.subject,
            environment,
        );
        releaseDevice = () => device.close();
    }
    const opened = BrowserMount.open(
        module,
        device,
        context,
        new PageAuthorization(root, page.session, context.installation.name, environment),
        host,
        false,
        signal,
        reload,
        catalogs,
        environment,
        personStyle,
    );

    // follow the attached view's own build
    reload.follow(
        `${root}${OriginPath.reload}`,
        context,
        { package: declared.package, version: view.package.version },
        signal,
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
    const telemetry = TelemetryScope.of(view.package, environment.telemetry);
    const record = ViewState.recorder(telemetry, () => untrack(reload.releases).length > 0);

    // load the view's other pages once its objects are ready, so each opens at once
    attaching
        .then(async ({ ready }) => {
            await ready;
            signal.throwIfAborted();
            await view.preload();
        })
        .catch(record);

    // render the view in the context's language, loading only its root component before rendering
    const loaded = new ViewPage(view, declared, (owner) =>
        loadIcons(owner, opened.mount, environment),
    );
    const [language] = await Promise.all([
        PageLocalization.open(context, root, view.package.id, catalogs),
        view.component.preload(),
    ]);
    const { localization } = language;

    // render nothing once the element left, as nothing would take it down
    signal.throwIfAborted();
    attaching
        .then(async ({ scopes, open }) => {
            const replica = async (scope: string) =>
                scopes.get(scope) ?? (await open(scope, signal));
            await language.follow(replica, signal);
        })
        .catch(record);
    const inheritedStyle =
        context.user.id === parentDevice.context.user.id ? personStyle?.() : undefined;
    const dispose = renderRoot(
        () =>
            loaded.content(opened.mount, {
                actions,
                localization,
                environment,
                theme: loaded.theme,
                sprite: new IconSprite(loaded.icons, new IconSpriteDocument(document)),
                releases: reload.releases,
                ...(inheritedStyle === undefined ? {} : { personStyle: inheritedStyle }),
            }),
        host.element,
        { package: view.package, environment, releases: reload.releases },
    );
    signal.addEventListener("abort", dispose, { once: true });
    for (const action of module.actions()) {
        actions.offer(action);
    }

    // fail with the scopes
    await attaching;
}

/** Mount a view with its package's theme and actions once its scopes' objects are open. */
export async function mount(
    module: ViewModule,
    device: PageDevice,
    browser: Environment<"workers" | BrowserCapability>,
): Promise<() => Promise<void>> {
    // load the page again once it comes back from the browser's cache
    browser.display.onReturn(() => browser.navigation.reload());

    // read the page's context and its package's release
    const end = browser.clock.now();
    const { view, declared } = module;
    const { context } = device;
    const release = view.package.version;

    // hear of the page's leaving before its telemetry does
    const { network, navigation, display } = browser;
    const address = new URL(navigation.currentEntry.url);
    const left = new AbortController();
    display.onLeave(() => left.abort());

    // export through the person's device, which stores the records until its origin takes them
    const storing = Promise.withResolvers<ChannelReplica | undefined>();
    left.signal.addEventListener("abort", () => storing.resolve(undefined), { once: true });
    const target = {
        endpoint: `${address.origin}${context.base}${OriginPath.telemetry}`,
        isKeepalive: () => left.signal.aborted || document.visibilityState === "hidden",
        fetch: (request: Request) => network.fetch(request),
        environment: browser,
    };
    const exporter = new OtlpExporter(
        async (signal, body, abort) => {
            const replica = await storing.promise;

            // send straight to the origin without a device, past a later build's, and on leaving
            await (replica === undefined || replica.$end.aborted || left.signal.aborted
                ? OtlpExporter.post(target, signal, body, abort)
                : replica.$export(signal, body));
        },
        LineExporter.reportToConsole,
        browser.clock,
    );

    // print the page's records to its console from its address's level, and keep every trace then
    const parameter = address.searchParams.get(LOG_PARAMETER);
    const local = LineExporter.at(release, parameter);
    const level = parameter === null ? (context.logLevel ?? "info") : Level.parse(parameter);
    const telemetry = await startTelemetry(
        exporter.options(
            { name: view.package.name, version: release },
            {
                local,
                level,
                meters: () => TelemetryMeterProvider.none(),
                ...(parameter === null ? {} : { ratio: 1 }),
            },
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

            // open the view's scopes below the page's base, a person's own scope on this browser's device
            const root = `${address.origin}${context.base}`;
            const stopping = new AbortController();
            const reload = new Reload(environment);
            const record = ViewState.recorder(
                instruments,
                () => untrack(reload.releases).length > 0,
            );
            const catalogs = new CatalogCache(environment);

            // leave for its person's sign-in on the page itself, unless its shell does
            const host = ViewHost.read(new URL(navigation.currentEntry.url));
            const { name } = context.installation;
            const authorization = new PageAuthorization(root, null, name, environment);
            if (host === null) {
                authorization.navigate();
            }

            // open the view's scopes
            let windowStyle: PersonStyle | undefined;
            const opened = BrowserMount.open(
                module,
                device,
                context,
                authorization,
                host,
                true,
                stopping.signal,
                reload,
                catalogs,
                environment,
                () => windowStyle,
            );

            // render the page with the icons of every package the machine serves
            const page = new ViewPage(view, declared, (owner) =>
                loadIcons(owner, opened.mount, environment),
            );

            // export through the first scope's replica, else without a device
            opened.scopes.then(
                ({ scopes }) => storing.resolve(scopes.values().next().value),
                () => storing.resolve(undefined),
            );

            // load Destack's typefaces
            appendFaces(document, destackFonts);

            // count the page as open and follow the build the origin serves
            reload.stand(stopping.signal).catch(reportError);
            reload.follow(
                `${root}${OriginPath.reload}`,
                context,
                { package: declared.package, version: release },
                stopping.signal,
            );

            // read the language beside the view's code, loading only its root component before rendering
            //  report a failed load to the view's boundary
            const [language] = await Promise.all([
                PageLocalization.open(context, root, view.package.id, catalogs),
                view.component.preload().catch(record),
            ]);
            const { localization } = language;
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

            // localize the page again each time its person changes their language
            attaching
                .then(async ({ scopes, open }) => {
                    const { signal } = stopping;
                    const replica = async (scope: string) =>
                        scopes.get(scope) ?? (await open(scope, signal));
                    await language.follow(replica, signal);
                })
                .catch(record);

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
                navigation,
            });
            const dispose = await instruments.span("destack.page.render", {}, () =>
                renderRoot(
                    () =>
                        createComponent(PaletteContext, {
                            value: palette,
                            get children() {
                                return page.content(opened.mount, {
                                    releases: reload.releases,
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
                    { package: view.package, environment, releases: reload.releases },
                ),
            );
            performance.mark(INTERACTIVE_MARK);

            // store the pages for offline use once the page shows its content
            const store = async () => {
                // register the service worker after the first frame
                await environment.display.frame();
                const { signal } = stopping;
                if (signal.aborted) {
                    return;
                }
                await environment.serviceWorker.register(
                    `${context.base}${OriginPath.service}`,
                    `${context.base}/`,
                );

                // wait until the page attaches and paints its content before fetching offline pages
                await attaching.catch(() => undefined);
                await environment.display.frame();
                if (signal.aborted) {
                    return;
                }

                // store the pages of a person, and none for a visitor
                const pages = new PageCache(root, environment);
                await (principal.user.is(context.user)
                    ? pages.follow(context.user, signal)
                    : pages.remove());
            };
            store().catch((error: unknown) => {
                if (!stopping.signal.aborted) {
                    record(error);
                }
            });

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
            const leaving = display.onLeave(() => {
                leaving[Symbol.dispose]();
                unmount().catch(reportError);
            });

            // fail with a device that cannot open
            const { ready } = await attaching;
            await instruments.span("destack.page.ready", {}, () => ready);

            // load the view's other pages, so each opens at once
            view.preload().catch(record);

            return unmount;
        },
    );
}
