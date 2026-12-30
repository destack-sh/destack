import type { IconName } from "@destack/icon";
import { argument, type Message, t } from "@destack/locale";
import type { Hue } from "@destack/style";
import type { Author, CreatedType } from "./object";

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

/** What a scene shows: an app in a view, an object open, and what is over it. */
export type Shot = {
    /** The name of the app. */
    readonly app: string;
    /** The view of the app, its first one by default. */
    readonly view?: string;
    /** The identifier of the object open. */
    readonly object?: string;
    /** The text typed in the search open over it. */
    readonly search?: string;
    /** The type of the object being created over it. */
    readonly creating?: CreatedType;
};

/** A scene of the demo: what it shows, with the notes on it. */
export type Scene = {
    /** Its key, which the page's address ends with. */
    readonly name: string;
    /** Its title. */
    readonly title: Message;
    /** Its icon. */
    readonly icon: IconName;
    /** The hue of the icon. */
    readonly hue: Hue;
    /** What it shows. */
    readonly shot: Shot;
    /** The notes. */
    readonly notes: readonly Note[];
};

/** A chapter of the story. */
export type Chapter = {
    /** Its title. */
    readonly title: Message;
    /** Its scenes. */
    readonly scenes: readonly Scene[];
};

/** What the notes mention, by the argument in their text. */
export const mentions: Readonly<Record<string, Mention>> = {
    tasks: { icon: "square-check", hue: "green", label: t.context("label")`tasks` },
    pages: { icon: "file-text", hue: "yellow", label: t.context("label")`pages` },
    event: { icon: "calendar", hue: "red", label: t.context("label")`event` },
    events: { icon: "calendar", hue: "red", label: t.context("label")`events` },
    emails: { icon: "mail", hue: "blue", label: t.context("label")`emails` },
    contacts: { icon: "contact", hue: "blue", label: t.context("label")`contacts` },
    sighting: { icon: "telescope", hue: "cyan", label: t.context("label")`sighting` },
    logo: {
        icon: "square-check",
        hue: "green",
        label: t.context("title")`New logo for Weber Bikes`,
        object: "TASK-8",
    },
    jonas: {
        icon: "contact",
        hue: "blue",
        label: t.context("label")`Jonas Weber`,
        object: "jonas",
    },
};

/** Say something as you. */
const person = (text: Message): Say => ({ author: "florian", text });

/** Say something as Claude. */
const claude = (text: Message): Say => ({ author: "claude", text });

