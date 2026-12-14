import { IconSprite } from "@destack/icon";
import { createSignal } from "solid-js";
import { hydrate, render } from "@solidjs/web";
import { TelemetryScope } from "@destack/telemetry";
import { Failure } from "@destack/error";
import type { Environment } from "@destack/environment";
import type { BrowserCapability, BrowserEnvironment } from "@destack/environment/browser";
import "../styles/styles.ts";
import { Catalog, Locale, Localization, SOURCE_LOCALE } from "@destack/locale";
import { type JsonObject, present, schema, Version } from "@destack/schema";
import { OriginPath, PackageId } from "@destack/package";
import { ChannelReplica, DeviceElection } from "@destack/object/client/browser";
import { BrowserClient } from "@destack/account/browser";
import type { Subject } from "@destack/sync";
import { principal } from "@destack/access";
import {
    type Endpoint,
    ObjectConnection,
    type ObjectReplica,
    type ObjectStoreDescription,
} from "@destack/object/client";
import { LineExporter } from "@destack/environment/line";
import { startTelemetry } from "@destack/telemetry/browser";
import { OtlpExporter, type OtlpSend } from "@destack/telemetry/otlp";
import { TelemetryMeterProvider } from "@destack/telemetry/sdk";
import { CONTEXT_ELEMENT, CONTEXT_SCOPES, ViewContext } from "../declare/context.ts";
import { ScopePath } from "@destack/object";
import { account, space, user } from "@destack/account/object";
import { setting } from "@destack/setting/object";
import type { View } from "../declare/view.ts";
import {
    CONSENT_EVENT,
    type ViewAttach,
    ViewHost,
    ViewModule,
    type ViewMount,
} from "../page/context.ts";
import { HYDRATED_MARK } from "../static/mark.ts";
import { ViewPage } from "../static/page.ts";
import { appendFaces } from "../document/font.tsx";
import { destackFonts } from "../document/typeface.ts";
import { recordVisits } from "./visit.ts";
import { DeviceRequest, DeviceRole } from "./request.ts";
import { mountPackages } from "../page/view.ts";
import { PageAuthorization } from "./authorization.ts";
import { PaletteOverlay } from "../palette/overlay.ts";
import { ActionRegistry, palette } from "../page/action.ts";
import { ViewError } from "../error/error.ts";
import { ReloadStream } from "./reload.ts";
import { IconSpriteDocument } from "../page/sprite.ts";
import { Language } from "../page/locale.ts";

/** A view mounted on a page, with its device's tabs and its connections. */
class BrowserMount {
    /** The mount the view renders with. */
    readonly mount: ViewMount;
    /** The device's tabs, once open. */
    readonly tabs: ReturnType<typeof openTabs>;
    /** The connections, by path. */
    readonly #connections: Map<string, ObjectConnection>;
    /** The election of the device's leading worker. */
    readonly #election: DeviceElection;

    /** Create a page's mount. */
    constructor(
        mounted: ViewMount,
        tabs: ReturnType<typeof openTabs>,
        connections: Map<string, ObjectConnection>,
        election: DeviceElection,
    ) {
        // keep the mount, its tabs and what closes with it
        this.mount = mounted;
        this.tabs = tabs;
        this.#connections = connections;
        this.#election = election;
    }

