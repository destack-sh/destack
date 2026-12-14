import type { BrowserEnvironment } from "@destack/environment/browser";
import type { PackageVersion } from "@destack/package";
import { TelemetryScope } from "@destack/telemetry";
import { type Component, createComponent, lazy } from "solid-js";
import { type JSX, render } from "@solidjs/web";
import { Loading } from "../solid/loading.ts";
import type { Localization } from "@destack/locale";
import { DEFAULT_DISPLAY, type Display, Theme } from "@destack/theme";
import { destackTheme } from "@destack/theme/declare";
import { type Accessor, createContext, createMemo, useContext } from "solid-js";
import { keybindings, sources } from "../palette/setting.ts";
import { useSetting } from "../scope/scope.ts";
import {
    accent,
    appearance,
    contrast,
    density,
    motion,
    textSize,
    theme,
    typeface,
} from "../setting/display.ts";
import { DisplayContext, ThemeContext } from "./theme.ts";
import { principal } from "@destack/access";
import type { IconSprite } from "@destack/icon";
import { type ActionRegistry, useActions } from "./action.ts";
import { LocaleContext } from "./locale.ts";
import { present } from "@destack/schema";
import { ViewState } from "../declare/state.ts";
import type { View, ViewErroredProperties } from "../declare/view.ts";
import { Errored } from "../solid/flow.ts";
import { PageRoot } from "./root.ts";
import { FrameContext, FrameRegistry } from "../frame/frame.ts";
import { ShellRoot } from "../frame/shell.tsx";
import { ObjectLookup } from "../scope/lookup.ts";
import { StatusContext, StatusRegistry } from "../status/status.ts";
import { ObjectLookupContext, type ViewMount, ViewMountContext } from "./context.ts";

/** What a view's components render under, mounted in a page or prerendered as a static page. */
export interface ViewRootProperties {
    /** The package rendering, whose telemetry the components record through. */
    readonly package: PackageVersion;
    /** The environment the components run in. */
    readonly environment: BrowserEnvironment;
    /** The actions the components handle. */
    readonly actions: ActionRegistry;
    /** The person's current localization. */
    readonly localization: Accessor<Localization>;
    /** The package's theme, which visitors and pages without a person see. */
    readonly theme: Theme;
    /** The page's icons: the package's and its dependencies' declared ones, and the named ones. */
    readonly sprite: IconSprite;
    /** The mounted view, absent on a static page. */
    readonly mount?: ViewMount;
    /** The view's components. */
    readonly children: JSX.Element;
}

/** Render a view's components under its environment, telemetry, localization, theme and mount. */
export function ViewRoot(properties: ViewRootProperties): JSX.Element {
    // provide the environment and the package's telemetry
    const telemetry = TelemetryScope.of(properties.package, properties.environment.telemetry);
    const { mount } = properties;

    // load the failure part once a part fails, since Bun loads this module without Solid's JSX compile
    const ViewErrored = lazy(() =>
        import("./status.tsx").then((status) => ({ default: status.ViewErrored })),
    );

    // show a person their own theme and display, and a visitor the package's theme in the default one
    const isPerson = mount !== undefined && principal.user.is(mount.context.user);
    const style = () => {
        const [current, display] = isPerson
            ? usePersonStyle(properties.package)
            : [() => properties.theme, () => DEFAULT_DISPLAY];

        // create the components once the theme and display resolve
        const isReady = createMemo(() => {
            current();
            display();

            return true;
        });

        return createComponent(ThemeContext, {
            value: current,
            get children() {
                return createComponent(DisplayContext, {
                    value: display,
                    get children() {
                        return isReady() && properties.children;
                    },
                });
            },
        });
    };
    const localized = () =>
        createComponent(LocaleContext, {
            value: properties.localization,
            get children() {
                // show a failure of the page's parts, such as an ended session
                return createComponent(Errored, {
                    fallback: (thrown: () => unknown, reset: () => void) =>
                        createComponent(ViewErrored, {
                            failure: ViewState.report(thrown()),
                            retry: reset,
                        }),
                    get children() {
                        return style();
                    },
                });
            },
        });

    return createComponent(PageRoot, {
        environment: properties.environment,
        telemetry,
        actions: properties.actions,
        sprite: properties.sprite,
        get children() {
            return mount === undefined
                ? localized()
                : createComponent(MountRoot, {
                      mount,
                      get children() {
                          return localized();
                      },
                  });
        },
    });
}

/** Read the person's theme and display, and run their key combinations for the package. */
function usePersonStyle(version: PackageVersion): readonly [Accessor<Theme>, Accessor<Display>] {
    // show the person their own theme, else Destack's
    const [setting] = useSetting(theme);
    const current = createMemo(() => {
        const own = setting();

        return own === null ? destackTheme : new Theme(own);
    });

    // read each display setting
    const values = {
        appearance: useSetting(appearance)[0],
        accent: useSetting(accent)[0],
        contrast: useSetting(contrast)[0],
        density: useSetting(density)[0],
        motion: useSetting(motion)[0],
        textSize: useSetting(textSize)[0],
        typeface: useSetting(typeface)[0],
    };
    const display = createMemo(() => ({
        appearance: values.appearance(),
        accent: values.accent(),
        contrast: values.contrast(),
        density: values.density(),
        motion: values.motion(),
        textSize: values.textSize(),
        typeface: values.typeface(),
    }));

    // run the person's key combinations, and the package's actions while they offer them
    const actions = useActions();
    const [bindings] = useSetting(keybindings);
    const [offers] = useSetting(sources);
    actions.setShortcuts(bindings);
    actions.setOffered(() => offers()[version.id] !== false);

    return [current, display];
}

