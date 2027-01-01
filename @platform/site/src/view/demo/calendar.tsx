import { type Message, t } from "@destack/locale";
import type { PlainDate } from "@destack/schema";
import type { Hue } from "@destack/style";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { Calendar } from "@destack/ui/calendar";
import {
    type CalendarEvent,
    EventCalendar,
    EventCalendarAgenda,
    EventCalendarBody,
    EventCalendarHeader,
    EventCalendarMonth,
    EventCalendarTime,
    type EventCalendarView,
} from "@destack/ui/event-calendar";
import {
    PanelGroup,
    PanelGroupLabel,
    PanelMenu,
    PanelMenuButton,
    PanelMenuCheck,
    PanelMenuItem,
} from "@destack/ui/panel";
import { createSignal, For, untrack, useLocale, usePageWindow } from "@destack/view";
import { bar } from "@destack/ui/shell.stylex";
import { bufferOf } from "./content";
import { useDemo } from "./demo";
import { AppFrame, type AppView } from "./frame";
import type { Event } from "./object";
import { part } from "./part";

/** The time the calendar opens on, so the first events of the day show at the top. */
const DAY_START = "08:30";

/** The height of an hour, so most of the working day fits in the browser. */
const HOUR_HEIGHT = "2.75rem";

/** The days a phone shows, so their titles stay readable. */
const PHONE_DAYS = 3;

/** The views of your calendar. */
const VIEWS: readonly AppView[] = [
    { name: "calendar", icon: "calendar-days", title: t.context("title")`Calendar` },
    { name: "agenda", icon: "list", title: t.context("title")`Agenda` },
];

/** The calendars: your own and the holidays, then those that show the objects of other apps. */
const SOURCES: readonly {
    /** Its key. */
    readonly key: string;
    /** Its name. */
    readonly title: Message;
    /** Its hue. */
    readonly color: Hue;
}[] = [
    { key: "destack", title: t.context("title")`Launch`, color: "orange" },
    { key: "holidays", title: t.context("title")`Holidays`, color: "gray" },
    { key: "tasks", title: t.context("title")`Tasks`, color: "green" },
    { key: "workouts", title: t.context("title")`Workouts`, color: "pink" },
    { key: "dinners", title: t.context("title")`Dinners`, color: "pink" },
    { key: "time", title: t.context("title")`Time Tracker`, color: "cyan" },
];

/** Draw Calendar: your events, and what the other apps have on a day. */
export function Schedule() {
    // remember the day, the view and the calendars hidden
    const demo = useDemo();
    const locale = useLocale();
    const [date, setDate] = createSignal<PlainDate>(untrack(() => demo().story.monday));
    const { size } = usePageWindow();
    const [layout, setLayout] = createSignal<EventCalendarView>(
        untrack(size) === "compact" ? "days" : "week",
    );
    const [hidden, setHidden] = createSignal<readonly string[]>(["time"]);
    const show = (key: string, isShown: boolean) =>
        void setHidden((all) => (isShown ? all.filter((each) => each !== key) : [...all, key]));
    const view = (): EventCalendarView => (demo().view() === "agenda" ? "agenda" : layout());
    const setView = (next: EventCalendarView) => {
        // keep the layout for when you come back from the agenda
        if (next !== "agenda") {
            setLayout(next);
        }
        demo().setView(next === "agenda" ? next : "calendar");
    };

    // read the events, then the objects of other apps on their days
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
                source: "tasks",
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
                source: "workouts",
            })),
        ...demo()
            .space.recipes.all()
            .flatMap(({ id, title, day }) =>
                day === null
                    ? []
                    : [
                          {
                              key: id,
                              title,
                              start: day,
                              end: day,
                              color: "pink" as const,
                              icon: "cooking-pot" as const,
                              source: "dinners",
                          },
                      ],
            ),
        ...demo()
            .space.entries.all()
            .map((entry) => ({
                key: entry.id,
                title: entry.title,
                start: entry.start,
                end: entry.end ?? demo().story.now,
                color: "cyan" as const,
                source: "time",
            })),
    ];

    // move an event, or the day a task is due
    const change = (changed: CalendarEvent) => {
        // read its new time
        const { space: store } = demo();
        const { start, end } = changed;
        if (typeof start === "number" && typeof end === "number") {
            store.events.update(changed.key, { span: { start, end } });
            store.entries.update(changed.key, { start, end });
        } else if (typeof start === "string" && typeof end === "string") {
            store.events.update(changed.key, { span: { start, end } });
            store.tasks.update(changed.key, { due: end });
            store.workouts.update(changed.key, { day: end });
            store.recipes.update(changed.key, { day: end });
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
            body: bufferOf(""),
            id: store.newId(),
            title: locale().render(t.context("title")`New event`),
            color: "orange",
            calendar: "destack",
            span,
        };
        store.events.add(event);
        store.log(
            event.id,
            "florian",
            locale().render(t.context("label")`created this`),
            "created",
        );
        demo().open(event);
    };

    return (
        <AppFrame
            views={VIEWS}
            create={{ label: t.context("action")`New event`, run: () => demo().create("event") }}
            types={["event"]}
            subject={
                <Calendar
                    mode="single"
                    size="sm"
                    selected={date()}
                    onSelect={(day) => {
                        if (day !== undefined) {
                            setDate(day);
                        }
                    }}
                    today={demo().story.monday}
                    data-note="month"
                    xstyle={styles.month}
                />
            }
            footer={
                <PanelGroup data-note="calendars">
                    <PanelGroupLabel>
                        {locale().render(t.context("title")`Calendars`)}
                    </PanelGroupLabel>
                    <PanelMenu>
                        <For each={SOURCES}>
                            {({ key, title, color }) => (
                                <PanelMenuItem data-source={key}>
                                    <PanelMenuCheck
                                        aria-label={locale().render(title)}
                                        color={color}
                                        checked={!hidden().includes(key)}
                                        onCheckedChange={(is) => show(key, is)}
                                    />
                                    <PanelMenuButton
                                        onClick={() => show(key, hidden().includes(key))}
                                    >
                                        <span {...style.attrs(part.line)}>
                                            {locale().render(title)}
                                        </span>
                                    </PanelMenuButton>
                                </PanelMenuItem>
                            )}
                        </For>
                    </PanelMenu>
                </PanelGroup>
            }
        >
            <EventCalendar
                status="complete"
                events={events()}
                view={view()}
                dayCount={PHONE_DAYS}
                onViewChange={setView}
                date={date()}
                onDateChange={(day) => void setDate(day)}
                sources={SOURCES.map(({ key, title, color }) => ({
                    key,
                    label: locale().render(title),
                    color,
                }))}
                hiddenSources={hidden()}
                onHiddenSourcesChange={(keys) => void setHidden(keys)}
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
                xstyle={[part.fill, view() === "agenda" && styles.agenda]}
            >
                <EventCalendarHeader xstyle={view() !== "agenda" && styles.header} />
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
        source: event.calendar,
    };

    return typeof start === "number" && typeof end === "number"
        ? { ...fields, start, end }
        : { ...fields, start: String(start), end: String(end) };
}

/** The styles of the calendar. */
const styles = style.create({
    // align the title with the page's
    header: { paddingInline: bar.inset },
    agenda: { paddingInline: bar.inset },
    // fill the sidebar with the month
    month: { inlineSize: "100%", paddingInline: space[1] },
});
