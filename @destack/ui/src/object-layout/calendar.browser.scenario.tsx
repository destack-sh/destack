import { defineScenario } from "@destack/scenario";
import { createSignal, type JSX, Outlet, Show, useLocation } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { ActionDialog } from "../action/index.ts";
import { sessionRoute, wiki } from "../test/wiki.ts";

/** Four weeks from the first date on. */
const WEEKLY = {
    rules: [{ frequency: "weekly", count: 4 }],
    firstDay: 1,
    added: [],
    skipped: [],
};

/** A space's month: a weekly sync, one called from Tokyo, and weekly days at the office. */
export const objectLayoutCalendarMonth = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "month",
    parameters: {},
    when: [
        { set: { path: "/sessions" } },
        {
            call: "session.create",
            as: "owner",
            input: {
                title: "Team sync",
                when: {
                    kind: "timed",
                    startsAt: Date.UTC(2026, 9, 5, 9),
                    endsAt: Date.UTC(2026, 9, 5, 10),
                    zone: "UTC",
                },
                repeat: WEEKLY,
            },
        },
        {
            call: "session.create",
            as: "owner",
            input: {
                // 08:00 in Tokyo is 01:00 in Zurich, and 00:00 once summer time ends there
                title: "Tokyo call",
                when: {
                    kind: "timed",
                    startsAt: Date.UTC(2026, 9, 6, 23),
                    endsAt: Date.UTC(2026, 9, 6, 23, 30),
                    zone: "Asia/Tokyo",
                },
                repeat: WEEKLY,
            },
        },
        {
            call: "session.create",
            as: "owner",
            input: {
                title: "Office days",
                when: { kind: "days", startsOn: "2026-10-08", endsOn: "2026-10-09" },
                repeat: WEEKLY,
            },
        },
    ],
    then: [{ count: { css: "[data-slot=event-calendar-event]" }, is: 12 }],
});

/** The events of the chosen day. */
const CHOSEN = {
    css: "[data-slot=event-calendar-event]",
    within: { css: "[data-slot=event-calendar-day-list] > [aria-live]" },
};

/** The month on a phone: dots under its dates, and the events of the day a press chooses. */
export const objectLayoutCalendarPhone = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    globals: { device: "phone" },
    name: "phone",
    from: objectLayoutCalendarMonth,
    parameters: {},
    then: [
        { count: CHOSEN, is: 0 },
        {
            text: { css: "[data-slot=event-calendar-day-list] > [aria-live]" },
            is: "Saturday, 10 OctoberNo events",
        },
    ],
    when: [
        {
            click: { role: "button", name: "Monday, 5 October 2026" },
            then: [{ count: CHOSEN, is: 1 }],
        },
        {
            click: { role: "button", name: "Thursday, 8 October 2026" },
            then: [{ count: CHOSEN, is: 1 }],
        },
        {
            click: { role: "button", name: "Saturday, 10 October 2026" },
            then: [{ count: CHOSEN, is: 0 }],
        },
    ],
});

/** The month on a phone while the server has not answered, whose days load. */
export const objectLayoutCalendarWaiting = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    globals: { device: "phone" },
    name: "calendarWaiting",
    parameters: {},
    when: [{ set: { path: "/waiting" } }],
    then: [
        {
            text: { css: "[data-slot=event-calendar-day-list]" },
            is: "Thursday, 1 October",
        },
        { count: { css: "[data-slot=event-calendar-day-list] [data-slot=loader]" }, is: 1 },
    ],
});

/** The month on a phone gone offline before the calendar opened, whose sessions never arrived. */
export const objectLayoutCalendarOffline = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    globals: { device: "phone" },
    name: "calendarOffline",
    parameters: {},
    render: () => <LateSessions />,
    when: [{ isolate: "device" }, { click: { role: "button", name: "Open the sessions" } }],
    then: [
        {
            text: { css: "[data-slot=event-calendar-day-list] > [aria-live]" },
            is: "Thursday, 1 OctoberThis shows once you are back online.",
        },
    ],
});

/** The sessions' table on a phone, whose rows stand in for its columns. */
export const objectLayoutTablePhone = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    globals: { device: "phone" },
    name: "tablePhone",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        {
            set: { path: "/sessions", query: { layout: "table" } },
            then: [
                { count: { css: "table" }, is: 0 },
                { count: { css: "[data-slot=object-list-item-title]" }, is: 3 },
            ],
        },
    ],
});

