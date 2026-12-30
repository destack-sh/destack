import { t } from "@destack/locale";
import {
    type CalendarEvent,
    EventCalendar,
    EventCalendarAgenda,
    EventCalendarBody,
    EventCalendarMonth,
    EventCalendarTime,
    type EventCalendarView,
} from "@destack/ui/event-calendar";
import { useLocale } from "@destack/view";
import { useDemo } from "./demo";
import { AppFrame, type AppView } from "./frame";
import type { Event } from "./object";
import { part } from "./part";

/** The time the calendar opens on, so the first events of the day show at the top. */
const DAY_START = "08:30";

/** The height of an hour, so most of the working day fits in the browser. */
const HOUR_HEIGHT = "2.75rem";

/** The views of your calendar. */
const VIEWS: readonly AppView[] = [
    { name: "week", icon: "calendar-days", title: t.context("title")`Week` },
    { name: "month", icon: "calendar", title: t.context("title")`Month` },
    { name: "agenda", icon: "list", title: t.context("title")`Agenda` },
];

/** Draw Calendar: your events, the days your open tasks are due, and your workouts. */
export function Calendar() {
    // read the events, then the open tasks on their days
    const demo = useDemo();
    const locale = useLocale();
    const events = (): readonly CalendarEvent[] => [
        ...demo().space.events.all().map(calendarEventOf),
        ...demo()
            .space.tasks.all()
            .filter(({ state, assignee }) => state !== "done" && assignee === "florian")
            .map((task) => ({
                key: task.id,
                title: task.title,
                start: task.due,
                end: task.due,
                color: "green" as const,
                icon: "square-check" as const,
            })),
        ...demo()
            .space.workouts.all()
            .map((workout) => ({
                key: workout.id,
                title: workout.title,
                start: workout.day,
                end: workout.day,
                color: "pink" as const,
                icon: "dumbbell" as const,
            })),
    ];

    // read the view shown
    const view = (): EventCalendarView => {
        const name = demo().view();

        return name === "month" || name === "agenda" ? name : "week";
    };

    // move an event, or the day a task is due
    const change = (changed: CalendarEvent) => {
        // read its new time
        const { space: store } = demo();
        const { start, end } = changed;
        if (typeof start === "number" && typeof end === "number") {
            store.events.update(changed.key, { span: { start, end } });
        } else if (typeof start === "string" && typeof end === "string") {
            store.events.update(changed.key, { span: { start, end } });
            store.tasks.update(changed.key, { due: end });
            store.workouts.update(changed.key, { day: end });
        }

        // log the move
        store.log(changed.key, "florian", locale().render(t`moved this in the calendar`));
    };

    // create an event over some time and open it
    const create = (span: Event["span"]) => {
        // fill the event
        const { space: store } = demo();
        const event: Event = {
            type: "event",
            id: store.newId(),
            title: locale().render(t.context("title")`New event`),
            color: "orange",
            span,
        };
        store.events.add(event);
        store.log(event.id, "florian", locale().render(t.context("label")`created this`));
        demo().open(event);
    };

    return (
        <AppFrame
            views={VIEWS}
            create={{ label: t.context("action")`New event`, run: () => demo().create("event") }}
            types={["event"]}
        >
            <EventCalendar
                status="complete"
                events={events()}
                view={view()}
                onViewChange={(name) => demo().setView(name)}
                defaultDate={demo().story.monday}
                weekends={false}
                now={demo().story.now}
                timeZone={demo().story.zone}
                scrollTime={DAY_START}
                hourHeight={HOUR_HEIGHT}
                onEventChange={change}
                onEventRemove={({ key }) => demo().space.events.remove(key)}
                onCreate={({ start, end }) => {
                    if (typeof start === "number" && typeof end === "number") {
                        create({ start, end });
                    } else if (typeof start === "string" && typeof end === "string") {
                        create({ start, end });
                    }
                }}
                onAction={(key) => {
                    const object = demo().space.find(key);
                    if (object !== undefined) {
                        demo().open(object);
                    }
                }}
                xstyle={part.fill}
            >
                <EventCalendarBody>
                    <EventCalendarTime />
                    <EventCalendarMonth />
                    <EventCalendarAgenda />
                </EventCalendarBody>
            </EventCalendar>
        </AppFrame>
    );
}

/** Read an event as the calendar draws it. */
function calendarEventOf(event: Event): CalendarEvent {
    const { start, end } = event.span;
    const fields = {
        key: event.id,
        title: event.title,
        color: event.color,
    };

    return typeof start === "number" && typeof end === "number"
        ? { ...fields, start, end }
        : { ...fields, start: String(start), end: String(end) };
}
