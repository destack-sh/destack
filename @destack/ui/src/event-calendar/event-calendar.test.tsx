import { Locale, Localization } from "@destack/locale";
import {
    type PlainDate,
    present,
    type RecurrenceRule,
    type Repeat,
    TimeZone,
} from "@destack/schema";
import { expect, test } from "@destack/test";
import {
    createSignal,
    Errored,
    flush,
    For,
    type JSX,
    LocaleContext,
    type QueryStatus,
    usePageWindow,
} from "@destack/view";
import { render, stubPopovers, testWorld } from "@destack/view/test";
import { Draggable, DragProvider, useDragManager } from "../drag/index.ts";
import {
    type CalendarDrop,
    CalendarEvent,
    CalendarRepeatChange,
    CalendarRepeatRemoval,
    type CalendarEventDraft,
    type CalendarSpan,
    EventCalendar,
    EventCalendarAgenda,
    EventCalendarBody,
    EventCalendarColumn,
    EventCalendarColumnContent,
    EventCalendarDayColumnList,
    EventCalendarDate,
    EventCalendarDayContent,
    EventCalendarDayHeader,
    EventCalendarHeader,
    EventCalendarHourGrid,
    EventCalendarTimeGrid,
    EventCalendarMonth,
    EventCalendarMonthDay,
    EventCalendarNext,
    type EventCalendarOptions,
    EventCalendarTime,
    EventCalendarTitle,
    type EventCalendarView,
    EventCalendarWeek,
    EventCalendarPreviewCard,
    EventCalendarSourceList,
    EventCalendarDayGrid,
    EventCalendarYear,
    useEventCalendar,
    useEventCalendarDay,
} from "./index.ts";

/** The time zone the test calendar runs in, which leaves summer time on 25 October 2026. */
const ZONE = "Europe/Zurich";

/** The marks that isolate interpolated names in rendered messages. */
const ISOLATES = /[⁦-⁩]/gu;

/** The en dash between a range's ends, which ICU versions space differently. */
const RANGE_DASH = /\s*–\s*/gu;

/** Read rendered text without isolating marks, its ranges' dashes spaced one way. */
function plain(text: string | null | undefined): string {
    return (text ?? "").replaceAll(ISOLATES, "").replaceAll(RANGE_DASH, " – ");
}

/** Read the instant of a wall time in Zurich. */
function zurich(date: string, time: string): number {
    return TimeZone.instant(ZONE, date, time);
}

/** Render a calendar in a locale on a date, its changes collected. */
function drawCalendar(
    tag: string,
    date: string,
    events: readonly CalendarEvent[],
    view: EventCalendarView = "month",
    options: Partial<EventCalendarOptions> = {},
): {
    readonly container: HTMLElement;
    readonly changes: CalendarEvent[];
    readonly added: CalendarEventDraft[];
    readonly created: CalendarSpan[];
} {
    const changes: CalendarEvent[] = [];
    const added: CalendarEventDraft[] = [];
    const created: CalendarSpan[] = [];
    const { container } = render(() => (
        <LocaleContext value={() => Localization.of(Locale.parse(tag), [], { timeZone: "UTC" })}>
            <EventCalendar
                status="complete"
                timeZone={ZONE}
                onSeriesSplit={(series, moved) => {
                    changes.push(series);
                    added.push(...moved);
                }}
                {...options}
                events={events}
                defaultDate={date}
                defaultView={view}
                onEventChange={(change) => changes.push(change)}
                onCreate={(span) => created.push(span)}
            >
                <EventCalendarHeader />
                <EventCalendarBody>
                    <EventCalendarMonth />
                    <EventCalendarTime />
                    <EventCalendarYear />
                    <EventCalendarAgenda />
                </EventCalendarBody>
            </EventCalendar>
        </LocaleContext>
    ));

    return { container, changes, added, created };
}

/** Repeat by one rule in weeks from Monday, leaving dates out. */
function repeating(rule: RecurrenceRule, skipped: readonly PlainDate[] = []): Repeat {
    return { rules: [rule], firstDay: 1, added: [], skipped: [...skipped] };
}

/** Read each week row's events as their titles and first and last days. */
function weeksOf(container: HTMLElement): string[][] {
    return [...container.querySelectorAll("[data-slot=event-calendar-week]")]
        .map((week) =>
            [
                ...week.querySelectorAll<HTMLElement>(
                    "[data-slot=event-calendar-event], [data-slot=event-calendar-more]",
                ),
            ].map((element) =>
                element.dataset["slot"] === "event-calendar-more"
                    ? (element.getAttribute("aria-label") ?? "")
                    : `${plain(element.textContent)} ${element.dataset["start"] ?? ""}..${element.dataset["end"] ?? ""}`,
            ),
        )
        .filter((week) => week.length > 0);
}

/** Read the titles of the background events. */
function shadesOf(container: HTMLElement): (string | null)[] {
    return [...container.querySelectorAll("[data-slot=event-calendar-background]")].map(
        (shade) => shade.textContent,
    );
}

/** Read the text of the events, without the marks that isolate names. */
function eventsOf(container: HTMLElement): string[] {
    return [...container.querySelectorAll("[data-slot=event-calendar-event]")].map((event) =>
        plain(event.textContent),
    );
}

/** Press and release a key on the focused element. */
function press(container: HTMLElement, key: string, options: KeyboardEventInit = {}): void {
    for (const type of ["keydown", "keyup"]) {
        (container.ownerDocument.activeElement ?? container).dispatchEvent(
            new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...options }),
        );
    }
    flush();
}

test("follow a controlled selection", () => {
    // draw a standup whose owner selects it, then nothing by Escape
    const [selected, setSelected] = createSignal<readonly string[]>([]);
    const start = zurich("2026-11-19", "09:00");
    const standup = { key: "standup", title: "Standup", start, end: start + 1_800_000 };
    const { container } = drawCalendar("en", "2026-11-19", [standup], "month", {
        get selection() {
            return { multiple: true as const, value: selected(), onValueChange: setSelected };
        },
    });
    const chosen = () =>
        container.querySelectorAll("[data-slot=event-calendar-event][data-selected]").length;
    setSelected(["standup"]);
    flush();
    const counts = [chosen()];
    container.querySelector<HTMLElement>("[data-slot=event-calendar-event]")?.focus();
    press(container, "Escape");
    counts.push(chosen());

    expect({ counts, selected: selected() }).toEqual({ counts: [1, 0], selected: [] });
});

test("lay out a month by locale", () => {
    // a conference over a weekend, three more events on its first day, and a timed standup
    const { container } = drawCalendar("de-AT", "2026-11-19", [
        {
            key: "conference",
            title: "Conference",
            start: "2026-11-19",
            end: "2026-11-24",
        },
        {
            key: "launch",
            title: "Launch",
            start: "2026-11-19",
            end: "2026-11-19",
        },
        {
            key: "review",
            title: "Review",
            start: "2026-11-19",
            end: "2026-11-19",
        },
        {
            key: "retro",
            title: "Retro",
            start: "2026-11-19",
            end: "2026-11-19",
        },
        {
            key: "standup",
            title: "Standup",
            start: zurich("2026-11-23", "09:00"),
            end: zurich("2026-11-23", "09:15"),
        },
    ]);
    const firstDays = [...container.querySelectorAll<HTMLElement>("[data-slot=event-calendar-day]")]
        .filter((_, index) => index % 7 === 0)
        .map((day) => day.dataset["date"]);

    // six weeks from Monday 26 October, the conference cut at Sunday, one event folded into more
    expect({ firstDays, weeks: weeksOf(container) }).toEqual({
        firstDays: [
            "2026-10-26",
            "2026-11-02",
            "2026-11-09",
            "2026-11-16",
            "2026-11-23",
            "2026-11-30",
        ],
        weeks: [
            [
                "Conference 2026-11-19..2026-11-22",
                "Launch 2026-11-19..2026-11-19",
                "Review 2026-11-19..2026-11-19",
                "+1 more",
            ],
            ["Conference 2026-11-23..2026-11-24", "9:00Standup 2026-11-23..2026-11-23"],
        ],
    });
});

test("move the focused day", () => {
    // focus the 19th, step right and a month on
    const { container } = drawCalendar("en-US", "2026-11-19", []);
    container.querySelector<HTMLElement>('[data-slot=event-calendar-date][tabindex="0"]')?.focus();
    const visits: string[] = [];
    for (const key of ["ArrowRight", "ArrowDown", "PageDown"]) {
        press(container, key);
        visits.push(container.ownerDocument.activeElement?.getAttribute("aria-label") ?? "");
    }

    expect({ visits, title: container.querySelector("h2 > span")?.textContent }).toEqual({
        visits: [
            "Friday, November 20, 2026",
            "Friday, November 27, 2026",
            "Sunday, December 27, 2026",
        ],
        title: "December 2026",
    });
});

test("move events across DST", () => {
    // lift the 09:00 meeting on Saturday 24 October with Space, step two days on and drop it
    const { container, changes } = drawCalendar("en-GB", "2026-10-24", [
        {
            key: "planning",
            title: "Planning",
            start: zurich("2026-10-24", "09:00"),
            end: zurich("2026-10-24", "10:30"),
        },
    ]);
    container.querySelector<HTMLElement>("[data-slot=event-calendar-event]")?.focus();
    for (const key of [" ", "ArrowRight", "ArrowRight", " "]) {
        press(container, key);
    }

    // monday's 09:00 is an hour later in UTC than Saturday's
    const [change] = changes;
    expect(
        change === undefined || typeof change.start !== "number" || typeof change.end !== "number"
            ? change
            : [
                  TimeZone.date(ZONE, change.start),
                  TimeZone.time(ZONE, change.start),
                  TimeZone.time(ZONE, change.end),
                  change.start - zurich("2026-10-24", "09:00"),
              ],
    ).toEqual(["2026-10-26", "09:00", "10:30", 2 * 86_400_000 + 3_600_000]);
});

/** Write a timed change as its local day, start and end in Zurich. */
function wall(event: CalendarEvent | undefined): string {
    return event === undefined || typeof event.start !== "number" || typeof event.end !== "number"
        ? "none"
        : `${TimeZone.date(ZONE, event.start)} ${TimeZone.time(ZONE, event.start)}-${TimeZone.time(ZONE, event.end)}`;
}

test("move and resize in week view", () => {
    // a two-day offsite on top, and a planning meeting below
    const { container, changes } = drawCalendar(
        "en-GB",
        "2026-11-18",
        [
            {
                key: "offsite",
                title: "Offsite",
                start: zurich("2026-11-18", "09:00"),
                end: zurich("2026-11-19", "17:00"),
            },
            {
                key: "planning",
                title: "Planning",
                start: zurich("2026-11-18", "09:00"),
                end: zurich("2026-11-18", "10:00"),
            },
        ],
        "week",
    );
    const columns = [
        ...container.querySelectorAll<HTMLElement>("[data-slot=event-calendar-column]"),
    ].map((column) => column.dataset["date"]);
    const allDay = [
        ...container.querySelectorAll(
            "[data-slot=event-calendar-all-day] [data-slot=event-calendar-event]",
        ),
    ].map((event) => event.textContent);

    // move the meeting a day on and a slot later, then stretch its end by two slots
    container
        .querySelector<HTMLElement>(
            "[data-slot=event-calendar-timed] [data-slot=event-calendar-event]",
        )
        ?.focus();
    for (const key of [" ", "ArrowRight", "ArrowDown", " "]) {
        press(container, key);
    }
    container.querySelector<HTMLElement>("[data-slot=event-calendar-resize-end]")?.focus();
    for (const key of [" ", "ArrowDown", "ArrowDown", " "]) {
        press(container, key);
    }

    expect({ columns, allDay, changes: changes.map(wall) }).toEqual({
        columns: [
            "2026-11-16",
            "2026-11-17",
            "2026-11-18",
            "2026-11-19",
            "2026-11-20",
            "2026-11-21",
            "2026-11-22",
        ],
        allDay: ["9:00Offsite"],
        changes: ["2026-11-19 09:15-10:15", "2026-11-18 09:00-10:30"],
    });
});