/** The chapters, in the order the story tells them: the apps you know first, your agents last. */
export const CHAPTERS: readonly Chapter[] = [
    {
        title: t.context("title")`your apps`,
        scenes: [
            {
                name: "apps",
                title: t.context("title")`home`,
                icon: "house",
                hue: "orange",
                shot: { app: "Home" },
                notes: [
                    {
                        target: '[data-note="apps-rail"], [data-note="apps-bar"]',
                        says: [
                            person(t`all your apps, **big and small**, in one place :)`),
                            claude(t`supersedes Notion, Linear, Superhuman, Miro and friends`),
                        ],
                        reactions: { "🙏": 4 },
                    },
                    {
                        target: '[data-note="inbox"] [data-object="TASK-5"]',
                        says: [person(t`see what needs you, from **every** app`)],
                        reactions: { "👀": 2 },
                    },
                    {
                        target: '[data-app="Settings"]',
                        says: [person(t`one account, the **same** you in every app`)],
                        reactions: { "👋": 3 },
                    },
                ],
            },
            {
                name: "phone",
                title: t.context("title")`phone`,
                icon: "smartphone",
                hue: "purple",
                shot: { app: "Tasks", object: "TASK-5" },
                notes: [
                    {
                        target: '[data-note="status"], [data-component="Phone"] [data-object="TASK-5"]',
                        says: [
                            person(t`change a task on one device, the others follow **at once**`),
                        ],
                        reactions: { "⚡": 5 },
                    },
                    {
                        target: '[data-component="Phone"] [data-object="TASK-8"]',
                        says: [person(t`**every** app works on your phone, including your own`)],
                        reactions: { "📱": 7 },
                    },
                    {
                        target: '[data-note="signal"]',
                        says: [
                            person(t`every app works **offline**, changes sync once you're back`),
                        ],
                        reactions: { "🚇": 4 },
                    },
                ],
            },
            {
                name: "pages",
                title: t.context("title")`pages`,
                icon: "files",
                hue: "yellow",
                shot: { app: "Pages", object: "welcome" },
                notes: [
                    {
                        target: '[data-note="title"]',
                        says: [
                            person(
                                t`write notes, docs and wikis. type **/** for blocks, **@** for anything in Destack`,
                            ),
                        ],
                        reactions: { "✍️": 2 },
                    },
                    {
                        target: '[data-note="people"]',
                        says: [person(t`write **together**, at the same time`)],
                        reactions: { "👯": 4 },
                    },
                    {
                        target: '[data-chip="TASK-3"]',
                        says: [person(t`tasks in a page are **real** tasks, tick one off`)],
                        reactions: { "✅": 3 },
                    },
                ],
            },
            {
                name: "tasks",
                title: t.context("title")`tasks`,
                icon: "square-check",
                hue: "green",
                shot: { app: "Tasks", object: "TASK-8" },
                notes: [
                    {
                        target: '[data-note="view-board"], [data-note="status"]',
                        says: [
                            person(
                                t`see your tasks as a list or a **board**, drag one to change its status`,
                            ),
                        ],
                        reactions: { "📋": 1 },
                    },
                    {
                        target: '[data-chip="jonas"]',
                        says: [
                            person(
                                t`link ${argument("tasks")}, ${argument("emails")}, ${argument("contacts")}, anything. all apps share **one** database`,
                            ),
                        ],
                        reactions: { "🔗": 5 },
                    },
                    {
                        target: '[data-note="activity"]',
                        says: [person(t`every change and comment on a task, in **one** place`)],
                        reactions: { "😌": 3 },
                    },
                ],
            },
            {
                name: "mail",
                title: t.context("title")`mail`,
                icon: "mail",
                hue: "blue",
                shot: { app: "Mail", object: "mail-logo" },
                notes: [
                    {
                        target: '[data-note="view-inbox"], [data-component="SitePage"] dl',
                        says: [person(t`**all** your mail accounts in one inbox`)],
                        reactions: { "📬": 4 },
                    },
                    {
                        target: '[data-note="plan"]',
                        says: [person(t`turn an email into a task, and both stay **linked**`)],
                        reactions: { "💌": 2 },
                    },
                    {
                        target: '[data-note="links"]',
                        says: [
                            person(t`see **everything** linked to an email: people, tasks, pages`),
                        ],
                        reactions: { "👋": 1 },
                    },
                ],
            },
            {
                name: "calendar",
                title: t.context("title")`calendar`,
                icon: "calendar",
                hue: "red",
                shot: { app: "Calendar" },
                notes: [
                    {
                        target: '[data-event="call-weber"]',
                        says: [person(t`invite people by email and see **who** is coming`)],
                        reactions: { "📅": 1 },
                    },
                    {
                        target: '[data-event="clear-night"]',
                        says: [person(t`events from your **own** apps show up in Calendar`)],
                        reactions: { "🥶": 2 },
                    },
                    {
                        target: '[data-event="TASK-6"]',
                        says: [person(t`tasks show up in Calendar on the day they are **due**`)],
                        reactions: { "📌": 1 },
                    },
                ],
            },
            {
                name: "canvas",
                title: t.context("title")`canvas`,
                icon: "palette",
                hue: "purple",
                shot: { app: "Canvas" },
                notes: [
                    {
                        target: '[data-note="tools"] [role="toolbar"]',
                        says: [person(t`this canvas **works**, go on and draw something`)],
                        reactions: { "🎨": 3 },
                    },
                    {
                        target: '[data-shape="logo"]',
                        says: [person(t`put **live** tasks and pages on a canvas`)],
                        reactions: { "🚲": 4 },
                    },
                    {
                        target: '[data-note="people"]',
                        says: [person(t`**every** app is multiplayer, with live cursors`)],
                        reactions: { "👯": 5 },
                    },
                ],
            },
        ],
    },
    {
        title: t.context("title")`one system`,
        scenes: [
            {
                name: "search",
                title: t.context("title")`search`,
                icon: "search",
                hue: "blue",
                shot: { app: "Home", search: "weber" },
                notes: [
                    {
                        target: '[data-note="search"] [data-slot="command-group"]',
                        says: [person(t`one search finds pages, tasks, emails, **everything**`)],
                        reactions: { "🔍": 5 },
                    },
                    {
                        target: '[data-slot="palette-tabs"] [role="radiogroup"]',
                        says: [person(t`pick an app to search **only** there`)],
                        reactions: { "👌": 1 },
                    },
                    {
                        target: '[data-note="search-links"]',
                        says: [person(t`every result shows what is **linked**`)],
                        reactions: { "🧵": 2 },
                    },
                ],
            },
            {
                name: "create",
                title: t.context("title")`create`,
                icon: "square-pen",
                hue: "green",
                shot: { app: "Tasks", creating: "task" },
                notes: [
                    {
                        target: '[data-note="subject"]',
                        says: [
                            person(t`create anything from anywhere, **the same way** in every app`),
                        ],
                        reactions: { "✨": 3 },
                    },
                    {
                        target: '[data-note="chips"]',
                        says: [person(t`assign, plan and link while you create`)],
                        reactions: { "👌": 6 },
                    },
                    {
                        target: '[data-note="submit"]',
                        says: [person(t`buttons, the CLI and MCP all run the **same** action`)],
                        reactions: { "🤖": 2 },
                    },
                ],
            },
            {
                name: "inbox",
                title: t.context("title")`inbox`,
                icon: "inbox",
                hue: "red",
                shot: { app: "Home", view: "inbox" },
                notes: [
                    {
                        target: '[data-notice="TASK-5"] [data-chip]',
                        says: [person(t`one inbox for **all** apps`)],
                        reactions: { "📬": 3 },
                    },
                    {
                        target: '[data-note="approve"]',
                        says: [person(t`answer right here, **without** opening the app`)],
                        reactions: { "👍": 3 },
                    },
                    {
                        target: '[data-notice="TASK-8"] [data-chip]',
                        says: [person(t`mentions, reactions and follows work in **every** app`)],
                        reactions: { "🎉": 4 },
                    },
                ],
            },
            {
                name: "social",
                title: t.context("title")`people`,
                icon: "contact",
                hue: "blue",
                shot: { app: "Tasks", object: "TASK-8" },
                notes: [
                    {
                        target: '[data-note="following"]',
                        says: [person(t`follow and share **any** object, in any app`)],
                        reactions: { "🔔": 3 },
                    },
                    {
                        target: '[data-note="assignee"]',
                        says: [person(t`one address book for **all** apps`)],
                        reactions: { "📇": 2 },
                    },
                    {
                        target: "[data-comment]",
                        says: [person(t`comments and reactions work **the same** everywhere`)],
                        reactions: { "💬": 6 },
                    },
                ],
            },
            {
                name: "themes",
                title: t.context("title")`themes`,
                icon: "palette",
                hue: "pink",
                shot: { app: "Settings", view: "look" },
                notes: [
                    {
                        target: '[data-note="view-look"], [data-bar="Settings"]',
                        says: [person(t`**one** place for the settings of all apps`)],
                        reactions: { "⚙️": 2 },
                    },
                    {
                        target: '[data-note="theme"] [role="radiogroup"]',
                        says: [
                            person(t`pick a theme and **every** app follows, including your own`),
                        ],
                        reactions: { "🌈": 4 },
                    },
                    {
                        target: '[data-app="Observatory"], [data-note="apps-bar"]',
                        says: [
                            person(
                                t`one design system: buttons, lists and icons match **everywhere**`,
                            ),
                        ],
                        reactions: { "🎨": 3 },
                    },
                ],
            },
            {
                name: "connections",
                title: t.context("title")`connections`,
                icon: "globe",
                hue: "cyan",
                shot: { app: "Settings", view: "connections" },
                notes: [
                    {
                        target: '[data-connection="google"] [data-slot="item-title"]',
                        says: [person(t`connect an account **once** for all your apps`)],
                        reactions: { "🔌": 3 },
                    },
                    {
                        target: '[data-connection="feed"] [data-slot="item-title"]',
                        says: [person(t`subscribe to **any** calendar with a link`)],
                        reactions: { "📡": 1 },
                    },
                    {
                        target: '[data-note="connected"]',
                        says: [person(t`Mail, Calendar and Contacts share **one** Google account`)],
                        reactions: { "🤝": 2 },
                    },
                ],
            },
        ],
    },
    {
        title: t.context("title")`all yours`,
        scenes: [
            {
                name: "own",
                title: t.context("title")`your own apps`,
                icon: "telescope",
                hue: "cyan",
                shot: { app: "Observatory", object: "orion" },
                notes: [
                    {
                        target: '[data-app="Observatory"], [data-note="apps-bar"]',
                        says: [
                            person(
                                t`build your **own** apps and they'll fit right in: same system, same feel, same everything`,
                            ),
                        ],
                        reactions: { "🔭": 3 },
                    },
                    {
                        target: '[data-chip="clear-night"]',
                        says: [
                            person(
                                t`link your **own** objects, like this ${argument("sighting")} to an ${argument("event")}`,
                            ),
                        ],
                        reactions: { "🪐": 4 },
                    },
                    {
                        target: '[data-note="activity"]',
                        says: [
                            person(t`your own apps get comments, history and sharing **built in**`),
                        ],
                        reactions: { "✨": 2 },
                    },
                ],
            },
            {
                name: "history",
                title: t.context("title")`history`,
                icon: "history",
                hue: "yellow",
                shot: { app: "Home", view: "history" },
                notes: [
                    {
                        target: '[data-note="view-history"], [data-change="clear-night"]',
                        says: [person(t`**one** history for every change in every app`)],
                        reactions: { "📜": 5 },
                    },
                    {
                        target: '[data-change="TASK-3"]',
                        says: [person(t`see **who** changed what, agents included`)],
                        reactions: { "👀": 3 },
                    },
                ],
            },
            {
                name: "backups",
                title: t.context("title")`backups`,
                icon: "database",
                hue: "green",
                shot: { app: "Settings", view: "backups" },
                notes: [
                    {
                        target: '[data-note="view-backups"], [data-component="SitePage"] [data-slot="item-title"]',
                        says: [person(t`every backup covers **all** your apps together`)],
                        reactions: { "😌": 5 },
                    },
                    {
                        target: '[data-note="action"]',
                        says: [person(t`back up, export or move **everything**, any time`)],
                        reactions: { "📦": 7 },
                    },
                    {
                        target: '[data-note="restore"]',
                        says: [person(t`go back to **any** backup with one click`)],
                        reactions: { "⏪": 2 },
                    },
                ],
            },
            {
                name: "hosting",
                title: t.context("title")`hosting`,
                icon: "server",
                hue: "gray",
                shot: { app: "Settings", view: "hosting" },
                notes: [
                    {
                        target: '[data-host="laptop"] [data-slot="item-title"]',
                        says: [person(t`run **all** of Destack on your laptop or your own server`)],
                        reactions: { "💻": 7 },
                    },
                    {
                        target: '[data-host="cloud"] [data-slot="item-title"]',
                        says: [person(t`run Destack in our cloud, move out **any** time`)],
                        reactions: { "☁️": 2 },
                    },
                    {
                        target: '[data-note="view-hosting"], [data-bar="Settings"]',
                        says: [
                            person(t`Destack is **fully** open source, fork and change anything`),
                        ],
                        reactions: { "❤️": 9 },
                    },
                ],
            },
        ],
    },
    {
        title: t.context("title")`your agents`,
        scenes: [
            {
                name: "agents",
                title: t.context("title")`move in`,
                icon: "logo/claude",
                hue: "orange",
                shot: { app: "Tasks", object: "TASK-7" },
                notes: [
                    {
                        target: '[data-note="call"], [data-note="answer"]',
                        says: [person(t`moving in is **one** prompt, your agent does the rest`)],
                        reactions: { "🤖": 3 },
                    },
                    {
                        target: '[data-app="Mail"], [data-component="AppCard"]',
                        says: [
                            person(
                                t`Claude cancelled **nine** subscriptions, the confirmations are in Mail`,
                            ),
                        ],
                        reactions: { "🎉": 9 },
                    },
                    {
                        target: '[data-component="Dock"]',
                        says: [
                            person(
                                t`Claude, ChatGPT and others can use **all** your apps in Destack`,
                            ),
                        ],
                        reactions: { "🤖": 3 },
                    },
                ],
            },
            {
                name: "build",
                title: t.context("title")`build an app`,
                icon: "telescope",
                hue: "cyan",
                shot: { app: "Observatory" },
                notes: [
                    {
                        target: '[data-note="call"], [data-note="answer"]',
                        says: [
                            person(t`describe an app, your agent **builds**, tests and publishes`),
                        ],
                        reactions: { "🛠️": 8 },
                    },
                    {
                        target: '[data-note="built"], [data-component="AppCard"]',
                        says: [
                            person(
                                t`Destack is the **engine**: storage, sync, sign-in and design come built in`,
                            ),
                        ],
                        reactions: { "⚙️": 6 },
                    },
                    {
                        target: '[data-app="Observatory"], [data-component="Dock"]',
                        says: [
                            person(
                                t`your app sits right next to Pages and Tasks, for **everyone** you invite`,
                            ),
                        ],
                        reactions: { "🔭": 3 },
                    },
                ],
            },
            {
                name: "mcp",
                title: t.context("title")`MCP`,
                icon: "plug",
                hue: "purple",
                shot: { app: "Calendar" },
                notes: [
                    {
                        target: '[data-note="call"], [data-note="answer"]',
                        says: [
                            person(t`**one** MCP server covers all your apps, including your own`),
                        ],
                        reactions: { "🔌": 6 },
                    },
                    {
                        target: '[data-event="wheel"], [data-component="AgentChat"]',
                        says: [person(t`agents work in the **same** apps as you, live`)],
                        reactions: { "🤝": 4 },
                    },
                    {
                        target: '[data-component="Dock"]',
                        says: [person(t`bring **any** agent, switch whenever you like`)],
                        reactions: { "🤖": 5 },
                    },
                ],
            },
            {
                name: "terminal",
                title: t.context("title")`CLI`,
                icon: "terminal",
                hue: "gray",
                shot: { app: "Tasks", object: "TASK-9" },
                notes: [
                    {
                        target: '[data-note="created"]',
                        says: [
                            person(t`**every** app has a CLI, an API and an MCP server built in`),
                        ],
                        reactions: { "🤖": 8 },
                    },
                    {
                        target: '[data-note="status"], [data-note="table"]',
                        says: [person(t`change a status here, the terminal **follows live**`)],
                        reactions: { "⚡": 3 },
                    },
                    {
                        target: '[data-note="created"] + [data-note="command"]',
                        says: [person(t`**unlimited** CLI and MCP calls, on your own machine`)],
                        reactions: { "♾️": 9 },
                    },
                ],
            },
        ],
    },
];