    /** Open a view's mount until the signal aborts. */
    static open(
        module: ViewModule,
        context: ViewContext,
        authorization: PageAuthorization,
        device: Promise<Subject | undefined>,
        host: ViewHost | null,
        signal: AbortSignal,
        environment: Environment<"workers" | BrowserCapability>,
    ): BrowserMount {
        // start the person's device of the installation, its worker loading while the device arrives
        const { view } = module;
        const name = `${context.installation}.${context.user.id}`;
        const requested = Promise.withResolvers<JsonObject>();
        const election = DeviceElection.start(
            name,
            ChannelReplica.worker(module.worker, name, requested.promise, environment),
            environment,
        );

        // open the tabs
        const { root, session } = authorization;
        const instruments = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
        const tabs = instruments.span("destack.page.tabs", {}, () =>
            openTabs(
                context,
                view,
                {
                    device,
                    root,
                    session,
                    name,
                    election,
                    request: requested.resolve,
                    consent: (refused) => authorization.request(Failure.of(refused)),
                },
                environment,
            ),
        );
        const [clients, setClients] = createSignal<ReadonlyMap<string, ObjectReplica>>(new Map(), {
            ownedWrite: true,
        });
        tabs.then((opened) => setClients(opened.tabs)).catch(reportError);

        // call the view's origin
        const call = (path: string): Endpoint => ({
            url: `${root}${path}`,
            fetch: (request) => authorization.fetch(request),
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

        // open the sockets again under each consent the person gives, through any path
        const reconnect = async () => {
            await (await tabs).reconnect();
            for (const connection of connections.values()) {
                await connection.reconnect();
            }
        };
        authorization.consents.addEventListener(
            CONSENT_EVENT,
            () => {
                reconnect().catch(reportError);
            },
            { signal },
        );

        // take or open the scope's tab
        const mounted: ViewMount = {
            context,
            clients,
            open: async (scope, closing) => {
                const opened = await tabs;

                return opened.tabs.get(scope) ?? (await opened.open(scope, closing));
            },
            describe: async () => await (await tabs).describe(),
            packages: mountPackages(view.packages, context.space, call),
            origin: call,
            consents: authorization.consents,
            connect,
            signal,
            host,
            attach: (url, page, attaching) => attach(url, page, device, attaching, environment),
        };

        return new BrowserMount(mounted, tabs, connections, election);
    }

    /** Attach a page's actions to the mount's person now, and to its scopes once its tabs open. */
    async follow(actions: ActionRegistry, signal: AbortSignal): ReturnType<typeof openTabs> {
        // attach the person and space before the page renders, opening scopes once the tabs open
        const { context } = this.mount;
        const page = {
            scope: context.space,
            installation: context.installation,
            person: context.user,
        };
        actions.attach(
            {
                ...page,
                clients: new Map(),
                open: async (scope, closing) => await (await this.tabs).open(scope, closing),
            },
            signal,
        );

        // attach the clients once the tabs open
        const opened = await this.tabs;
        actions.attach({ ...page, clients: opened.tabs, open: opened.open }, signal);

        return opened;
    }

    /** Close the connections, tabs and election. */
    async close(): Promise<void> {
        for (const connection of this.#connections.values()) {
            connection.close("the browser closed");
        }
        await (await this.tabs).close();
        await this.#election.close();
    }
}

/** Mount a client view's page in an element until the signal aborts. */
async function attach(
    url: string,
    page: Parameters<ViewAttach>[1],
    device: Promise<Subject | undefined>,
    signal: AbortSignal,
    environment: Environment<"workers" | BrowserCapability>,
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

    // open the mount
    const { view, declared } = module;
    const { context, root, host } = page;
    const opened = BrowserMount.open(
        module,
        context,
        new PageAuthorization(root, page.session, environment),
        device,
        host,
        signal,
        environment,
    );
    signal.addEventListener("abort", () => void opened.close(), { once: true });

    // run its actions in its own registry, attached before it renders
    const actions = page.actions.adopt(host.element, { keys: view.keys, environment }, signal);
    const attaching = opened.follow(actions, signal);

    // render the view in the context's language, its catalogs fetched beside its page
    const [loaded, catalogs] = await Promise.all([
        ViewPage.open(view, declared),
        fetchCatalogs(context, root, view.package.id, environment),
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
    const dispose = render(
        () =>
            loaded.content(opened.mount, {
                actions,
                localization,
                environment,
                theme: loaded.theme,
                sprite: new IconSprite(loaded.icons, new IconSpriteDocument(document)),
            }),
        host.element,
    );
    signal.addEventListener("abort", dispose, { once: true });
    for (const action of module.actions()) {
        actions.offer(action);
    }

    // follow its scopes once its tabs open
    const { ready } = await attaching;
    await ready;
}

/** Mount a view with its package's theme and actions once its scopes' objects are open. */
export async function mount(
    module: ViewModule,
    environment: Environment<"workers" | BrowserCapability>,
): Promise<() => Promise<void>> {
    // read the view's context from the page, and the release its package's build serves
    const { view, declared } = module;
    const element = document.getElementById(CONTEXT_ELEMENT);
    if (element === null) {
        throw ViewError.of("PAGE_CONTEXT_BROKEN", `the page has no '${CONTEXT_ELEMENT}' context`);
    }
    const context = ViewContext.parse(JSON.parse(element.textContent));
    const release = view.package.version;

    // export the page's telemetry and uncaught failures once its tabs open: through the person's device,
    //  which stores them until its origin takes them, else straight to the origin for a page without tabs
    const { network, navigation } = environment;
    const sending = Promise.withResolvers<OtlpSend>();
    const exporter = new OtlpExporter(
        async (signal, body, abort) => (await sending.promise)(signal, body, abort),
        LineExporter.reportToConsole,
    );

    // print the page's records to its console in development, as a server prints to its log
    const local = ViewPage.log(release, new URL(navigation.currentEntry.url));
    const telemetry = await startTelemetry(
        exporter.options(
            { name: view.package.name, version: release },
            { local, meters: () => TelemetryMeterProvider.none() },
        ),
        environment,
        window,
    );

    // mount the page in a span, each of its phases in its own
    const instruments = TelemetryScope.of(import.meta.destack.package, telemetry);

    return await instruments.span(
        "destack.page.mount",
        { "destack.view.name": view.name },
        async () => {
            // open the view's page beside the tabs, as it needs none of them
            const rendered = { ...environment, telemetry };
            const opening = instruments.span("destack.page.component", {}, () =>
                ViewPage.open(view, declared),
            );

            // open the view's scopes below the page's base, a person's own scope on this browser's device
            const origin = new URL(navigation.currentEntry.url).origin;
            const root = `${origin}${context.base}`;
            const isPerson = principal.user.is(context.user);
            const devicing = isPerson
                ? instruments.span("destack.page.session", {}, () =>
                      new BrowserClient({
                          path: `${context.base}${OriginPath.session}`,
                          origin,
                          environment,
                      }).device(),
                  )
                : Promise.resolve(undefined);
            const stopping = new AbortController();
            const opened = BrowserMount.open(
                module,
                context,
                new PageAuthorization(root, null, environment),
                devicing,
                ViewHost.read(new URL(navigation.currentEntry.url)),
                stopping.signal,
                rendered,
            );

            // send through a tab once they open, else to the origin, failing the exports once they cannot open
            const target = {
                endpoint: `${context.base}${OriginPath.telemetry}`,
                isKeepalive: () => document.visibilityState === "hidden",
                fetch: (request: Request) => network.fetch(request),
                environment,
            };
            opened.tabs.then(
                ({ tabs }) => {
                    const tab = tabs.values().next().value;
                    sending.resolve(
                        tab === undefined
                            ? (signal, body, abort) =>
                                  OtlpExporter.post(target, signal, body, abort)
                            : async (signal, body) => await tab.$export(signal, body),
                    );
                },
                (error: unknown) => sending.reject(error),
            );

            // load Destack's typefaces
            appendFaces(document, destackFonts);

            // reload a development build once its origin serves another build, as live reload servers do
            if (!Version.isRelease(release)) {
                new ReloadStream(`${root}${OriginPath.reload}`, context.build, environment)
                    .follow(stopping.signal)
                    .catch(reportError);
            }

            // hydrate the server's page in the context's language, its scopes empty until the device's tabs open
            const [page, catalogs] = await Promise.all([
                opening,
                fetchCatalogs(context, root, view.package.id, environment),
            ]);
            const [localization, setLocalization] = createSignal(
                Localization.of(context.locale, catalogs, { timeZone: context.timeZone }),
            );
            const server = page.root(rendered, new IconSpriteDocument(document), localization());
            const actions = new ActionRegistry({ keys: view.keys, environment });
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
            // hydrate once the document is whole, as the values of fragments streamed after the shell
            //  arrive with them, and a fragment hydrated before its values waits on the device
            if (document.readyState === "loading") {
                await new Promise((resolve) => {
                    document.addEventListener("DOMContentLoaded", resolve, { once: true });
                });
            }
            const dispose = await instruments.span("destack.page.hydrate", {}, () =>
                hydrate(
                    () =>
                        page.render(opened.mount, {
                            actions,
                            localization,
                            environment: rendered,
                            theme: page.theme,
                            sprite: server.sprite,
                        }),
                    document,
                ),
            );
            performance.mark(HYDRATED_MARK);

            // offer the package's actions and those the view offers
            for (const action of module.actions()) {
                actions.offer(action);
            }

            // run the person's key combinations and open the command palette over the view
            const overlay = new PaletteOverlay({
                actions,
                declared: declared.actions,
                navigation,
                localization,
            });
            overlay.listen(stopping.signal);
            actions.handle(palette, { run: (event) => overlay.open(event.element) });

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
    attaching: ReturnType<typeof openTabs>,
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

    // follow the person's own scope once the tabs open
    const { tabs, open } = await attaching;
    const person = user.identifier(context.user.id);
    const own = tabs.get(person) ?? (await open(person, signal));

    // fetch each new language's catalogs and localize the page in it
    for await (const language of Language.follow(own, person, context, signal)) {
        const catalogs = await fetchCatalogs({ ...context, ...language }, root, owner, environment);
        set(Localization.of(language.locale, catalogs, { timeZone: language.timeZone }));
    }
}

/** Open a tab for each scope a view's context opens over the person's device, and others later. */
async function openTabs(
    context: ViewContext,
    view: View,
    devices: {
        readonly device: Promise<Subject | undefined>;
        readonly root: string;
        readonly session: string | null;
        readonly name: string;
        readonly election: DeviceElection;
        readonly request: (request: JsonObject) => void;
        readonly consent: (refused: unknown) => Promise<boolean>;
    },
    environment: Environment<"workers" | BrowserCapability>,
): Promise<{
    readonly tabs: Map<string, ChannelReplica>;
    readonly open: ViewMount["open"];
    readonly describe: ViewMount["describe"];
    readonly reconnect: () => Promise<void>;
    readonly ready: Promise<void>;
    readonly close: () => Promise<void>;
}> {
    // follow a person's own settings and profile, and list the parts each scope plays for the view
    const device = await devices.device;
    const roles = new Map<string, DeviceRole[]>(
        DeviceRole.played(device).includes("user") ? [[context.user.id, ["user"]]] : [],
    );
    for (const name of CONTEXT_SCOPES) {
        const scope = context[name];
        const role = name === "account" ? "account" : "space";
        const isOpened = view.opens(name === "account" ? account : space).length > 0;
        if (scope !== undefined && isOpened) {
            roles.set(scope, [...(roles.get(scope) ?? []), role]);
        }
    }

    // ask the leading worker for the person's device of this installation, which its tabs share, as installations below one origin keep apart
    const { name, election } = devices;
    devices.request(
        schema.jsonObject().parse(
            DeviceRequest.parse({
                name,
                caller: context.user,
                ...(device === undefined ? {} : { device }),
                root: devices.root,
                session: devices.session,
                build: Version.isRelease(view.package.version) ? context.build : null,
            }),
        ),
    );

    // ask the browser to keep the device's database under storage pressure, as it holds unsynced changes
    const instruments = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    environment.storage
        .persist()
        .then((isPersisted) =>
            instruments.log.info("destack.device.persisted", {
                "destack.storage.persisted": isPersisted,
            }),
        )
        .catch((error: unknown) => globalThis.reportError(error));

    // open a scope's tab over the device, usable at once as its sends wait for the device, ready once its access replica holds the scope's chain
    const traced = (tab: ChannelReplica) => {
        const ready = instruments.span(
            "destack.tab.ready",
            { "destack.scope.id": tab.$scope },
            () => tab.$ready,
        );

        return { tab, ready };
    };

    // join the device's channel once, through the first context scope's tab or the space's, and open each other scope over it
    const [[first, played] = [context.space, []], ...rest] = [...roles];
    const base = ChannelReplica.open({
        name,
        election,
        consent: devices.consent,
        objects: DeviceRole.objects(view.objects, played),
        scope: first,
        caller: context.user,
        ...(device === undefined ? {} : { device }),
        environment,
    });
    const openTab = (scope: string, plays: readonly DeviceRole[]) =>
        traced(base.$at(scope, DeviceRole.objects(view.objects, plays)));

    // open another space of the person while a component asks, closing its tab once it stops
    const open = async (scope: string, signal: AbortSignal) => {
        // open its tab, and close it on abort
        const { tab, ready } = openTab(scope, ["space"]);
        signal.addEventListener("abort", () => void tab.$close(), { once: true });

        // return it once ready
        await ready;

        return tab;
    };

    // open the context's scopes, each in the parts it plays
    const opened = [
        ...(roles.size === 0 ? [] : [{ scope: first, ...traced(base) }]),
        ...rest.map(([scope, plays]) => ({ scope, ...openTab(scope, plays) })),
    ];
    const tabs = new Map(opened.map(({ scope, tab }) => [scope, tab] as const));

    // be ready once every tab is, the person's own settings and profile synced for the page
    const own = opened.find(({ scope }) => scope === context.user.id)?.tab;
    const synced = own === undefined ? [] : [syncOwn(own, context.user.id)];
    const ready = Promise.all([...opened.map((each) => each.ready), ...synced]).then(() => {});

    // describe the machine once for every reader
    let description: Promise<ObjectStoreDescription> | undefined;
    const described = () => (description ??= base.$describe());

    return {
        tabs,
        open,
        describe: async () => await described(),
        reconnect: () => base.$reconnect(),
        ready,
        close: () => base.$close(),
    };
}

/** Follow the person's settings and profile in their tab, settling once their first rows arrive. */
async function syncOwn(tab: ChannelReplica, scope: string): Promise<void> {
    // follow the profile and settings of the person's own scope
    const profile = tab.$collection(user);
    const settings = tab.$collection(setting);

    // settle once both have their first rows
    await Promise.all([
        profile
            .findMany({ scopes: "every", where: { id: schema.identifier("user").parse(scope) } })
            .subscribe().ready,
        settings.findMany({ where: { scope } }).subscribe().ready,
    ]);
}
