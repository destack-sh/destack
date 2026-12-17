import type { BrowserEnvironment } from "@destack/environment/browser";
import { type Component, createComponent } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { IconSprite } from "@destack/icon";
import type { ActionRegistry } from "./action.ts";
import { IconSpriteContext } from "../declare/icon.ts";
import type { TelemetryScope } from "@destack/telemetry";
import type { ViewErroredProperties } from "../declare/view.ts";
import {
    ActionRegistryContext,
    EnvironmentContext,
    TelemetryContext,
    ViewErroredContext,
    ViewLoadingContext,
} from "./context.ts";
import { SettingPreview, SettingPreviewContext } from "../setting/preview.ts";

/** What every component renders under, in a view, on a static page, in an example or in a test. */
export interface PageRootProperties {
    /** The environment the components run in. */
    readonly environment: BrowserEnvironment;
    /** The telemetry of the package rendering them. */
    readonly telemetry: TelemetryScope;
    /** The actions the components handle. */
    readonly actions: ActionRegistry;
    /** The components' icons: their library and the symbols the document holds. */
    readonly sprite: IconSprite;
    /** The component drawn while a view waits. */
    readonly loading: Component;
    /** The component drawn when a view fails. */
    readonly error: Component<ViewErroredProperties>;
    /** The components. */
    readonly children: JSX.Element;
}

/** Render components under the contexts every page provides. */
export function PageRoot(properties: PageRootProperties): JSX.Element {
    return createComponent(EnvironmentContext, {
        value: properties.environment,
        get children() {
            return createComponent(TelemetryContext, {
                value: properties.telemetry,
                get children() {
                    return createComponent(ActionRegistryContext, {
                        value: properties.actions,
                        get children() {
                            return createComponent(IconSpriteContext, {
                                value: properties.sprite,
                                get children() {
                                    return createComponent(SettingPreviewContext, {
                                        value: new SettingPreview(),
                                        get children() {
                                            return createComponent(ViewLoadingContext, {
                                                value: properties.loading,
                                                get children() {
                                                    return createComponent(ViewErroredContext, {
                                                        value: properties.error,
                                                        get children() {
                                                            return properties.children;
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
                },
            });
        },
    });
}
