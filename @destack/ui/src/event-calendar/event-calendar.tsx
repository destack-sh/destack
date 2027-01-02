import { Icon } from "@destack/ui/icon";
import { t } from "@destack/locale";
import { nth } from "@destack/schema";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { size, space, weight } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    useActions,
    createEffect,
    For,
    type JSX,
    omit,
    Show,
    untrack,
    useEnvironment,
    useLocale,
    useNow,
} from "@destack/view";
import { Button, type ButtonProperties } from "../button/index.ts";
import { HoverCard } from "../hover-card/index.ts";
import { contentOr, mergeProperties, renderElement } from "../render/index.ts";
import { DragAnnouncer, useDragManager } from "../drag/index.ts";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "../dropdown-menu/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import {
    EVENT_CALENDAR_VIEWS,
    EventCalendarContext,
    type EventCalendarProperties,
    type EventCalendarView,
    EventCalendarState,
    useEventCalendar,
    EventCalendarEventContext,
    type EventCalendarEventRender,
    type EventCalendarPartProperties,
} from "./state.ts";

/** The height of a calendar that sets none: about ten hours of a day at the default hour height. */
const DEFAULT_HEIGHT = `calc(16 * ${size[3]})`;

/** How often the now line moves: each minute, finer than a column's pixels between snaps. */
const NOW_INTERVAL = { minutes: 1 } as const;

/** A calendar as narrow as a phone. */
const NARROW_QUERY = "@container event-calendar (max-width: 36rem)";

/** A calendar too narrow for the title, the days and the views in one line. */
const TIGHT_QUERY = "@container event-calendar (max-width: 18rem)";

/** The styles of a calendar and its header. */
const styles = style.create({
    calendar: {
        containerType: "inline-size",
        containerName: "event-calendar",
        display: "flex",
        flexDirection: "column",
        gap: space[3],
        height: DEFAULT_HEIGHT,
        minHeight: 0,
        // cut off a page a finger swipes away
        overflowX: { default: null, [media.pointerCoarse]: "clip" },
        overflowClipMargin: space[1],
    },
    header: {
        display: "flex",
        // move the views below the title where both are too wide
        flexWrap: "wrap",
        alignItems: "center",
        gap: { default: space[2], [NARROW_QUERY]: space[1] },
    },
    views: {
        display: { default: null, [NARROW_QUERY]: "none" },
        flexWrap: "wrap",
        maxWidth: "100%",
    },
    wide: {
        display: { default: null, [NARROW_QUERY]: "none" },
    },
    narrow: {
        display: { default: "none", [NARROW_QUERY]: "inline-flex" },
    },
    menu: {
        display: { default: "none", [NARROW_QUERY]: "inline-flex", [TIGHT_QUERY]: "none" },
    },
    tight: {
        paddingInline: { default: space[3], [NARROW_QUERY]: space[2] },
    },
    title: {
        // lead the header of a phone
        order: { default: null, [NARROW_QUERY]: -1 },
        flexGrow: 1,
        whiteSpace: "nowrap",
        margin: 0,
        marginInlineStart: { default: space[3], [NARROW_QUERY]: 0 },
        fontWeight: weight.medium,
    },
});

