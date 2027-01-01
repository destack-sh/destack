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

/** The note on a project, whose view every app has. */
const PROJECT = note(
    '[data-note="view-project-website"]',
    [t`**one** project across all your apps`, t`tasks, pages, emails, hours, all in one place`],
    {
        "🙏": 3,
    },
);

/** The note on a task your agent works on. */
const WORKING = note(
    inOnlyApp('[data-object="TASK-5"]'),
    t`Claude works on this task and updates the **status** itself`,
    { "😮": 6, "🔥": 2 },
);

/** The note on the views of an app. */
const DISPLAY = note(
    inOnlyApp('[data-note="display"]'),
    [
        t`add **any** view you need, wherever you need it`,
        t`a board, a chart, a map, just ask your agent`,
    ],
    {
        "😮": 8,
        "🔥": 5,
    },
);

/** The note on the links of a task. */
const LINKS = note(
    '[data-note="links"] [data-chip]',
    t`tasks, emails and events share **one** database, so you can just.. link them`,
    { "🔗": 6, "❤️": 3 },
);

/** The note on a change that shows everywhere. */
const DUE = note(DUE_DAY, t`change a due date in Tasks and your calendar updates too, **live**`, {
    "⚡": 9,
    "❤️": 4,
});

/** The note on what your agent added to Mail. */
const SUMMARY = note(
    '[data-note="summary"]',
    t`your agent added these summaries to **Mail** itself`,
    {
        "😮": 9,
        "🔥": 5,
    },
);

/** The note on your mail in the database. */
const MAILBOX = note(
    '[data-note="view-mailbox"]',
    [
        t`your mail is in the **shared** database too`,
        t`… so your other apps and agents can use your mail`,
    ],
    { "💯": 4 },
);

/** The note on the inbox your agent sorts. */
const SORTED = note(
    '[data-app="Mail"], [data-bar="Mail"]',
    [t`**automate** all of your email`, t`your agent sorts, sums up and drafts, you press send`],
    { "😮": 9, "❤️": 5 },
);

/** The note on the accounts in one inbox. */
const ACCOUNTS = note(
    '[data-note="view-inbox"]',
    t`Gmail, Outlook and your own domain, all in **one** inbox`,
    { "🙏": 7 },
);

/** The note on the task made from an email. */
const PLANNED = note('[data-note="plan"]', t`turn an email into a task and they stay **linked**`, {
    "🙏": 4,
});

/** The note on the answer your agent drafts. */
const DRAFT = note('[data-note="reply"]', t`your agent writes the **draft**, you press send`, {
    "❤️": 4,
});

/** The note on your account in the settings. */
const ACCOUNT = note('[data-app="Settings"]', t`**one** account for every app you use or build`, {
    "🙏": 6,
});

/** The note on the preferences every app reads. */
const PREFERENCES = note(
    '[data-note="preferences"]',
    t`set your language **once** for every app, even your own`,
    { "😮": 4, "❤️": 2 },
);

/** The note on the look of every app. */
const LOOK = note('[data-note="view-look"]', t`pick one theme and **every** app follows, live`, {
    "❤️": 6,
    "⚡": 2,
});

/** The note on the notifications. */
const NOTICES = note(
    '[data-note="notices"]',
    t`mute anything in **one** place, for all your apps`,
    { "🙏": 5 },
);

/** The note on the tags of every app. */
const TAGS = note(
    '[data-tag="website"]',
    [
        t`the **same** tags work in every app`,
        t`tag once, find every email, task and page **together**`,
    ],
    { "🙏": 3 },
);

/** The note on an app of your own in the calendar beside. */
const ANY_CALENDAR = note(
    '[data-note="second-window"] [data-event="workout-lower-0"]',
    t`**any** app can add to your calendar, even your own`,
    { "🔥": 5 },
);

/** The note on the links of an email. */
const ANYTHING = note(
    '[data-object="mail-planet"]',
    t`link an email to **any** task, page or canvas`,
    { "🔗": 4 },
);

/** The note on the text of an object. */
const EDITOR = note(
    '[data-note="text"]',
    [
        t`every task, email and book has a full **text editor**`,
        t`press / for headings, lists, tables, or @ to link a task`,
    ],
    { "😮": 7, "🔥": 4 },
);

/** The note on the agents to pick from. */
const DOCK = note(
    '[data-component="Dock"]',
    [t`use **any** agent: Claude, ChatGPT, Mistral, or whatever`, t`switch anytime, no lock in`],
    { "🔥": 7, "🙏": 3 },
);

/** The note on what your agent calls. */
const CALL = note(
    '[data-note="call"]',
    [t`people and agents share the **same** apps`, t`same data, same comments, same history`],
    { "😮": 5 },
);