/** The sessions' timeline on a phone, whose rows stand in for its bars. */
export const objectLayoutTimelinePhone = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    globals: { device: "phone" },
    name: "timelinePhone",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        {
            set: { path: "/sessions", query: { layout: "timeline" } },
            then: [
                { count: { css: "[data-slot=timeline]" }, is: 0 },
                { count: { css: "[data-slot=object-list-item-title]" }, is: 3 },
            ],
        },
    ],
});

/** The month drawn once by a part in the page. */
export const objectLayoutCalendarPlaced = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "placed",
    parameters: {},
    when: [{ set: { path: "/placed" } }],
    then: [{ count: { css: "[data-slot=event-calendar]" }, is: 1 }],
});

/** Draw the month once while its part changes places, and by default once the part is gone. */
export const objectLayoutCalendarPlace = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "place",
    from: objectLayoutCalendarPlaced,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "aside" },
            then: [
                { count: { css: "[data-slot=event-calendar]" }, is: 1 },
                { count: { css: "aside [data-slot=event-calendar]" }, is: 1 },
            ],
        },
        {
            click: { role: "button", name: "default" },
            then: [
                { count: { css: "[data-slot=event-calendar]" }, is: 1 },
                { count: { css: "aside" }, is: 0 },
            ],
        },
        {
            click: { role: "button", name: "page" },
            then: [{ count: { css: "[data-slot=event-calendar]" }, is: 1 }],
        },
    ],
});

/** Find the events shown on a day of the month. */
const eventsOn = (date: string) => ({
    css: "[data-slot=event-calendar-event]",
    within: { css: `[role=gridcell]:has([data-date="${date}"])` },
});

/** Drag the repeat of a date onto another day, which asks how many repeats move. */
const drag = (from: string, to: string) =>
    [
        { pointerMove: { css: `[data-event$="@${from}"]` } },
        { pointerDown: {} },
        { pointerMove: { css: `[data-slot=event-calendar-day][data-date="${to}"]` } },
        { pointerUp: {} },
    ] as const;

/** Move one weekly sync to Tuesday, which leaves the others on Mondays. */
export const objectLayoutCalendarMoveOne = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "moveOne",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        ...drag("2026-10-12", "2026-10-13"),
        {
            focus: { role: "button", name: "This one" },
            then: [
                { text: { css: "[data-slot=dialog-title]" }, is: "Move “Team sync”?" },
                {
                    text: { css: "[data-slot=dialog-description]" },
                    is: "Mon, 12 Oct, 11:00–12:00 → Tue, 13 Oct, 11:00–12:00",
                },
            ],
        },
        {
            click: { role: "button", name: "This one" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-05"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-12"), is: [] },
        { texts: eventsOn("2026-10-13"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-19"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-26"), is: ["10:00Team sync"] },
    ],
});

/** Move a weekly sync and the later ones to Tuesday, which leaves the earlier ones. */
export const objectLayoutCalendarMoveFollowing = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "moveFollowing",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        ...drag("2026-10-19", "2026-10-20"),
        {
            click: { role: "button", name: "This and following" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-12"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-19"), is: [] },
        { texts: eventsOn("2026-10-20"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-26"), is: [] },
        { texts: eventsOn("2026-10-27"), is: ["10:00Team sync"] },
    ],
});

/** Move every call from Tokyo a day later, which keeps its hour there. */
export const objectLayoutCalendarMoveAll = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "moveAll",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        ...drag("2026-10-14", "2026-10-15"),
        {
            click: { role: "button", name: "All" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-07"), is: [] },
        { texts: eventsOn("2026-10-08"), is: ["Office days", "1:00Tokyo call"] },
        { texts: eventsOn("2026-10-15"), is: ["Office days", "1:00Tokyo call"] },
        { texts: eventsOn("2026-10-29"), is: ["Office days", "0:00Tokyo call"] },
    ],
});

/** Move one pair of office days a day earlier, both days together. */
export const objectLayoutCalendarMoveDays = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "moveDays",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        ...drag("2026-10-15", "2026-10-14"),
        {
            click: { role: "button", name: "This one" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-08"), is: ["Office days"] },
        { texts: eventsOn("2026-10-14"), is: ["Office days", "1:00Tokyo call"] },
        { texts: eventsOn("2026-10-15"), is: [] },
        { texts: eventsOn("2026-10-22"), is: ["Office days"] },
    ],
});