test("move an overnight event", () => {
    // a release from 22:00 to 02:00 across Wednesday night
    const { container, changes } = drawCalendar(
        "en-GB",
        "2026-11-18",
        [
            {
                key: "release",
                title: "Release",
                start: zurich("2026-11-18", "22:00"),
                end: zurich("2026-11-19", "02:00"),
            },
        ],
        "week",
    );
    const parts = [
        ...container.querySelectorAll<HTMLElement>(
            "[data-slot=event-calendar-timed] [data-slot=event-calendar-event]",
        ),
    ];
    const handles = container.querySelectorAll("[data-slot=event-calendar-resize-end]").length;

    // lift the Thursday part and move it a slot later
    parts[1]?.focus();
    for (const key of [" ", "ArrowDown", " "]) {
        press(container, key);
    }

    expect({ parts: parts.length, handles, changes: changes.map(wall) }).toEqual({
        parts: 2,
        handles: 1,
        changes: ["2026-11-18 22:15-02:15"],
    });
});

/** Count the hour labels between the midnights of a day in London. */
function countHourLabels(date: string): number {
    const { container } = drawCalendar("en-GB", date, [], "day");

    return container.querySelectorAll("[data-slot=event-calendar-time-grid] [aria-hidden] span")
        .length;
}

test("label repeated DST hours", () => {
    // the day summer time ends repeats two o'clock, which the wall clock shows once
    expect([countHourLabels("2026-10-25"), countHourLabels("2026-10-26")]).toEqual([23, 23]);
});

test("align days across DST", () => {
    // a noon meeting on the Saturday and on the 25-hour Sunday after it
    const { container } = drawCalendar(
        "en-GB",
        "2026-10-25",
        [
            {
                key: "sunday",
                title: "Sunday",
                start: zurich("2026-10-25", "12:00"),
                end: zurich("2026-10-25", "13:00"),
            },
            {
                key: "saturday",
                title: "Saturday",
                start: zurich("2026-10-24", "12:00"),
                end: zurich("2026-10-24", "13:00"),
            },
        ],
        "week",
    );
    const tops = [
        ...container.querySelectorAll<HTMLElement>("[data-slot=event-calendar-timed]"),
    ].map((event) => event.style.getPropertyValue("--x-top"));

    expect(tops).toEqual(["50%", "50%"]);
});

test("drag a timed event", () => {
    // lay the day out at forty-eight pixels an hour, a planning meeting from 9:00 to 10:00
    const { container, changes } = drawCalendar(
        "en-GB",
        "2026-11-18",
        [
            {
                key: "planning",
                title: "Planning",
                start: zurich("2026-11-18", "09:00"),
                end: zurich("2026-11-18", "10:00"),
            },
        ],
        "day",
    );
    const column = container.querySelector<HTMLElement>("[data-slot=event-calendar-column]");
    const event = container.querySelector<HTMLElement>(
        "[data-slot=event-calendar-timed] [data-slot=event-calendar-event]",
    );
    if (column === null || event === null) {
        throw new TypeError("the day column or its event did not render");
    }
    column.getBoundingClientRect = () => new DOMRect(0, 0, 400, 24 * 48);
    const pointer = (type: string, y: number) => {
        event.dispatchEvent(
            new PointerEvent(type, {
                bubbles: true,
                cancelable: true,
                clientX: 50,
                clientY: y,
                pointerId: 4,
                width: 1,
                height: 1,
            }),
        );
        flush();
    };

    // press at 9:30, step down in two moves to 10:30, and read the landing before letting go
    pointer("pointerdown", 9.5 * 48);
    pointer("pointermove", 9.5 * 48 + 12);
    pointer("pointermove", 10.5 * 48);
    const landing = plain(
        container.querySelector("[data-slot=event-calendar-landing]")?.textContent,
    );
    pointer("pointerup", 10.5 * 48);

    expect({ changes: changes.map(wall), landing }).toEqual({
        changes: ["2026-11-18 10:00-11:00"],
        landing: "Planning10:00 – 11:00",
    });
});

test("move a start by its handle", () => {
    // a planning meeting from 9:00 to 10:00, its start lifted and stepped two snaps earlier
    const { container, changes } = drawCalendar(
        "en-GB",
        "2026-11-18",
        [
            {
                key: "planning",
                title: "Planning",
                start: zurich("2026-11-18", "09:00"),
                end: zurich("2026-11-18", "10:00"),
            },
        ],
        "day",
    );
    container.querySelector<HTMLElement>("[data-slot=event-calendar-resize-start]")?.focus();
    for (const key of [" ", "ArrowUp", "ArrowUp", " "]) {
        press(container, key);
    }

    expect(changes.map(wall)).toEqual(["2026-11-18 08:30-10:00"]);
});

test("sweep out a new event", () => {
    // lay the day out at forty-eight pixels an hour and sweep from about 9:05 to 10:20
    const { container, created } = drawCalendar("en-GB", "2026-11-18", [], "day");
    const column = container.querySelector<HTMLElement>("[data-slot=event-calendar-column]");
    if (column === null) {
        throw new TypeError("the day column did not render");
    }
    column.getBoundingClientRect = () => new DOMRect(0, 0, 400, 24 * 48);
    const pointer = (type: string, y: number) => {
        column.dispatchEvent(
            new PointerEvent(type, {
                bubbles: true,
                cancelable: true,
                clientX: 50,
                clientY: y,
                pointerId: 3,
                width: 1,
                height: 1,
            }),
        );
        flush();
    };
    pointer("pointerdown", 9 * 48 + 4);
    pointer("pointermove", 10 * 48 + 16);
    pointer("pointerup", 10 * 48 + 16);

    expect(created).toEqual([
        { start: zurich("2026-11-18", "09:00"), end: zurich("2026-11-18", "10:15") },
    ]);
});

/** Send a pointer's event to an element at a point. */
function point(type: string, element: HTMLElement | undefined, x: number, y: number): void {
    element?.dispatchEvent(
        new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: y,
            pointerId: 3,
            width: 1,
            height: 1,
        }),
    );
    flush();
}

test("create events over whole days in a month", () => {
    // lay the month out in days of a hundred pixels
    const { container, created } = drawCalendar("en-GB", "2026-11-18", []);
    const days = [...container.querySelectorAll<HTMLElement>("[data-slot=event-calendar-day]")];
    days.forEach((day, index) => {
        const [left, top] = [(index % 7) * 100, Math.floor(index / 7) * 100];
        day.getBoundingClientRect = () => new DOMRect(left, top, 100, 100);
    });
    const dayOf = (date: PlainDate) => {
        const index = days.findIndex((day) => day.dataset["date"] === date);

        return {
            index,
            day: days[index],
            x: (index % 7) * 100 + 50,
            y: Math.floor(index / 7) * 100 + 50,
        };
    };
    const sweeps: string[][] = [];
    const sweep = (from: PlainDate, x: number, y: number) => {
        const start = dayOf(from);
        point("pointerdown", start.day, start.x, start.y);
        point("pointermove", start.day, x, y);
        sweeps.push(
            [...container.querySelectorAll("[data-slot=event-calendar-month-sweep]")].map((each) =>
                plain(each.textContent),
            ),
        );
        point("pointerup", start.day, x, y);
    };

    // sweep into the next week, back again, and past the end of a week
    const thursday = dayOf("2026-11-12");
    const tuesday = dayOf("2026-11-17");
    sweep("2026-11-12", tuesday.x, tuesday.y);
    sweep("2026-11-17", thursday.x, thursday.y);
    sweep("2026-11-12", 2000, thursday.y);

    // press a day once, twice, and by the key
    const friday = dayOf("2026-11-20");
    point("pointerdown", friday.day, friday.x, friday.y);
    point("pointerup", friday.day, friday.x, friday.y);
    friday.day?.click();
    friday.day?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    container.querySelector<HTMLElement>("[data-slot=event-calendar-date][tabindex='0']")?.focus();
    press(container, "c");

    // write the dates in the first week of each sweep
    expect({ created, sweeps }).toEqual({
        created: [
            { start: "2026-11-12", end: "2026-11-17" },
            { start: "2026-11-12", end: "2026-11-17" },
            { start: "2026-11-12", end: "2026-11-15" },
            { start: "2026-11-20", end: "2026-11-20" },
            { start: "2026-11-18", end: "2026-11-18" },
        ],
        sweeps: [["12 – 17 Nov", ""], ["12 – 17 Nov", ""], ["12 – 15 Nov"]],
    });
});

test("list the week's events", () => {
    const { container } = drawCalendar(
        "en-GB",
        "2026-11-18",
        [
            {
                key: "review",
                title: "Review",
                start: zurich("2026-11-18", "15:00"),
                end: zurich("2026-11-18", "16:00"),
            },
            {
                key: "launch",
                title: "Launch",
                start: "2026-11-18",
                end: "2026-11-18",
            },
            {
                key: "standup",
                title: "Standup",
                start: zurich("2026-11-18", "09:00"),
                end: zurich("2026-11-18", "09:15"),
            },
            {
                key: "retro",
                title: "Retro",
                start: zurich("2026-11-20", "16:00"),
                end: zurich("2026-11-20", "17:00"),
            },
        ],
        "agenda",
    );
    const days = [...container.querySelectorAll("[data-slot=event-calendar-agenda] > li")].map(
        (day) => [
            day.querySelector("h3")?.textContent,
            ...[...day.querySelectorAll("[data-slot=event-calendar-event]")].map((event) =>
                plain(event.textContent).replaceAll(/\s/gu, " "),
            ),
        ],
    );

    expect(days).toEqual([
        ["Wed 18 Nov", "All dayLaunch", "09:00 – 09:15Standup", "15:00 – 16:00Review"],
        ["Fri 20 Nov", "16:00 – 17:00Retro"],
    ]);
});

test("title an agenda by one month", () => {
    // list a week over the end of December
    const { container } = drawCalendar("en-GB", "2026-12-30", [], "agenda");
    const titles = [...container.querySelectorAll("h2 > span")].map((title) => title.textContent);

    // expect the long title, and the short title of a narrow calendar
    expect(titles).toEqual(["28 Dec 2026 – 3 Jan 2027", "Dec 2026"]);
});