/** A loader of a module whose default export is a component, such as a screen's. */
type ModuleLoader = () => Promise<{ readonly default: Component<never> }>;

/** Load the page's wait part, imported since Bun loads this module without Solid's JSX compile. */
const PAGE_LOADING = (): Promise<{ readonly default: Component }> =>
    import("./status.tsx").then((status) => ({ default: status.ViewLoading }));

/** Load the page's failure part. */
const PAGE_ERRORED = (): Promise<{ readonly default: Component<ViewErroredProperties> }> =>
    import("./status.tsx").then((status) => ({ default: status.ViewErrored }));

// TODO #Architecture: pass the build's asset manifest to server renders, then let Screen,
//  Panel and View hold lazy components and drop ModuleContext and loadView
/** The mounted view's components by their module's loader, loaded before it renders. */
const ModuleContext = createContext<ReadonlyMap<ModuleLoader, Component<never>> | undefined>(
    undefined,
);

/** Load a view's modules with the page's wait and failure parts, then draw its root among them. */
export async function loadView(view: View): Promise<Component> {
    // load the root, the wait and failure parts, the screens and the panels together
    const loaders: ModuleLoader[] = [
        view.component,
        view.loading ?? PAGE_LOADING,
        view.error ?? PAGE_ERRORED,
        ...view.screens.map((screen) => screen.component),
        ...view.panels.map((panel) => panel.component),
    ];
    const loaded = await Promise.all(
        loaders.map(async (loader) => [loader, (await loader()).default] as const),
    );
    const modules = new Map(loaded);
    const root = readModule(modules, view.component);

    return () =>
        createComponent(ModuleContext, {
            value: modules,
            get children() {
                return createComponent(ViewBoundary, {
                    view,
                    get children() {
                        return createComponent(root, {});
                    },
                });
            },
        });
}

/** Draw a part of a view inside its failure and wait parts, which then stay inside it. */
export function ViewBoundary(properties: {
    /** The view whose wait and failure parts draw, the page's where it declares none. */
    readonly view: View;
    /** The part. */
    readonly children: JSX.Element;
}): JSX.Element {
    // find the view's loaded wait and failure parts
    const loading = useModule(properties.view.loading ?? PAGE_LOADING);
    const failed = useModule(properties.view.error ?? PAGE_ERRORED);

    return createComponent(Errored, {
        fallback: (thrown: () => unknown, reset: () => void) =>
            createComponent(failed, { failure: ViewState.report(thrown()), retry: reset }),
        get children() {
            return createComponent(Loading, {
                get fallback() {
                    return createComponent(loading, {});
                },
                get children() {
                    return properties.children;
                },
            });
        },
    });
}

/** Read the mounted view's loaded component of a module, as its loader types it. */
export function useModule<Properties extends object>(
    loader: () => Promise<{ readonly default: Component<Properties> }>,
): Component<Properties> {
    return readModule(present(useContext(ModuleContext), "the modules of a mounted view"), loader);
}

/** Read the loaded component of a module, as its loader types it. */
function readModule<Properties extends object>(
    modules: ReadonlyMap<ModuleLoader, Component<never>>,
    loader: () => Promise<{ readonly default: Component<Properties> }>,
): Component<Properties> {
    const component = present(modules.get(loader), "the module's loaded component");

    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- loadView stored the default export of this loader
    return component as Component<Properties>;
}

/** Render a mounted view's components under its mount, its object lookup and its status items. */
export function MountRoot(properties: {
    /** The mounted view. */
    readonly mount: ViewMount;
    /** The view's components. */
    readonly children: JSX.Element;
}): JSX.Element {
    // run the view's statuses' actions where the person last was, as its own actions run
    const actions = useActions();
    const statuses = new StatusRegistry((action, input) =>
        actions.start(actions.require(action), actions.last(), input),
    );

    // connect the view to the shell hosting it, if any
    const { mount } = properties;
    const { host } = mount;
    const content = () =>
        host === null
            ? properties.children
            : createComponent(ShellRoot, {
                  host,
                  get children() {
                      return properties.children;
                  },
              });

    return createComponent(ViewMountContext, {
        value: () => mount,
        get children() {
            return createComponent(ObjectLookupContext, {
                value: new ObjectLookup(mount),
                get children() {
                    return createComponent(StatusContext, {
                        value: statuses,
                        get children() {
                            return createComponent(FrameContext, {
                                value: new FrameRegistry(actions),
                                get children() {
                                    return content();
                                },
                            });
                        },
                    });
                },
            });
        },
    });
}

/** Render a component into an element as a mounted view, its root waiting inside a Loading. */
export function renderView(
    component: Component,
    element: HTMLElement,
    root: Omit<ViewRootProperties, "children">,
): () => void {
    return render(
        () =>
            createComponent(Loading, {
                get children() {
                    return createComponent(ViewRoot, {
                        ...root,
                        get children() {
                            return createComponent(component, {});
                        },
                    });
                },
            }),
        element,
    );
}
