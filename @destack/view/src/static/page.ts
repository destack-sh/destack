import type { BrowserEnvironment } from "@destack/environment/browser";
import { LineExporter, LOG_LEVEL_VARIABLE } from "@destack/environment/line";
import { Version } from "@destack/schema";
import "../styles/styles.ts";
import type { Localization } from "@destack/locale";
import type { Theme } from "@destack/theme";
import { IconLibrary, IconSprite, type IconSpriteTarget } from "@destack/icon";
import type { PageDeclarations } from "../page/view.ts";
import { themeOf } from "@destack/theme/declare";
import { type Component, createComponent, createEffect, lazy, NoHydration } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { LazyComponent, View, ViewErroredProperties } from "../declare/view.ts";
import type { ViewMount } from "../page/context.ts";
import { LOG_PARAMETER } from "../declare/context.ts";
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
    /** The icons the package and its dependencies declare. */
    readonly icons: IconLibrary;
    /** The component drawn while the view waits. */
    readonly loading: Component;
    /** The component drawn when the view fails. */
    readonly error: Component<ViewErroredProperties>;

    /** Create a view's page. */
    constructor(view: View, declared: PageDeclarations) {
        // copy the view, shell, theme and icons
        const { render } = view;
        this.view = view;
        this.document = lazy(
            render.mode === "static" && render.document !== undefined
                ? render.document
                : async () => ({ default: ViewDocument }),
        );
        this.theme = themeOf(declared.theme);
        this.icons = new IconLibrary(declared.icons);
        this.loading = declared.loading;
        this.error = declared.error;
    }

    /** Make a development page's console log at its address's level, none for a release. */
    static log(release: string, address: URL): LineExporter | undefined {
        // print nothing in a person's console
        if (Version.isRelease(release)) {
            return undefined;
        }

        // print every record of a development build from the level its address asks, info by default
        const level = address.searchParams.get(LOG_PARAMETER) ?? undefined;

        return new LineExporter(
            LineExporter.console,
            LineExporter.options({ [LOG_LEVEL_VARIABLE]: level }),
        );
    }

    /** Load the view's code and the shell's. */
    preload(): Promise<unknown> {
        return Promise.all([this.view.preload(), this.document.preload()]);
    }

    /** Render an app. */
    content(mount: ViewMount, root: ViewPageRoot): JSX.Element {
        const { view } = this;

        return createComponent(ViewRoot, {
            package: view.package,
            ...root,
            mount,
            get children() {
                // style the document in the shown theme and display
                const theme = useTheme();
                const display = useDisplay();
                createEffect(
                    () => ({ shown: theme(), at: display() }),
                    ({ shown, at }) => shown.apply(document.documentElement.style, at),
                );

                return createComponent(ViewContent, { view });
            },
        });
    }

    /** Render a site's page. */
    render(root: ViewPageRoot): JSX.Element {
        const { view, document } = this;

        return createComponent(NoHydration, {
            get children() {
                return createComponent(IslandContext, {
                    value: new IslandPage(view.package),
                    get children() {
                        return createComponent(ViewRoot, {
                            package: view.package,
                            ...root,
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
    }

    /** Read the root a render starts with: its own actions and sprite, in a localization. */
    root(
        environment: BrowserEnvironment,
        target: IconSpriteTarget,
        localization: Localization,
    ): ViewPageRoot {
        return {
            actions: new ActionRegistry({
                keys: this.view.keys,
                errors: this.view.errors,
            }),
            localization: () => localization,
            environment,
            theme: this.theme,
            sprite: new IconSprite(this.icons, target),
            loading: this.loading,
            error: this.error,
        };
    }
}

/** What a page renders with. */
export type ViewPageRoot = Pick<
    ViewRootProperties,
    "actions" | "localization" | "environment" | "theme" | "sprite" | "loading" | "error"
>;