test("lead a listed event's title with its icon", () => {
    // list a whole day with an icon in an agenda
    const { container } = drawCalendar(
        "en-GB",
        "2026-11-18",
        [
            {
                key: "launch",
                title: "Launch",
                icon: "contrast",
                start: "2026-11-18",
                end: "2026-11-18",
            },
        ],
        "agenda",
    );
    const listed = container.querySelector("[data-slot=event-calendar-event]");

    // expect the time, the color's dot and the title, each in a column of its own
    const columns = [...(listed?.children ?? [])].map((column) => [
        column.textContent,
        column.querySelectorAll("[data-slot=icon]").length,
    ]);
    expect(columns).toEqual([
        ["All day", 0],
        ["", 0],
        ["Launch", 1],
    ]);
});

test("list the days after the date below a phone's month", () => {
    // draw a month on a phone
    const events: readonly CalendarEvent[] = [
        { key: "trip", title: "Trip", start: "2026-11-17", end: "2026-11-19" },
        {
            key: "retro",
            title: "Retro",
            start: zurich("2026-11-20", "16:00"),
            end: zurich("2026-11-20", "17:00"),
        },
        { key: "fair", title: "Fair", start: "2027-01-03", end: "2027-01-03" },
        { key: "expo", title: "Expo", start: "2027-01-04", end: "2027-01-04" },
    ];
    const Phone = (): JSX.Element => {
        usePageWindow().follow("compact", 0, false);

        return (
            <EventCalendar
                status="complete"
                timeZone={ZONE}
                events={events}
                defaultDate="2026-11-18"
                defaultView="month"
            >
                <EventCalendarMonth />
            </EventCalendar>
        );
    };
    const { container } = render(() => (
        <LocaleContext
            value={() => Localization.of(Locale.parse("en-GB"), [], { timeZone: "UTC" })}
        >
            <Phone />
        </LocaleContext>
    ));
    flush();
    const list = container.querySelector("[data-slot=event-calendar-day-list]");

    // expect the list to end on 3 January
    expect(
        [...(list?.querySelectorAll("h3, li, p") ?? [])].map((each) => plain(each.textContent)),
    ).toEqual([
        "Wednesday 18 November",
        "All dayTrip",
        "Friday 20 November",
        "16:00 – 17:00Retro",
        "Sunday 3 January",
        "All dayFair",
        "No more events in these weeks",
    ]);
});

test("tell of no events once they are whole", () => {
    // draw days without events on a phone and in an agenda, before and after the answer
    const [status, setStatus] = createSignal<QueryStatus>("pending");
    const Phone = (): JSX.Element => {
        usePageWindow().follow("compact", 0, false);

        return (
            <For each={["month", "agenda"] as const}>
                {(view) => (
                    <EventCalendar
                        timeZone={ZONE}
                        events={[]}
                        status={status()}
                        defaultDate="2026-11-18"
                        defaultView={view}
                    >
                        <EventCalendarMonth />
                        <EventCalendarAgenda />
                    </EventCalendar>
                )}
            </For>
        );
    };
    const { container } = render(() => (
        <LocaleContext
            value={() => Localization.of(Locale.parse("en-GB"), [], { timeZone: "UTC" })}
        >
            <Phone />
        </LocaleContext>
    ));
    const read = () =>
        [
            ...container.querySelectorAll(
                "[data-slot=event-calendar-day-list], [data-slot=event-calendar-empty]",
            ),
        ].map((each) => [
            plain(each.textContent),
            each.querySelectorAll("[data-slot=loader]").length,
        ]);

    // answer, then lose the connection
    flush();
    const pending = read();
    setStatus("complete");
    flush();
    const complete = read();
    setStatus("offline");
    flush();

    expect({ pending, complete, offline: read() }).toEqual({
        pending: [
            ["Wednesday 18 November", 1],
            ["", 1],
        ],
        complete: [
            ["Wednesday 18 NovemberNo eventsNo more events in these weeks", 0],
            ["No events this week", 0],
        ],
        offline: [
            ["Wednesday 18 NovemberThis shows once you are back online.", 0],
            ["OfflineThis shows once you are back online.", 0],
        ],
    });
});

test("compose the header", () => {
    // a week with a title and a next button alone, events as plain buttons, and half-hour slots
    const changes: CalendarEvent[] = [];
    const { container } = render(() => (
        <LocaleContext
            value={() => Localization.of(Locale.parse("en-GB"), [], { timeZone: "UTC" })}
        >
            <EventCalendar
                status="complete"
                events={[
                    {
                        key: "planning",
                        title: "Planning",
                        start: zurich("2026-11-18", "09:00"),
                        end: zurich("2026-11-18", "10:00"),
                    },
                ]}
                defaultDate="2026-11-18"
                defaultView="week"
                timeZone={ZONE}
                snapDuration={30}
                onEventChange={(change) => changes.push(change)}
            >
                <EventCalendarHeader>
                    <EventCalendarTitle />
                    <EventCalendarNext />
                </EventCalendarHeader>
                <EventCalendarBody
                    render={(event) => (
                        <button type="button" data-slot="own-event" ref={event.ref}>
                            own {event.event.title}
                        </button>
                    )}
                >
                    <EventCalendarTime />
                </EventCalendarBody>
            </EventCalendar>
        </LocaleContext>
    ));
    const header = [
        ...(container.querySelector("[data-slot=event-calendar-header]")?.children ?? []),
    ];
    const own = container.querySelector("[data-slot=own-event]")?.textContent;

    // step the meeting's end a slot later
    container.querySelector<HTMLElement>("[data-slot=event-calendar-resize-end]")?.focus();
    for (const key of [" ", "ArrowDown", " "]) {
        press(container, key);
    }
    container.querySelector<HTMLElement>("[data-slot=event-calendar-next]")?.click();
    flush();

    expect({
        header: header.map((part) => part.getAttribute("data-slot")),
        own,
        changes: changes.map(wall),
        title: container.querySelector("[data-slot=event-calendar-title] > span")?.textContent,
    }).toEqual({
        header: ["event-calendar-title", "event-calendar-next"],
        own: "own Planning",
        changes: ["2026-11-18 09:00-10:30"],
        title: "23 – 29 Nov 2026",
    });
});

/** Read the text of each element of a slot, as plain text. */
function slots(container: HTMLElement, slot: string): string[] {
    return [...container.querySelectorAll(`[data-slot=${slot}]`)].map((each) =>
        plain(each.textContent),
    );
}

/** Render a day's own heading from the day around it. */
function OwnHeading() {
    const { day } = useEventCalendarDay();

    return <span data-slot="own-heading">{day}</span>;
}

test("compose week and month", () => {
    // a week of own headings and columns without the now line, and a month of own dates
    const events = [
        {
            key: "planning",
            title: "Planning",
            start: zurich("2026-11-18", "09:00"),
            end: zurich("2026-11-18", "10:00"),
        },
    ];
    const week = render(() => (
        <LocaleContext
            value={() => Localization.of(Locale.parse("en-GB"), [], { timeZone: "UTC" })}
        >
            <EventCalendar
                status="complete"
                events={events}
                defaultDate="2026-11-18"
                defaultView="day"
                timeZone={ZONE}
            >
                <EventCalendarTime>
                    <EventCalendarDayHeader>{() => <OwnHeading />}</EventCalendarDayHeader>
                    <EventCalendarTimeGrid>
                        <EventCalendarDayColumnList>
                            {() => (
                                <EventCalendarColumn>
                                    <EventCalendarHourGrid />
                                    <EventCalendarColumnContent />
                                </EventCalendarColumn>
                            )}
                        </EventCalendarDayColumnList>
                    </EventCalendarTimeGrid>
                </EventCalendarTime>
            </EventCalendar>
        </LocaleContext>
    ));
    const month = render(() => (
        <LocaleContext
            value={() => Localization.of(Locale.parse("en-GB"), [], { timeZone: "UTC" })}
        >
            <EventCalendar
                status="complete"
                events={events}
                defaultDate="2026-11-18"
                defaultView="month"
                timeZone={ZONE}
            >
                <EventCalendarMonth>
                    <EventCalendarDayGrid>
                        {() => (
                            <EventCalendarWeek>
                                {() => (
                                    <EventCalendarMonthDay>
                                        <EventCalendarDate>·</EventCalendarDate>
                                        <EventCalendarDayContent />
                                    </EventCalendarMonthDay>
                                )}
                            </EventCalendarWeek>
                        )}
                    </EventCalendarDayGrid>
                </EventCalendarMonth>
            </EventCalendar>
        </LocaleContext>
    ));

    expect({
        headings: slots(week.container, "own-heading"),
        columns: slots(week.container, "event-calendar-column").length,
        events: slots(week.container, "event-calendar-event"),
        nowLines: slots(week.container, "event-calendar-now").length,
        weekdays: slots(month.container, "event-calendar-weekday-header").length,
        dates: new Set(slots(month.container, "event-calendar-date")),
        monthEvents: slots(month.container, "event-calendar-event").length,
    }).toEqual({
        headings: ["2026-11-18"],
        columns: 1,
        events: ["Planning09:00 – 10:00"],
        nowLines: 0,
        weekdays: 0,
        dates: new Set(["·"]),
        monthEvents: 1,
    });
});

test("move a multi-week event", () => {
    // an event from Saturday to Tuesday, cut at the week's end, lifted by its Monday part
    const { container, changes } = drawCalendar("de-AT", "2026-11-18", [
        { key: "trip", title: "Trip", start: "2026-11-14", end: "2026-11-17" },
    ]);
    const parts = [...container.querySelectorAll<HTMLElement>("[data-slot=event-calendar-event]")];
    parts.find((part) => part.dataset["start"] === "2026-11-16")?.focus();
    for (const key of [" ", "ArrowRight", " "]) {
        press(container, key);
    }

    expect({ parts: parts.map((part) => part.dataset["start"]), changes }).toEqual({
        parts: ["2026-11-14", "2026-11-16"],
        changes: [{ key: "trip", title: "Trip", start: "2026-11-15", end: "2026-11-18" }],
    });
});

test("hide weekends", () => {
    // a trip from Friday to Monday over a weekend the calendar hides
    const trip: CalendarEvent = {
        key: "trip",
        title: "Trip",
        start: "2026-11-20",
        end: "2026-11-23",
    };
    const month = drawCalendar("en-US", "2026-11-20", [trip], "month", { weekends: false });
    const week = drawCalendar("en-US", "2026-11-20", [trip], "week", { weekends: false });
    const day = drawCalendar("en-US", "2026-11-20", [trip], "day", { weekends: false });
    day.container.querySelector<HTMLElement>("[data-slot=event-calendar-next]")?.click();
    flush();
    month.container
        .querySelector<HTMLElement>('[data-slot=event-calendar-date][tabindex="0"]')
        ?.focus();
    const visits: string[] = [];
    for (const key of ["ArrowRight", "End", "Home", "ArrowLeft"]) {
        press(month.container, key);
        visits.push(month.container.ownerDocument.activeElement?.getAttribute("aria-label") ?? "");
    }

    // the month shows five weekdays and cuts the trip at the hidden weekend, the week five days
    expect({
        weekdays: [...month.container.querySelectorAll("abbr")].map((name) => name.textContent),
        weeks: weeksOf(month.container),
        columns: [
            ...week.container.querySelectorAll<HTMLElement>("[data-slot=event-calendar-column]"),
        ].map((column) => column.dataset["date"]),
        title: week.container.querySelector("h2 > span")?.textContent,
        nextDay: day.container.querySelector("h2 > span")?.textContent,
        visits,
    }).toEqual({
        weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"],
        weeks: [["Trip 2026-11-20..2026-11-20"], ["Trip 2026-11-23..2026-11-23"]],
        columns: ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20"],
        title: "Nov 16 – 20, 2026",
        nextDay: "Monday, November 23, 2026",
        visits: [
            "Monday, November 23, 2026",
            "Friday, November 27, 2026",
            "Monday, November 23, 2026",
            "Friday, November 20, 2026",
        ],
    });
});

