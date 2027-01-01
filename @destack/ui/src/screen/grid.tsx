import { t } from "@destack/locale";
import { Place, Screen, ScreenWidget } from "@destack/object";
import { JsonValue } from "@destack/schema";
import { AsyncBoundary, BoundaryFailure } from "../boundary/index.ts";
import { Button } from "../button/index.ts";
import { FrameHeader } from "../frame/index.ts";
import { HeaderActions } from "../header/index.ts";
import { Page } from "../page/index.ts";
import { toggleEnd } from "../shell/index.ts";
import { WidgetContent, WidgetGrid, WidgetItem } from "../widget/index.ts";
import {
    createMemo,
    For,
    handle,
    type JSX,
    onCleanup,
    place,
    Show,
    untrack,
    useActions,
    useLocale,
    usePageWindow,
} from "@destack/view";
import { screenWidgets, type Widget } from "@destack/view/declare";
import {
    currentScreen,
    editScreen,
    frameWidgets,
    moveWidgets,
    openWidgetSettings,
    removeWidgets,
} from "./action.ts";
import { findWidget, type ScreenArrangement } from "./arrangement.ts";

/** The elements of a widget. */
const WIDGET = "[data-slot=widget-item]";

/** A widget as the gallery gives one to a drop, which picks the place. */
const WidgetEntry = ScreenWidget.omit({ place: true });

/** The step of a widget in each direction. */
const STEPS = {
    up: { columns: 0, rows: -1 },
    down: { columns: 0, rows: 1 },
    left: { columns: -1, rows: 0 },
    right: { columns: 1, rows: 0 },
} as const;

/** Render the header of a screen, with the button that starts or ends editing. */
export function ScreenHeader(properties: {
    /** The screen. */
    readonly arrangement: ScreenArrangement;
}): JSX.Element {
    return (
        <FrameHeader>
            <HeaderActions>
                <ScreenEditButton arrangement={properties.arrangement} />
            </HeaderActions>
        </FrameHeader>
    );
}

/** Render the button that starts or ends editing a screen, or shows the widgets to add. */
export function ScreenEditButton(properties: {
    /** The screen. */
    readonly arrangement: ScreenArrangement;
}): JSX.Element {
    // follow whether the person edits the screen
    const locale = useLocale();
    const arrangement = untrack(() => properties.arrangement);
    const edit = useScreenEdit(arrangement);

    return (
        <Show
            when={arrangement.isEditing() && !arrangement.isEmpty()}
            fallback={
                <Show when={arrangement.isEditable()}>
                    <Button variant="ghost" size="sm" onClick={() => edit([])}>
                        {locale().render(
                            arrangement.isEmpty()
                                ? t.context("action")`Add widget`
                                : t.context("action")`Edit`,
                        )}
                    </Button>
                </Show>
            }
        >
            <Button size="sm" onClick={arrangement.finish}>
                {locale().render(t.context("action")`Done`)}
            </Button>
        </Show>
    );
}

/** Open the inspector, which offers and sets up the widgets, with some of the widgets selected. */
function useScreenEdit(arrangement: ScreenArrangement): (widgets: readonly string[]) => void {
    // show the inspector only where a person hid one
    const actions = useActions();
    const pageWindow = usePageWindow();

    return (widgets) => {
        arrangement.select(widgets);
        if (!pageWindow.isInspecting()) {
            actions.start(toggleEnd, null);
        }
    };
}

/** Render the page of a screen, where a press beside the widgets deselects. */
export function ScreenPage(properties: {
    /** The screen. */
    readonly arrangement: ScreenArrangement;
    /** The page. */
    readonly children: JSX.Element;
}): JSX.Element {
    // start editing from the menu
    const arrangement = untrack(() => properties.arrangement);
    const actions = useActions();
    const edit = useScreenEdit(arrangement);
    onCleanup(
        actions.handle(editScreen, {
            isEnabled: () => arrangement.isEditable() && !arrangement.isEditing(),
            run: () => edit([]),
        }),
    );

    // deselect by a press beside the widgets or by Escape
    const deselect = () => {
        if (arrangement.selected().length > 0) {
            arrangement.select([]);
        }
    };

    return (
        <Page
            ref={place(() => new Place().with(currentScreen, () => arrangement.shown().name))}
            onClick={({ target }) => {
                if (target instanceof Element && target.closest(WIDGET) === null) {
                    deselect();
                }
            }}
            onKeyDown={({ defaultPrevented, key }) => {
                if (key === "Escape" && !defaultPrevented) {
                    deselect();
                }
            }}
        >
            {properties.children}
        </Page>
    );
}

/** The properties of a screen. */
export interface ScreenGridProperties {
    /** The screen. */
    readonly arrangement: ScreenArrangement;
    /** The widgets a person adds, those on the screen among them. */
    readonly widgets: readonly Widget[];
}