/** The note on what your agent has to ask first. */
const APPROVAL = note(
    '[data-note="approval"]',
    [t`agents ask **before** changing anything`, t`you decide what they can do on their own`],
    { "🙏": 8, "💯": 5 },
);

/** The note on the inbox of the space. */
const INBOX = note(
    '[data-app="Home"], [data-bar="Home"]',
    t`mentions, reviews and invites from **every** app land in one inbox`,
    { "🙏": 6, "❤️": 3 },
);

/** The note on where an app of your own runs. */
const HOST = note(
    '[data-note="settings"]',
    [
        t`run your app in **our cloud**, on your server or your laptop`,
        t`all the code is open source`,
    ],
    { "🔥": 6, "❤️": 5 },
);

/** The note on Workouts as an app of your own. */
const OWN_WORKOUTS = note(
    '[data-note="own-apps"]',
    [t`login, data and access are already **built in**`, t`your agent only builds the app itself`],
    { "🙏": 8, "💯": 5 },
);

/** The note on the chart of your progress. */
const PROGRESS = note(
    '[data-note="progress"]',
    [t`add **any** chart you need`, t`just ask your agent, all your data is already here`],
    {
        "😮": 6,
    },
);

/** The note on Books as an app of your own. */
const OWN_BOOKS = note(
    '[data-note="own-apps"]',
    [t`**describe** any app to your agent`, t`… and the app shows up right here, ready to use`],
    {
        "😮": 10,
        "🔥": 4,
    },
);

/** The note on who recommended a book. */
const ADVISOR = note(
    '[data-note="advisor"]',
    [t`invite **anyone** into your own apps`, t`share the whole app, or just one book`],
    {
        "❤️": 6,
    },
);

/** The note on Finance as an app of your own. */
const OWN_FINANCE = note(
    '[data-note="own-apps"]',
    [t`your money is nobody else's **business**`, t`so run this app on your **own** server`],
    { "🙏": 7, "💯": 4 },
);

/** The note on the budgets. */
const BUDGET = note(
    '[data-note="budgets"]',
    [t`no budget app fits how **you** spend`, t`… so build the one that does`],
    { "😮": 5, "🔥": 3 },
);

/** The note on Cookbook as an app of your own. */
const OWN_COOKBOOK = note(
    '[data-note="own-apps"]',
    [t`no app is too **small** to build`, t`make one for your family, your club or just you`],
    { "❤️": 9, "😮": 3 },
);

/** The note on the shopping, which turns into a task. */
const SHOPPING = note(
    '[data-note="shopping"]',
    [t`your apps can use **ours**`, t`one click and the shopping list is in Tasks`],
    { "🔗": 6, "⚡": 4 },
);