test("shade background events", () => {
    // an open slot behind a meeting, and a whole day of travel
    const events: CalendarEvent[] = [
        {
            key: "open",
            title: "Open slot",
            start: zurich("2026-11-18", "14:00"),
            end: zurich("2026-11-18", "16:00"),
            display: "background",
        },
        {
            key: "planning",
            title: "Planning",
            start: zurich("2026-11-18", "15:00"),
            end: zurich("2026-11-18", "16:00"),
        },
        {
            key: "travel",
            title: "Travel",
            start: "2026-11-19",
            end: "2026-11-19",
            display: "background",
        },
    ];
    const week = drawCalendar("en-GB", "2026-11-18", events, "week");
    const month = drawCalendar("en-GB", "2026-11-18", events, "month");
    const agenda = drawCalendar("en-GB", "2026-11-18", events, "agenda");

    // the meeting takes its column's whole width, and the list shows it alone
    expect({
        week: shadesOf(week.container),
        timed: week.container.querySelectorAll("[data-slot=event-calendar-timed]").length,
        month: shadesOf(month.container),
        monthEvents: eventsOf(month.container),
        agenda: eventsOf(agenda.container),
    }).toEqual({
        week: ["Travel", "Open slot"],
        timed: 1,
        month: ["Travel"],
        monthEvents: ["15:00Planning"],
        agenda: ["15:00 – 16:00Planning"],
    });
});

test("mark today and now", () => {
    // a calendar whose now is a Thursday morning, shown on its week
    const { container } = drawCalendar("en-GB", "2026-11-19", [], "week", {
        now: zurich("2026-11-19", "10:30"),
    });
    const now = container.querySelector<HTMLElement>("[data-slot=event-calendar-now]");
    const column = now?.closest<HTMLElement>("[data-slot=event-calendar-column]");

    // the now line sits in Thursday's column, 10:30 being 43.75% through the day
    expect({ date: column?.dataset["date"], style: now?.getAttribute("style") }).toEqual({
        date: "2026-11-19",
        style: "--x-top: 43.75%;",
    });
});

/** Read an agenda's days as their headings and their events' times and titles. */
function agendaOf(container: HTMLElement): (string | undefined)[][] {
    return [...container.querySelectorAll("[data-slot=event-calendar-agenda] > li")].map((day) => [
        day.querySelector("h3")?.textContent ?? undefined,
        ...[...day.querySelectorAll("[data-slot=event-calendar-event]")].map((event) =>
            plain(event.textContent).replaceAll(/\s/gu, " "),
        ),
    ]);
}

test("repeat across DST", () => {
    // a weekday standup, one Wednesday's left out and one Friday's its own event an hour later
    const standup: CalendarEvent = {
        key: "standup",
        title: "Standup",
        start: zurich("2026-10-19", "09:00"),
        end: zurich("2026-10-19", "09:15"),
        repeat: repeating({ frequency: "weekly", byDay: [1, 2, 3, 4, 5].map((day) => ({ day })) }, [
            "2026-10-28",
            "2026-10-30",
        ]),
    };
    const later: CalendarEvent = {
        key: "later",
        title: "Standup",
        start: zurich("2026-10-30", "10:00"),
        end: zurich("2026-10-30", "10:15"),
    };
    const before = agendaOf(
        drawCalendar("en-GB", "2026-10-21", [standup, later], "agenda").container,
    );
    const after = agendaOf(
        drawCalendar("en-GB", "2026-10-28", [standup, later], "agenda").container,
    );

    expect({ before, after }).toEqual({
        before: [
            ["Mon 19 Oct", "09:00 – 09:15Standup"],
            ["Tue 20 Oct", "09:00 – 09:15Standup"],
            ["Wed 21 Oct", "09:00 – 09:15Standup"],
            ["Thu 22 Oct", "09:00 – 09:15Standup"],
            ["Fri 23 Oct", "09:00 – 09:15Standup"],
        ],
        after: [
            ["Mon 26 Oct", "09:00 – 09:15Standup"],
            ["Tue 27 Oct", "09:00 – 09:15Standup"],
            ["Thu 29 Oct", "09:00 – 09:15Standup"],
            ["Fri 30 Oct", "10:00 – 10:15Standup"],
        ],
    });
});

test("repeat in the event's zone", () => {
    // a weekly 9:00 meeting in New York, shown in Zurich, whose summer time ends a week earlier
    const sync: CalendarEvent = {
        key: "sync",
        title: "Sync",
        start: TimeZone.instant("America/New_York", "2026-10-19", "09:00"),
        end: TimeZone.instant("America/New_York", "2026-10-19", "09:30"),
        timeZone: "America/New_York",
        repeat: repeating({ frequency: "weekly" }),
    };
    const weeks = ["2026-10-19", "2026-10-26", "2026-11-02"].map((date) =>
        agendaOf(drawCalendar("en-GB", date, [sync], "agenda").container),
    );

    expect(weeks).toEqual([
        [["Mon 19 Oct", "15:00 – 15:30Sync"]],
        [["Mon 26 Oct", "14:00 – 14:30Sync"]],
        [["Mon 2 Nov", "15:00 – 15:30Sync"]],
    ]);
});

test("move one repeat by keys", () => {
    // a weekly review on Wednesdays, this week's lifted and moved a day on
    const { container, changes, added } = drawCalendar(
        "en-GB",
        "2026-11-18",
        [
            {
                key: "review",
                title: "Review",
                start: zurich("2026-11-04", "15:00"),
                end: zurich("2026-11-04", "16:00"),
                repeat: repeating({ frequency: "weekly" }),
            },
        ],
        "week",
    );
    container
        .querySelector<HTMLElement>(
            "[data-slot=event-calendar-timed] [data-slot=event-calendar-event]",
        )
        ?.focus();
    for (const key of [" ", "ArrowRight", " "]) {
        press(container, key);
    }

    // the series skips the date, and the repeat becomes an event of its own
    expect({
        changes: changes.map((change) => [change.key, wall(change), change.repeat]),
        added,
    }).toEqual({
        changes: [
            [
                "review",
                "2026-11-04 15:00-16:00",
                repeating({ frequency: "weekly" }, ["2026-11-18"]),
            ],
        ],
        added: [
            {
                title: "Review",
                start: zurich("2026-11-19", "15:00"),
                end: zurich("2026-11-19", "16:00"),
            },
        ],
    });
});

test("choose how far a move applies", () => {
    // a weekly review on Wednesdays since 4 November, this week's moved a day on by the keys
    const moves: CalendarRepeatChange[] = [];
    const { container, changes } = drawCalendar(
        "en-GB",
        "2026-11-18",
        [
            {
                key: "review",
                title: "Review",
                start: zurich("2026-11-04", "15:00"),
                end: zurich("2026-11-04", "16:00"),
                repeat: repeating({ frequency: "weekly" }, ["2026-11-11"]),
            },
        ],
        "week",
        { onRepeatChange: (move) => moves.push(move) },
    );
    container
        .querySelector<HTMLElement>(
            "[data-slot=event-calendar-timed] [data-slot=event-calendar-event]",
        )
        ?.focus();
    for (const key of [" ", "ArrowRight", " "]) {
        press(container, key);
    }
    const [move] = moves;
    if (move === undefined) {
        throw new TypeError("the move was not handed on");
    }
    const [ended, continued] = move.following("review-from-19");

    // the plain change handler hears nothing once the choice is the caller's
    expect({
        changes,
        only: move.only("review-19").map((each) => [each.key, wall(each), each.repeat]),
        all: wall(move.all()),
        ended: [wall(ended), ended.repeat],
        continued: [continued.key, wall(continued), continued.repeat],
    }).toEqual({
        changes: [],
        only: [
            [
                "review",
                "2026-11-04 15:00-16:00",
                repeating({ frequency: "weekly" }, ["2026-11-11", "2026-11-18"]),
            ],
            ["review-19", "2026-11-19 15:00-16:00", undefined],
        ],
        all: "2026-11-05 15:00-16:00",
        ended: [
            "2026-11-04 15:00-16:00",
            repeating({ frequency: "weekly", until: "2026-11-17" }, ["2026-11-11"]),
        ],
        continued: ["review-from-19", "2026-11-19 15:00-16:00", repeating({ frequency: "weekly" })],
    });
});

test("page the days view", () => {
    // four days from a Friday, the weekend hidden, then the next four
    const { container } = drawCalendar("en-US", "2026-11-20", [], "days", { weekends: false });
    const columns = () =>
        [...container.querySelectorAll<HTMLElement>("[data-slot=event-calendar-column]")].map(
            (column) => column.dataset["date"],
        );
    const title = () => container.querySelector("h2 > span")?.textContent;
    const first = { columns: columns(), title: title() };
    container.querySelector<HTMLElement>("[data-slot=event-calendar-next]")?.click();
    flush();

    expect({
        views: [
            ...container.querySelectorAll("[data-slot=event-calendar-view-switcher] button"),
        ].map((button) => (button.textContent ?? "").replaceAll(ISOLATES, "")),
        first,
        next: { columns: columns(), title: title() },
    }).toEqual({
        views: ["Day", "4 days", "Week", "Month", "Year", "Agenda"],
        first: {
            columns: ["2026-11-20", "2026-11-23", "2026-11-24", "2026-11-25"],
            title: "Nov 20 – 25, 2026",
        },
        next: {
            columns: ["2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01"],
            title: "Nov 26 – Dec 1, 2026",
        },
    });
});

/** Read the days a view shows from a Wednesday in some room, and the first of those after. */
function daysIn(view: EventCalendarView, room: number, resources: readonly string[]): unknown[] {
    // draw a calendar and hand out its state
    let state: ReturnType<typeof useEventCalendar> | undefined;
    const Probe = () => {
        state = useEventCalendar();

        return undefined;
    };
    render(() => (
        <EventCalendar
            status="complete"
            events={[]}
            timeZone={ZONE}
            defaultDate="2026-11-18"
            defaultView={view}
            resources={resources.map((key) => ({ key, label: key }))}
        >
            <Probe />
        </EventCalendar>
    ));
    const calendar = present(state, "the calendar");
    calendar.setRoom(room);
    flush();
    const days = calendar.days();
    calendar.step(1);
    flush();

    return [days.length, days[0], calendar.days()[0]];
}

test("fit days and resources", () => {
    expect([
        daysIn("week", 35, []),
        daysIn("week", 28, []),
        daysIn("week", 27, []),
        daysIn("week", 15, []),
        daysIn("days", 15, []),
        daysIn("week", 15, ["ada", "grace"]),
        daysIn("month", 15, []).slice(0, 2),
    ]).toEqual([
        [7, "2026-11-15", "2026-11-22"],
        [7, "2026-11-15", "2026-11-22"],
        [5, "2026-11-18", "2026-11-23"],
        [3, "2026-11-18", "2026-11-21"],
        [3, "2026-11-18", "2026-11-21"],
        [1, "2026-11-18", "2026-11-19"],
        [7, "2026-11-15"],
    ]);
});

