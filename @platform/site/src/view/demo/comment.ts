import { type Message, t } from "@destack/locale";
import type { Demo } from "./demo";
import type { Form } from "./scene";

/** A comment on something the demo shows. */
export type Note = {
    /** The element it is on. */
    readonly target: string;
    /** Your messages, the comment first, their bold words between double asterisks. */
    readonly says: readonly Message[];
    /** How many people reacted, by emoji, each emoji with one meaning. */
    readonly reactions: Readonly<Record<string, number>>;
};

/** Comment on an element, in one message or some in a row. */
const note = (
    target: string,
    says: Message | readonly Message[],
    reactions: Note["reactions"] = {},
): Note => ({ target, says: [says].flat(), reactions });

/** The button of the timer, the phone's where one stands beside the browser. */
const TIMER =
    '[data-component="Phone"] [data-note="timer"] > button, body:not(:has([data-component="Phone"])) [data-note="timer"] > button';

/** Find an element of an app that stands alone, as a second one leaves its list covered. */
const inOnlyApp = (target: string) => `section:not(:has([data-note="second-window"])) ${target}`;

/** The task as the calendar beside shows it, else its status. */
const DUE_DAY = `[data-note="second-window"] [data-event="TASK-12"], ${inOnlyApp('[data-note="status"]')}`;

/** The note on the activity of an object in an app of your own. */
const BUILT_IN = note('[data-note="activity"]', t`comment on **anything** in your own apps too`, {
    "🔥": 6,
    "🙏": 3,
});

/** Find an app's tile on a phone: the one drawn, else the reader's own, which has no rail. */
const tileOnPhone = (app: string) =>
    `[data-component="Phone"] [data-tile="${app}"], section:has([data-note="apps-bar"]):not(:has([data-component="Phone"])) [data-tile="${app}"]`;

/** The tiles of your own apps in a window, where they stand in one row. */
const OWN_TILES = `section:not(:has([data-component="Phone"], [data-note="apps-bar"])) [data-note="own-tiles"]`;

