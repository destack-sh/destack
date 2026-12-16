import type { BrowserEnvironment } from "@destack/environment/browser";
import type { PackageVersion } from "@destack/package";
import { TelemetryScope } from "@destack/telemetry";
import { type Component, createComponent } from "solid-js";
import { type JSX, render } from "@solidjs/web";
import { Loading } from "../solid/loading.ts";
import type { Localization } from "@destack/locale";
import { DEFAULT_DISPLAY, type Display, Theme } from "@destack/theme";
import { destackTheme } from "@destack/theme/declare";
import { type Accessor, createEffect, createMemo, onCleanup } from "solid-js";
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
import { useSettingPreview } from "../setting/preview.ts";
import { principal } from "@destack/access";
import type { IconSprite } from "@destack/icon";
import { type ActionRegistry, useActions } from "./action.ts";
import { LocaleContext } from "./locale.ts";
import { ViewState } from "../declare/state.ts";
import type { View } from "../declare/view.ts";
import { Errored } from "../solid/flow.ts";
import { PageRoot } from "./root.ts";
import { FrameContext, FrameRegistry } from "../frame/frame.ts";
import { ShellRoot } from "../frame/shell.tsx";
import { ObjectLookup } from "../scope/lookup.ts";
import { StatusContext, StatusRegistry } from "../status/status.ts";
import {
    CONSENT_EVENT,
    ObjectLookupContext,
    useMount,
    type ViewMount,
    ViewMountContext,
} from "./context.ts";
import { ViewErrored, ViewLoading } from "./status.tsx";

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
                // show a page failure in the package's theme
                const isMounted = properties.mount?.host?.kind === "mount";
                return createComponent(Errored, {
                    fallback: (thrown: () => unknown, reset: () => void) => {
                        // style the document in the package's theme when the page owns it
                        createEffect(
                            () => properties.theme,
                            (shown) => {
                                if (!isMounted) {
                                    shown.apply(document.documentElement.style, DEFAULT_DISPLAY);
                                }
                            },
                        );

                        return createComponent(ThemeContext, {
                            value: () => properties.theme,
                            get children() {
                                return createComponent(ViewErrored, {
                                    failure: ViewState.report(thrown()),
                                    retry: reset,
                                });
                            },
                        });
                    },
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
    // show the person their own theme, else Destack's, each value as the page previews it
    const preview = useSettingPreview();
    const setting = preview.of(theme, useSetting(theme)[0]);
    const current = createMemo(() => {
        const own = setting();

        return own === null ? destackTheme : new Theme(own);
    });

    // read each display setting
    const values = {
        appearance: preview.of(appearance, useSetting(appearance)[0]),
        accent: preview.of(accent, useSetting(accent)[0]),
        contrast: preview.of(contrast, useSetting(contrast)[0]),
        density: preview.of(density, useSetting(density)[0]),
        motion: preview.of(motion, useSetting(motion)[0]),
        textSize: preview.of(textSize, useSetting(textSize)[0]),
        typeface: preview.of(typeface, useSetting(typeface)[0]),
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

/** Draw a view's root inside its boundary. */
export function ViewContent(properties: {
    /** The view. */
    readonly view: View;
}): JSX.Element {
    return createComponent(ViewBoundary, {
        view: properties.view,
        get children() {
            return createComponent(properties.view.component, {});
        },
    });
}

/** Draw children, or the view's wait or failure component while they wait or fail. */
export function ViewBoundary(properties: {
    /** The view. */
    readonly view: View;
    /** The children. */
    readonly children: JSX.Element;
}): JSX.Element {
    // read the view's wait and failure components, and its mount's consents
    const loading = properties.view.loading ?? ViewLoading;
    const failed = properties.view.error ?? ViewErrored;
    const mount = useMount();

    return createComponent(Errored, {
        fallback: (thrown: () => unknown, reset: () => void) => {
            // open the view again at each consent its person gives
            const closing = new AbortController();
            mount().consents.addEventListener(CONSENT_EVENT, reset, { signal: closing.signal });
            onCleanup(() => closing.abort());

            return createComponent(failed, { failure: ViewState.report(thrown()), retry: reset });
        },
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

/** Render a mounted view's components under its mount, its object lookup and its status items. */
export function MountRoot(properties: {
    /** The mounted view. */
    readonly mount: ViewMount;
    /** The view's components. */
    readonly children: JSX.Element;
}): JSX.Element {
    // run the view's statuses' actions where the person last was, as its own actions run
    const actions = useActions();
    const preview = useSettingPreview();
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
                                value: new FrameRegistry(actions, preview),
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