/** Swipe an element by a finger, from one place to another. */
function swipe(element: Element, from: readonly [number, number], to: readonly [number, number]) {
    // send each step with the finger's place
    const send = (type: string, [clientX, clientY]: readonly [number, number]) => {
        const finger = { bubbles: true, pointerId: 1, pointerType: "touch" };
        element.dispatchEvent(new PointerEvent(type, { ...finger, clientX, clientY }));
        flush();
    };
    send("pointerdown", from);
    send("pointermove", to);
    send("pointerup", to);
}

test("page by swipes", () => {
    const { container } = drawCalendar("en-US", "2026-11-18", [], "week");
    const view = present(
        container.querySelector<HTMLElement>("[data-slot=event-calendar-time]"),
        "the time view",
    );
    view.getBoundingClientRect = () => DOMRect.fromRect({ width: 400, height: 600 });
    const days = [
        [300, 100],
        [300, 310],
        [100, 320],
    ].map(([across, along]) => {
        swipe(view, [300, 300], [across ?? 0, along ?? 0]);

        return container
            .querySelector("[data-slot=event-calendar-column]")
            ?.getAttribute("data-date");
    });
    swipe(view, [100, 300], [300, 300]);

    expect([
        ...days,
        container.querySelector("[data-slot=event-calendar-column]")?.getAttribute("data-date"),
    ]).toEqual(["2026-11-15", "2026-11-15", "2026-11-22", "2026-11-15"]);
});

test("show a year of months", () => {
    // a trip from Friday to Monday and a meeting on the Friday
    const events: readonly CalendarEvent[] = [
        { key: "trip", title: "Trip", start: "2026-11-20", end: "2026-11-23" },
        {
            key: "meeting",
            title: "Meeting",
            start: zurich("2026-11-20", "10:00"),
            end: zurich("2026-11-20", "11:00"),
        },
    ];
    const { container } = drawCalendar("en-US", "2026-11-20", events, "year");
    const months = container.querySelectorAll("[data-slot=event-calendar-year-month]").length;
    const marked = [
        ...container.querySelectorAll<HTMLElement>(
            "[data-slot=event-calendar-year-day]:not([data-count='0'])",
        ),
    ].map((day) => `${day.dataset["date"] ?? ""} ${day.dataset["count"] ?? ""}`);
    const title = container.querySelector("h2 > span")?.textContent;
    container
        .querySelector<HTMLElement>("[data-slot=event-calendar-year-day][data-date='2026-11-20']")
        ?.click();
    flush();

    expect({
        months,
        marked,
        title,
        opened: container.querySelector("h2 > span")?.textContent,
    }).toEqual({
        months: 12,
        marked: ["2026-11-20 2", "2026-11-21 1", "2026-11-22 1", "2026-11-23 1"],
        title: "2026",
        opened: "Friday, November 20, 2026",
    });
});

test("draw slots and working hours", () => {
    // half-hour slots in a week that works nine to five on Wednesdays alone
    const options = {
        slotDuration: 30,
        weekNumbers: true,
        workWeek: { 3: [{ start: "09:00", end: "17:00" }] },
    } as const;
    const week = drawCalendar("en-GB", "2026-11-18", [], "week", options);
    const month = drawCalendar("en-GB", "2026-11-18", [], "month", options);
    const column = (date: string) =>
        week.container.querySelector(`[data-slot=event-calendar-column][data-date='${date}']`);
    const count = (date: string, slot: string) =>
        column(date)?.querySelectorAll(`[data-slot=${slot}]`).length;

    expect({
        wednesday: {
            hours: count("2026-11-18", "event-calendar-hour-line"),
            slots: count("2026-11-18", "event-calendar-slot-line"),
            shaded: count("2026-11-18", "event-calendar-non-working"),
        },
        monday: count("2026-11-16", "event-calendar-non-working"),
        weekNumber: (
            week.container.querySelector("[data-slot=event-calendar-week-number]")?.textContent ??
            ""
        ).replaceAll(ISOLATES, ""),
        monthNumbers: [
            ...month.container.querySelectorAll("[data-slot=event-calendar-week-number]"),
        ].map((number) => (number.textContent ?? "").replaceAll(ISOLATES, "")),
    }).toEqual({
        // twenty-three hour lines and twenty-four half hours inside the day, the hours off around nine to five
        wednesday: { hours: 23, slots: 24, shaded: 2 },
        monday: 1,
        weekNumber: "W47",
        monthNumbers: ["W44", "W45", "W46", "W47", "W48", "W49"],
    });
});

test("color and hide calendars", () => {
    // a work calendar in green, a teammate shown busy, and a meeting on each
    const opened: string[] = [];
    const events: readonly CalendarEvent[] = [
        {
            key: "standup",
            title: "Standup",
            source: "work",
            start: zurich("2026-11-18", "09:00"),
            end: zurich("2026-11-18", "09:30"),
        },
        {
            key: "dentist",
            title: "Dentist",
            source: "ines",
            start: zurich("2026-11-18", "11:00"),
            end: zurich("2026-11-18", "12:00"),
        },
    ];
    const { container } = render(() => (
        <LocaleContext
            value={() => Localization.of(Locale.parse("en-GB"), [], { timeZone: "UTC" })}
        >
            <EventCalendar
                status="complete"
                events={events}
                sources={[
                    { key: "work", label: "Work", color: "green" },
                    { key: "ines", label: "Ines", display: "busy" },
                ]}
                defaultDate="2026-11-18"
                defaultView="day"
                timeZone={ZONE}
                onAction={(key) => opened.push(key)}
            >
                <EventCalendarSourceList />
                <EventCalendarBody>
                    <EventCalendarTime />
                </EventCalendarBody>
            </EventCalendar>
        </LocaleContext>
    ));
    const shown = () =>
        [...container.querySelectorAll<HTMLElement>("[data-slot=event-calendar-event]")].map(
            (event) =>
                `${event.dataset["color"] ?? ""}${event.dataset["busy"] === undefined ? "" : " busy"} ${
                    event.querySelector("span:not([aria-hidden])")?.textContent ?? ""
                }`,
        );
    const before = shown();
    for (const event of container.querySelectorAll<HTMLElement>(
        "[data-slot=event-calendar-event]",
    )) {
        event.click();
    }
    container
        .querySelector<HTMLElement>(
            "[data-slot=event-calendar-source][data-source=work] [role=checkbox]",
        )
        ?.click();
    flush();

    // the busy block hides its title and opens nothing, and the hidden calendar's meeting is gone
    expect({ before, opened, after: shown() }).toEqual({
        before: ["green Standup", "blue busy Busy"],
        opened: ["standup"],
        after: ["blue busy Busy"],
    });
});

test("show resources side by side", () => {
    // move Ada's Friday review a column on by the keys, over Ada's and Grace's work weeks
    const { container, changes } = drawCalendar(
        "en-GB",
        "2026-11-18",
        [
            {
                key: "review",
                title: "Review",
                resource: "ada",
                start: zurich("2026-11-20", "10:00"),
                end: zurich("2026-11-20", "11:00"),
            },
        ],
        "week",
        {
            weekends: false,
            resources: [
                { key: "ada", label: "Ada" },
                { key: "grace", label: "Grace" },
            ],
        },
    );
    const columns = [
        ...container.querySelectorAll<HTMLElement>("[data-slot=event-calendar-column]"),
    ].map((column) => column.dataset["date"]);
    const resources = [...container.querySelectorAll("[data-slot=event-calendar-resource]")].map(
        (resource) => resource.textContent,
    );
    container
        .querySelector<HTMLElement>(
            "[data-slot=event-calendar-timed] [data-slot=event-calendar-event]",
        )
        ?.focus();
    for (const key of [" ", "ArrowRight", " "]) {
        press(container, key);
    }

    expect({
        resources,
        columns,
        changes: changes.map((change) => [change.resource, wall(change)]),
    }).toEqual({
        resources: ["Ada", "Grace"],
        columns: [
            "2026-11-16",
            "2026-11-17",
            "2026-11-18",
            "2026-11-19",
            "2026-11-20",
            "2026-11-16",
            "2026-11-17",
            "2026-11-18",
            "2026-11-19",
            "2026-11-20",
        ],
        // past Ada's Friday the next column is Grace's Monday, at the same time
        changes: [["grace", "2026-11-16 10:00-11:00"]],
    });
});

test("copy and move selections", () => {
    // a planning and a review on Wednesday, the review selected with shift beside the planning
    const events: readonly CalendarEvent[] = [
        {
            key: "planning",
            title: "Planning",
            start: zurich("2026-11-18", "09:00"),
            end: zurich("2026-11-18", "10:00"),
        },
        {
            key: "review",
            title: "Review",
            start: zurich("2026-11-18", "14:00"),
            end: zurich("2026-11-18", "15:00"),
        },
    ];
    const added: CalendarEventDraft[] = [];
    const { container, changes } = drawCalendar("en-GB", "2026-11-18", events, "week", {
        onEventAdd: (event) => added.push(event),
    });
    const chip = (title: string) =>
        [...container.querySelectorAll<HTMLElement>("[data-slot=event-calendar-event]")].find(
            (each) => (each.textContent ?? "").includes(title),
        );

    // copy the planning a day on, dropping it with Alt held
    chip("Planning")?.focus();
    press(container, " ");
    press(container, "ArrowRight");
    press(container, " ", { altKey: true });
    const copies = added.map((event) => [event.title, wall({ ...event, key: "copy" })]);

    // select both by clicks with shift held, then move the planning a day on, which moves the review along
    for (const title of ["Planning", "Review"]) {
        chip(title)?.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
        flush();
    }
    const selected = [
        ...container.querySelectorAll<HTMLElement>(
            "[data-slot=event-calendar-event][data-selected]",
        ),
    ].map((each) => each.querySelector("span:not([aria-hidden])")?.textContent);
    chip("Planning")?.focus();
    press(container, " ");
    press(container, "ArrowRight");
    press(container, " ");

    expect({
        copies,
        selected,
        changes: changes.map((change) => [change.key, wall(change)]),
    }).toEqual({
        copies: [["Planning", "2026-11-19 09:00-10:00"]],
        selected: ["Planning", "Review"],
        changes: [
            ["planning", "2026-11-19 09:00-10:00"],
            ["review", "2026-11-19 14:00-15:00"],
        ],
    });
});

