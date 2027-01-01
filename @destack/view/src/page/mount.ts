import type { BrowserEnvironment } from "@destack/environment/browser";
import type { PackageVersion } from "@destack/package";
import { Failure } from "@destack/error";
import { TelemetryScope } from "@destack/telemetry";
import { type Component, createComponent } from "solid-js";
import { type JSX, render } from "@solidjs/web";
import { Loading } from "../solid/loading.ts";
import { createEffect, untrack } from "../solid/reactive.ts";
import type { Localization } from "@destack/locale";
import { DEFAULT_DISPLAY, type Display, Theme } from "@destack/theme";
import { destackTheme } from "@destack/theme/declare";
import { type Accessor, createMemo, createSignal, useContext } from "solid-js";
import { Subscription } from "@destack/object/client";
import { canonicalize, type schema } from "@destack/schema";
import type { Setting } from "@destack/setting";
import { type SettingChain, setting, SettingValue } from "@destack/setting/object";
import { keybindings } from "../palette/setting.ts";
import { ViewContext } from "../declare/context.ts";
import { useReplica } from "../scope/replica.ts";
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
import { StyleStore, StyleValues } from "./style.ts";
import { usePageWindow } from "./window.ts";
import { principal } from "@destack/access";
import type { IconSprite } from "@destack/icon";
import { type ActionRegistry, useActions } from "./action.ts";
import { LocaleContext } from "./locale.ts";
import { ViewState } from "../declare/state.ts";
import type { View } from "../declare/view.ts";
import { Errored } from "../solid/flow.ts";
import { PageRoot } from "./root.ts";
import { CoverRoot } from "../media/cover.ts";
import { FrameContext, FrameRegistry } from "../frame/frame.ts";
import { ShellContext, ShellRoot } from "../frame/shell.tsx";
import { ObjectLookup } from "../scope/lookup.ts";
import { StatusContext, StatusRegistry } from "../status/status.ts";
import {
    ObjectLookupContext,
    type ReloadRelease,
    ReloadReleasesContext,
    useEnvironment,
    useView,
    ViewErroredContext,
    ViewLoadingContext,
    type ViewMount,
    ViewMountContext,
} from "./context.ts";

/** A person's theme, display and palette settings, shared across mounted views. */
export interface PersonStyle {
    /** The person's current theme. */
    readonly theme: Accessor<Theme>;
    /** The person's current display preferences. */
    readonly display: Accessor<Display>;
    /** The person's custom action shortcuts. */
    readonly keybindings: Accessor<ReturnType<typeof keybindings.resolve>["value"]>;
}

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
    /** The releases the origin serves in place of those on the page. */
    readonly releases: Accessor<readonly ReloadRelease[]>;
    /** The parent window's person style, reused by mounted child views. */
    readonly personStyle?: PersonStyle;
    /** Receive the top-level window's resolved person style for child views to reuse. */
    readonly onPersonStyle?: (style: PersonStyle) => void;
    /** The view's components. */
    readonly children: JSX.Element;
}

/** Render a view's components under its environment, telemetry, localization, theme and mount. */
export function ViewRoot(properties: ViewRootProperties): JSX.Element {
    // provide the environment and the package's telemetry
    const telemetry = TelemetryScope.of(properties.package, properties.environment.telemetry);
    const { mount } = properties;

    // show a person their own theme and display, reusing the parent window's style for mounted child views
    const isPerson = mount !== undefined && principal.user.is(mount.context.user);
    const style = () => {
        // resolve or inherit the person's style and palette settings
        const inherited = properties.personStyle;
        let current: Accessor<Theme>;
        let display: Accessor<Display>;
        // reuse the parent window's style for mounted child views
        if (inherited !== undefined) {
            const actions = useActions();
            actions.setShortcuts(inherited.keybindings);
            current = inherited.theme;
            display = inherited.display;
        }
        // query the person's style on a top-level view
        else if (isPerson) {
            const own = usePersonStyle(telemetry);
            properties.onPersonStyle?.(own);
            current = own.theme;
            display = own.display;
        }
        // fall back to the package's theme and default display for visitors
        else {
            current = () => properties.theme;
            display = () => DEFAULT_DISPLAY;
        }

        // store the covers a view draws
        const content = () =>
            mount === undefined || mount.covers.length === 0
                ? properties.children
                : createComponent(CoverRoot, {
                      get children() {
                          return properties.children;
                      },
                  });

        return createComponent(ThemeContext, {
            value: current,
            get children() {
                return createComponent(DisplayContext, {
                    value: display,
                    get children() {
                        return content();
                    },
                });
            },
        });
    };
    const localized = () =>
        createComponent(LocaleContext, {
            value: properties.localization,
            get children() {
                return style();
            },
        });

    // mount the components under the outdated state
    const mounted = () =>
        mount === undefined
            ? localized()
            : createComponent(MountRoot, {
                  mount,
                  get children() {
                      return localized();
                  },
              });
    const updated = () =>
        createComponent(ReloadReleasesContext, {
            value: properties.releases,
            get children() {
                return mounted();
            },
        });

    return createComponent(PageRoot, {
        environment: properties.environment,
        telemetry,
        actions: properties.actions,
        sprite: properties.sprite,
        get children() {
            return updated();
        },
    });
}

