import { type Message, t } from "@destack/locale";
import type { Author } from "./object";
import type { Demo } from "./demo";
import type { Form } from "./scene";

/** One message of a note. */
export type Say = {
    /** Who says it. */
    readonly author: Author;
    /** What they say, its bold words between double asterisks. */
    readonly text: Message;
};

/** A comment on something the demo shows. */
export type Note = {
    /** The element it is on. */
    readonly target: string;
    /** The messages, the comment first. */
    readonly says: readonly Say[];
    /** How many people reacted, by emoji, each emoji with one meaning. */
    readonly reactions: Readonly<Record<string, number>>;
};

/** Comment on an element as you. */
const note = (target: string, text: Message, reactions: Note["reactions"] = {}): Note => ({
    target,
    says: [{ author: "florian", text }],
    reactions,
});

/** The button of the timer, the phone's where one stands beside the browser. */
const TIMER =
    '[data-component="Phone"] [data-note="timer"] > button, body:not(:has([data-component="Phone"])) [data-note="timer"] > button';

/** Find an element of an app that stands alone, as a second one leaves its list covered. */
const inOnlyApp = (target: string) => `section:not(:has([data-note="second-window"])) ${target}`;

/** The task as the calendar beside shows it, else its status. */
const DUE_DAY = `[data-note="second-window"] [data-event="TASK-12"], ${inOnlyApp('[data-note="status"]')}`;

/** The note on the activity of an object in an app of your own. */
const BUILT_IN = note(
    '[data-note="activity"]',
    t`comments, history and access are already **built in**`,
    { "🔥": 6, "🙏": 3 },
);

/** Find an app's tile on a phone: the one drawn, else the reader's own, which has no rail. */
const tileOnPhone = (app: string) =>
    `[data-component="Phone"] [data-tile="${app}"], section:has([data-note="apps-bar"]):not(:has([data-component="Phone"])) [data-tile="${app}"]`;

/** The notes on each app, view and overlay, the most telling first. */
const PLACES: Readonly<Record<string, readonly Note[]>> = {
    Home: [
        note(
            '[data-note="standard-apps"], [data-note="apps-bar"]',
            t`all your software in **one** system: one database, one account, one search, one everything`,
            { "❤️": 14, "🙏": 8, "🔥": 3 },
        ),
        note(
            `[data-note="recent"], ${tileOnPhone("Mail")}`,
            t`pages, emails and tasks **link** to each other, no integrations needed`,
            { "🙏": 9, "❤️": 4 },
        ),
        note(
            `[data-note="own-apps"], ${tileOnPhone("Time")}`,
            t`your **own** apps get the same look, search, sync, history, everything`,
            { "❤️": 7, "🔥": 4 },
        ),
        note('[data-tile="Canvas"]', t`**change** any app in any way, a little or a lot`, {
            "😮": 11,
            "🔥": 6,
        }),
    ],
    standards: [
        note('[data-note="object"]', t`every object in every app works the **same** way`, {
            "💯": 9,
            "❤️": 5,
        }),
        note(
            '[data-note="activity"]',
            t`links, comments and history: built **once**, for everything`,
            { "🔥": 7, "🙏": 3 },
        ),
        note('[data-note="own-apps"]', t`your own apps get **all** of it too, no extra work`, {
            "😮": 8,
            "🔥": 4,
        }),
        note('[data-note="following"]', t`follow and share **anything** the same way`, {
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
            t`one complete backup with **all** your data across **all** apps`,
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
            t`search by **type**, also the types from your own apps`,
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
        note(
            '[data-note="chips"]',
            t`**link** it to anything right away: an email, a page, an event`,
            { "🔗": 2 },
        ),
    ],
    Pages: [
        note(
            '[contenteditable] [data-chip^="TASK-"]',
            t`a **live** task right in the page: tick it here and it's done everywhere`,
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
        note(
            '[data-note="activity"]',
            t`comments, reactions and history on **every** object, out of the box`,
            { "💯": 4 },
        ),
        note('[data-note="view-project-website"]', t`**one** project object across all your apps`, {
            "🙏": 3,
        }),
        note(
            inOnlyApp('[data-object="TASK-5"]'),
            t`Claude works on this task and updates the **status** itself`,
            { "😮": 6, "🔥": 2 },
        ),
        note(
            inOnlyApp('[data-note="display"]'),
            t`add **any** view you need, wherever you need it`,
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
            t`like everything else, your mail is also in the **shared** database`,
            { "💯": 4 },
        ),
        note('[data-tag="website"]', t`the **same** tags work in every app`, { "🙏": 3 }),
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
        note('[data-event="german"]', t`**every** event links to what it is about, in any app`, {
            "🔗": 2,
        }),
    ],
    Canvas: [
        note('[data-note="people"]', t`Claude draws **live** on the same canvas as you`, {
            "😮": 8,
            "❤️": 4,
        }),
        note(
            '[data-note="card"]',
            t`**live** objects everywhere: change the status, and everything syncs!`,
            { "⚡": 7, "😮": 4 },
        ),
        note(
            '[data-note="tools"] [role="toolbar"]',
            t`agents get the same **unlimited** tools: MCP, CLI, the works`,
            { "🔥": 5 },
        ),
        note(
            '[data-note="view-emblems"]',
            t`share **only** specific apps or objects with people and agents`,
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
            t`build your **own** apps and they'll fit right in: same system, same feel, same everything`,
            { "❤️": 12, "🔥": 7, "😮": 3 },
        ),
        note(
            '[data-note="standard-apps"]',
            t`the standard apps are **open source**, change any of them`,
            { "🔥": 9, "❤️": 4 },
        ),
        note(TIMER, t`your custom apps can **cross-link** to any other apps, live`, {
            "🔗": 5,
            "⚡": 3,
        }),
        BUILT_IN,
    ],
    Workouts: [
        note('[data-note="progress"]', t`add **any** chart you need, just tell your agent`, {
            "😮": 6,
        }),
        note('[data-note="session"]', t`plan a workout and it's in your **calendar** too, live`, {
            "⚡": 3,
        }),
        BUILT_IN,
    ],
    Books: [
        note('[data-note="own-apps"]', t`describe **any** app to your agent and it shows up here`, {
            "😮": 10,
            "🔥": 4,
        }),
        note('[data-object="book-1"]', t`start small, then **change** your app as you go`, {
            "🔥": 5,
        }),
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
            t`connect Google **once** and use it in every app`,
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
            t`one complete backup with **all** your data across **all** apps`,
            { "💯": 9, "🙏": 4 },
        ),
        note(
            '[data-note="view-hosting"]',
            t`run everything **anywhere**: your laptop, your server, our cloud`,
            { "🔥": 8, "💯": 5 },
        ),
        note('[data-note="restore"]', t`**restore** all of it, on any machine`, {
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
            t`**all** of it is open source, change anything you like`,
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
            t`**every** app has a CLI, an API and MCP, ours and yours, unlimited on your own machine`,
            { "🔥": 12, "😮": 5, "💯": 3 },
        ),
    ],
    agent: [
        note(
            '[data-component="Dock"]',
            t`bring **any** agent you like: Claude, ChatGPT, or whatever`,
            { "🔥": 7, "🙏": 3 },
        ),
        note(
            '[data-note="call"]',
            t`people and agents share the **same** apps, the same data, the same everything`,
            { "😮": 5 },
        ),
        note('[data-note="built"]', t`accounts, sync, search and history, all **out of the box**`, {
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
