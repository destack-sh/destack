import type { BrowserEnvironment } from "@destack/environment/browser";
import "../styles/styles.ts";
import type { Localization } from "@destack/locale";
import type { Theme } from "@destack/theme";
import { IconLibrary, IconSprite, type IconSpriteTarget } from "@destack/icon";
import type { PageDeclarations } from "../page/view.ts";
import { themeOf } from "@destack/theme/declare";
import { createComponent, lazy, NoHydration } from "solid-js";
import { createEffect } from "../solid/effect.ts";
import type { JSX } from "@solidjs/web";
import type { LazyComponent, View } from "../declare/view.ts";
import type { ViewMount } from "../page/context.ts";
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
                // style the document for top-level views
                if (mount.host?.kind !== "mount") {
                    const theme = useTheme();
                    const display = useDisplay();
                    createEffect(
                        () => ({ shown: theme(), at: display() }),
                        ({ shown, at }) => shown.apply(document.documentElement.style, at),
                    );
                }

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
        // follow no build on a server render
        return {
            isOutdated: () => false,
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
    | "isOutdated"
>;