/** Sweep a new session backwards over eight days, which asks for the title alone. */
export const objectLayoutCalendarSweep = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "sweep",
    parameters: {},
    render: () => (
        <>
            <LateSessions />
            <ActionDialog />
        </>
    ),
    when: [
        { click: { role: "button", name: "Open the sessions" } },
        { pointerMove: { css: '[data-slot=event-calendar-day][data-date="2026-10-20"]' } },
        { pointerDown: {} },
        { pointerMove: { css: '[data-slot=event-calendar-day][data-date="2026-10-13"]' } },
        { pointerUp: {}, then: [{ count: { role: "dialog" }, is: 1 }] },
        { fill: { role: "textbox", within: { role: "dialog" } }, value: "Conference" },
        { press: "Enter", then: [{ count: { role: "dialog" }, is: 0 }] },
    ],
    then: [
        { texts: eventsOn("2026-10-13"), is: ["Conference"] },
        { texts: eventsOn("2026-10-19"), is: ["Conference"] },
    ],
});

/** Press Delete on the repeat of a date, which asks how many repeats go. */
const remove = (date: string) =>
    [{ focus: { css: `[data-event$="@${date}"]` } }, { press: "Delete" }] as const;

/** Delete one weekly sync, which leaves the others. */
export const objectLayoutCalendarDeleteOne = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "deleteOne",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        ...remove("2026-10-12"),
        {
            focus: { role: "button", name: "This one" },
            then: [
                { text: { css: "[data-slot=dialog-title]" }, is: "Delete “Team sync”?" },
                {
                    text: { css: "[data-slot=dialog-description]" },
                    is: "Mon, 12 Oct, 11:00–12:00",
                },
            ],
        },
        {
            click: { role: "button", name: "This one" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-05"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-12"), is: [] },
        { texts: eventsOn("2026-10-19"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-26"), is: ["10:00Team sync"] },
    ],
});

/** Delete a weekly sync and the later ones, which leaves the earlier ones. */
export const objectLayoutCalendarDeleteFollowing = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "deleteFollowing",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        ...remove("2026-10-19"),
        {
            click: { role: "button", name: "This and following" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-05"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-12"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-19"), is: [] },
        { texts: eventsOn("2026-10-26"), is: [] },
    ],
});

/** Delete every weekly sync, which deletes the session. */
export const objectLayoutCalendarDeleteAll = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "deleteAll",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        ...remove("2026-10-12"),
        {
            click: { role: "button", name: "All" },
            then: [{ count: { role: "alertdialog", name: "Delete “Team sync”?" }, is: 1 }],
        },
        {
            click: { role: "button", name: "Delete" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-05"), is: [] },
        { texts: eventsOn("2026-10-12"), is: [] },
        { texts: eventsOn("2026-10-26"), is: [] },
    ],
});

/** Delete an event that happens once by its key. */
export const objectLayoutCalendarDeleteOnce = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "deleteOnce",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        {
            call: "session.create",
            as: "owner",
            input: {
                title: "Kickoff",
                when: { kind: "days", startsOn: "2026-10-18", endsOn: "2026-10-18" },
            },
            then: [{ texts: eventsOn("2026-10-18"), is: ["Kickoff"] }],
        },
        { focus: eventsOn("2026-10-18") },
        {
            press: "Delete",
            then: [{ count: { role: "alertdialog", name: "Delete “Kickoff”?" }, is: 1 }],
        },
        { click: { role: "button", name: "Delete" } },
        { wait: 500, then: [{ texts: eventsOn("2026-10-18"), is: [] }] },
    ],
});

/** Retitle the sync of a date in its card, which asks which dates it means as the card closes. */
const retitle = (date: string) =>
    [
        { click: { css: `[data-event$="@${date}"]` } },
        { click: { role: "textbox", name: "Title", within: { role: "dialog" } } },
        { press: "End" },
        { compose: [" in Bern"] },
        // leave the title, then the card
        { press: "Escape" },
        { press: "Escape" },
    ] as const;

/** Retitle one weekly sync from its card, which leaves the others. */
export const objectLayoutCalendarEditOne = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "editOne",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        ...retitle("2026-10-12"),
        {
            focus: { role: "button", name: "This one" },
            then: [
                { text: { css: "[data-slot=dialog-title]" }, is: "Change “Team sync”?" },
                {
                    text: { css: "[data-slot=dialog-description]" },
                    is: "Mon, 12 Oct, 11:00–12:00",
                },
            ],
        },
        {
            click: { role: "button", name: "This one" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-05"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-12"), is: ["11:00Team sync in Bern"] },
        { texts: eventsOn("2026-10-19"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-26"), is: ["10:00Team sync"] },
    ],
});