/** Render a screen's widgets, which the person arranges. */
export function ScreenGrid(properties: ScreenGridProperties): JSX.Element {
    // find the widget of each entry
    const locale = useLocale();
    const arrangement = untrack(() => properties.arrangement);
    const entries = createMemo(() =>
        Screen.list(arrangement.shown()).flatMap((entry) => {
            const widget = findWidget(properties.widgets, entry);

            return widget === undefined ? [] : [{ ...entry, declared: widget }];
        }),
    );

    // give the selected widgets to the keys, wherever the focus is
    const actions = useActions();
    onCleanup(
        actions.place(() => {
            const selected = arrangement.selected();

            return selected.length === 0
                ? new Place()
                : new Place().with(screenWidgets, () => [...selected]);
        }),
    );

    // move and remove the selected widgets, while the keys are not for the content
    onCleanup(
        actions.handle(moveWidgets, {
            isEnabled: arrangement.isEditing,
            run: ({ values }) => {
                // step toward the side the person reads from
                const { columns, rows } = STEPS[values.direction];
                const mirror = locale().direction === "rtl" ? -1 : 1;
                arrangement.move(values.widgets, { columns: columns * mirror, rows });
            },
        }),
    );
    onCleanup(
        actions.handle(removeWidgets, {
            isEnabled: arrangement.isEditing,
            run: ({ values }) => arrangement.remove(values.widgets),
        }),
    );

    return (
        <WidgetGrid
            label={locale().render(arrangement.shown().title)}
            isEditing={arrangement.isEditing()}
            selected={arrangement.selected()}
            onSelectedChange={arrangement.select}
            onMove={arrangement.arrange}
            onAdd={(added, at) => {
                // leave a widget of another page alone
                const { data: entry } = WidgetEntry.safeParse(JsonValue.parse(added));
                if (entry !== undefined && findWidget(properties.widgets, entry) !== undefined) {
                    arrangement.add(entry, at);
                }
            }}
        >
            <For each={entries()} keyed={({ id }) => id}>
                {(entry) => <ScreenItem entry={entry()} arrangement={arrangement} />}
            </For>
        </WidgetGrid>
    );
}

/** Render a widget of a screen. */
function ScreenItem(properties: {
    /** The entry of the screen, with the widget. */
    readonly entry: ReturnType<typeof Screen.list>[number] & { readonly declared: Widget };
    /** How the person arranged the screen. */
    readonly arrangement: ScreenArrangement;
}): JSX.Element {
    // an entry shows the same widget always
    const locale = useLocale();
    const { arrangement, id, widget } = untrack(() => ({
        arrangement: properties.arrangement,
        id: properties.entry.id,
        widget: properties.entry.declared,
    }));
    const { component: Content, sizes, title } = widget;
    const values = () => widget.values(properties.entry.properties);

    // act on every selected widget from one of them, else on the one pressed
    const acting = () => {
        const selected = arrangement.selected();

        return selected.includes(id) ? [...selected] : [id];
    };

    // show the settings from the menu
    const edit = useScreenEdit(arrangement);
    const isSingle = () => acting().length === 1;
    const settings = handle(openWidgetSettings, {
        isEnabled: isSingle,
        run: () => edit([id]),
    });

    // turn the frame on or off
    const frame = handle(frameWidgets, {
        isOn: () => properties.entry.ground === "card",
        run: (event) =>
            arrangement.ground(
                event.values.widgets,
                properties.entry.ground === "card" ? "plain" : "card",
            ),
    });

    // set each property the widget shows
    const setters = [...widget.actions].map(([name, action]) => {
        // read and write the property
        const configure = (value: JsonValue) =>
            arrangement.configure([id], (set) => ({ ...set, [name]: value }));
        const current = () => JsonValue.of(values()[name]);
        const isSwitch = !action.inputs.some((input) => input.name === name);

        // turn a switch over, and pick the value of any other
        return handle(
            action,
            isSwitch
                ? {
                      isEnabled: isSingle,
                      isOn: () => current() === true,
                      run: () => configure(current() !== true),
                  }
                : {
                      isEnabled: isSingle,
                      current: () => [current()],
                      run: (event) => configure(JsonValue.of(event.values[name])),
                  },
        );
    });

    return (
        <WidgetItem
            ref={[
                place(() =>
                    new Place()
                        .with(screenWidgets, acting)
                        .with(currentScreen, () => arrangement.shown().name),
                ),
                settings,
                frame,
                ...setters,
            ]}
            id={id}
            label={locale().render(title)}
            place={properties.entry.place}
            size={properties.entry.size}
            smallest={sizes.smallest}
            largest={sizes.largest}
            variant={properties.entry.ground}
            onResize={(area) => arrangement.resize(id, area)}
        >
            <AsyncBoundary fallback={null} failure={BoundaryFailure}>
                <WidgetContent>
                    <Content {...values()} />
                </WidgetContent>
            </AsyncBoundary>
        </WidgetItem>
    );
}