test("delete and duplicate by keys", () => {
    // a one-off meeting and a daily standup on Wednesday
    const added: CalendarEventDraft[] = [];
    const removed: CalendarEvent[] = [];
    const { container, changes } = drawCalendar(
        "en-GB",
        "2026-11-18",
        [
            {
                key: "meeting",
                title: "Meeting",
                start: zurich("2026-11-18", "11:00"),
                end: zurich("2026-11-18", "12:00"),
            },
            {
                key: "standup",
                title: "Standup",
                start: zurich("2026-11-16", "09:00"),
                end: zurich("2026-11-16", "09:15"),
                repeat: repeating({ frequency: "daily" }),
            },
        ],
        "day",
        { onEventAdd: (event) => added.push(event), onEventRemove: (event) => removed.push(event) },
    );
    const chip = (title: string) =>
        [...container.querySelectorAll<HTMLElement>("[data-slot=event-calendar-event]")].find(
            (each) => (each.textContent ?? "").includes(title),
        );
    chip("Meeting")?.focus();
    press(container, "d", { ctrlKey: true });
    press(container, "Delete");
    chip("Standup")?.focus();
    press(container, "Delete");

    expect({
        added: added.map((event) => event.title),
        removed: removed.map((event) => event.key),
        changes: changes.map((change) => change.repeat?.skipped),
    }).toEqual({
        added: ["Meeting"],
        removed: ["meeting"],
        // the standup's Wednesday repeat is left out of its series
        changes: [["2026-11-18"]],
    });
});

test("preview an event on focus", async () => {
    // a meeting on the work calendar, focused until its card opens
    const { simulation } = testWorld();
    stubPopovers();
    const opened: string[] = [];
    const { container } = render(() => (
        <LocaleContext
            value={() => Localization.of(Locale.parse("en-GB"), [], { timeZone: "UTC" })}
        >
            <EventCalendar
                status="complete"
                events={[
                    {
                        key: "meeting",
                        title: "Meeting",
                        source: "work",
                        start: zurich("2026-11-18", "11:00"),
                        end: zurich("2026-11-18", "12:00"),
                    },
                ]}
                sources={[{ key: "work", label: "Work", color: "green" }]}
                defaultDate="2026-11-18"
                defaultView="day"
                timeZone={ZONE}
                onAction={(key) => opened.push(key)}
                onEventRemove={() => undefined}
            >
                <EventCalendarBody>
                    <EventCalendarTime />
                    <EventCalendarPreviewCard />
                </EventCalendarBody>
            </EventCalendar>
        </LocaleContext>
    ));
    container.querySelector<HTMLElement>("[data-slot=event-calendar-event]")?.focus();
    await simulation.sleep(1000);
    flush();
    const preview = container.ownerDocument.querySelector("[data-slot=event-calendar-preview]");
    const actions = [...(preview?.querySelectorAll<HTMLElement>("[data-action]") ?? [])];
    actions.find((action) => action.dataset["action"] === "item.open")?.click();

    expect({
        text: [
            ...(preview?.querySelectorAll(
                "[data-slot=event-calendar-preview-title], [data-slot=event-calendar-preview-detail]",
            ) ?? []),
        ].map((child) => plain(child.textContent)),
        actions: actions.map((action) => action.getAttribute("aria-label")),
        opened,
    }).toEqual({
        text: ["Meeting", "Wed 18 Nov, 11:00 – 12:00", "Work"],
        actions: ["Open", "Delete"],
        opened: ["meeting"],
    });
});

test("take items from other views", () => {
    // a board's card beside a month under one provider's drags, the days laid out a hundred pixels each
    const received: CalendarDrop[] = [];
    let card: HTMLElement | undefined;
    const Card = () => {
        const drags = useDragManager();
        const draggable = new Draggable(
            {
                id: "card-copy",
                item: "copy",
                type: "card",
                kind: "move",
                label: () => "Write copy",
                element: () => card,
                home: () => ({ kind: "list", droppable: "board", index: 0 }),
            },
            drags.manager,
        ).attributes([" "]);

        return (
            <div ref={(created: HTMLDivElement) => (card = created)} {...draggable}>
                Write copy
            </div>
        );
    };
    const { container } = render(() => (
        <LocaleContext
            value={() => Localization.of(Locale.parse("en-GB"), [], { timeZone: "UTC" })}
        >
            <DragProvider>
                <Card />
                <EventCalendar
                    status="complete"
                    events={[]}
                    defaultDate="2026-11-18"
                    defaultView="month"
                    timeZone={ZONE}
                    dropTypes={["card"]}
                    onReceive={(drop) => received.push(drop)}
                >
                    <EventCalendarBody>
                        <EventCalendarMonth />
                    </EventCalendarBody>
                </EventCalendar>
            </DragProvider>
        </LocaleContext>
    ));
    const days = [...container.querySelectorAll<HTMLElement>("[data-slot=event-calendar-day]")];
    for (const [index, day] of days.entries()) {
        day.getBoundingClientRect = () =>
            new DOMRect((index % 7) * 100, 100 + Math.floor(index / 7) * 100, 100, 100);
    }
    const month = container.querySelector<HTMLElement>("[data-slot=event-calendar-month]");
    if (month === null || card === undefined) {
        throw new TypeError("the month or the card did not render");
    }
    month.getBoundingClientRect = () => new DOMRect(0, 100, 700, 600);
    for (const [type, x, y] of [
        ["pointerdown", 10, 10],
        ["pointermove", 120, 150],
        ["pointermove", 250, 350],
        ["pointerup", 250, 350],
    ] as const) {
        card.dispatchEvent(
            new PointerEvent(type, {
                bubbles: true,
                cancelable: true,
                clientX: x,
                clientY: y,
                pointerId: 4,
            }),
        );
        flush();
    }

    // the card lands on the third day of the month grid's third week
    expect(received).toEqual([
        { item: "copy", type: "card", items: [], start: days[16]?.dataset["date"] },
    ]);
});

test("act by calendar keys", () => {
    // a meeting on Wednesday, the week shown, keys pressed on the calendar itself
    const { container, created } = drawCalendar(
        "en-GB",
        "2026-11-18",
        [
            {
                key: "meeting",
                title: "Meeting",
                start: zurich("2026-11-18", "11:00"),
                end: zurich("2026-11-18", "12:00"),
            },
        ],
        "week",
    );
    const calendar = container.querySelector<HTMLElement>("[data-slot=event-calendar]");
    const key = (name: string, options: KeyboardEventInit = {}) => {
        calendar?.dispatchEvent(
            new KeyboardEvent("keydown", {
                key: name,
                bubbles: true,
                cancelable: true,
                ...options,
            }),
        );
        flush();

        return container.querySelector("h2 > span")?.textContent;
    };
    const titles = [key("j"), key("k"), key("m"), key("x"), key("d"), key("w")];
    key("c");
    key("a", { ctrlKey: true });
    const selected = container.querySelectorAll(
        "[data-slot=event-calendar-event][data-selected]",
    ).length;
    key("Escape");

    expect({
        titles,
        created,
        selected,
        cleared: container.querySelectorAll("[data-slot=event-calendar-event][data-selected]")
            .length,
    }).toEqual({
        titles: [
            "23 – 29 Nov 2026",
            "16 – 22 Nov 2026",
            "November 2026",
            "18 – 21 Nov 2026",
            "Wednesday, 18 November 2026",
            "16 – 22 Nov 2026",
        ],
        // the calendar has no clock in tests, so a new event starts at the date's scroll time
        created: [{ start: zurich("2026-11-18", "07:00"), end: zurich("2026-11-18", "08:00") }],
        selected: 1,
        cleared: 0,
    });
});

test("mark free time", async () => {
    // sweep nine to ten, then half past nine to eleven, in the availability mode
    const changes: (readonly { readonly start: number; readonly end: number }[])[] = [];
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: (text: string) => Promise.resolve(void written.push(text)) },
    });
    const { container } = drawCalendar("en-GB", "2026-11-18", [], "day", {
        mode: "availability",
        onAvailabilityChange: (availability) => changes.push(availability),
    });
    const column = container.querySelector<HTMLElement>("[data-slot=event-calendar-column]");
    if (column === null) {
        throw new TypeError("the day column did not render");
    }
    column.getBoundingClientRect = () => new DOMRect(0, 0, 400, 24 * 48);
    const pointer = (type: string, y: number) => {
        column.dispatchEvent(
            new PointerEvent(type, {
                bubbles: true,
                cancelable: true,
                clientX: 50,
                clientY: y,
                pointerId: 3,
            }),
        );
        flush();
    };
    for (const [from, to] of [
        [9, 10],
        [9.5, 11],
    ] as const) {
        pointer("pointerdown", from * 48 + 2);
        pointer("pointermove", to * 48);
        pointer("pointerup", to * 48);
        pointer("click", to * 48);
    }
    const blocks = [...container.querySelectorAll("[data-slot=event-calendar-availability]")].map(
        (block) => plain(block.textContent).replace("×", ""),
    );
    container.querySelector<HTMLElement>("[data-slot=event-calendar]")?.dispatchEvent(
        new KeyboardEvent("keydown", {
            key: "c",
            ctrlKey: true,
            shiftKey: true,
            bubbles: true,
            cancelable: true,
        }),
    );
    await Promise.resolve();
    container.querySelector<HTMLElement>("[data-slot=event-calendar-availability-remove]")?.click();
    flush();

    expect({
        changes: changes.map((spans) =>
            spans.map(
                (span) => `${TimeZone.time(ZONE, span.start)}-${TimeZone.time(ZONE, span.end)}`,
            ),
        ),
        blocks,
        written: written.map((text) => plain(text)),
    }).toEqual({
        changes: [["09:00-10:00"], ["09:00-11:00"], []],
        blocks: ["09:00 – 11:00"],
        written: ["Wed 18 Nov: 09:00 – 11:00\nTimes in Europe/Zurich"],
    });
});

test("show other time zones", () => {
    // write New York beside Zurich, the pointer at Zurich's half past nine
    const { container } = drawCalendar("en-GB", "2026-11-18", [], "day", {
        timeZones: [{ zone: "America/New_York" }],
    });
    const column = container.querySelector<HTMLElement>("[data-slot=event-calendar-column]");
    if (column === null) {
        throw new TypeError("the day column did not render");
    }
    column.getBoundingClientRect = () => new DOMRect(0, 0, 400, 24 * 48);
    column.dispatchEvent(
        new PointerEvent("pointermove", {
            bubbles: true,
            clientX: 50,
            clientY: 9.5 * 48,
            pointerId: 5,
        }),
    );
    flush();
    const zones = [
        ...container.querySelectorAll<HTMLElement>("[data-slot=event-calendar-zone-hours]"),
    ];

    expect({
        labels: [...container.querySelectorAll("[data-slot=event-calendar-zone]")].map(
            (zone) => zone.textContent,
        ),
        nines: zones.map((zone) => zone.querySelectorAll("span")[8]?.textContent),
        hovered: zones.map(
            (zone) => zone.querySelector("[data-slot=event-calendar-hover-label]")?.textContent,
        ),
        lines: container.querySelectorAll("[data-slot=event-calendar-hover-line]").length,
    }).toEqual({
        labels: ["New York", "Zurich"],
        // the ninth hour mark of Zurich's day is 09:00 there and 03:00 in New York
        nines: ["03", "09"],
        hovered: ["3:30", "9:30"],
        lines: 1,
    });
});

test("list a week's times", () => {
    // a weekly meeting on Wednesdays, next week's moved to this Friday, and a one-off in December
    const events: readonly CalendarEvent[] = [
        {
            key: "sync",
            title: "Sync",
            start: zurich("2026-11-18", "09:00"),
            end: zurich("2026-11-18", "10:00"),
            repeat: repeating({ frequency: "weekly" }, ["2026-11-25"]),
        },
        {
            key: "moved",
            title: "Sync",
            start: zurich("2026-11-20", "15:00"),
            end: zurich("2026-11-20", "16:00"),
        },
        {
            key: "party",
            title: "Party",
            start: zurich("2026-12-10", "18:00"),
            end: zurich("2026-12-10", "22:00"),
        },
    ];

    expect(agendaOf(drawCalendar("en-GB", "2026-11-18", events, "agenda").container)).toEqual([
        ["Wed 18 Nov", "09:00 – 10:00Sync"],
        ["Fri 20 Nov", "15:00 – 16:00Sync"],
    ]);
});