/** The notes of each scene, which stay for as long as the reader is in the scene. */
const SCENE_NOTES: Readonly<Record<string, readonly Note[]>> = {
    "all-in-one": [
        note(
            '[data-note="standard-apps"], [data-note="apps-bar"]',
            [
                t`forget Notion, Linear, Vercel, Supabase and all their **limits**`,
                t`all your software runs on **one** unified system`,
                t`with unlimited MCP, API and CLI`,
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
            [t`every app shares **one** database`, t`one account and one search for all of them`],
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
    standardisation: [
        note(
            '[data-note="object"]',
            [
                t`tasks, emails, workouts, books: all work the **same** way`,
                t`open, link, comment, share, undo, …`,
            ],
            {
                "💯": 9,
                "❤️": 5,
            },
        ),
        EDITOR,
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
    integration: [LINKS, DUE, ANY_CALENDAR, INBOX],
    collaboration: [
        note('[data-note="people"]', t`people and agents draw on the **same** canvas, live`, {
            "😮": 8,
            "❤️": 4,
        }),
        note(
            '[data-note="card"]',
            [t`**live** objects everywhere`, t`change the status here and Tasks updates too!`],
            { "⚡": 7, "😮": 4 },
        ),
        note(
            '[data-note="tools"] [role="toolbar"]',
            t`agents can use every app too, with **unlimited** MCP and CLI`,
            { "🔥": 5 },
        ),
        note(
            '[data-note="view-emblems"]',
            [t`share **only** what you want`, t`one app, one page, or just this canvas`],
            { "💯": 4 },
        ),
    ],
    building: [
        note(
            '[data-note="own-apps"], [data-note="timer"]',
            [
                t`build your **own** apps and they'll fit right in`,
                t`same look, same database, same login`,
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
            '[data-note="planned"]',
            [
                t`your **calendar** shows up in your own apps too`,
                t`one click and the event is tracked`,
            ],
            {
                "🔗": 4,
            },
        ),
    ],
    publishing: [
        note(
            '[data-note="address"]',
            [
                t`get your apps out of **localhost**`,
                t`no hosting, no setup, **online** right away!`,
                t`… and on your **own domain**`,
            ],
            {
                "🙏": 9,
                "😮": 4,
            },
        ),
        note(
            '[data-note="views"], [data-note="apps-bar"]',
            [
                t`only **your app**, your other apps stay out of sight`,
                t`for clients, friends or the whole internet`,
            ],
            {
                "🔥": 8,
                "😮": 3,
            },
        ),
        note(
            '[data-note="planned"]',
            [
                t`still shares **one database** with your other apps`,
                t`your tasks and calendar still work in here`,
            ],
            {
                "🔗": 6,
                "💯": 4,
            },
        ),
        HOST,
    ],
    customisation: [
        SUMMARY,
        note(
            '[data-note="step"], [data-note="call"]',
            t`**one** pipeline to build, test and publish any app, big or small`,
            {
                "💯": 5,
                "❤️": 2,
            },
        ),
        ANYTHING,
        DRAFT,
    ],
    agents: [DOCK, CALL, APPROVAL, WORKING],
    history: [
        note(
            '[data-note="view-history"], [data-change="planet"] [data-note="caller"]',
            t`**every** change in every app, by people and agents`,
            {
                "💯": 7,
                "❤️": 2,
            },
        ),
        note(
            '[data-change="TASK-4"] [data-note="caller"]',
            t`see exactly what your **agents** changed, and when`,
            { "💯": 5 },
        ),
        note(
            '[data-change="TASK-5"] [data-note="undo"]',
            t`see and **undo** any change, now or later, across any app`,
            {
                "💯": 8,
                "🙏": 6,
            },
        ),
        note(
            '[data-note="backups"]',
            [
                t`one complete backup with **all** your data across **all** apps`,
                t`download the backup, restore on any machine`,
            ],
            { "💯": 9, "🙏": 4 },
        ),
    ],
};

/** The notes on what opens over the space. */
const OVERLAY_NOTES: Readonly<Record<"search" | "create", readonly Note[]>> = {
    search: [
        note(
            '[data-note="search"] [data-slot="command-group"]',
            t`**one** search in and across every app, ours and yours`,
            { "🙏": 7, "❤️": 3 },
        ),
        note(
            '[data-note="search-links"]',
            t`links go **both** ways: open the task, see the email`,
            { "🔗": 5, "😮": 2 },
        ),
        note(
            '[data-note="search-filter"]',
            t`search by **type**, including the types from your own apps`,
            { "💯": 2 },
        ),
        note(
            '[data-note="search"] [data-slot="command-hint"]',
            t`**every** button in every app is in here too, with its shortcut`,
            { "🔥": 5, "😮": 2 },
        ),
    ],
    create: [
        note(
            '[data-note="subject"]',
            t`create a task, event or page **without** leaving the app you're in`,
            {
                "❤️": 3,
            },
        ),
        note('[data-note="chips"]', t`**link** anything right away: an email, a page, an event`, {
            "🔗": 2,
        }),
    ],
};

/** The notes on each app, on its views, and on an object open in it, outside the scenes. */
const PLACE_NOTES: Readonly<Record<string, readonly Note[]>> = {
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
        note(
            '[data-note="text"] [data-line]',
            [
                t`tasks, emails and books get the **same** editor as pages`,
                t`… and your own apps too, no extra work`,
            ],
            { "😮": 6, "🔥": 4 },
        ),
        note(
            '[data-note="backlinks"]',
            t`links go **both** ways, so you see everything that links here`,
            { "🔗": 4 },
        ),
    ],
    Tasks: [PROJECT, WORKING, DISPLAY],
    "Tasks/object": [
        LINKS,
        DUE,
        note('[data-note="activity"]', t`discuss a task with people **and** agents, right here`, {
            "💯": 4,
        }),
        PROJECT,
    ],
    Mail: [SUMMARY, SORTED, ACCOUNTS, ANYTHING, TAGS, MAILBOX],
    "Mail/object": [
        PLANNED,
        DRAFT,
        note('[data-note="activity"]', t`talk about an email with your **team**, right here`, {
            "🙏": 5,
            "❤️": 2,
        }),
        MAILBOX,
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
        note(
            '[data-note="view-company"]',
            [t`add a deal, a stage or any field you like`, t`… and Contacts is your **CRM**`],
            { "🔥": 6, "😮": 3 },
        ),
        note(
            '[data-note="view-person"]',
            t`assign, invite or share, with the **same** people in every app`,
            { "🙏": 4 },
        ),
    ],
    Workouts: [
        OWN_WORKOUTS,
        PROGRESS,
        note('[data-note="session"]', t`every workout you plan is in your **calendar** too`, {
            "⚡": 3,
        }),
    ],
    "Workouts/object": [OWN_WORKOUTS, PROGRESS, BUILT_IN],
    Books: [
        OWN_BOOKS,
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
        ADVISOR,
    ],
    "Books/object": [OWN_BOOKS, ADVISOR, BUILT_IN],
    Finance: [
        OWN_FINANCE,
        BUDGET,
        note(
            '[data-object="payment-books"]',
            t`your agent adds payments from the receipts in your **mail**`,
            { "🔗": 6, "😮": 4 },
        ),
        note(
            '[data-object="payment-server"]',
            t`**one** server for all your apps, not a subscription for each`,
            { "💯": 9 },
        ),
    ],
    "Finance/object": [OWN_FINANCE, LINKS, BUILT_IN],
    Cookbook: [
        OWN_COOKBOOK,
        SHOPPING,
        note(
            '[data-dinner="recipe-fondue"]',
            t`New Year's Eve dinner, **linked** to the event in your calendar`,
            { "🔗": 5 },
        ),
        note(
            '[data-note="action"]',
            t`send your agent a link or a photo, and the **recipe** is in here`,
            { "😮": 7 },
        ),
    ],
    "Cookbook/object": [OWN_COOKBOOK, SHOPPING, BUILT_IN],
    Settings: [ACCOUNT, PREFERENCES, LOOK],
    "Settings/notices": [NOTICES, INBOX, ACCOUNT],
    "Settings/look": [
        note(
            '[data-note="theme"] [role="radiogroup"]',
            t`pick one theme and **every** app follows, live`,
            { "❤️": 6, "⚡": 2 },
        ),
        note('[data-note="own-apps"]', t`your own apps get your theme too, **out of the box**`, {
            "❤️": 3,
        }),
        ACCOUNT,
    ],
    "Settings/connections": [
        note(
            '[data-connection="google"] [data-slot="item-title"]',
            [t`connect Google **once** for every app`, t`every app can use your mail and calendar`],
            { "🙏": 7 },
        ),
        note(
            '[data-connection="outlook"]',
            t`**connect** what you use today, each service shows up in the right app`,
            { "😮": 4 },
        ),
        note(
            '[data-connection="feed"]',
            t`bring in **any** calendar and link its events to tasks and people`,
            { "🔗": 2 },
        ),
        note('[data-note="standard-apps"]', t`**you** decide which apps and agents get access`, {
            "💯": 6,
        }),
    ],
    "Settings/hosting": [
        note(
            '[data-host="laptop"] [data-slot="item-title"]',
            t`run all your apps **anywhere**: your laptop, your server, our cloud`,
            { "🔥": 8, "💯": 5 },
        ),
        note(
            '[data-note="view-hosting"], [data-bar="Settings"]',
            t`all the code is **open source**, change what you like`,
            { "❤️": 11, "🔥": 6 },
        ),
        note(
            '[data-host="server"] [data-slot="item-title"]',
            t`**move** anytime, all your apps and data come along`,
            { "🙏": 6, "😮": 3 },
        ),
    ],
};

/** The notes on what each form adds, before those on the scene or the place. */
const FORM_NOTES: Readonly<Record<Form, readonly Note[]>> = {
    browser: [],
    desktop: [],
    apps: [ANY_CALENDAR],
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
        DOCK,
        CALL,
        note('[data-note="built"]', t`**live** right away, on web, desktop and phone`, {
            "🔥": 5,
        }),
    ],
};

/** The most notes at once, which fit around the app without a crowd. */
export const NOTE_LIMIT = 4;

/**
 * Find the notes on what the demo shows, the most telling first.
 *
 * They change only as the reader goes somewhere: to a scene, an app, a view or an overlay.
 * Whatever the reader does in a scene leaves its notes.
 */
export function notesOf(demo: Demo): readonly Note[] {
    // take those of the search or a new object over the space
    const { app, object, search, creating } = demo.shot();
    if (search !== undefined) {
        return OVERLAY_NOTES.search;
    } else if (creating !== undefined) {
        return OVERLAY_NOTES.create;
    }

    // take those of the scene, else of the object, the view or the app
    const scene = demo.match();
    const place = object === undefined ? undefined : PLACE_NOTES[`${app}/object`];
    const own =
        scene === undefined
            ? (place ?? PLACE_NOTES[`${app}/${demo.place() ?? "start"}`] ?? PLACE_NOTES[app])
            : SCENE_NOTES[scene.name];

    // add those on the form, unless the scene is about it
    const form = demo.form();
    const added = scene?.form === form ? [] : FORM_NOTES[form];

    return [...added, ...(own ?? [])];
}
