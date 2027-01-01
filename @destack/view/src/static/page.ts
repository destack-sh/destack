import type { BrowserEnvironment } from "@destack/environment/browser";
import "../styles/styles.ts";
import type { Localization } from "@destack/locale";
import { TelemetryScope } from "@destack/telemetry";
import type { SwatchName } from "@destack/style";
import type { Theme } from "@destack/theme";
import { IconSprite, type IconSpriteTarget } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import type { PageDeclarations } from "../page/view.ts";
import { themeOf } from "@destack/theme/declare";
import { createComponent, lazy, NoHydration } from "solid-js";
import { createEffect } from "../solid/effect.ts";
import type { JSX } from "@solidjs/web";
import type { LazyComponent } from "../declare/lazy.ts";
import type { View } from "../declare/view.ts";
import { THEME_KEY } from "../declare/render.ts";
import { PackageColorContext, type ViewMount } from "../page/context.ts";
import { ActionRegistry } from "../page/action.ts";
import { ViewContent, ViewRoot, type ViewRootProperties } from "../page/mount.ts";
import { useDisplay, useTheme } from "../page/theme.ts";
import { ViewDocument } from "./document.tsx";
import { IslandContext, IslandPage } from "./island.tsx";

/** A view's page. */
export class ViewPage {
    /** The view the page shows. */
    readonly view: View;
    /** The shell around a site's page. */
    readonly document: LazyComponent<{ readonly children?: JSX.Element }>;
    /** The package's theme, Destack's without one. */
    readonly theme: Theme;
    /** The package's color, null for a library. */
    readonly color: SwatchName | null;
    /** The icons the package and its dependencies declare. */
    readonly icons: IconLibrary;

    /** Create a view's page, which loads the icons of other packages by a function. */
    constructor(
        view: View,
        declared: PageDeclarations,
        loadIcons?: ConstructorParameters<typeof IconLibrary>[1],
    ) {
        // copy the view, shell, theme, color and icons
        const { render } = view;
        this.view = view;
        this.document = lazy(
            render.mode === "static" && render.document !== undefined
                ? render.document
                : async () => ({ default: ViewDocument }),
        );
        this.theme = themeOf(declared.theme);
        this.color = declared.package?.color ?? null;
        this.icons = new IconLibrary(declared.icons, loadIcons);
    }

    /** Load the view's code and the shell's. */
    preload(): Promise<unknown> {
        return Promise.all([this.view.preload(), this.document.preload()]);
    }

    /** Render an app. */
    content(mount: ViewMount, root: ViewPageRoot): JSX.Element {
        const { view, color } = this;

        return createComponent(ViewRoot, {
            package: view.package,
            ...root,
            mount,
            get children() {
                // style the document for top-level views
                if (mount.host?.kind !== "mount") {
                    const theme = useTheme();
                    const display = useDisplay();
                    createEffect(
                        () => ({ shown: theme(), at: display() }),
                        ({ shown, at }) => {
                            // style the page, and store the style for its next load
                            shown.apply(document.documentElement.style, at);
                            store(shown.variables(at), view, root.environment);
                        },
                    );
                }

                return createComponent(PackageColorContext, {
                    value: color,
                    get children() {
                        return createComponent(ViewContent, { view });
                    },
                });
            },
        });
    }

    /** Render a site's page. */
    render(root: ViewPageRoot): JSX.Element {
        const { view, document, color } = this;

        return createComponent(NoHydration, {
            get children() {
                return createComponent(IslandContext, {
                    value: new IslandPage(view.package),
                    get children() {
                        return createComponent(ViewRoot, {
                            package: view.package,
                            ...root,
                            get children() {
                                return createComponent(PackageColorContext, {
                                    value: color,
                                    get children() {
                                        return createComponent(document, {
                                            get children() {
                                                return createComponent(ViewContent, { view });
                                            },
                                        });
                                    },
                                });
                            },
                        });
                    },
                });
            },
        });
    }

    /** Read the root a render starts with: its own actions and sprite, in a localization. */
    root(
        environment: BrowserEnvironment,
        target: IconSpriteTarget,
        localization: Localization,
    ): ViewPageRoot {
        // follow no build on a server render
        return {
            releases: () => [],
            actions: new ActionRegistry({
                keys: this.view.keys,
                errors: this.view.errors,
                environment,
            }),
            localization: () => localization,
            environment,
            theme: this.theme,
            sprite: new IconSprite(this.icons, target),
        };
    }
}

/** What a page renders with. */
export type ViewPageRoot = Pick<
    ViewRootProperties,
    | "actions"
    | "localization"
    | "environment"
    | "theme"
    | "sprite"
    | "personStyle"
    | "onPersonStyle"
    | "releases"
>;

/** Store a theme's variables in the browser, which styles the page's next load before it paints. */
function store(
    variables: ReturnType<Theme["variables"]>,
    view: View,
    environment: BrowserEnvironment,
): void {
    try {
        environment.storage.local.setItem(THEME_KEY, JSON.stringify(variables));
    } catch (error) {
        // report storage the browser blocks or fills up, rethrowing every other failure
        if (!(error instanceof DOMException)) {
            throw error;
        }
        const telemetry = TelemetryScope.of(view.package, environment.telemetry);
        telemetry.captureException(error, { level: "warn" });
    }
}