/** The notes on each app, view and overlay, the most telling first. */
const PLACES: Readonly<Record<string, readonly Note[]>> = {
    Home: [
        note(
            '[data-note="standard-apps"], [data-note="apps-bar"]',
            [
                t`forget Notion, Linear, Vercel, Supabase and all their **limits**`,
                t`everything runs in **one** system now, with unlimited MCP, API and CLI`,
            ],
            { "❤️": 14, "🙏": 8, "🔥": 3 },
        ),
        note(
            `${OWN_TILES}, ${tileOnPhone("Time")}`,
            [
                t`like Claude Artifacts or ChatGPT Sites`,
                t`but **production ready**! real DB, login, sync, backups`,
                t`… and fully **yours**, open source, no lock in`,
            ],
            { "❤️": 7, "🔥": 4 },
        ),
        note(
            `[data-note="recent"], ${tileOnPhone("Mail")}`,
            [t`every app shares **one** database`, t`one account, one search, one everything`],
            { "🙏": 9, "❤️": 4 },
        ),
        note(
            '[data-tile="Canvas"]',
            [
                t`**change** any app in any way, a little or a lot`,
                t`just ask your agent, or edit the source yourself`,
            ],
            {
                "😮": 11,
                "🔥": 6,
            },
        ),
    ],
    standards: [
        note(
            '[data-note="object"]',
            [
                t`every object in every app works the **same** way`,
                t`open, link, comment, share, undo, …`,
            ],
            {
                "💯": 9,
                "❤️": 5,
            },
        ),
        note('[data-note="activity"]', t`links, comments, history… built **once**, for every app`, {
            "🔥": 7,
            "🙏": 3,
        }),
        note(
            '[data-note="own-apps"]',
            t`your **own** apps get links, comments and history too, no extra work`,
            {
                "😮": 8,
                "🔥": 4,
            },
        ),
        note('[data-note="following"]', t`follow and share **anything** across any app`, {
            "❤️": 3,
        }),
    ],
    "Home/inbox": [
        note('[data-notice="TASK-6"] [data-chip]', t`**one** inbox for every app, ours and yours`, {
            "🙏": 8,
            "❤️": 3,
        }),
        note('[data-note="approve"]', t`approve here and the task is done **everywhere**`, {
            "⚡": 3,
        }),
        note(
            '[data-notice="mail-check"] [data-chip]',
            t`hand **anything** in here to an agent, like this failed check`,
            { "🔥": 4 },
        ),
    ],
    "Home/history": [
        note(
            '[data-note="view-history"], [data-note="history"] > :first-child > span',
            t`**every** change in every app, by people and agents`,
            {
                "💯": 7,
                "❤️": 2,
            },
        ),
        note(
            '[data-change="TASK-5"] [data-chip]',
            t`see exactly what your **agents** changed, and when`,
            { "💯": 5 },
        ),
        note(
            '[data-change="TASK-4"] [data-chip]',
            t`see and **undo** any change, now or later, across any app`,
            {
                "💯": 8,
                "🙏": 6,
            },
        ),
        note(
            '[data-app="Settings"], [data-bar="Settings"]',
            [
                t`one complete backup with **all** your data across **all** apps`,
                t`download everything, restore anywhere`,
            ],
            { "💯": 9, "🙏": 4 },
        ),
    ],
    search: [
        note(
            '[data-note="search"] [data-slot="command-group"]',
            t`**one** search in and across every app, ours and yours`,
            { "🙏": 7, "❤️": 3 },
        ),
        note(
            '[data-note="search-links"]',
            t`connect and link **both** ways, literally everywhere`,
            { "🔗": 5, "😮": 2 },
        ),
        note(
            '[data-note="search-filter"]',
            t`search by **type**, including the types from your own apps`,
            { "💯": 2 },
        ),
        note(
            '[data-note="search"] [data-slot="command-hint"]',
            t`naturally, **every** button in every app is also an action / shortcut`,
            { "🔥": 5, "😮": 2 },
        ),
    ],
    create: [
        note('[data-note="subject"]', t`create **anything** from anywhere, in any app`, {
            "❤️": 3,
        }),
        note('[data-note="chips"]', t`**link** anything right away: an email, a page, an event`, {
            "🔗": 2,
        }),
    ],
    Pages: [
        note(
            '[contenteditable] [data-chip^="TASK-"]',
            [t`a **live** task right in the page`, t`tick the box and the task is done everywhere`],
            { "⚡": 5, "😮": 2 },
        ),
        note('[data-note="people"]', t`people and agents edit the same page, **live**`, {
            "😮": 7,
            "⚡": 3,
        }),
        note('[data-note="own-apps"]', t`your own apps can use **any** page, task or email too`, {
            "🔥": 4,
        }),
        note(
            '[data-note="backlinks"]',
            t`links go **both** ways, so you see everything that links here`,
            { "🔗": 4 },
        ),
    ],
    Tasks: [
        note(
            '[data-note="links"] [data-chip]',
            t`everything shares **one** database so you can just.. link directly`,
            { "🔗": 6, "❤️": 3 },
        ),
        note(DUE_DAY, t`change anything anywhere and it will update **everywhere** (live)`, {
            "⚡": 9,
            "❤️": 4,
        }),
        note('[data-note="activity"]', t`discuss a task with people **and** agents, right here`, {
            "💯": 4,
        }),
        note(
            '[data-note="view-project-website"]',
            [
                t`**one** project across all your apps`,
                t`tasks, pages, emails, hours, all in one place`,
            ],
            {
                "🙏": 3,
            },
        ),
        note(
            inOnlyApp('[data-object="TASK-5"]'),
            t`Claude works on this task and updates the **status** itself`,
            { "😮": 6, "🔥": 2 },
        ),
        note(
            inOnlyApp('[data-note="display"]'),
            [
                t`add **any** view you need, wherever you need it`,
                t`a board, a chart, a map, just ask your agent`,
            ],
            {
                "😮": 8,
                "🔥": 5,
            },
        ),
    ],
    Mail: [
        note('[data-note="summary"]', t`your agent added these summaries to **Mail** itself`, {
            "😮": 9,
            "🔥": 5,
        }),
        note('[data-note="plan"]', t`turn an email into a task and they stay **linked**`, {
            "🙏": 4,
        }),
        note('[data-note="reply"]', t`your agent writes the **draft**, you press send`, {
            "❤️": 4,
        }),
        note('[data-note="activity"]', t`talk about an email with your **team**, right here`, {
            "🙏": 5,
            "❤️": 2,
        }),
        note(
            '[data-note="view-mailbox"]',
            [
                t`your mail is in the **shared** database too`,
                t`… so your other apps and agents can use your mail`,
            ],
            { "💯": 4 },
        ),
        note(
            '[data-tag="website"]',
            [t`the **same** tags work in every app`, t`tag once, find **everything**`],
            { "🙏": 3 },
        ),
        note(
            '[data-object="mail-planet"]',
            t`link an email to a task, a page, a canvas, or **whatever**`,
            { "🔗": 4 },
        ),
    ],
    Calendar: [
        note('[data-event="TASK-6"]', t`move a task here and its due date updates **everywhere**`, {
            "⚡": 4,
        }),
        note('[data-source="workouts"]', t`**any** app can add to your calendar, even your own`, {
            "🔥": 5,
        }),
        note(
            '[data-event="german"]',
            t`**every** event links to its task, page or person, in any app`,
            {
                "🔗": 2,
            },
        ),
    ],
    Canvas: [
        note('[data-note="people"]', t`people and agents draw on the **same** canvas, live`, {
            "😮": 8,
            "❤️": 4,
        }),
        note(
            '[data-note="card"]',
            [t`**live** objects everywhere`, t`change the status, and everything syncs!`],
            { "⚡": 7, "😮": 4 },
        ),
        note(
            '[data-note="tools"] [role="toolbar"]',
            t`agents get the same **unlimited** tools: MCP, CLI, the works`,
            { "🔥": 5 },
        ),
        note(
            '[data-note="view-emblems"]',
            [t`share **only** what you want`, t`one app, one page, or just this canvas`],
            { "💯": 4 },
        ),
    ],
    Contacts: [
        note(
            '[data-object="claude"]',
            t`agents are contacts like everyone else, with their own **access**`,
            { "💯": 5, "😮": 2 },
        ),
        note(
            '[data-object="florian"]',
            t`**everything** about a person in one place: tasks, emails, events`,
            { "❤️": 3 },
        ),
    ],
    Time: [
        note(
            '[data-note="own-apps"], [data-note="timer"]',
            [
                t`build your **own** apps and they'll fit right in`,
                t`same system, same feel, same everything`,
            ],
            { "❤️": 12, "🔥": 7, "😮": 3 },
        ),
        note(
            TIMER,
            [t`link your own apps to **any** other app, live`, t`this timer runs on a real task!`],
            {
                "🔗": 5,
                "⚡": 3,
            },
        ),
        note(
            '[data-note="address"]',
            [
                t`get your apps out of **localhost**`,
                t`no hosting, no setup, **online** right away!`,
            ],
            {
                "🙏": 9,
                "😮": 4,
            },
        ),
        note(
            '[data-note="planned"]',
            [
                t`your **calendar** shows up in your own apps too`,
                t`one click and the event is tracked`,
            ],
            {
                "🔗": 4,
            },
        ),
        BUILT_IN,
    ],
    Workouts: [
        note(
            '[data-note="own-apps"]',
            [
                t`login, data and access are already **built in**`,
                t`your agent only builds the app itself`,
            ],
            { "🙏": 8, "💯": 5 },
        ),
        note(
            '[data-note="progress"]',
            [t`add **any** chart you need`, t`just ask your agent, all your data is already here`],
            {
                "😮": 6,
            },
        ),
        note('[data-note="session"]', t`every workout you plan is in your **calendar** too`, {
            "⚡": 3,
        }),
        BUILT_IN,
    ],
    Books: [
        note(
            '[data-note="own-apps"]',
            [
                t`**describe** any app to your agent`,
                t`… and the app shows up right here, ready to use`,
            ],
            {
                "😮": 10,
                "🔥": 4,
            },
        ),
        note(
            '[data-object="book-1"]',
            [
                t`start small, **change** your app as you go`,
                t`your data stays, and you can undo any change`,
            ],
            {
                "🔥": 5,
            },
        ),
        note(
            '[data-note="advisor"]',
            [t`invite **anyone** into your own apps`, t`share the whole app, or just one book`],
            {
                "❤️": 6,
            },
        ),
        BUILT_IN,
    ],
    "Settings/look": [
        note(
            '[data-note="theme"] [role="radiogroup"]',
            t`pick one theme and **every** app follows, live`,
            { "❤️": 6, "⚡": 2 },
        ),
        note('[data-note="own-apps"]', t`your own apps get your theme too, **out of the box**`, {
            "❤️": 3,
        }),
        note('[data-app="Settings"]', t`**one** account for every app you use or build`, {
            "🙏": 6,
        }),
    ],
    "Settings/connections": [
        note(
            '[data-connection="google"] [data-slot="item-title"]',
            [
                t`connect Google **once** for every app`,
                t`your mail and calendar show up everywhere`,
            ],
            { "🙏": 7 },
        ),
        note(
            '[data-connection="feed"]',
            t`bring in **any** calendar and link its events to everything`,
            { "🔗": 2 },
        ),
        note('[data-note="standard-apps"]', t`**you** decide which apps and agents get access`, {
            "💯": 6,
        }),
    ],
    "Settings/backups": [
        note(
            '[data-component="SitePage"] [data-slot="item-title"]',
            [
                t`one complete backup with **all** your data across **all** apps`,
                t`download everything, restore anywhere`,
            ],
            { "💯": 9, "🙏": 4 },
        ),
        note(
            '[data-note="view-hosting"]',
            t`run everything **anywhere**: your laptop, your server, our cloud`,
            { "🔥": 8, "💯": 5 },
        ),
        note('[data-note="restore"]', t`**restore** everything, on any machine`, {
            "💯": 5,
        }),
    ],
    "Settings/hosting": [
        note(
            '[data-host="laptop"] [data-slot="item-title"]',
            t`run everything **anywhere**: your laptop, your server, our cloud`,
            { "🔥": 8, "💯": 5 },
        ),
        note(
            '[data-note="view-hosting"], [data-bar="Settings"]',
            t`**everything** is open source, change anything you like`,
            { "❤️": 11, "🔥": 6 },
        ),
    ],
};

