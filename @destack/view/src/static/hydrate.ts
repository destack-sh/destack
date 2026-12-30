import { Environment } from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import { Catalog, Localization, SOURCE_LOCALE } from "@destack/locale";
import { type JsonObject, present, TimeZone } from "@destack/schema";
import type { Keybinding } from "@destack/object";
import type { DeclarationKey } from "@destack/package/declare";
import { TelemetryScope } from "@destack/telemetry";
import { LineExporter } from "@destack/environment/line";
import { startTelemetry } from "@destack/telemetry/browser";
import { OtlpExporter } from "@destack/telemetry/otlp";
import { TelemetryMeterProvider } from "@destack/telemetry/sdk";
import type { PageDeclarations } from "../page/view.ts";
import { IconName, IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import { themeOf } from "@destack/theme/declare";
import { ViewState } from "../declare/state.ts";
import { untrack } from "../solid/reactive.ts";
import { type Component, createComponent, flush } from "solid-js";
import { hydrate, type JSX } from "@solidjs/web";
import type { PackageVersion } from "@destack/package";
import { recordVisits } from "../browser/visit.ts";
import { ViewError } from "../error/error.ts";
import { ActionRegistry } from "../page/action.ts";
import { ViewRoot, type ViewRootProperties } from "../page/mount.ts";
import type { IslandProperties } from "./island.tsx";
import type { IslandHydrator } from "./schedule.ts";
import { CATALOG_ATTRIBUTE, TELEMETRY_META } from "../declare/render.ts";
import { LOG_PARAMETER } from "../declare/context.ts";
import { IconSpriteDocument } from "../page/sprite.ts";

/** The telemetry a page starts, exporting to the origin serving it. */
type PageTelemetry = Awaited<ReturnType<typeof startTelemetry>>;

/** The island components a page's entry loads, by their package-relative module. */
export type IslandModules = Readonly<Record<string, () => Promise<Component<JsonObject>>>>;

/** The view a page shows, as its build writes it. */
interface PageView {
    /** The view's name. */
    readonly name: string;
    /** The package of the view. */
    readonly package: PackageVersion;
    /** The view's keys over each action's own. */
    readonly keys: Readonly<Record<DeclarationKey, readonly Keybinding[]>>;
}

/** The islands of a static page, hydrated from their modules, the rest staying HTML. */
export class PageIslands implements IslandHydrator {
    /** The components by their module. */
    readonly #modules: IslandModules;
    /** What every island renders with. */
    readonly #root: Omit<ViewRootProperties, "children" | "mount">;
    /** The releases of the page's renderings and listeners. */
    readonly #disposals: (() => void)[];

    /** Create the islands of a page. */
    private constructor(
        modules: IslandModules,
        root: Omit<ViewRootProperties, "children" | "mount">,
        disposals: (() => void)[],
    ) {
        this.#modules = modules;
        this.#root = root;
        this.#disposals = disposals;
    }

    /** Start a page's telemetry and the keys of the actions its islands share. */
    static async open(
        view: PageView,
        declared: PageDeclarations,
        modules: IslandModules,
        environment: Environment<"workers" | BrowserCapability>,
    ): Promise<PageIslands> {
        // record through the page's telemetry
        const telemetry = await startPageTelemetry(view, environment);
        const rendered = Environment.instrument(environment, telemetry);
        const icons = new IconLibrary(declared.icons);

        // read the page's translations
        const localization = await loadLocalization(rendered);

        // run the keys of the actions its islands share, the view's over each action's own
        const closing = new AbortController();
        const actions = new ActionRegistry({ keys: view.keys, environment: rendered });
        actions.listen(closing.signal);

        // follow the page until it goes
        const disposals = [() => closing.abort()];
        followPage(view, telemetry, environment, disposals);

        return new PageIslands(
            modules,
            {
                // TODO #Incomplete: follow the site's build for its islands
                releases: () => [],
                package: view.package,
                environment: rendered,
                actions,
                localization: () => localization,
                theme: themeOf(declared.theme),
                sprite: new IconSprite(icons, new IconSpriteDocument(document)),
            },
            disposals,
        );
    }

    /** Hydrate some roots in document order, each by the id the server rendered it under. */
    async hydrate(roots: readonly HTMLElement[]): Promise<void> {
        // load every component at once, each root with its properties and its emblems' drawings
        const { library } = this.#root.sprite;
        const [loaded] = await Promise.all([
            Promise.all(roots.map((root) => loadIsland(root, this.#modules))),
            Promise.all(roots.map((root) => loadEmblems(root, library))),
        ]);

        // claim the served elements of all, keeping their children in their slots
        for (const { root, Island, properties } of loaded) {
            this.#disposals.push(hydrateIsland(root, Island, properties, this.#root));
        }
        flush();
    }
}

/** Load an island root's component and read its properties, its children in its slot. */
async function loadIsland(
    root: HTMLElement,
    islands: IslandModules,
): Promise<{
    readonly root: HTMLElement;
    readonly Island: Component<JsonObject>;
    readonly properties: JsonObject;
}> {
    // load the component of the root's module
    const { island: module, islandProperties } = root.dataset;
    const load = module === undefined ? undefined : islands[module];
    if (module === undefined || load === undefined) {
        throw ViewError.of(
            "ISLAND_INVALID",
            `island '${module ?? "without a module"}' is invalid: unknown to the page`,
        );
    }
    const Island = await load();

    // read its properties, giving it its slot when it has children
    const parsed: unknown =
        islandProperties === undefined ? undefined : JSON.parse(islandProperties);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw ViewError.of(
            "ISLAND_PROPERTIES_INVALID",
            `island '${module}' is invalid: its properties must match its schema`,
        );
    }
    const properties =
        "islandChildren" in root.dataset ? { ...parsed, children: islandSlot(root) } : parsed;

    return { root, Island, properties };
}

/** Load the drawings of the emblems a root was served with, which its rendering claims at once. */
async function loadEmblems(root: HTMLElement, library: IconLibrary): Promise<void> {
    const emblems = [...root.querySelectorAll<HTMLElement>("[data-slot=emblem]")];
    const icons = new Set(emblems.map(({ dataset }) => present(dataset["icon"], "its icon")));
    await Promise.all(
        [...icons].map((icon) => library.loadEmblem(IconName.parse(JSON.parse(icon)))),
    );
}

/** Load the localization the page was rendered in, from the catalogs its head links. */
async function loadLocalization(
    environment: Environment<"workers" | BrowserCapability>,
): Promise<Localization> {
    // fetch each catalog
    const links = document.querySelectorAll<HTMLLinkElement>(`link[${CATALOG_ATTRIBUTE}]`);
    const catalogs = await Promise.all(
        [...links].map(async ({ href }) => {
            const response = await environment.network.fetch(new Request(href));
            if (!response.ok) {
                throw ViewError.of(
                    "CATALOG_UNAVAILABLE",
                    `catalog '${href}' is unavailable: status ${response.status}`,
                );
            }

            return Catalog.parse(await response.json());
        }),
    );

    // read instants in UTC, as the server renders them
    const locale = catalogs[0]?.locale ?? SOURCE_LOCALE;

    return Localization.of(locale, catalogs, { timeZone: TimeZone.utc });
}

/** Find the served slot with an island's children. */
export function islandSlot(root: HTMLElement): JSX.Element {
    const slot = [...root.querySelectorAll<HTMLElement>("[data-island-slot]")].find(
        (each) => each.closest("[data-island]") === root,
    );
    if (slot === undefined) {
        throw ViewError.of(
            "ISLAND_INVALID",
            `island '${root.dataset["island"] ?? "without a module"}' is invalid: rendered no slot for its children`,
        );
    }

    return slot;
}

/** Hydrate one island root under the view's root, as the server rendered it inside its id. */
export function hydrateIsland<Properties extends IslandProperties<Properties>>(
    root: HTMLElement,
    Island: Component<Properties>,
    properties: Properties,
    page: Omit<ViewRootProperties, "children" | "mount">,
): () => void {
    // prepare the page and the root for Solid
    const telemetry = TelemetryScope.of(page.package, page.environment.telemetry);
    reopenHydration();
    releaseCopies(root);

    return hydrate(
        () =>
            createComponent(ViewRoot, {
                ...page,
                get children() {
                    return createComponent(Island, properties);
                },
            }),
        root,
        {
            renderId: islandId(root),
            onError: ViewState.recorder(telemetry, () => untrack(page.releases).length > 0),
        },
    );
}

/** Let Solid claim one more root: `hydrate` renders anew once a finished round set `done`. */
function reopenHydration(): void {
    const bootstrap: unknown = Reflect.get(globalThis, "_$HY");
    if (typeof bootstrap !== "object" || bootstrap === null) {
        throw ViewError.of("ISLAND_INVALID", "page is invalid: missing hydration script");
    }
    Reflect.set(bootstrap, "done", false);
}

/** Take the keys off the browser's copies of chosen options, which Solid finds before them. */
function releaseCopies(root: HTMLElement): void {
    for (const copy of root.querySelectorAll("selectedcontent [_hk]")) {
        copy.removeAttribute("_hk");
    }
}

/** Read the hydration id the server rendered an island root under. */
function islandId(root: HTMLElement): string {
    const { islandId: id } = root.dataset;
    if (id === undefined) {
        throw ViewError.of("ISLAND_INVALID", "island root is invalid: missing hydration id");
    }

    return id;
}

/** Start a page's telemetry, exporting it to the endpoint the origin serving it names, if any. */
function startPageTelemetry(
    view: { readonly package: PackageVersion },
    environment: Environment<"workers" | BrowserCapability>,
): Promise<PageTelemetry> {
    // read the endpoint the serving origin names, and the console log of a development build
    const endpoint = document.querySelector<HTMLMetaElement>(
        `meta[name="${TELEMETRY_META}"]`,
    )?.content;
    const address = new URL(environment.navigation.currentEntry.url);
    const local = LineExporter.at(view.package.version, address.searchParams.get(LOG_PARAMETER));

    // export to the endpoint beside the console log, else only print to the console log, if any
    const options =
        endpoint === undefined
            ? {
                  name: view.package.name,
                  version: view.package.version,
                  meters: () => TelemetryMeterProvider.none(),
                  signals: () => ({
                      traces: { spanProcessors: local === undefined ? [] : [local.spans] },
                      logs: { processors: local === undefined ? [] : [local.processor] },
                  }),
                  report: LineExporter.reportToConsole,
              }
            : OtlpExporter.http(
                  {
                      endpoint,
                      isKeepalive: () => document.visibilityState === "hidden",
                      fetch: (request) => environment.network.fetch(request),
                      environment,
                  },
                  LineExporter.reportToConsole,
              ).options(view.package, { local, meters: () => TelemetryMeterProvider.none() });

    return startTelemetry(options, environment, window);
}

/** Record a page's visits, and release its renderings and telemetry once it goes. */
function followPage(
    view: { readonly name: string; readonly package: PackageVersion },
    telemetry: PageTelemetry,
    environment: Environment<"workers" | BrowserCapability>,
    disposals: readonly (() => void)[],
): void {
    // record the visits until the page leaves
    const stopping = new AbortController();
    recordVisits(
        view.name,
        TelemetryScope.of(view.package, telemetry),
        environment,
        stopping.signal,
    );

    // release all once as it leaves
    const { display, navigation } = environment;
    const leaving = display.onLeave(() => {
        // stop listening and recording
        leaving[Symbol.dispose]();
        stopping.abort();

        // dispose the renderings, then send the rest of the telemetry
        for (const dispose of disposals) {
            dispose();
        }
        telemetry.shutdown().catch(reportError);
    });

    // load the page again once it comes back from the browser's cache
    display.onReturn(() => navigation.reload());
}