/** Read the person's theme and display, and run their key combinations for the package. */
function usePersonStyle(telemetry: TelemetryScope): PersonStyle {
    // follow all person style and palette settings through one shared query
    const view = useView();
    const selection = createMemo(() => {
        const context = view();

        return {
            scope: ViewContext.scope(context, "user"),
            space: context.space,
            installation: context.installation.id,
        };
    });
    const replica = useReplica(setting, { scope: () => selection().scope });
    const environment = useEnvironment();
    const empty: SettingChain = { chain: [], values: [], device: [] };
    const stored = (place: ReturnType<typeof selection>) =>
        attempt(() => new StyleStore(place.scope, environment.storage.local).read(), telemetry);
    const [values, setValues] = createSignal<StyleValues>(
        (() => {
            const place = untrack(selection);

            return stored(place) ?? resolveStyle(place, empty);
        })(),
        { ownedWrite: true },
    );

    // follow the person's style and palette settings once the device opens
    createEffect(
        () => ({ place: selection(), opening: replica().replica }),
        ({ place, opening }) => {
            // draw at once with the person's last stored style, else the default
            const store = new StyleStore(place.scope, environment.storage.local);
            setValues(stored(place) ?? resolveStyle(place, empty));

            // follow the settings and store each style for the next page
            const stopping = new AbortController();
            const follow = async () => {
                try {
                    const live = SettingValue.values(
                        await opening,
                        theme.reference.packageId,
                        place,
                    ).subscribe();
                    try {
                        for await (const chain of Subscription.values(live, stopping.signal)) {
                            const next = resolveStyle(place, chain);
                            attempt(() => store.write(next), telemetry);
                            setValues(next);
                        }
                    } finally {
                        await live.close();
                    }
                } catch (error) {
                    if (!stopping.signal.aborted) {
                        ViewState.record(error, telemetry);
                    }
                }
            };
            follow().catch(reportError);

            return () => stopping.abort();
        },
    );
    const read = <Name extends keyof StyleValues>(name: Name): Accessor<StyleValues[Name]> =>
        createMemo(() => values()[name], {
            equals: (one, other) => canonicalize(one) === canonicalize(other),
        });

    // show the person their own theme, else Destack's, each value as the page previews it
    const preview = useSettingPreview();
    const ownTheme = preview.of(theme, read("theme"));
    const current = createMemo(() => {
        const own = ownTheme();

        return own === null ? destackTheme : new Theme(own);
    });

    // read each display setting with live previews
    const previewed = {
        appearance: preview.of(appearance, read("appearance")),
        accent: preview.of(accent, read("accent")),
        contrast: preview.of(contrast, read("contrast")),
        density: preview.of(density, read("density")),
        motion: preview.of(motion, read("motion")),
        textSize: preview.of(textSize, read("textSize")),
        typeface: preview.of(typeface, read("typeface")),
    };
    const display = createMemo(() => ({
        appearance: previewed.appearance(),
        accent: previewed.accent(),
        contrast: previewed.contrast(),
        density: previewed.density(),
        motion: previewed.motion(),
        textSize: previewed.textSize(),
        typeface: previewed.typeface(),
    }));

    // run the person's key combinations
    const actions = useActions();
    const shortcuts = read("keybindings");
    actions.setShortcuts(shortcuts);

    return { theme: current, display, keybindings: shortcuts };
}