/** Render a calendar of events in the views its parts offer. */
export function EventCalendar(properties: EventCalendarProperties): JSX.Element {
    // share the view, date and drags with the parts
    const drags = useDragManager();
    const state = new EventCalendarState(
        properties,
        drags.manager,
        useLocale(),
        useEnvironment(),
        useNow(NOW_INTERVAL),
    );
    // handle the calendar's actions, running their keys before those of the page
    const actions = useActions();
    let root: HTMLElement | undefined;
    const handlers = state.handleActions();
    const keys = {
        ref: (element: HTMLElement) => {
            root = element;
            state.attach(element);
            handlers.forEach((attach) => attach(element));
        },
        onKeyDown: (event: KeyboardEvent) => {
            if (!event.defaultPrevented) {
                actions.press(event, root);
            }
        },
    };
    const rest = omit(
        properties,
        "events",
        "status",
        "view",
        "defaultView",
        "onViewChange",
        "date",
        "defaultDate",
        "onDateChange",
        "onEventChange",
        "onRepeatChange",
        "onSeriesSplit",
        "onAction",
        "onCreate",
        "mode",
        "availability",
        "defaultAvailability",
        "onAvailabilityChange",
        "onEventAdd",
        "onEventRemove",
        "removal",
        "onRepeatRemove",
        "onReceive",
        "dropTypes",
        "selection",
        "sources",
        "hiddenSources",
        "defaultHiddenSources",
        "onHiddenSourcesChange",
        "resources",
        "now",
        "weekends",
        "workWeek",
        "dayCount",
        "weekNumbers",
        "timeZone",
        "timeZones",
        "dayMaxEvents",
        "slotDuration",
        "snapDuration",
        "scrollTime",
        "hourHeight",
        "children",
    );

    return (
        <EventCalendarContext value={state}>
            {renderElement(
                "div",
                "event-calendar",
                rest,
                styles.calendar,
                mergeProperties(
                    {
                        get "data-view"() {
                            return state.view();
                        },
                        get "data-mode"() {
                            return properties.mode ?? "events";
                        },
                        get "aria-busy"() {
                            return state.status() === "pending" ? "true" : undefined;
                        },
                        get children() {
                            return (
                                <>
                                    <HoverCard state={state.card}>{properties.children}</HoverCard>
                                    <Show when={!drags.isShared}>
                                        <DragAnnouncer manager={state.manager} />
                                    </Show>
                                </>
                            );
                        },
                    },
                    keys,
                ),
            )}
        </EventCalendarContext>
    );
}

/** Render the header: previous, today, next, the title and the views by default. */
export function EventCalendarHeader(properties: EventCalendarPartProperties): JSX.Element {
    const rest = omit(properties, "children");

    return renderElement("div", "event-calendar-header", rest, styles.header, {
        get children() {
            return contentOr(properties, () => (
                <>
                    <EventCalendarPrevious />
                    <EventCalendarToday />
                    <EventCalendarNext />
                    <EventCalendarTitle />
                    <EventCalendarViewSwitcher />
                    <EventCalendarViewMenu />
                </>
            ));
        },
    });
}

/** Render the button that moves a view back. */
export function EventCalendarPrevious(properties: Omit<ButtonProperties, "onClick">): JSX.Element {
    const state = useEventCalendar();
    const locale = useLocale();

    return (
        <Button
            isIconOnly
            variant="ghost"
            size="sm"
            data-slot="event-calendar-previous"
            aria-label={locale().render(t.context("action")`Previous`)}
            {...properties}
            onClick={() => state.step(-1)}
        >
            <Icon icon={locale().direction === "rtl" ? "chevron-right" : "chevron-left"} />
        </Button>
    );
}

/** Render the button that moves to today. */
export function EventCalendarToday(properties: Omit<ButtonProperties, "onClick">): JSX.Element {
    const state = useEventCalendar();
    const locale = useLocale();

    return (
        <Button
            variant="outline"
            size="sm"
            data-slot="event-calendar-today"
            {...properties}
            xstyle={[styles.tight, properties.xstyle]}
            onClick={() => state.showToday()}
        >
            {contentOr(properties, () => locale().render(t.context("action")`Today`))}
        </Button>
    );
}

/** Render the button that moves a view forward. */
export function EventCalendarNext(properties: Omit<ButtonProperties, "onClick">): JSX.Element {
    const state = useEventCalendar();
    const locale = useLocale();

    return (
        <Button
            isIconOnly
            variant="ghost"
            size="sm"
            data-slot="event-calendar-next"
            aria-label={locale().render(t.context("action")`Next`)}
            {...properties}
            onClick={() => state.step(1)}
        >
            <Icon icon={locale().direction === "rtl" ? "chevron-left" : "chevron-right"} />
        </Button>
    );
}

