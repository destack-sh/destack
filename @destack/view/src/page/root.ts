import type { BrowserEnvironment } from "@destack/environment/browser";
import { createComponent } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { IconSprite } from "@destack/icon";
import type { ActionRegistry } from "./action.ts";
import { IconSpriteContext } from "../declare/icon.ts";
import type { TelemetryScope } from "@destack/telemetry";
import { ActionRegistryContext, EnvironmentContext, TelemetryContext } from "./context.ts";
import { PageEntry, PageEntryContext } from "./entry.ts";
import { SettingPreview, SettingPreviewContext } from "../setting/preview.ts";
import { createPageBottom, createPageSize, PageWindow, PageWindowContext } from "./window.ts";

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
    /** The components. */
    readonly children: JSX.Element;
}

/** Render components under the contexts every page provides. */
export function PageRoot(properties: PageRootProperties): JSX.Element {
    return createComponent(EnvironmentContext, {
        value: properties.environment,
        get children() {
            return createComponent(PageEntryContext, {
                value: new PageEntry(properties.environment.navigation),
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
                                                    return createComponent(PageWindowContext, {
                                                        value: new PageWindow(
                                                            createPageSize(),
                                                            createPageBottom(),
                                                        ),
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
