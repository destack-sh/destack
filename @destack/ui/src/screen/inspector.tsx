import { argument, t } from "@destack/locale";
import { Place } from "@destack/object";
import { ActionMenuButton } from "../action/index.ts";
import { AsyncBoundary, BoundaryFailure } from "../boundary/index.ts";
import { Button } from "../button/index.ts";
import { FrameHeader } from "../frame/index.ts";
import { HeaderActions, HeaderTitle } from "../header/index.ts";
import { Icon } from "../icon/index.ts";
import { Inspector } from "../inspector/index.ts";
import { LiveContext, createMemo, type JSX, place, Show, untrack, useLocale } from "@destack/view";
import { screenWidgets, type Widget } from "@destack/view/declare";
import { findWidget, type ScreenArrangement } from "./arrangement.ts";
import { ScreenGallery } from "./gallery.tsx";
import { type WidgetEntry, WidgetProperties } from "./setting.tsx";

/** The properties of a screen's inspector. */
export interface ScreenInspectorProperties {
    /** The screen. */
    readonly arrangement: ScreenArrangement;
    /** The widgets a person adds. */
    readonly widgets: readonly Widget[];
}

/** Render what a person arranges a screen with: a gallery, or the settings of the selection. */
export function ScreenInspector(properties: ScreenInspectorProperties): JSX.Element {
    // find the selected widgets
    const arrangement = untrack(() => properties.arrangement);
    const entries = createMemo(() =>
        arrangement.selected().flatMap((id) => {
            const entry = arrangement.shown().widgets[id];
            const widget = entry && findWidget(properties.widgets, entry);

            return entry === undefined || widget === undefined ? [] : [{ entry, widget }];
        }),
    );

    return (
        <Show
            when={entries().length > 0 ? arrangement.selected().join() : undefined}
            keyed
            fallback={
                <LiveContext value={false}>
                    <ScreenGallery {...properties} />
                </LiveContext>
            }
        >
            <ScreenWidgetSettings entries={entries()} arrangement={arrangement} />
        </Show>
    );
}

/** Render the settings of the selected widgets: all of one, or what several have together. */
function ScreenWidgetSettings(properties: {
    /** The selected widgets. */
    readonly entries: readonly WidgetEntry[];
    /** How the person arranged the screen. */
    readonly arrangement: ScreenArrangement;
}): JSX.Element {
    // follow the selection
    const locale = useLocale();
    const { arrangement, ids } = untrack(() => ({
        arrangement: properties.arrangement,
        ids: properties.arrangement.selected(),
    }));
    const single = () => (properties.entries.length === 1 ? properties.entries[0] : undefined);
    const title = () => {
        const one = single();

        return one === undefined
            ? locale().render(t.context("title")`${argument("count")} widgets`, {
                  count: properties.entries.length,
              })
            : locale().render(one.widget.title);
    };

    return (
        <>
            <FrameHeader ref={place(() => new Place().with(screenWidgets, () => [...ids]))}>
                <Button
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    aria-label={locale().render(t.context("action")`Show all widgets`)}
                    onClick={() => arrangement.select([])}
                >
                    <Icon icon="chevron-left" />
                </Button>
                <HeaderTitle>{title()}</HeaderTitle>
                <HeaderActions>
                    <ActionMenuButton />
                </HeaderActions>
            </FrameHeader>
            <Inspector>
                {/* What only this widget has */}
                <Show when={single()?.widget.settings} keyed>
                    {(Settings) => (
                        <AsyncBoundary fallback={null} failure={BoundaryFailure}>
                            <Settings
                                values={single()?.entry.properties ?? {}}
                                onValuesChange={(values) =>
                                    arrangement.configure(ids, () => values)
                                }
                            />
                        </AsyncBoundary>
                    )}
                </Show>

                {/* What every widget has */}
                <WidgetProperties
                    entries={properties.entries}
                    onValueChange={(name, value) =>
                        arrangement.configure(ids, (values) => ({ ...values, [name]: value }))
                    }
                    onGroundChange={(ground) => arrangement.ground(ids, ground)}
                />
            </Inspector>
        </>
    );
}
