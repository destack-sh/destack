import type { BrowserEnvironment } from "@destack/environment/browser";
import { LineExporter, LOG_LEVEL_VARIABLE } from "@destack/environment/line";
import { Version } from "@destack/schema";
import "../styles/styles.ts";
import type { Localization } from "@destack/locale";
import type { Theme } from "@destack/theme";
import { IconLibrary, IconSprite, type IconSpriteTarget } from "@destack/icon";
import type { PageDeclarations } from "../page/view.ts";
import { themeOf } from "@destack/theme/declare";
import { type Component, createComponent, NoHydration } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { View, ViewFallbacks } from "../declare/view.ts";
import type { ViewMount } from "../page/context.ts";
import { LOG_PARAMETER } from "../declare/context.ts";
import { ActionRegistry } from "../page/action.ts";
import { ViewRoot, type ViewRootProperties } from "../page/mount.ts";
import { ViewDocument } from "./document.tsx";
import { IslandContext, IslandPage } from "./island.tsx";

/** A view's page: its component inside its page shell, rendered on the server and then hydrated. */
export class ViewPage {
    /** The view the page shows. */
    readonly view: View;
    /** The view's root component. */
    readonly component: Component;
    /** The page shell wrapping the component. */
    readonly document: Component<{ readonly children?: JSX.Element }>;
    /** The package's theme, Destack's without one. */
    readonly theme: Theme;
    /** The icons the package and its dependencies declare. */
    readonly icons: IconLibrary;
    /** The parts drawn while the page waits or once it fails. */
    readonly fallbacks: ViewFallbacks;

    /** Create a page of a view's loaded component and shell. */
    constructor(
        view: View,
        component: Component,
        fallbacks: ViewFallbacks,
        document: Component<{ readonly children?: JSX.Element }>,
        declared: PageDeclarations,
    ) {
        // keep the view, its loaded modules and fallbacks, its theme and its icons
        this.view = view;
        this.component = component;
        this.document = document;
        this.theme = themeOf(declared.theme);
        this.icons = new IconLibrary(declared.icons);
        this.fallbacks = fallbacks;
    }

    /** Open a view's page, in the view's own shell or the runtime's under the package's theme. */
    static async open(view: View, declared: PageDeclarations): Promise<ViewPage> {
        // load the view's root and its own shell
        const { FALLBACKS } = await import("../page/fallback.tsx");
        const component = await view.load(FALLBACKS);
        const { render } = view;
        const own =
            render.mode === "static" && render.document !== undefined
                ? (await render.document()).default
                : undefined;

        // fall back to the runtime's shell under the package's theme
        const document =
            own ??
            ((properties: { readonly children?: JSX.Element }) =>
                createComponent(ViewDocument, {
                    get children() {
                        return properties.children;
                    },
                }));

        return new ViewPage(view, component, FALLBACKS, document, declared);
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

    /** Render the component under its view root. */
    content(
        mount: ViewMount | null,
        root: Pick<
            ViewRootProperties,
            "actions" | "localization" | "environment" | "theme" | "sprite"
        >,
    ): JSX.Element {
        return this.#root(mount, root, () => createComponent(this.component, {}));
    }

    /** Render the component inside the page shell, both under the view root. */
    render(
        mount: ViewMount | null,
        root: Pick<
            ViewRootProperties,
            "actions" | "localization" | "environment" | "theme" | "sprite"
        >,
    ): JSX.Element {
        // render the shell under the root, so it shows the person's theme and language
        const { view, component, document } = this;
        const page = (): JSX.Element =>
            this.#root(mount, root, () =>
                createComponent(document, {
                    get children() {
                        return createComponent(component, {});
                    },
                }),
            );

        // hydrate the page whole, or render it without hydration but for its islands
        if (view.render.mode !== "static" || view.render.hydrate !== "islands") {
            return page();
        }

        return createComponent(NoHydration, {
            get children() {
                return createComponent(IslandContext, {
                    value: new IslandPage(view.package),
                    get children() {
                        return page();
                    },
                });
            },
        });
    }

    /** Render children under the view root, with the page's mount where it has one. */
    #root(
        mount: ViewMount | null,
        root: Pick<
            ViewRootProperties,
            "actions" | "localization" | "environment" | "theme" | "sprite"
        >,
        children: () => JSX.Element,
    ): JSX.Element {
        return createComponent(ViewRoot, {
            package: this.view.package,
            fallbacks: this.fallbacks,
            ...root,
            ...(mount === null ? {} : { mount }),
            get children() {
                return children();
            },
        });
    }

    /** Read the root a render starts with: its own actions and sprite, in a localization. */
    root(
        environment: BrowserEnvironment,
        target: IconSpriteTarget,
        localization: Localization,
    ): Pick<ViewRootProperties, "actions" | "localization" | "environment" | "theme" | "sprite"> {
        return {
            actions: new ActionRegistry({ keys: this.view.keys }),
            localization: () => localization,
            environment,
            theme: this.theme,
            sprite: new IconSprite(this.icons, target),
        };
    }
}