test("convert timed and all-day", () => {
    // a two-day offsite on the team calendar, and a timed review of the same room
    const offsite: CalendarEvent = {
        key: "offsite",
        title: "Offsite",
        start: "2026-11-18",
        end: "2026-11-20",
        source: "team",
        resource: "room",
    };
    const review: CalendarEvent = {
        key: "review",
        title: "Review",
        start: zurich("2026-11-18", "14:00"),
        end: zurich("2026-11-18", "15:30"),
        resource: "room",
    };

    expect([
        CalendarEvent.timedAt(offsite, zurich("2026-11-19", "09:00")),
        CalendarEvent.allDayFrom(review, "2026-11-21", ZONE),
    ]).toEqual([
        // a whole-day event lands as an hour
        {
            key: "offsite",
            title: "Offsite",
            source: "team",
            resource: "room",
            start: zurich("2026-11-19", "09:00"),
            end: zurich("2026-11-19", "10:00"),
        },
        // a timed event covering one day lands as that day
        {
            key: "review",
            title: "Review",
            resource: "room",
            start: "2026-11-21",
            end: "2026-11-21",
        },
    ]);
});

test("step months past hidden days", () => {
    // a month from Friday 30 January, the weekend hidden, and four days from Saturday 21 November
    const month = drawCalendar("en-GB", "2026-01-30", [], "month", { weekends: false });
    const days = drawCalendar("en-GB", "2026-11-21", [], "days", { weekends: false });
    for (const { container } of [month, days]) {
        container.querySelector<HTMLElement>("[data-slot=event-calendar-next]")?.click();
        flush();
    }

    expect({
        month: month.container.querySelector("h2 > span")?.textContent,
        days: [
            ...days.container.querySelectorAll<HTMLElement>("[data-slot=event-calendar-column]"),
        ].map((column) => column.dataset["date"]),
    }).toEqual({
        // february 28 is a Saturday, so the step lands on Friday 27 rather than in March
        month: "February 2026",
        days: ["2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02"],
    });
});

/** Draw a week of a daily standup with Monday's and Tuesday's repeats selected. */
function drawStandups(): ReturnType<typeof drawCalendar> & {
    readonly chips: () => HTMLElement[];
} {
    // select the first two repeats with clicks while shift is held
    const drawn = drawCalendar(
        "en-GB",
        "2026-11-18",
        [
            {
                key: "standup",
                title: "Standup",
                start: zurich("2026-11-16", "09:00"),
                end: zurich("2026-11-16", "09:15"),
                repeat: repeating({ frequency: "daily" }),
            },
        ],
        "week",
    );
    const chips = () => [
        ...drawn.container.querySelectorAll<HTMLElement>("[data-slot=event-calendar-event]"),
    ];
    for (const chip of chips().slice(0, 2)) {
        chip.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
        flush();
    }

    return { ...drawn, chips };
}

test("move two repeats at once", () => {
    // lift Monday's repeat and move it to Tuesday, which takes Tuesday's to Wednesday
    const { container, changes, added, chips } = drawStandups();
    chips()[0]?.focus();
    press(container, " ");
    press(container, "ArrowRight");
    press(container, " ");

    expect({
        changes: changes.map((change) => change.repeat?.skipped),
        added: added.map((event) => wall({ ...event, key: event.title })),
    }).toEqual({
        changes: [["2026-11-16", "2026-11-17"]],
        added: ["2026-11-17 09:00-09:15", "2026-11-18 09:00-09:15"],
    });
});

test("delete two repeats at once", () => {
    // press Delete while Monday's repeat is lifted, then drop it home and press Delete again
    const { container, changes, chips } = drawStandups();
    chips()[0]?.focus();
    press(container, " ");
    press(container, "Delete");
    const during = changes.length;
    press(container, "Escape");
    chips()[0]?.focus();
    press(container, "Delete");

    expect({
        during,
        changes: changes.map((change) => change.repeat?.skipped),
    }).toEqual({ during: 0, changes: [["2026-11-16", "2026-11-17"]] });
});

test("write free time per resource", async () => {
    // free mornings for Ana and Ben on Wednesday, copied by Mod+Shift+C
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: (text: string) => Promise.resolve(void written.push(text)) },
    });
    const { container } = drawCalendar("en-GB", "2026-11-18", [], "day", {
        mode: "availability",
        resources: [
            { key: "ana", label: "Ana" },
            { key: "ben", label: "Ben" },
        ],
        defaultAvailability: [
            {
                start: zurich("2026-11-18", "09:00"),
                end: zurich("2026-11-18", "10:00"),
                resource: "ana",
            },
            {
                start: zurich("2026-11-18", "10:00"),
                end: zurich("2026-11-18", "11:00"),
                resource: "ben",
            },
        ],
    });
    container.querySelector<HTMLElement>("[data-slot=event-calendar]")?.dispatchEvent(
        new KeyboardEvent("keydown", {
            key: "c",
            ctrlKey: true,
            shiftKey: true,
            bubbles: true,
            cancelable: true,
        }),
    );
    await Promise.resolve();

    expect(written.map((text) => plain(text))).toEqual([
        "Ana\nWed 18 Nov: 09:00 – 10:00\nBen\nWed 18 Nov: 10:00 – 11:00\nTimes in Europe/Zurich",
    ]);
});

test("refuse an unoffered view", () => {
    // a calendar opening in the year view with a month part alone
    const { container } = render(() => (
        <Errored fallback={(error) => String(error())}>
            <EventCalendar
                status="complete"
                events={[]}
                defaultView="year"
                defaultDate="2026-11-18"
                timeZone={ZONE}
            >
                <EventCalendarBody>
                    <EventCalendarMonth />
                </EventCalendarBody>
            </EventCalendar>
        </Errored>
    ));

    expect(container.textContent).toBe("TypeError: calendar view 'year' has no view part");
});

/** Read the top and height of each timed event in percent, to three places. */
function boxesOf(container: HTMLElement): number[][] {
    return [...container.querySelectorAll<HTMLElement>("[data-slot=event-calendar-timed]")].map(
        (event) =>
            ["--x-top", "--x-height"].map(
                (name) =>
                    Math.round(Number.parseFloat(event.style.getPropertyValue(name)) * 1000) / 1000,
            ),
    );
}

test("place times across DST zones", () => {
    // london's 00:45 to 01:15 before its clocks go back, and New York's 01:30 that happens twice
    const london = drawCalendar(
        "en-GB",
        "2026-10-25",
        [
            {
                key: "london",
                title: "London",
                start: Date.UTC(2026, 9, 24, 23, 45),
                end: Date.UTC(2026, 9, 25, 0, 15),
            },
        ],
        "day",
        { timeZone: "Europe/London" },
    );
    const york = drawCalendar(
        "en-US",
        "2026-11-01",
        [
            {
                key: "york",
                title: "New York",
                start: Date.UTC(2026, 10, 1, 5, 30),
                end: Date.UTC(2026, 10, 1, 6, 30),
            },
        ],
        "day",
        { timeZone: "America/New_York" },
    );

    expect({ london: boxesOf(london.container), york: boxesOf(york.container) }).toEqual({
        // a quarter to one is 0.75 of 24 hours down, half an hour 0.5 of 24 high
        london: [[3.125, 2.083]],
        // half past one on both passes sits at 1.5 hours, a quarter hour high
        york: [[6.25, 1.042]],
    });
});

test("stretch an overnight end", () => {
    // from Wednesday 22:00 to Thursday 02:00, each day's column a hundred pixels wide and 48 an hour
    const { container, changes } = drawCalendar(
        "en-GB",
        "2026-11-18",
        [
            {
                key: "night",
                title: "Night",
                start: zurich("2026-11-18", "22:00"),
                end: zurich("2026-11-19", "02:00"),
            },
        ],
        "week",
    );
    for (const [index, column] of [
        ...container.querySelectorAll<HTMLElement>("[data-slot=event-calendar-column]"),
    ].entries()) {
        column.getBoundingClientRect = () => new DOMRect(index * 100, 0, 100, 24 * 48);
    }
    const handle = container.querySelector<HTMLElement>("[data-slot=event-calendar-resize-end]");
    if (handle === null) {
        throw new TypeError("the end handle did not render");
    }

    // press Thursday's handle at two, then pull it to three
    for (const [type, y] of [
        ["pointerdown", 2 * 48],
        ["pointermove", 2 * 48 + 12],
        ["pointermove", 3 * 48],
        ["pointerup", 3 * 48],
    ] as const) {
        handle.dispatchEvent(
            new PointerEvent(type, {
                bubbles: true,
                cancelable: true,
                clientX: 350,
                clientY: y,
                pointerId: 5,
                width: 1,
                height: 1,
            }),
        );
        flush();
    }

    expect(changes.map(wall)).toEqual(["2026-11-18 22:00-03:00"]);
});

test("change all repeats from a move", () => {
    // a daily meeting from Monday, Wednesday's dragged from nine to four and made longer
    const series: CalendarEvent = {
        key: "sync",
        title: "Sync",
        start: zurich("2026-11-16", "09:00"),
        end: zurich("2026-11-16", "10:00"),
        repeat: repeating({ frequency: "daily" }),
    };
    const repeat = CalendarEvent.repeatOn(series, "2026-11-18", ZONE);
    const moved: CalendarEvent = {
        ...repeat,
        start: zurich("2026-11-18", "16:00"),
        end: zurich("2026-11-18", "17:30"),
    };
    const change = new CalendarRepeatChange(series, "2026-11-18", repeat, moved, ZONE);
    const all = change.all();
    const first = new CalendarRepeatChange(series, "2026-11-16", series, series, ZONE);
    const removal = new CalendarRepeatRemoval(series, "2026-11-16", ZONE);
    const refusals = [() => first.following("next"), () => removal.following()].map((refuse) => {
        try {
            return refuse();
        } catch (error) {
            return error;
        }
    });

    expect({
        all: [wall(all), all.repeat],
        isFirst: [change.isFirst, first.isFirst, removal.isFirst],
        kind: [change.kind, first.kind],
        refusals,
    }).toEqual({
        // the series moves to four, as long as Wednesday's repeat
        all: ["2026-11-16 16:00-17:30", repeating({ frequency: "daily" })],
        isFirst: [false, true, true],
        kind: ["resize", "edit"],
        refusals: [
            new TypeError("calendar repeat '2026-11-16' is its series' first"),
            new TypeError("calendar repeat '2026-11-16' is its series' first"),
        ],
    });
});

