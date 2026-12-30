import type { IconName } from "@destack/icon";
import { argument, type Message, t } from "@destack/locale";
import type { Hue } from "@destack/style";
import type { Author } from "./object";
import type { Form, Shot } from "./scene";

/** An object or a type of objects in a note: its icon, hue and label. */
export type Mention = {
    /** The icon. */
    readonly icon: IconName;
    /** The hue of the icon. */
    readonly hue: Hue;
    /** The label. */
    readonly label: Message;
    /** The identifier of the object it opens, none for a type. */
    readonly object?: string;
};

/** One message of a note. */
export type Say = {
    /** Who says it. */
    readonly author: Author;
    /** What they say, its mentions as arguments and its bold words between double asterisks. */
    readonly text: Message;
};

/** A comment on something the demo shows. */
export type Note = {
    /** The element it is on. */
    readonly target: string;
    /** The messages, the comment first. */
    readonly says: readonly Say[];
    /** How many people reacted, by emoji. */
    readonly reactions: Readonly<Record<string, number>>;
};

/** What the notes mention, by the argument in their text. */
export const mentions: Readonly<Record<string, Mention>> = {
    essay: {
        icon: "file-text",
        hue: "yellow",
        label: t.context("label")`essay`,
        object: "essay",
    },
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

/** The note on the activity of an object in an app of your own. */
const ENGINE = note(
    '[data-note="activity"]',
    t`comments, history and permissions are already **built in**`,
    { "⚙️": 6 },
);

/** The notes on each app, view and overlay, the most telling first. */
const PLACES: Readonly<Record<string, readonly Note[]>> = {
    Home: [
        note(
            '[data-note="standard-apps"], [data-note="apps-bar"]',
            t`**all** your apps in one place, on one open-source engine`,
            { "🪐": 7 },
        ),
        note('[data-note="inbox"]', t`what needs you, from **every** app`, { "📬": 4 }),
        note('[data-note="own-apps"]', t`the apps you build **yourself** go here`, { "🧱": 5 }),
        note('[data-note="greeting"]', t`the **same** account in every app`, {
            "👋": 3,
        }),
    ],
    "Home/inbox": [
        note(
            '[data-notice="TASK-6"] [data-chip]',
            t`notifications from **every** app, in one inbox`,
            {
                "📬": 3,
            },
        ),
    ],
    "Home/history": [
        note(
            '[data-note="view-history"], [data-change="TASK-6"]',
            t`**every** change in every app, and who made it`,
            { "📜": 5 },
        ),
    ],
    search: [
        note(
            '[data-note="search"] [data-slot="command-group"]',
            t`**one** search for every app, your own too`,
            { "🔍": 5 },
        ),
        note('[data-note="search-links"]', t`every result shows its **links** too`, { "🔗": 3 }),
    ],
    create: [
        note('[data-note="subject"]', t`create a task, page or event from **any** app`, {
            "✍️": 3,
        }),
    ],
    Pages: [
        note('[data-chip^="TASK-"]', t`this is the **same** task as in Tasks, tick the box`, {
            "✅": 3,
        }),
        note('[data-note="people"]', t`everyone edits **live**, in every app`, { "👯": 4 }),
    ],
    Tasks: [
        note(
            '[data-chip="essay"]',
            t`tasks and pages share **one** database, so a task can link to ${argument("essay")}`,
            { "🔗": 5 },
        ),
        note('[data-note="view-board"]', t`the same tasks, as a list or a **board**`, {
            "📋": 3,
        }),
        note('[data-note="status"]', t`change the status here and **Pages** shows it too`, {
            "⚡": 4,
        }),
    ],
    Mail: [
        note('[data-note="summary"]', t`your agent added these summaries to **Mail** itself`, {
            "🔧": 6,
        }),
        note(
            '[data-note="plan"], [data-object^="mail-"]:not(:has([data-note="summary"]))',
            t`turn an email into a task and they stay **linked**`,
            {
                "💌": 2,
            },
        ),
    ],
    Calendar: [
        note('[data-event="TASK-6"]', t`tasks with a **due** date show up here`, { "📌": 1 }),
    ],
    Canvas: [
        note('[data-note="people"]', t`everyone edits **live**, in every app`, { "👯": 5 }),
        note('[data-note^="view-"]', t`a drawing can link to a **task** or a page`, { "🔗": 2 }),
        note('[data-note="tools"] [role="toolbar"]', t`you can draw here **too**`, { "🎨": 3 }),
    ],
    Contacts: [
        note('[data-object="claude"]', t`agents have an account, **like** people`, { "👋": 2 }),
    ],
    Time: [
        note(
            '[data-note="own-apps"], [data-note="timer"]',
            t`build your **own** apps and they'll fit right in: same system, same feel, same everything`,
            { "🧱": 9 },
        ),
        note('[data-note="standard-apps"]', t`the **standard** apps are in this folder`, {
            "📁": 4,
        }),
        note(TIMER, t`start the timer on **any** task from Tasks`, {
            "⏱️": 6,
        }),
        ENGINE,
    ],
    Workouts: [
        note('[data-note="progress"]', t`want another chart? your agent can **add** it`, {
            "💪": 5,
        }),
        note('[data-note="session"]', t`planned workouts show up in **Calendar** too`, { "📅": 4 }),
        ENGINE,
    ],
    Books: [
        note('[data-object="book-0"]', t`open a book to rate it or to **comment**`, {
            "📚": 5,
        }),
        ENGINE,
    ],
    "Settings/look": [
        note('[data-note="theme"] [role="radiogroup"]', t`pick a theme and **every** app changes`, {
            "🌈": 4,
        }),
    ],
    "Settings/connections": [
        note(
            '[data-connection="google"] [data-slot="item-title"]',
            t`connect Google **once** for all your apps`,
            { "🔌": 3 },
        ),
    ],
    "Settings/backups": [
        note(
            '[data-component="SitePage"] [data-slot="item-title"]',
            t`a backup has **all** your apps and data, restore it on any machine`,
            { "📦": 7 },
        ),
        note(
            '[data-note="view-hosting"]',
            t`run **everything** on your laptop, your server or our cloud`,
            { "💻": 7 },
        ),
        note('[data-note="restore"]', t`change something, then **restore** this backup`, {
            "⏪": 8,
        }),
    ],
    "Settings/hosting": [
        note(
            '[data-host="laptop"] [data-slot="item-title"]',
            t`run **everything** on your laptop, your server or our cloud`,
            { "💻": 7 },
        ),
        note(
            '[data-note="view-hosting"], [data-bar="Settings"]',
            t`**all** the code is open source, change what you like`,
            { "❤️": 9 },
        ),
    ],
};

/** The notes on what each form adds, before those on the place it shows. */
const FORM_NOTES: Readonly<Record<Form, readonly Note[]>> = {
    browser: [],
    desktop: [],
    phone: [
        note(
            '[data-component="Phone"] [data-note="apps-bar"]',
            t`the **same** apps on your phone, also offline`,
            { "📱": 7 },
        ),
    ],
    terminal: [
        note('[data-note="prompt"]', t`type a command and the app next to it **changes**`, {
            "⚡": 8,
        }),
        note(
            '[data-note="command"]',
            t`**every** app has a CLI, an API and MCP, unlimited on your own machine`,
            { "♾️": 9 },
        ),
    ],
    agent: [
        note(
            '[data-component="Dock"]',
            t`Claude, ChatGPT or **any** other agent can use all your apps`,
            { "🤝": 5 },
        ),
        note('[data-note="call"]', t`your agent works in the **same** apps as you`, {
            "🔌": 6,
        }),
        note('[data-note="built"]', t`accounts, sync and history come **built in**`, { "🔋": 6 }),
        note('[data-note="step"]', t`**one** pipeline to build, test and publish every app`, {
            "🧱": 5,
        }),
    ],
};

/** The most notes shown at once, which fit around the app without a crowd. */
export const NOTE_LIMIT = 4;

/** Find the notes on what a form adds and on what a shot shows, the most telling first. */
export function notesOf({ app, view, search, creating }: Shot, form: Form): readonly Note[] {
    // read the overlay, else the view, else the app
    const overlay = search === undefined ? creating && "create" : "search";
    const place = overlay ?? (view === undefined ? app : `${app}/${view}`);

    return [...FORM_NOTES[form], ...(PLACES[place] ?? PLACES[app] ?? [])];
}