/** Resolve a person's style and palette settings from one setting chain. */
function resolveStyle(
    place: Parameters<typeof SettingValue.values>[2],
    { chain, values: rows, device }: SettingChain,
): StyleValues {
    const read = <Value extends schema.Schema>(declared: Setting<Value>) =>
        declared.resolve(place, rows, chain, device).value;

    return {
        theme: read(theme),
        appearance: read(appearance),
        accent: read(accent),
        contrast: read(contrast),
        density: read(density),
        motion: read(motion),
        textSize: read(textSize),
        typeface: read(typeface),
        keybindings: read(keybindings),
    };
}

/** Use the browser's storage, recording a storage that the browser blocks or fills up. */
function attempt<Value>(use: () => Value, telemetry: TelemetryScope): Value | undefined {
    try {
        return use();
    } catch (error) {
        if (!(error instanceof DOMException)) {
            throw error;
        }
        telemetry.captureException(error, { level: "warn" });

        return undefined;
    }
}

/** Draw a view's root inside its boundary. */
export function ViewContent(properties: {
    /** The view. */
    readonly view: View;
}): JSX.Element {
    return createComponent(ViewBoundary, {
        get children() {
            return createComponent(properties.view.component, {});
        },
    });
}

/** Draw children, or the kit's wait or failure part while they wait or fail. */
export function ViewBoundary(properties: {
    /** The children. */
    readonly children: JSX.Element;
    /** Read why the children failed from who knows more than their failure, absent for no one. */
    readonly explain?: (thrown: unknown, retry: () => void) => Promise<unknown> | undefined;
}): JSX.Element {
    // wait in the kit's wait part, none outside the kit
    const loading = useContext(ViewLoadingContext);
    const failed = useContext(ViewErroredContext);
    const shell = useContext(ShellContext);
    const waiting = (children: () => JSX.Element) =>
        createComponent(Loading, {
            get fallback() {
                shell?.startLoading();

                return loading === null ? null : createComponent(loading, {});
            },
            get children() {
                return children();
            },
        });

    // pass a failure up without the kit's failure part
    if (failed === null) {
        return waiting(() => properties.children);
    }

    // build the children anew on a retry, as a reset alone reruns only what failed
    const [draw, setDraw] = createSignal(0, { ownedWrite: true });

    return createComponent(Errored, {
        fallback: (thrown: () => unknown, reset: () => void) => {
            // pass a page-wide failure to the shell
            const state = ViewState.of(Failure.of(thrown()));
            if (shell !== null && ViewState.isPageWide(state)) {
                throw thrown();
            }

            // draw the failure in place, where no one knows more
            const retry = () => {
                setDraw((count) => count + 1);
                reset();
            };
            const explained = properties.explain?.(thrown(), retry);
            if (explained === undefined) {
                return createComponent(failed, {
                    failure: Failure.of(thrown()),
                    retry: ViewState.isRecovering(thrown()) ? null : retry,
                });
            }

            // draw why it failed, once known
            const reason = createMemo(async () => Failure.of(await explained));

            return waiting(() => createComponent(failed, { failure: reason(), retry }));
        },
        get children() {
            const drawn = createMemo(() => {
                draw();

                return waiting(() => properties.children);
            });

            return drawn();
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
    const pageWindow = usePageWindow();
    const environment = useEnvironment();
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
                                value: new FrameRegistry(actions, preview, pageWindow, environment),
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

/** Render a page's content into an element, recording each failure its boundaries draw. */
export function renderRoot(
    content: () => JSX.Element,
    element: HTMLElement,
    root: Pick<ViewRootProperties, "package" | "environment" | "releases">,
): () => void {
    const telemetry = TelemetryScope.of(root.package, root.environment.telemetry);

    return render(content, element, undefined, {
        onError: ViewState.recorder(telemetry, () => untrack(root.releases).length > 0),
    });
}

/** Render a component into an element as a mounted view, its root waiting inside a Loading. */
export function renderView(
    component: Component,
    element: HTMLElement,
    root: Omit<ViewRootProperties, "children" | "releases">,
): () => void {
    return renderRoot(
        () =>
            createComponent(Loading, {
                fallback: null,
                get children() {
                    // follow no build
                    return createComponent(ViewRoot, {
                        releases: () => [],
                        ...root,
                        get children() {
                            return createComponent(component, {});
                        },
                    });
                },
            }),
        element,
        { ...root, releases: () => [] },
    );
}
