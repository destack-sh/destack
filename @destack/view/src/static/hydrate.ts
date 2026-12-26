import { Environment } from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import { SOURCE_LOCALIZATION } from "@destack/locale";
import type { JsonObject } from "@destack/schema";
import type { Keybinding } from "@destack/object";
import type { DeclarationKey } from "@destack/package/declare";
import { TelemetryScope } from "@destack/telemetry";
import { LineExporter } from "@destack/environment/line";
import { startTelemetry } from "@destack/telemetry/browser";
import { OtlpExporter } from "@destack/telemetry/otlp";
import { TelemetryMeterProvider } from "@destack/telemetry/sdk";
import type { PageDeclarations } from "../page/view.ts";
import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import { themeOf } from "@destack/theme/declare";
import { ViewState } from "../declare/state.ts";
import { type Component, createComponent } from "solid-js";
import { hydrate, type JSX } from "@solidjs/web";
import type { PackageVersion } from "@destack/package";
import { recordVisits } from "../browser/visit.ts";
import { ViewError } from "../error/error.ts";
import { ActionRegistry } from "../page/action.ts";
import { ViewRoot, type ViewRootProperties } from "../page/mount.ts";
import type { IslandProperties } from "./island.tsx";
import { INTERACTIVE_MARK } from "./mark.ts";
import { TELEMETRY_META } from "../declare/render.ts";
import { LOG_PARAMETER } from "../declare/context.ts";
import { IconSpriteDocument } from "../page/sprite.ts";

/** The telemetry a page starts, exporting to the origin serving it. */
type PageTelemetry = Awaited<ReturnType<typeof startTelemetry>>;

/** The island components a page's entry loads, by their package-relative module. */
export type IslandModules = Readonly<Record<string, () => Promise<Component<JsonObject>>>>;

/** Hydrate each island of a static view's page from its module, leaving the rest as HTML. */
export async function hydrateIslands(
    view: {
        readonly name: string;
        readonly package: PackageVersion;
        readonly keys: Readonly<Record<DeclarationKey, readonly Keybinding[]>>;
    },
    declared: PageDeclarations,
    islands: IslandModules,
    environment: Environment<"workers" | BrowserCapability>,
): Promise<void> {
    // load every island's component at once, each root with its module and properties
    const telemetry = await startPageTelemetry(view, environment);
    const rendered = Environment.instrument(environment, telemetry);
    const localization = SOURCE_LOCALIZATION;
    const theme = themeOf(declared.theme);
    const icons = new IconLibrary(declared.icons);
    const roots = [...document.querySelectorAll<HTMLElement>("[data-island]")];
    const loaded = await Promise.all(roots.map((root) => loadIsland(root, islands)));

    // run the keys of the actions its islands share, the view's over each action's own
    const closing = new AbortController();
    const actions = new ActionRegistry({ keys: view.keys, environment: rendered });
    actions.listen(closing.signal);

    // hydrate each root in document order by the id the server rendered it under, its children kept in its slot
    const disposals = loaded.map(({ root, Island, properties }) =>
        hydrateIsland(root, Island, properties, {
            // TODO #Incomplete: follow the site's build for its islands
            isOutdated: () => false,
            package: view.package,
            environment: rendered,
            actions,
            localization: () => localization,
            theme,
            sprite: new IconSprite(icons, new IconSpriteDocument(document)),
        }),
    );
    performance.mark(INTERACTIVE_MARK);

    // follow the page until it goes
    followPage(view, telemetry, environment, [...disposals, () => closing.abort()]);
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
    const telemetry = TelemetryScope.of(page.package, page.environment.telemetry);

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
            onError: ViewState.recorder(telemetry, page.isOutdated),
        },
    );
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