/** Retitle a weekly sync and the later ones from its card, which leaves the earlier ones. */
export const objectLayoutCalendarEditFollowing = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "editFollowing",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        ...retitle("2026-10-19"),
        {
            click: { role: "button", name: "This and following" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-05"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-12"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-19"), is: ["11:00Team sync in Bern"] },
        { texts: eventsOn("2026-10-26"), is: ["10:00Team sync in Bern"] },
    ],
});

/** Retitle every weekly sync from the card of one, which moves none. */
export const objectLayoutCalendarEditAll = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "editAll",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        ...retitle("2026-10-12"),
        {
            click: { role: "button", name: "All" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-05"), is: ["11:00Team sync in Bern"] },
        { texts: eventsOn("2026-10-12"), is: ["11:00Team sync in Bern"] },
        { texts: eventsOn("2026-10-26"), is: ["10:00Team sync in Bern"] },
    ],
});

/** Retitle a weekly sync, then leave every date as it was. */
export const objectLayoutCalendarEditNone = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "editNone",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        ...retitle("2026-10-12"),
        { focus: { role: "button", name: "This one" } },
        { press: "Escape", then: [{ count: { role: "dialog" }, is: 0 }] },
    ],
    then: [
        { texts: eventsOn("2026-10-05"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-12"), is: ["11:00Team sync"] },
    ],
});

/** Delete one weekly sync from its card's menu, which asks which dates it means. */
export const objectLayoutCalendarDeleteCard = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "deleteCard",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        { click: { css: `[data-event$="@2026-10-12"]` } },
        { click: { role: "button", name: "More actions", within: { role: "dialog" } } },
        { click: { role: "menuitem", name: "Delete" } },
        {
            click: { role: "button", name: "This one" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-05"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-12"), is: [] },
        { texts: eventsOn("2026-10-19"), is: ["11:00Team sync"] },
    ],
});

/** Give one weekly sync the whole day from its card, then choose every date. */
export const objectLayoutCalendarEditTime = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "editTime",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        { click: { css: `[data-event$="@2026-10-12"]` } },
        { click: { role: "switch", name: "All day", within: { role: "dialog" } } },
        { press: "Escape" },
        {
            click: { role: "button", name: "All" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-05"), is: ["Team sync"] },
        { texts: eventsOn("2026-10-12"), is: ["Team sync"] },
        { texts: eventsOn("2026-10-26"), is: ["Team sync"] },
    ],
});

/** Give one weekly sync the whole day from its card, which leaves the others at their time. */
export const objectLayoutCalendarEditTimeOne = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "editTimeOne",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        { click: { css: `[data-event$="@2026-10-12"]` } },
        { click: { role: "switch", name: "All day", within: { role: "dialog" } } },
        { press: "Escape" },
        {
            click: { role: "button", name: "This one" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-05"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-12"), is: ["Team sync"] },
        { texts: eventsOn("2026-10-19"), is: ["11:00Team sync"] },
    ],
});

/** Render the wiki's sessions once a press opens them. */
function LateSessions(): JSX.Element {
    // move to the sessions as they open
    const [, navigate] = useLocation(wiki);
    const [isOpen, setOpen] = createSignal(false);
    const open = () => {
        navigate({ route: sessionRoute, parameters: {} });
        setOpen(true);
    };

    return (
        <Show
            when={isOpen()}
            fallback={
                <button type="button" onClick={open}>
                    Open the sessions
                </button>
            }
        >
            <Outlet view={wiki} />
        </Show>
    );
}

/** The menus of a repeat and of a session that happens once. */
export const objectLayoutCalendarMenu = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "menu",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        {
            call: "session.create",
            as: "owner",
            input: {
                title: "Kickoff",
                when: { kind: "days", startsOn: "2026-10-14", endsOn: "2026-10-14" },
            },
            then: [{ count: { css: "[data-slot=event-calendar-event]" }, is: 13 }],
        },
        {
            click: { css: '[data-event$="@2026-10-12"]' },
            button: "secondary",
            then: [
                { count: { role: "menuitem" }, is: 6 },
                { count: { role: "menuitem", name: "Change repeat" }, is: 1 },
                { count: { role: "menuitem", name: "Delete" }, is: 1 },
            ],
        },
        { press: "Escape", then: [{ count: { role: "menu" }, is: 0 }] },
        {
            click: { text: "Kickoff" },
            button: "secondary",
            then: [
                { count: { role: "menuitem" }, is: 6 },
                { count: { role: "menuitem", name: "Change repeat" }, is: 1 },
                { count: { role: "menuitem", name: "Delete" }, is: 1 },
            ],
        },
    ],
});
