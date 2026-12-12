import type { BrowserEnvironment } from "@destack/environment/browser";
import type { PackageVersion } from "@destack/package";
import { TelemetryScope } from "@destack/telemetry";
import { type Component, createComponent, createMemo } from "solid-js";
import { type JSX, render } from "@solidjs/web";
import { Loading } from "../solid/loading.ts";
import type { Localization } from "@destack/locale";
import type { ComponentDefaults } from "@destack/theme";
import type { Accessor } from "solid-js";
import { ComponentDefaultsContext } from "../declare/component.ts";
import type { IconSprite } from "@destack/icon";
import { type ActionRegistry, useActions } from "./action.ts";
import { LocaleContext } from "./locale.ts";
import { PageRoot } from "./root.ts";
import { FrameContext, FrameRegistry } from "../frame/frame.ts";
import { ShellRoot } from "../frame/shell.tsx";
import { ObjectLookup } from "../scope/lookup.ts";
import { StatusContext, StatusRegistry } from "../status/status.ts";
import {
    ObjectLookupContext,
    TelemetryContext,
    type ViewMount,
    ViewMountContext,
    HostWait,
    DescriptionContext,
} from "./context.ts";

/** What a view's components render under, mounted in a page or prerendered as a static page. */
export interface ViewRootProperties {
    /** The package rendering, whose telemetry the components record through. */
    readonly package: PackageVersion;
    /** The environment the components run in. */
    readonly environment: BrowserEnvironment;
    /** The actions the components handle. */
    readonly actions: ActionRegistry;
    /** The person's localization. */
    readonly localization: Localization;
    /** The defaults the theme gives components. */
    readonly components: Accessor<readonly ComponentDefaults[]>;
    /** The page's icons: the package's and its dependencies' declared ones, and the named ones. */
    readonly sprite: IconSprite;
    /** The mounted view, absent on a static page. */
    readonly mount?: ViewMount;
    /** The render's wait for a host. */
    readonly hostWait?: HostWait;
    /** The view's components. */
    readonly children: JSX.Element;
}

/** Render a view's components under its environment, telemetry, localization and mount. */
export function ViewRoot(properties: ViewRootProperties): JSX.Element {
    // provide the environment and the package's telemetry
    const telemetry = TelemetryScope.of(properties.package, properties.environment.telemetry);
    const localized = () =>
        createComponent(LocaleContext, {
            value: properties.localization,
            get children() {
                return createComponent(ComponentDefaultsContext, {
                    value: properties.components,
                    get children() {
                        return properties.children;
                    },
                });
            },
        });
    const { mount, hostWait } = properties;

    // read a page without a mount through the render's wait for a host
    const unmounted = (wait: HostWait) =>
        createComponent(ViewMountContext, {
            value: () => wait.fail(),
            get children() {
                return createComponent(DescriptionContext, {
                    value: () => wait.fail(),
                    get children() {
                        return localized();
                    },
                });
            },
        });

    return createComponent(PageRoot, {
        environment: properties.environment,
        actions: properties.actions,
        sprite: properties.sprite,
        get children() {
            return createComponent(TelemetryContext, {
                value: telemetry,
                get children() {
                    return mount === undefined
                        ? hostWait === undefined
                            ? localized()
                            : unmounted(hostWait)
                        : createComponent(MountRoot, {
                              mount,
                              get children() {
                                  return localized();
                              },
                          });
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

    // describe the machine once, on the first reader, only in the browser, which has the live handle
    const description = createMemo(async () => await mount.describe(), {
        ssrSource: "client",
        lazy: true,
    });

    return createComponent(ViewMountContext, {
        value: () => mount,
        get children() {
            return createComponent(DescriptionContext, {
                value: description,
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
        },
    });
}

/** Render a component into an element as a mounted view, waiting inside a screen's Loading. */
export function renderView(
    component: Component,
    element: HTMLElement,
    root: Omit<ViewRootProperties, "children">,
): () => void {
    return render(
        () =>
            createComponent(ViewRoot, {
                ...root,
                get children() {
                    return createComponent(Loading, {
                        get children() {
                            return createComponent(component, {});
                        },
                    });
                },
            }),
        element,
    );
}