/** The notes on what each form adds, before those on the place it shows. */
const FORM_NOTES: Readonly<Record<Form, readonly Note[]>> = {
    browser: [],
    desktop: [],
    apps: [
        note(
            '[data-note="second-window"] [data-event="workout-lower-0"]',
            t`**any** app can add to your calendar, even your own`,
            { "🔥": 5 },
        ),
    ],
    phone: [
        note(
            '[data-component="Phone"] [data-note="apps-bar"]',
            t`**every** app on your phone too, offline and in sync`,
            { "❤️": 7, "⚡": 3 },
        ),
    ],
    terminal: [
        note('[data-note="prompt"]', t`run a command and every app updates, **live**`, { "⚡": 6 }),
        note(
            '[data-note="command"]',
            [
                t`**every** app has a CLI, an API and MCP, ours and yours`,
                t`**unlimited**, on your own compute`,
            ],
            { "🔥": 12, "😮": 5, "💯": 3 },
        ),
    ],
    agent: [
        note(
            '[data-component="Dock"]',
            [
                t`use **any** agent: Claude, ChatGPT, Mistral, or whatever`,
                t`switch anytime, no lock in`,
            ],
            { "🔥": 7, "🙏": 3 },
        ),
        note(
            '[data-note="call"]',
            [
                t`people and agents share the **same** apps`,
                t`same data, same history, same everything`,
            ],
            { "😮": 5 },
        ),
        note('[data-note="built"]', t`**live** right away, on web, desktop and phone`, {
            "🔥": 5,
        }),
        note(
            '[data-note="step"]',
            t`**one** pipeline to build, test and publish any app, big or small`,
            {
                "💯": 5,
                "❤️": 2,
            },
        ),
    ],
};

/** The most notes shown at once, which fit around the app without a crowd. */
export const NOTE_LIMIT = 4;

/** Find the notes on what a form adds and on what the demo shows, the most telling first. */
export function notesOf(demo: Demo): readonly Note[] {
    // read the tour, else the overlay, else the view, else the app
    const { app, view, search, creating } = demo.shot();
    const overlay = search === undefined ? creating && "create" : "search";
    const tour = demo.tour().length > 0 ? "standards" : undefined;
    const place = tour ?? overlay ?? (view === undefined ? app : `${app}/${view}`);

    return [...FORM_NOTES[demo.form()], ...(PLACES[place] ?? PLACES[app] ?? [])];
}