/** The scenes of every chapter in order. */
export const SCENES: readonly Scene[] = CHAPTERS.flatMap(({ scenes }) => scenes);

/** Read the notes of a scene. */
function notesOf(name: string): readonly Note[] {
    return SCENES.find((scene) => scene.name === name)?.notes ?? [];
}

/** The notes on each app while the reader looks around, outside a scene. */
export const APP_NOTES: Readonly<Record<string, readonly Note[]>> = {
    Home: notesOf("apps"),
    Pages: notesOf("pages"),
    Tasks: [
        {
            target: '[data-object="TASK-5"]',
            says: [person(t`click a task to **peek** inside`)],
            reactions: {},
        },
        {
            target: '[data-note="action"]',
            says: [person(t`this demo **works**, go on and create a task`)],
            reactions: { "📋": 1 },
        },
    ],
    Mail: notesOf("mail"),
    Calendar: notesOf("calendar"),
    Canvas: notesOf("canvas"),
    Contacts: [
        {
            target: '[data-object="carla"]',
            says: [person(t`**every** task, email and event with Carla, in one place`)],
            reactions: { "👋": 2 },
        },
    ],
    Observatory: [
        {
            target: '[data-note="night"]',
            says: [person(t`drag the time and the sky turns, with **real** stars`)],
            reactions: { "🌌": 5 },
        },
        {
            target: '[data-object="jupiter"]',
            says: [person(t`every sighting is an event in Calendar`)],
            reactions: { "🪐": 2 },
        },
    ],
    Settings: [
        {
            target: '[data-note="hosting"]',
            says: [person(t`hosted on your laptop, your server or our cloud, **you** choose`)],
            reactions: { "🏡": 3 },
        },
        {
            target: '[data-note="view-look"]',
            says: [person(t`one theme for **every** app, including your own`)],
            reactions: { "🌈": 4 },
        },
        {
            target: '[data-note="view-backups"]',
            says: [person(t`a backup every hour, of **all** apps at once`)],
            reactions: { "😌": 3 },
        },
    ],
};