/** Render the shown range as a title in the reader's locale. */
export function EventCalendarTitle(properties: EventCalendarPartProperties): JSX.Element {
    // title the shown range by the view
    const state = useEventCalendar();
    const locale = useLocale();
    const title = (): string => {
        // title a year by its number, a month by its name and a day in full
        const date = state.date();
        const view = state.view();
        if (view === "year") {
            return locale().plainDate(date, { year: "numeric" });
        } else if (view === "month") {
            return locale().plainDate(date, { month: "long", year: "numeric" });
        } else if (view === "day") {
            return locale().plainDate(date, { dateStyle: "full" });
        }
        // title the other views by their first and last shown days
        else {
            const days = state.days();

            return locale().plainDateRange(nth(days, 0), nth(days, -1), {
                month: "short",
                day: "numeric",
                year: "numeric",
            });
        }
    };

    // title a phone by the months shown, as its days say the rest
    const shortTitle = (): string => {
        if (state.view() === "year") {
            return title();
        }

        // read one month for a month and an agenda
        const { from, to } = state.range();
        const view = state.view();
        const first = view === "month" ? state.date() : from;
        const last = view === "month" || view === "agenda" ? first : to;

        return locale().plainDateRange(first, last, {
            month: "short",
            year: "numeric",
        });
    };

    // take the caller's attributes, and their title in place of the range
    const rest = omit(properties, "children");

    return renderElement("h2", "event-calendar-title", rest, [text.lg, styles.title], {
        "aria-live": "polite" as const,
        get children() {
            return contentOr(properties, () => (
                <>
                    <span {...style.attrs(styles.wide)}>{title()}</span>
                    <span {...style.attrs(styles.narrow)}>{shortTitle()}</span>
                </>
            ));
        },
    });
}

/** Render the choice among the views the calendar's view parts offer. */
export function EventCalendarViewSwitcher(): JSX.Element {
    const state = useEventCalendar();
    const locale = useLocale();

    return (
        <ToggleGroup
            xstyle={styles.views}
            data-slot="event-calendar-view-switcher"
            size="sm"
            behavior="replace"
            disallowEmptySelection
            value={state.view()}
            onValueChange={(view) => {
                // take the view the pressed item stands for, which a replacing group always has
                const chosen = EVENT_CALENDAR_VIEWS.find((each) => each === view);
                if (chosen === undefined) {
                    throw new TypeError(`calendar view switched to an unknown view: '${view}'`);
                }
                state.setView(chosen);
            }}
        >
            <For each={state.views()}>
                {(view) => (
                    <ToggleGroupItem value={view}>
                        {locale().render(state.viewTitle(view))}
                    </ToggleGroupItem>
                )}
            </For>
        </ToggleGroup>
    );
}

/** Render the menu of the views the calendar's view parts offer, on a phone in their place. */
export function EventCalendarViewMenu(properties: ButtonProperties): JSX.Element {
    // write the view shown
    const state = useEventCalendar();
    const locale = useLocale();
    const title = (view: EventCalendarView): string => locale().render(state.viewTitle(view));

    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        variant="outline"
                        size="sm"
                        {...properties}
                        xstyle={[styles.menu, styles.tight, properties.xstyle]}
                    />
                )}
                data-slot="event-calendar-view-menu"
            >
                {contentOr(properties, () => title(state.view()))}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup
                    value={state.view()}
                    onValueChange={(view) => {
                        const chosen = EVENT_CALENDAR_VIEWS.find((each) => each === view);
                        if (chosen !== undefined) {
                            state.setView(chosen);
                        }
                    }}
                >
                    <For each={state.views()}>
                        {(view) => (
                            <DropdownMenuRadioItem value={view}>
                                {title(view)}
                            </DropdownMenuRadioItem>
                        )}
                    </For>
                </DropdownMenuRadioGroup>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** Render the views the calendar offers, each showing while chosen. */
export function EventCalendarBody(properties: {
    /** The view parts, such as a month, a time grid and an agenda. */
    readonly children?: JSX.Element;
    /** Render an event, the calendar's default when absent. */
    readonly render?: EventCalendarEventRender;
}): JSX.Element {
    // refuse a chosen view that no mounted view part offers, checked as the view changes
    const state = useEventCalendar();
    createEffect(
        () => state.view(),
        (view) => {
            if (!untrack(state.views).includes(view)) {
                throw new TypeError(`calendar view '${view}' has no view part`);
            }
        },
    );

    return (
        <EventCalendarEventContext value={properties.render ?? null}>
            {properties.children}
        </EventCalendarEventContext>
    );
}
