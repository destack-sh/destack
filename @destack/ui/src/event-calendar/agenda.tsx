import { t } from "@destack/locale";
import { PlainDate } from "@destack/schema";
import * as style from "@destack/style";
import { color, radius, space, stroke, weight, swatch } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import { createMemo, For, type JSX, Show, useContext, useLocale } from "@destack/view";
import { EventCalendarEventContext, useEventCalendar, type EventCalendarView } from "./state.ts";
import { Emblem } from "../emblem/index.ts";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "../empty/index.ts";
import { OfferedView } from "./view.tsx";
import { EventCalendarEvent } from "./chip.tsx";

/** The width of an agenda day's date, room for a date such as "Wed, 18 Nov". */
const DATE_WIDTH = `calc(32 * ${space[1]})`;

/** The views the part shows. */
const AGENDA_VIEWS: readonly EventCalendarView[] = ["agenda"];

/** A calendar as narrow as a phone. */
const NARROW_QUERY = "@container event-calendar (max-width: 36rem)";

/** The styles of an agenda. */
const styles = style.create({
    agenda: {
        display: "flex",
        flexDirection: "column",
        margin: 0,
        padding: 0,
        listStyleType: "none",
        borderBlockWidth: stroke.border,
        borderInlineWidth: { default: stroke.border, [NARROW_QUERY]: 0 },
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: { default: radius[4], [NARROW_QUERY]: 0 },
        overflowX: "hidden",
        overflowY: { default: "hidden", [NARROW_QUERY]: "auto" },
    },
    day: {
        display: "grid",
        gridTemplateColumns: {
            default: `${DATE_WIDTH} minmax(0, 1fr)`,
            [NARROW_QUERY]: "minmax(0, 1fr)",
        },
        gap: { default: space[3], [NARROW_QUERY]: space[1] },
        paddingBlock: space[2],
        paddingInline: { default: space[3], [NARROW_QUERY]: 0 },
        borderBlockEndWidth: { default: stroke.border, ":last-child": 0 },
        borderBlockEndStyle: "solid",
        borderBlockEndColor: color.border,
    },
    date: {
        margin: 0,
        fontWeight: weight.medium,
    },
    today: {
        color: swatch.accentText,
    },
    events: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
        margin: 0,
        padding: 0,
        listStyleType: "none",
    },
});

/** Render the shown week's days with their events in order. */
export function EventCalendarAgenda(): JSX.Element {
    return <OfferedView views={AGENDA_VIEWS}>{() => <AgendaView />}</OfferedView>;
}

/** Render the agenda view while it shows. */
function AgendaView(): JSX.Element {
    // list each shown day that has events, all-day ones first, then by start
    const state = useEventCalendar();
    const locale = useLocale();
    const Render = useContext(EventCalendarEventContext) ?? EventCalendarEvent;
    const days = createMemo(() =>
        state
            .days()
            .map((day) => ({ day, events: state.eventsOn(day) }))
            .filter((entry) => entry.events.length > 0),
    );

    return (
        <Show
            when={days().length > 0}
            fallback={
                <div data-slot="event-calendar-empty">
                    <Empty status={state.status()}>
                        <EmptyHeader>
                            <EmptyMedia>
                                <Emblem icon="calendar" look="bare" />
                            </EmptyMedia>
                            <EmptyTitle>{locale().render(t`No events this week`)}</EmptyTitle>
                        </EmptyHeader>
                    </Empty>
                </div>
            }
        >
            <ul data-slot="event-calendar-agenda" {...style.attrs(styles.agenda)}>
                <For each={days()} keyed={(entry) => entry.day}>
                    {(entry) => (
                        <li {...style.attrs(text.sm, styles.day)}>
                            <h3
                                {...style.attrs(
                                    text.sm,
                                    styles.date,
                                    PlainDate.equals(entry().day, state.today()) && styles.today,
                                )}
                            >
                                {locale().plainDate(entry().day, {
                                    weekday: "short",
                                    day: "numeric",
                                    month: "short",
                                })}
                            </h3>
                            <ul {...style.attrs(styles.events)}>
                                <For each={entry().events}>
                                    {(event) => (
                                        <li>
                                            <Render event={event} layout="list" isStart isEnd />
                                        </li>
                                    )}
                                </For>
                            </ul>
                        </li>
                    )}
                </For>
            </ul>
        </Show>
    );
}