test("change all repeats between times and whole days", () => {
    // a daily meeting from Monday, Wednesday's made to take Thursday and Friday
    const timed: CalendarEvent = {
        key: "sync",
        title: "Sync",
        start: zurich("2026-11-16", "09:00"),
        end: zurich("2026-11-16", "10:00"),
        repeat: repeating({ frequency: "daily" }),
    };
    const repeat = CalendarEvent.repeatOn(timed, "2026-11-18", ZONE);
    const days: CalendarEvent = {
        key: "sync",
        title: "Sync",
        start: "2026-11-19",
        end: "2026-11-20",
    };
    const daily = new CalendarRepeatChange(timed, "2026-11-18", repeat, days, ZONE).all();

    // whole days from Monday, Wednesday's made an hour at nine
    const { start: _start, end: _end, ...rest } = timed;
    const whole: CalendarEvent = { ...rest, start: "2026-11-16", end: "2026-11-16" };
    const day = CalendarEvent.repeatOn(whole, "2026-11-18", ZONE);
    const hourly = new CalendarRepeatChange(whole, "2026-11-18", day, repeat, ZONE).all();

    // the first follows the repeat's day later, the second starts where it did
    expect({ daily, hourly: [wall(hourly), hourly.repeat] }).toEqual({
        daily: {
            ...days,
            start: "2026-11-17",
            end: "2026-11-18",
            repeat: repeating({ frequency: "daily" }),
        },
        hourly: ["2026-11-16 09:00-10:00", repeating({ frequency: "daily" })],
    });
});

test("skip shading in select all", () => {
    // a meeting at work, a lunch at home, and shading for an offsite, everything selected
    const removed: CalendarEvent[] = [];
    const [hidden, setHidden] = createSignal<readonly string[]>([]);
    const { container } = drawCalendar(
        "en-GB",
        "2026-11-18",
        [
            {
                key: "meeting",
                title: "Meeting",
                source: "work",
                start: zurich("2026-11-18", "09:00"),
                end: zurich("2026-11-18", "10:00"),
            },
            {
                key: "lunch",
                title: "Lunch",
                source: "home",
                start: zurich("2026-11-18", "12:00"),
                end: zurich("2026-11-18", "13:00"),
            },
            {
                key: "offsite",
                title: "Offsite",
                display: "background",
                start: zurich("2026-11-18", "14:00"),
                end: zurich("2026-11-18", "17:00"),
            },
        ],
        "day",
        {
            sources: [
                { key: "work", label: "Work" },
                { key: "home", label: "Home" },
            ],
            get hiddenSources() {
                return hidden();
            },
            onEventRemove: (event) => removed.push(event),
        },
    );
    const root = container.querySelector<HTMLElement>("[data-slot=event-calendar]");
    const selected = () =>
        [
            ...container.querySelectorAll<HTMLElement>(
                "[data-slot=event-calendar-event][data-selected]",
            ),
        ].length;
    root?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    flush();
    const all = selected();

    // hide the home calendar, then delete the selection
    setHidden(["home"]);
    flush();
    root?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }),
    );
    flush();

    expect({ all, removed: removed.map((event) => event.key) }).toEqual({
        all: 2,
        removed: ["meeting"],
    });
});

/** Read a meeting on Wednesday morning by its key. */
function meetingOf(key: string): CalendarEvent {
    return {
        key,
        title: key,
        start: zurich("2026-11-18", "09:00"),
        end: zurich("2026-11-18", "10:00"),
    };
}

test("land drops in their calendar", () => {
    // two weeks side by side under one provider, a meeting in each, the first one's moved a day on
    const changes: string[] = [];
    const { container } = render(() => (
        <LocaleContext
            value={() => Localization.of(Locale.parse("en-GB"), [], { timeZone: "UTC" })}
        >
            <DragProvider>
                <For each={["first", "second"]}>
                    {(key) => (
                        <EventCalendar
                            status="complete"
                            events={[meetingOf(key)]}
                            defaultDate="2026-11-18"
                            defaultView="week"
                            timeZone={ZONE}
                            onEventChange={(change) => changes.push(`${key}: ${wall(change)}`)}
                        >
                            <EventCalendarBody>
                                <EventCalendarTime />
                            </EventCalendarBody>
                        </EventCalendar>
                    )}
                </For>
            </DragProvider>
        </LocaleContext>
    ));
    container.querySelector<HTMLElement>("[data-slot=event-calendar-event]")?.focus();
    for (const key of [" ", "ArrowRight", " "]) {
        press(container, key);
    }

    expect(changes).toEqual(["first: 2026-11-19 09:00-10:00"]);
});

test("move a weekday series", () => {
    // a Monday, Wednesday and Friday standup, Wednesday's moved to Thursday
    const series: CalendarEvent = {
        key: "standup",
        title: "Standup",
        start: zurich("2026-11-16", "09:00"),
        end: zurich("2026-11-16", "09:15"),
        repeat: repeating({ frequency: "weekly", byDay: [{ day: 1 }, { day: 3 }, { day: 5 }] }),
    };
    const repeat = CalendarEvent.repeatOn(series, "2026-11-18", ZONE);
    const moved = CalendarEvent.shift(repeat, 24 * 60, ZONE);
    const all = new CalendarRepeatChange(series, "2026-11-18", repeat, moved, ZONE).all();

    expect([wall(all), all.repeat]).toEqual([
        "2026-11-17 09:00-09:15",
        repeating({ frequency: "weekly", byDay: [{ day: 1 }, { day: 4 }, { day: 5 }] }),
    ]);
});

test("follow a repeat across zones", () => {
    // a Monday breakfast at eight in Tokyo, shown on Sundays in Los Angeles, one moved an hour later
    const series: CalendarEvent = {
        key: "breakfast",
        title: "Breakfast",
        timeZone: "Asia/Tokyo",
        start: TimeZone.instant("Asia/Tokyo", "2026-11-02", "08:00"),
        end: TimeZone.instant("Asia/Tokyo", "2026-11-02", "09:00"),
        repeat: repeating({ frequency: "weekly", byDay: [{ day: 1 }] }),
    };
    const zone = "America/Los_Angeles";
    const repeat = CalendarEvent.repeatOn(series, "2026-11-16", zone);
    const moved = CalendarEvent.shift(repeat, 60, zone);
    const [, continued] = new CalendarRepeatChange(
        series,
        "2026-11-16",
        repeat,
        moved,
        zone,
    ).following("later");
    const dates = CalendarEvent.occurrences(
        continued,
        { from: "2026-11-14", to: "2026-11-30" },
        zone,
    ).map((each) => CalendarEvent.first(each.event, zone));

    expect({ repeat: continued.repeat, dates }).toEqual({
        repeat: repeating({ frequency: "weekly", byDay: [{ day: 1 }] }),
        // tokyo's Mondays, the 16th, 23rd and 30th
        dates: ["2026-11-16", "2026-11-23", "2026-11-30"],
    });
});

test("show far-zone daily repeats", () => {
    // eight in the morning on Kiritimati, which is the morning before in Honolulu
    const event: CalendarEvent = {
        key: "call",
        title: "Call",
        timeZone: "Pacific/Kiritimati",
        start: TimeZone.instant("Pacific/Kiritimati", "2026-11-01", "08:00"),
        end: TimeZone.instant("Pacific/Kiritimati", "2026-11-01", "09:00"),
        repeat: repeating({ frequency: "daily" }),
    };
    const zone = "Pacific/Honolulu";
    const days = CalendarEvent.occurrences(
        event,
        { from: "2026-11-09", to: "2026-11-15" },
        zone,
    ).map((each) => CalendarEvent.span(each.event, zone).start);

    expect(days).toEqual([
        "2026-11-09",
        "2026-11-10",
        "2026-11-11",
        "2026-11-12",
        "2026-11-13",
        "2026-11-14",
        "2026-11-15",
    ]);
});

test("mark the keyboard drop day", () => {
    // a meeting on Wednesday lifted and moved a day on in the month
    const { container } = drawCalendar(
        "en-GB",
        "2026-11-18",
        [
            {
                key: "meeting",
                title: "Meeting",
                start: zurich("2026-11-18", "09:00"),
                end: zurich("2026-11-18", "10:00"),
            },
        ],
        "month",
    );
    container.querySelector<HTMLElement>("[data-slot=event-calendar-event]")?.focus();
    press(container, " ");
    press(container, "ArrowRight");
    const targets = [...container.querySelectorAll<HTMLElement>("[data-target]")].map(
        (cell) => cell.dataset["date"],
    );
    press(container, "Escape");

    expect(targets).toEqual(["2026-11-19"]);
});

test("remove repeats by handler", () => {
    // a daily standup in a calendar that hands removed repeats to a choice alone
    const removals: CalendarRepeatRemoval[] = [];
    const { container } = render(() => (
        <LocaleContext
            value={() => Localization.of(Locale.parse("en-GB"), [], { timeZone: "UTC" })}
        >
            <EventCalendar
                status="complete"
                events={[
                    {
                        key: "standup",
                        title: "Standup",
                        start: zurich("2026-11-16", "09:00"),
                        end: zurich("2026-11-16", "09:15"),
                        repeat: repeating({ frequency: "daily" }),
                    },
                ]}
                defaultDate="2026-11-18"
                defaultView="week"
                timeZone={ZONE}
                onRepeatRemove={(removal) => removals.push(removal)}
            >
                <EventCalendarBody>
                    <EventCalendarTime />
                </EventCalendarBody>
            </EventCalendar>
        </LocaleContext>
    ));
    const chips = [...container.querySelectorAll<HTMLElement>("[data-slot=event-calendar-event]")];

    // delete one repeat, then select two and press Delete, which the calendar cannot hand on
    chips[2]?.focus();
    press(container, "Delete");
    for (const chip of chips.slice(0, 2)) {
        chip.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
        flush();
    }
    chips[0]?.focus();
    press(container, "Delete");
    const later = removals[0]?.following();

    expect({
        removals: removals.map((removal) => removal.recurrenceId),
        repeat: later?.repeat,
    }).toEqual({
        removals: ["2026-11-18"],
        repeat: repeating({ frequency: "daily", until: "2026-11-17" }),
    });
});

test("leave events in place that the person may not move or remove", () => {
    // a holiday that stays, beside a meeting that does not
    const changes: string[] = [];
    const removed: string[] = [];
    const at = { start: zurich("2026-11-18", "09:00"), end: zurich("2026-11-18", "10:00") };
    const { container } = render(() => (
        <LocaleContext
            value={() => Localization.of(Locale.parse("en-GB"), [], { timeZone: "UTC" })}
        >
            <EventCalendar
                status="complete"
                events={[
                    {
                        key: "holiday",
                        title: "Holiday",
                        ...at,
                        isMovable: false,
                        isRemovable: false,
                    },
                    { key: "meeting", title: "Meeting", ...at },
                ]}
                defaultDate="2026-11-18"
                defaultView="day"
                timeZone={ZONE}
                onEventChange={({ key }) => changes.push(key)}
                onEventRemove={({ key }) => removed.push(key)}
            >
                <EventCalendarBody>
                    <EventCalendarTime />
                </EventCalendarBody>
            </EventCalendar>
        </LocaleContext>
    ));

    // move each a step later, then delete it
    for (const chip of container.querySelectorAll<HTMLElement>(
        "[data-slot=event-calendar-event]",
    )) {
        chip.focus();
        for (const key of [" ", "ArrowDown", " ", "Delete"]) {
            press(container, key);
        }
    }

    expect({ changes, removed }).toEqual({ changes: ["meeting"], removed: ["meeting"] });
});
