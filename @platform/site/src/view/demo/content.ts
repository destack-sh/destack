import type { IconName } from "@destack/icon";
import { type Message, t } from "@destack/locale";
import {
    ImageAdjustment,
    ImageCrop,
    LocalTextBuffer,
    RICH_TEXT,
    TextSchema,
} from "@destack/object";
import { Markdown } from "@destack/object/markdown";
import type { CanvasForm, CanvasShape, CanvasStyle } from "@destack/ui/canvas";
import { type JsonValue, present } from "@destack/schema";
import type { Hue } from "@destack/style";
import type { PlanetSize } from "@destack/theme/planet";
import { type Doodle, doodles } from "./doodle";
import { ObjectMention } from "./mention";
import type {
    Art,
    Author,
    CalendarName,
    Category,
    ContactKind,
    Change,
    Contact,
    Book,
    Dish,
    Entry,
    Workout,
    Email,
    Event,
    Ingredient,
    Mailbox,
    ObjectType,
    Page,
    Payment,
    Priority,
    Recipe,
    Sharing,
    Shelf,
    Task,
    TaskState,
    Topic,
} from "./object";
import { type App, apps, ownApps } from "./app";
import type { Backup } from "./demo";
import type { SpaceContents } from "./space";
import { type Story, wallTimeOf } from "./story";

/** Render a message in the reader's language. */
type Render = (message: Message) => string;

/** A mention in a page's Markdown, such as @[task:TASK-6]. */
const MENTION =
    /@\[(page|task|email|event|contact|canvas|entry|workout|book|payment|recipe):([\w-]+)\]/gu;

/** The corner radius of an embed in canvas pixels, as the canvas gives a new one. */
const CARD_RADIUS = 8;

/** Who is in the space or writes to it: you, your agents and GitHub. */
const CONTACTS: readonly (readonly [
    id: string,
    name: string,
    kind: ContactKind,
    role: Message,
    hue: Hue,
    mark: IconName | null,
])[] = [
    ["florian", "Florian", "person", t.context("label")`That's you`, "cyan", null],
    ["mia", "Mia", "person", t.context("label")`Friend`, "pink", "cat"],
    ["claude", "Claude", "agent", t.context("label")`Agent`, "orange", "logo/claude"],
    ["chatgpt", "ChatGPT", "agent", t.context("label")`Agent`, "green", "logo/openai"],
    ["github", "GitHub", "company", t.context("label")`Company`, "gray", "logo/github"],
];

/** The work on Destack and this website, by the number of its key. */
const TASKS: readonly (readonly [
    number: number,
    title: Message,
    project: Topic,
    state: TaskState,
    priority: Priority,
    assignee: string,
    due: number,
])[] = [
    [5, t.context("title")`Redesign the website`, "website", "started", "high", "claude", 3],
    [12, t`Write the comments on the demo`, "website", "started", "medium", "florian", 2],
    [4, t.context("title")`Translate the website`, "website", "review", "high", "claude", 2],
    [13, t.context("title")`Animate the app emblems`, "icons", "review", "low", "claude", 1],
    [6, t.context("title")`Publish the essay`, "launch", "todo", "urgent", "florian", 4],
    [14, t`Change the logo on GitHub and X`, "launch", "todo", "high", "florian", 4],
    [
        15,
        t.context("title")`Test the website on a phone`,
        "website",
        "todo",
        "medium",
        "chatgpt",
        3,
    ],
    [16, t.context("title")`Proofread the translations`, "website", "backlog", "low", "mia", 11],
    [17, t.context("title")`Translate the essay`, "launch", "backlog", "low", "claude", 14],
    [18, t.context("title")`Draw more emblems`, "icons", "backlog", "low", "claude", 21],
    [2, t.context("title")`Redraw the planet`, "icons", "done", "high", "claude", 0],
    [3, t.context("title")`Draw the app emblems`, "icons", "done", "medium", "claude", 0],
    [7, t.context("title")`Draw the banner`, "launch", "done", "medium", "claude", -1],
    [1, t.context("title")`Draw the icons`, "icons", "done", "high", "claude", -1],
    [8, t.context("title")`Draw the brand logos`, "icons", "done", "medium", "claude", -2],
    [9, t.context("title")`Draw the animal avatars`, "icons", "done", "low", "claude", -4],
    [10, t.context("title")`Add a language menu`, "website", "done", "medium", "claude", -5],
    [11, t.context("title")`Add a phone to the demo`, "website", "done", "low", "claude", -6],
];

/** What some tasks ask for, by the number of each. */
const DESCRIPTIONS: Readonly<Record<number, Message>> = {
    1: t`Every icon by hand, on a grid of 24 px.`,
    2: t`One drawing for large sizes, one for small ones and one for 16 px.`,
    3: t`One object for each app, in the color of the app.`,
    4: t`Seven languages. Each comment has to fit its card.`,
    5: t`One page with a demo you can click through.`,
    6: t`The essay goes live on January 1.`,
    12: t`About ten words each, easy to read the first time.`,
    14: t`Use the new planet everywhere.`,
};

/** How many releases are in the inbox, the older ones archived. */
const RECENT_RELEASES = 2;

/** The latest releases on GitHub: when each came out, and the first of its changes. */
const RELEASES: readonly (readonly [
    version: string,
    day: number,
    hour: number,
    changes: readonly string[],
])[] = [
    [
        "2026.12.206",
        -1,
        13.5,
        [
            "perf(@destack/machine): reuse SpacePartition.call in Origin",
            "feat(@destack/build): instrument BuildStore.host",
            "feat(@destack/machine): serve OriginPath.end in Origin",
        ],
    ],
    [
        "2026.12.204",
        -1,
        10,
        [
            "feat(@destack/installation): add relation guest to installation",
            "feat(@destack/machine): add SpaceProjector.guests",
        ],
    ],
    [
        "2026.12.202",
        -1,
        6.5,
        [
            "perf(@destack/object): share the types of ObjectType.compose across stores",
            "perf(@destack/build): share BuildLayer.lists in BuildStore",
        ],
    ],
    [
        "2026.12.201",
        -1,
        5,
        [
            "fix(@destack/db): join the references of BlobStore.#referencing with combine",
            "perf(@destack/access): join the steps of Lookup.#walk in one term",
        ],
    ],
    [
        "2026.12.192",
        -2,
        20.75,
        [
            "feat(@destack/db): add Expression.replace",
            "fix(@platform/site): adapt the views to touch screens",
        ],
    ],
    [
        "2026.12.190",
        -2,
        18.75,
        [
            "fix(@destack/universe): close idle connections in DurableObjectUniverse",
            "perf(@destack/db): skip fetch_types in PostgresPool",
        ],
    ],
    [
        "2026.12.189",
        -2,
        17.25,
        [
            "fix(@destack/build): omit devDependencies in frozen Workspace.install",
            "feat(@destack/machine): move the branch of a release in CheckoutServer",
        ],
    ],
];

/** The other emails: a failed check, what you bought, and those between you and Claude. */
const THREADS: readonly {
    /** The identifier. */
    readonly id: string;
    /** The subject. */
    readonly title: Message;
    /** Who it is with. */
    readonly sender: string;
    /** What it is about. */
    readonly topic: Topic | null;
    /** Where it is. */
    readonly mailbox: Mailbox;
    /** Whether you have not read it. */
    readonly isUnread: boolean;
    /** The messages: the sender, the day, the hour and the text. */
    readonly letters: readonly (readonly [
        sender: string,
        day: number,
        hour: number,
        text: Message,
    ])[];
}[] = [
    {
        id: "mail-website",
        title: t`The website is ready for your review`,
        sender: "Claude",
        topic: "website",
        mailbox: "inbox",
        isUnread: true,
        letters: [
            [
                "Claude",
                0,
                10.2,
                t`The new website is ready in seven languages. Please check the German version first, its words are the longest.`,
            ],
        ],
    },
    {
        id: "mail-planet",
        title: t`Three drawings of the planet`,
        sender: "Claude",
        topic: "icons",
        mailbox: "inbox",
        isUnread: false,
        letters: [
            [
                "Claude",
                -2,
                16,
                t`The planet has three drawings now: fine pixels from 128 px, larger ones from 64 px, and a plain shadow below.`,
            ],
            ["Florian", -1, 9.5, t`The small one works well. Can the pixels be calmer?`],
            [
                "Claude",
                -1,
                11.25,
                t`There are fewer pixels now. All three drawings are on the canvas.`,
            ],
        ],
    },
    {
        id: "mail-check",
        title: t`Check failed on main (e34c3f8)`,
        sender: "GitHub",
        topic: "releases",
        mailbox: "inbox",
        isUnread: false,
        letters: [
            [
                "GitHub",
                -1,
                22.5,
                t`The check of commit e34c3f8 failed: remove Once<CloudflareMachine> from MachineWorker`,
            ],
        ],
    },
    {
        id: "mail-groceries",
        title: t`The groceries arrive on Monday`,
        sender: "Market",
        topic: null,
        mailbox: "inbox",
        isUnread: false,
        letters: [
            [
                "Market",
                -1,
                20,
                t`Tomatoes, onions, broth, cream, basil and bread are in your order. You paid CHF 84.60 by card.`,
            ],
        ],
    },
    {
        id: "mail-cookbook",
        title: t`The cookbook app is ready`,
        sender: "Claude",
        topic: null,
        mailbox: "inbox",
        isUnread: false,
        letters: [
            [
                "Claude",
                -1,
                18.5,
                t`All your recipes are in the new app. You can plan the week there and make a shopping list.`,
            ],
        ],
    },
    {
        id: "mail-server",
        title: t`Invoice for the server`,
        sender: "Hosting",
        topic: null,
        mailbox: "inbox",
        isUnread: false,
        letters: [["Hosting", -2, 9, t`The server costs CHF 24.00 in December. You paid by card.`]],
    },
    {
        id: "mail-emblems",
        title: t.context("title")`Colors of the app emblems`,
        sender: "Claude",
        topic: "icons",
        mailbox: "inbox",
        isUnread: false,
        letters: [
            [
                "Claude",
                -3,
                15,
                t`Each color stands for what you do in the app: green gets things done, blue connects and red plans time. The full list is in Pages.`,
            ],
        ],
    },
    {
        id: "mail-essay",
        title: t.context("title")`The essay is ready`,
        sender: "Claude",
        topic: "launch",
        mailbox: "snoozed",
        isUnread: false,
        letters: [
            ["Claude", -1, 17, t`Every link in the essay works, so it can go live on January 1.`],
        ],
    },
    {
        id: "mail-receipt",
        title: t.context("title")`Receipt for your book`,
        sender: "Bookshop",
        topic: null,
        mailbox: "archive",
        isUnread: false,
        letters: [["Bookshop", -6, 12, t`Thank you for your order. You paid CHF 32.90 by card.`]],
    },
    {
        id: "mail-avatars",
        title: t.context("title")`New animal avatars`,
        sender: "Claude",
        topic: "icons",
        mailbox: "archive",
        isUnread: false,
        letters: [
            [
                "Claude",
                -4,
                14.5,
                t`You can pick an animal as your avatar now. The sheep is yellow.`,
            ],
        ],
    },
];

/** The week around the website: the title, the first day, and its hours or its last day. */
const PLANS: readonly (readonly [
    id: string,
    title: Message,
    calendar: CalendarName,
    color: Hue,
    day: number,
    hours: readonly [start: number, end: number] | number,
])[] = [
    ["redesign", t.context("title")`Website redesign`, "destack", "purple", 0, 3],
    ["launch", t.context("title")`Essay goes live`, "destack", "orange", 4, 4],
    ["eve", t.context("title")`New Year’s Eve`, "holidays", "gray", 3, 3],
    ["new-year", t.context("title")`New Year’s Day`, "holidays", "gray", 4, 4],
    ["plan", t.context("title")`Plan the week`, "destack", "blue", 0, [9, 9.75]],
    ["emblems-review", t.context("title")`Review the emblems`, "destack", "purple", 0, [14, 15.5]],
    ["german", t`Check the German version`, "destack", "blue", 1, [10, 11.5]],
    ["phone", t`Try the website on a phone`, "destack", "blue", 1, [14, 15]],
    ["comments", t.context("title")`Write the comments`, "destack", "purple", 2, [9.5, 12]],
    ["live", t.context("title")`Website goes live`, "destack", "orange", 2, [15, 16]],
    ["read-essay", t`Read the essay once more`, "destack", "blue", 3, [9.5, 10.5]],
];

/** The hours a release takes in the calendar. */
const RELEASE_HOURS = 0.5;

/** The first lines of the essay, in English as it is published. */
const ESSAY = `> Destack is an **open-source software engine** for general purpose application software, just like Unity and Unreal are engines for games.

To unify software, Destack **standardises software production and deployment**:

1. **Build first-class custom software**, with your AI in a standardised pipeline.
2. **Integrate every app and agent**: one account, one database, no walls.
3. **Control your whole stack**: your data, your context, your machine.

## The Software Engine

General purpose software is now hitting similar issues that games have long solved.
The principal components have ossified, but they're scattered and reconstituted a thousand different ways.
Now, _all_ software needs a proper "software engine".
`;

/** The rules for our icons, in English as `@destack/icon` publishes them. */
const DRAWING = `Draw each icon like a quick sketch by a good illustrator.
Keep only the lines that make the thing recognisable, like Picasso's bull.

1. Draw the shape most people already know.
2. Cut every line the icon still reads without, and keep every line it needs to read at a glance.
3. Draw it light, calm and simple, with clean curves.
4. Check it at 16 px, next to its siblings.
5. Give siblings the same detail, weight and viewpoint.
6. Build it from the parts of our own icons, never from another set's shapes.
`;

/** What each color of an emblem says, in English as `@destack/icon` publishes it. */
const COLORS = `The color of an app says what you do in it.

- **Orange**: use Destack itself, such as Home
- **Yellow**: write and learn, such as Pages
- **Green**: get things done, such as Tasks
- **Blue**: connect to people and systems, such as Mail
- **Red**: plan time, such as Calendar
- **Purple**: make things, such as Canvas
- **Cyan**: watch and find things, such as Inbox
- **Brown**: handle money and goods, such as Finance
- **Pink**: cook, play and rest, such as a cookbook
- **Gray**: set up and store things, such as Settings
`;

/** The rules for our code, in English as the repository publishes them. */
const WRITING = `Write code and prose that read plain and boring.

1. Names MUST be obvious, clear and idiomatic to their language and topic.
2. Names SHOULD use shorter, stronger nouns and verbs.
3. Code SHOULD be minimal: every line is a liability.
4. Comments MUST state plainly what is.
5. Prose MUST be plain, simple technical English in the active voice.
`;

/** The time tracked on tasks: the day, then the hours it starts and ends, the first one running. */
const ENTRIES: readonly (readonly [
    task: number,
    by: Author,
    day: number,
    start: number,
    end: number | null,
])[] = [
    [5, "florian", 0, 9.75, null],
    [2, "florian", 0, 8, 9],
    [12, "florian", -1, 14, 16.25],
    [2, "florian", -1, 10, 12.5],
    [4, "florian", -2, 13, 15.5],
    [1, "florian", -2, 9, 12],
    [7, "florian", -3, 9.5, 12],
    [3, "florian", -3, 13, 14.5],
    [3, "florian", -5, 9, 11.5],
    [1, "florian", -5, 12.5, 16],
    [1, "florian", -6, 10, 12],
    [7, "florian", -6, 13, 16],
    [4, "claude", 0, 8.5, 10.25],
    [5, "claude", -1, 9, 13],
    [4, "claude", -1, 14, 16],
    [13, "claude", -2, 10, 12.5],
    [5, "claude", -2, 13, 14.5],
    [3, "claude", -3, 9, 12],
    [3, "claude", -5, 10, 13],
    [7, "claude", -6, 14, 17],
];

/** The exercises, by name. */
const EXERCISES = {
    squat: t.context("label")`Squat`,
    deadlift: t.context("label")`Deadlift`,
    bench: t.context("label")`Bench press`,
    row: t.context("label")`Barbell row`,
    press: t.context("label")`Overhead press`,
    pullUp: t.context("label")`Pull-up`,
} as const;

/** The days of the workouts, from the one planned back over the last eight weeks. */
const WORKOUT_DAYS = { lower: 2, upper: 0, week: 7 } as const;

/** An example training log: the weights of each exercise by week, the next one first. */
const TRAINING = {
    lower: {
        title: t.context("title")`Lower body`,
        exercises: [
            [EXERCISES.squat, 5, 5, [95, 92.5, 90, 87.5, 87.5, 82.5, 80, 77.5, 72.5]],
            [EXERCISES.deadlift, 3, 5, [120, 117.5, 115, 110, 107.5, 107.5, 102.5, 100, 95]],
            [EXERCISES.press, 4, 6, [47.5, 45, 45, 42.5, 42.5, 40, 40, 37.5, 35]],
        ],
    },
    upper: {
        title: t.context("title")`Upper body`,
        exercises: [
            [EXERCISES.bench, 5, 5, [72.5, 70, 70, 67.5, 65, 65, 62.5, 60]],
            [EXERCISES.row, 4, 8, [65, 62.5, 60, 60, 57.5, 55, 55, 52.5]],
            [EXERCISES.pullUp, 3, 8, [0, 0, 0, 0, 0, 0, 0, 0]],
        ],
    },
} as const;

/** An example of your own weight by week, the latest first. */
export const BODY_WEIGHTS = [79.8, 80.3, 81, 81.4, 82.2, 82.9, 83.3, 84.1, 84.6] as const;

/** The sets of the planned workout done so far. */
const SETS_DONE = [3, 0, 0] as const;

/** An example shelf: the cover, your page, your stars, the day finished and who recommended it. */
const BOOKS: readonly (readonly [
    title: string,
    author: string,
    shelf: Shelf,
    rating: number,
    cover: Hue,
    art: Art,
    page: number,
    pages: number,
    finished?: number | null,
    advisor?: Author,
])[] = [
    ["Dune", "Frank Herbert", "reading", 0, "orange", "dune", 312, 604],
    ["The Design of Everyday Things", "Don Norman", "reading", 0, "yellow", "door", 84, 368],
    [
        "The Left Hand of Darkness",
        "Ursula K. Le Guin",
        "next",
        0,
        "cyan",
        "ice",
        0,
        304,
        null,
        "mia",
    ],
    ["Understanding Comics", "Scott McCloud", "next", 0, "pink", "panels", 0, 224, null, "claude"],
    ["Invisible Cities", "Italo Calvino", "next", 0, "blue", "cities", 0, 165],
    ["The Mythical Man-Month", "Fred Brooks", "finished", 4, "brown", "month", 322, 322, -19],
    ["The Hobbit", "J. R. R. Tolkien", "finished", 5, "green", "hill", 310, 310, -48, "mia"],
    ["Gödel, Escher, Bach", "Douglas Hofstadter", "finished", 5, "purple", "rings", 777, 777, -82],
    ["Cosmos", "Carl Sagan", "finished", 5, "blue", "stars", 365, 365, -139],
    ["Moby-Dick", "Herman Melville", "finished", 4, "cyan", "whale", 635, 635, -166],
    ["The Time Machine", "H. G. Wells", "finished", 4, "yellow", "dial", 118, 118, -174],
    ["Flatland", "Edwin A. Abbott", "finished", 3, "pink", "shapes", 96, 96, -224],
    [
        "Twenty Thousand Leagues",
        "Jules Verne",
        "finished",
        5,
        "green",
        "porthole",
        394,
        394,
        -271,
        "mia",
    ],
    ["The War of the Worlds", "H. G. Wells", "finished", 4, "red", "tripod", 192, 192, -330],
];

/** An example month: each payment, its amount in centimes, its day, and whether it repeats. */
const PAYMENTS: readonly (readonly [
    id: string,
    title: Message,
    category: Category,
    amount: number,
    day: number,
    repeats?: "monthly",
])[] = [
    ["groceries", t.context("title")`Groceries`, "food", 84_60, -1],
    ["server", t.context("title")`Server`, "work", 24_00, -2, "monthly"],
    ["lunch", t.context("title")`Lunch with Mia`, "food", 38_50, -3],
    ["groceries-3", t.context("title")`Groceries`, "food", 57_20, -5],
    ["books", t.context("title")`A new book`, "fun", 32_90, -6],
    ["domain", t.context("title")`Domain of the website`, "work", 12_00, -7],
    ["train", t.context("title")`Train tickets`, "travel", 51_00, -9],
    ["groceries-2", t.context("title")`Groceries`, "food", 91_35, -12],
    ["bike", t.context("title")`Bike repair`, "travel", 45_00, -14],
    ["concert", t.context("title")`Concert tickets`, "fun", 96_00, -16],
    ["groceries-1", t.context("title")`Groceries`, "food", 73_80, -19],
    ["power", t.context("title")`Electricity`, "home", 62_00, -20, "monthly"],
    ["gym", t.context("title")`Gym`, "fun", 79_00, -26, "monthly"],
    ["rent", t.context("title")`Rent`, "home", 1650_00, -27, "monthly"],
];

/** An example of what you spent in each of the five months before, the oldest first. */
export const MONTHS_SPENT = [2590_00, 2730_00, 2555_00, 2480_00, 2610_00] as const;

/** An example budget for a month, by category. */
export const BUDGETS: Readonly<Record<Category, number>> = {
    home: 1750_00,
    food: 450_00,
    travel: 150_00,
    fun: 200_00,
    work: 50_00,
};

/** The ingredients, by name. */
const INGREDIENTS = {
    apple: t.context("label")`Apples`,
    basil: t.context("label")`Basil leaves`,
    bread: t.context("label")`Bread`,
    broth: t.context("label")`Vegetable broth`,
    butter: t.context("label")`Butter`,
    cheese: t.context("label")`Cheese`,
    chickpeas: t.context("label")`Chickpeas`,
    coconut: t.context("label")`Coconut milk`,
    cream: t.context("label")`Cream`,
    cucumber: t.context("label")`Cucumbers`,
    egg: t.context("label")`Eggs`,
    flour: t.context("label")`Flour`,
    milk: t.context("label")`Milk`,
    mushroom: t.context("label")`Mushrooms`,
    onion: t.context("label")`Onions`,
    rice: t.context("label")`Rice`,
    tomato: t.context("label")`Tomatoes`,
    wine: t.context("label")`White wine`,
} as const;

/** An example cookbook: the time, the day planned, what each person needs, and the steps. */
const RECIPES: readonly {
    /** The picture, which also identifies it. */
    readonly dish: Dish;
    /** The title. */
    readonly title: Message;
    /** The hue behind the picture. */
    readonly hue: Hue;
    /** The minutes it takes. */
    readonly minutes: number;
    /** The stars you gave it. */
    readonly rating: number;
    /** The day you cooked it last. */
    readonly cooked: number;
    /** The day planned, null for none. */
    readonly day: number | null;
    /** What each person needs. */
    readonly needs: readonly (readonly [name: Message, amount: number, unit: Ingredient["unit"]])[];
    /** The steps. */
    readonly steps: readonly Message[];
}[] = [
    {
        dish: "soup",
        title: t.context("title")`Tomato soup`,
        hue: "yellow",
        minutes: 35,
        rating: 4,
        cooked: -12,
        day: 0,
        needs: [
            [INGREDIENTS.tomato, 300, "gram"],
            [INGREDIENTS.onion, 0.5, null],
            [INGREDIENTS.broth, 150, "milliliter"],
            [INGREDIENTS.cream, 30, "milliliter"],
            [INGREDIENTS.basil, 4, null],
            [INGREDIENTS.bread, 80, "gram"],
        ],
        steps: [
            t`Roast the tomatoes and the onions for 20 minutes.`,
            t`Add the broth, cook for 10 minutes, then blend.`,
            t`Serve with cream, basil and toasted bread.`,
        ],
    },
    {
        dish: "curry",
        title: t.context("title")`Chickpea curry`,
        hue: "green",
        minutes: 30,
        rating: 5,
        cooked: -9,
        day: 1,
        needs: [
            [INGREDIENTS.chickpeas, 120, "gram"],
            [INGREDIENTS.coconut, 100, "milliliter"],
            [INGREDIENTS.tomato, 100, "gram"],
            [INGREDIENTS.onion, 0.5, null],
            [INGREDIENTS.rice, 75, "gram"],
        ],
        steps: [
            t`Fry the onions with the spices.`,
            t`Add everything else, cook for 20 minutes and serve with rice.`,
        ],
    },
    {
        dish: "fondue",
        title: t.context("title")`Cheese fondue`,
        hue: "red",
        minutes: 25,
        rating: 5,
        cooked: -27,
        day: 3,
        needs: [
            [INGREDIENTS.cheese, 200, "gram"],
            [INGREDIENTS.wine, 90, "milliliter"],
            [INGREDIENTS.bread, 200, "gram"],
        ],
        steps: [
            t`Warm the wine, then melt the cheese in it.`,
            t`Stir until smooth, and keep stirring as you eat.`,
        ],
    },
    {
        dish: "pizza",
        title: t.context("title")`Pizza Margherita`,
        hue: "blue",
        minutes: 90,
        rating: 5,
        cooked: -5,
        day: null,
        needs: [
            [INGREDIENTS.flour, 150, "gram"],
            [INGREDIENTS.tomato, 80, "gram"],
            [INGREDIENTS.cheese, 100, "gram"],
            [INGREDIENTS.basil, 5, null],
        ],
        steps: [
            t`Let the dough rise for an hour.`,
            t`Bake as hot as your oven goes, about 8 minutes.`,
        ],
    },
    {
        dish: "risotto",
        title: t.context("title")`Mushroom risotto`,
        hue: "purple",
        minutes: 40,
        rating: 4,
        cooked: -16,
        day: null,
        needs: [
            [INGREDIENTS.rice, 80, "gram"],
            [INGREDIENTS.mushroom, 120, "gram"],
            [INGREDIENTS.broth, 300, "milliliter"],
            [INGREDIENTS.butter, 20, "gram"],
            [INGREDIENTS.cheese, 25, "gram"],
        ],
        steps: [
            t`Fry the mushrooms and set them aside.`,
            t`Add the broth to the rice a ladle at a time, then the rest.`,
        ],
    },
    {
        dish: "salad",
        title: t.context("title")`Greek salad`,
        hue: "orange",
        minutes: 15,
        rating: 3,
        cooked: -20,
        day: null,
        needs: [
            [INGREDIENTS.tomato, 150, "gram"],
            [INGREDIENTS.cucumber, 0.5, null],
            [INGREDIENTS.onion, 0.25, null],
            [INGREDIENTS.cheese, 60, "gram"],
        ],
        steps: [t`Cut everything into large pieces, the cheese last.`],
    },
    {
        dish: "pancakes",
        title: t.context("title")`Pancakes`,
        hue: "cyan",
        minutes: 20,
        rating: 5,
        cooked: -8,
        day: null,
        needs: [
            [INGREDIENTS.flour, 60, "gram"],
            [INGREDIENTS.milk, 120, "milliliter"],
            [INGREDIENTS.egg, 1, null],
            [INGREDIENTS.butter, 10, "gram"],
        ],
        steps: [t`Let the batter rest for 10 minutes, then bake them in butter.`],
    },
    {
        dish: "pie",
        title: t.context("title")`Apple pie`,
        hue: "pink",
        minutes: 75,
        rating: 4,
        cooked: -23,
        day: null,
        needs: [
            [INGREDIENTS.apple, 1.5, null],
            [INGREDIENTS.flour, 50, "gram"],
            [INGREDIENTS.butter, 25, "gram"],
            [INGREDIENTS.egg, 0.25, null],
        ],
        steps: [t`Fill the dough with the apples and bake for 45 minutes.`],
    },
];

/** The people a recipe serves at first. */
const PEOPLE = 2;

/** How many ingredients of tonight's recipe are on your counter. */
const READY = 2;

/** The objects linked at first. */
const LINKS: SpaceContents["links"] = [
    ["TASK-6", "essay"],
    ["TASK-6", "launch"],
    ["essay", "launch"],
    ["TASK-5", "website"],
    ["TASK-12", "website"],
    ["TASK-12", "comments"],
    ["TASK-4", "website"],
    ["TASK-1", "drawing"],
    ["TASK-2", "planet"],
    ["TASK-2", "mail-planet"],
    ["planet", "mail-planet"],
    ["TASK-3", "emblems"],
    ["TASK-3", "colors"],
    ["colors", "mail-emblems"],
    ["TASK-4", "mail-website"],
    ["TASK-5", "mail-website"],
    ["essay", "mail-essay"],
    ["github", "mail-2026.12.206"],
    ["workout-lower-0", "workout-upper-0"],
    ["book-1", "drawing"],
    ["payment-books", "mail-receipt"],
    ["payment-books", "book-3"],
    ["recipe-soup", "mail-cookbook"],
    ["payment-groceries", "recipe-soup"],
    ["payment-groceries", "mail-groceries"],
    ["payment-server", "mail-server"],
    ["payment-domain", "website"],
    ["recipe-fondue", "eve"],
];

/** The activity at first: when, what with any reactions, and the task's state before, or "new". */
const CHANGES: readonly (readonly [
    object: string,
    by: Author,
    day: number,
    hour: number,
    text: Message,
    reactions: Readonly<Record<string, number>> | null,
    before?: TaskState | "new",
])[] = [
    ["payment-books", "claude", -6, 12.1, t`added this from the receipt`, null],
    ["TASK-9", "claude", -5, 11, t.context("label")`finished this`, null, "started"],
    ["drawing", "florian", -5, 15, t.context("label")`wrote this`, null, "new"],
    ["TASK-1", "claude", -5, 16.25, t.context("label")`finished this`, null, "started"],
    ["colors", "claude", -4, 10, t.context("label")`wrote this`, null, "new"],
    ["emblems", "claude", -4, 14.5, t.context("label")`created this`, null, "new"],
    ["TASK-3", "claude", -3, 14.5, t`Every emblem is on the canvas now.`, {}],
    ["TASK-3", "florian", -3, 14.75, t`The stopwatch is my favorite.`, { "⏱️": 2 }],
    ["TASK-3", "claude", -3, 15, t.context("label")`finished this`, null, "started"],
    ["TASK-2", "florian", -1, 10.5, t`Can the pixels be calmer?`, {}],
    ["TASK-2", "claude", -1, 11.25, t`There are fewer pixels now, please look again.`, { "👍": 1 }],
    ["TASK-2", "claude", -1, 12.5, t.context("label")`finished this`, null, "started"],
    ["mail-planet", "florian", -1, 13.25, t`We keep all three.`, { "🪐": 1 }],
    ["workout-lower-0", "florian", -1, 17, t`moved this in the calendar`, null],
    ["workout-lower-0", "florian", -1, 17.1, t`Squats at 97.5 kg next week.`, { "👍": 1 }],
    ["book-1", "claude", -1, 20, t`linked How we draw icons`, null],
    ["book-1", "florian", -1, 20.5, t`The part about doors is great.`, { "👀": 1 }],
    ["recipe-soup", "claude", -1, 18.75, t`planned this for Monday`, null],
    ["recipe-soup", "florian", -1, 19, t`More basil this time.`, { "👍": 1 }],
    ["essay", "florian", -1, 21.25, t.context("label")`wrote this`, null, "new"],
    ["TASK-6", "florian", 0, 8.25, t.context("label")`created this`, null, "new"],
    ["TASK-6", "claude", 0, 8.3, t`linked Introducing Destack`, null],
    ["TASK-6", "claude", 0, 8.5, t`Is the title final?`, {}],
    ["TASK-6", "florian", 0, 8.6, t`Yes, keep it.`, { "👍": 1 }],
    ["TASK-12", "florian", 0, 8.9, t.context("label")`created this`, null, "new"],
    ["TASK-12", "claude", 0, 9.4, t`All of them are ten words or less now.`, {}],
    ["TASK-12", "florian", 0, 9.5, t`Much easier to read.`, { "👍": 1 }],
    ["TASK-5", "claude", 0, 9.7, t.context("label")`started this`, null, "todo"],
    ["TASK-4", "claude", 0, 9.8, t`The website is in six more languages now.`, {}],
    ["TASK-4", "claude", 0, 9.85, t`German is ready, please check it first.`, { "👀": 1 }],
    ["TASK-4", "claude", 0, 9.9, t`asked for your review`, null, "started"],
    ["planet", "claude", 0, 10.3, t.context("label")`drew on this`, null],
    ["planet", "mia", 0, 10.5, t.context("label")`drew on this`, null],
];

/** The hour a workout ends at. */
const WORKOUT_END = 18.5;

/** The look of the canvas's shapes. */
const LOOK: CanvasStyle = {
    color: "gray",
    background: "gray",
    fill: "semi",
    dash: "solid",
    stroke: "medium",
    text: "medium",
    font: "sans",
    align: "center",
    verticalAlign: "middle",
    opacity: 1,
};

/** Share an object with some contacts, who edit it. */
function sharingOf(id: string, contacts: readonly Author[]): Sharing {
    return {
        id,
        access: "open",
        link: null,
        grants: contacts.map((to) => ({ to, role: "editor" })),
    };
}

/** Read the title and the project of the task of an entry. */
function workOf(task: number, render: Render): Pick<Entry, "title" | "project" | "task"> {
    const [number, title, project] = present(
        TASKS.find(([each]) => each === task),
        `task ${String(task)}`,
    );

    return { title: render(title), project, task: `TASK-${String(number)}` };
}

/** Write a page. */
function pageOf(
    id: string,
    parent: string | null,
    emoji: string,
    title: string,
    body: string,
): Page {
    return { type: "page", id, parent, emoji, title, body: bufferOf(body) };
}

/** Read the training log: the lower body planned, then both halves back over the weeks. */
function workoutsOf(story: Story, render: Render): readonly Workout[] {
    // write a half of the body in a week
    const workoutOf = (half: "lower" | "upper", week: number): Workout => {
        const day = WORKOUT_DAYS[half] - week * WORKOUT_DAYS.week;
        const isDone = day <= 0;

        return {
            type: "workout",
            body: bufferOf(""),
            id: `workout-${half}-${String(week)}`,
            title: render(TRAINING[half].title),
            day: story.date(day),
            exercises: TRAINING[half].exercises.map(
                ([name, sets, repetitions, weights], index) => ({
                    name: render(name),
                    weight: weights[week] ?? 0,
                    sets,
                    repetitions,
                    done: isDone ? sets : (SETS_DONE[index] ?? 0),
                }),
            ),
            isDone,
        };
    };

    return TRAINING.lower.exercises[0][3].flatMap((_, week) =>
        week < TRAINING.upper.exercises[0][3].length
            ? [workoutOf("lower", week), workoutOf("upper", week)]
            : [workoutOf("lower", week)],
    );
}

/** Read the contents of the demo's space in the week of a story, in the reader's language. */
export function contentsOf(story: Story, render: Render): SpaceContents {
    // write the pages
    const pages = [
        pageOf("essay", null, "🪐", "Introducing Destack", ESSAY),
        pageOf(
            "website",
            null,
            "🌍",
            "destack.sh",
            [
                `## ${render(t.context("title")`Open`)}`,
                "- [ ] @[task:TASK-5]",
                "- [ ] @[task:TASK-6]",
                "- [ ] @[task:TASK-4]",
                "- [ ] @[task:TASK-15]",
                `## ${render(t.context("title")`Done`)}`,
                "- [x] @[task:TASK-2]",
                "- [x] @[task:TASK-3]",
                "- [x] @[task:TASK-10]",
            ].join("\n\n"),
        ),
        pageOf(
            "drawing",
            "website",
            "✏️",
            render(t.context("title")`How we draw icons`),
            `${DRAWING}\n@[canvas:planet]`,
        ),
        pageOf(
            "colors",
            "website",
            "🎨",
            render(t.context("title")`Emblem colors`),
            `${COLORS}\n@[canvas:emblems]`,
        ),
        pageOf("writing", null, "📏", render(t.context("title")`How we write code`), WRITING),
    ];

    // read the time tracked and the training
    const entries = ENTRIES.map(([task, by, day, start, end], index): Entry => ({
        type: "entry",
        body: bufferOf(""),
        id: `entry-${String(index)}`,
        ...workOf(task, render),
        by,
        start: story.at(day, wallTimeOf(start)),
        end: end === null ? null : story.at(day, wallTimeOf(end)),
    }));
    const workouts = workoutsOf(story, render);

    // fill the lists
    const lists: Omit<SpaceContents, "texts"> = {
        pages,
        tasks: TASKS.map(([number, title, project, state, priority, assignee, due]): Task => ({
            type: "task",
            id: `TASK-${String(number)}`,
            title: render(title),
            project,
            state,
            priority,
            assignee,
            due: story.date(due),
            body: bufferOf(DESCRIPTIONS[number] === undefined ? "" : render(DESCRIPTIONS[number])),
        })),
        emails: emailsOf(story, render),
        events: eventsOf(story, render),
        contacts: CONTACTS.map(([id, name, kind, role, hue, mark]): Contact => ({
            type: "contact",
            body: bufferOf(""),
            kind,
            id,
            title: name,
            role: render(role),
            address: "",
            hue,
            mark,
        })),
        entries,
        workouts,
        books: BOOKS.map(
            (
                [title, author, shelf, rating, cover, art, page, length, finished, advisor],
                index,
            ): Book => ({
                type: "book",
                body: bufferOf(""),
                id: `book-${String(index)}`,
                title,
                author,
                shelf,
                rating,
                cover,
                art,
                page,
                pages: length,
                finished: typeof finished === "number" ? story.date(finished) : null,
                advisor: advisor ?? null,
            }),
        ),
        payments: PAYMENTS.map(([id, title, category, amount, day, repeats]): Payment => ({
            type: "payment",
            body: bufferOf(""),
            id: `payment-${id}`,
            title: render(title),
            category,
            amount,
            day: story.date(day),
            isMonthly: repeats === "monthly",
        })),
        recipes: RECIPES.map(
            ({ dish, title, hue, minutes, rating, cooked, day, needs, steps }): Recipe => ({
                type: "recipe",
                body: bufferOf(
                    steps.map((step, index) => `${String(index + 1)}. ${render(step)}`).join("\n"),
                ),
                id: `recipe-${dish}`,
                title: render(title),
                dish,
                hue,
                minutes,
                people: PEOPLE,
                rating,
                cooked: story.date(cooked),
                ingredients: needs.map(([name, amount, unit], index) => ({
                    name: render(name),
                    amount,
                    unit,
                    isReady: day === 0 && index < READY,
                })),
                day: day === null ? null : story.date(day),
            }),
        ),
        canvases: [
            {
                type: "canvas",
                id: "planet",
                title: render(t.context("title")`The planet`),
                body: bufferOf(""),
            },
            {
                type: "canvas",
                id: "emblems",
                title: render(t.context("title")`App emblems`),
                body: bufferOf(""),
            },
        ],
        shapes: [...planetShapesOf(render), ...emblemShapesOf(render)],
        sharings: [
            ...TASKS.map(([number]) => sharingOf(`TASK-${String(number)}`, ["claude", "chatgpt"])),
            ...pages.map(({ id }) => sharingOf(id, ["mia", "claude"])),
            ...["planet", "emblems"].map((id) => sharingOf(id, ["mia", "claude", "chatgpt"])),
        ],
        links: [
            ...LINKS,
            ...ENTRIES.map(
                ([task], index) => [`TASK-${String(task)}`, `entry-${String(index)}`] as const,
            ),
        ],
        changes: changesOf(story, entries, workouts, render),
    };

    // read the text of each object
    const objects = [
        ...lists.pages,
        ...lists.tasks,
        ...lists.emails,
        ...lists.events,
        ...lists.contacts,
        ...lists.entries,
        ...lists.workouts,
        ...lists.books,
        ...lists.payments,
        ...lists.recipes,
        ...lists.canvases,
    ];

    return { ...lists, texts: new Map(objects.map(({ id, body }) => [id, body.read()])) };
}

/** Read the activity: what everyone did, the timers started and the workouts finished. */
function changesOf(
    story: Story,
    entries: readonly Entry[],
    workouts: readonly Workout[],
    render: Render,
): readonly Change[] {
    // read what everyone did
    const told = CHANGES.map(([object, by, day, hour, text, reactions, before], index): Change => ({
        id: `change-${String(index)}`,
        object,
        by,
        text: render(text),
        at: story.at(day, wallTimeOf(hour)),
        act: before === "new" ? "created" : reactions === null ? "edited" : "commented",
        before: before === undefined || before === "new" ? null : before,
        reactions: reactions ?? {},
    }));

    // add each timer and each workout
    const started = entries.map(({ id, by, start }): Change => ({
        id: `change-${id}`,
        object: id,
        by,
        text: render(t.context("label")`started the timer`),
        at: start,
        act: "created",
        before: null,
        reactions: {},
    }));
    const finished = workouts
        .filter(({ isDone, day }) => isDone && day < story.monday)
        .map(({ id, day }): Change => ({
            id: `change-${id}`,
            object: id,
            by: "florian",
            text: render(t.context("label")`finished this`),
            at: story.on(day, wallTimeOf(WORKOUT_END)),
            act: "edited",
            before: null,
            reactions: {},
        }));

    return [...told, ...started, ...finished].toSorted((one, other) => one.at - other.at);
}

/** Make the backups of a space at first: this morning's, last night's and last week's. */
export function backupsOf(story: Story, contents: SpaceContents): readonly Backup[] {
    // leave out what Monday brought
    const night = {
        ...contents,
        tasks: contents.tasks.filter(({ id }) => id !== "TASK-6"),
    };

    return [
        { at: story.at(0, wallTimeOf(10)), by: "florian", contents },
        { at: story.at(-1, wallTimeOf(22)), by: null, contents: night },
        {
            at: story.at(-7, wallTimeOf(22)),
            by: null,
            contents: {
                ...night,
                tasks: night.tasks.slice(0, 5),
                pages: contents.pages.slice(0, 2),
                entries: [],
                workouts: [],
                books: [],
                payments: [],
                recipes: [],
            },
        },
    ];
}

/** Read the words of a text on one line. */
export function wordsIn(body: LocalTextBuffer): string {
    return body
        .read()
        .read()
        .text()
        .replaceAll(/[\s\u{FFFC}]+/gu, " ")
        .trim();
}

/** Read a text in Markdown into a buffer to edit, its mentions as nodes. */
export function bufferOf(markdown: string): LocalTextBuffer {
    // read the blocks, their mentions linked
    const linked = markdown.replaceAll(MENTION, (_, type: ObjectType, id: string) =>
        ObjectMention.markdown(type, id),
    );
    const buffer = new LocalTextBuffer(TextSchema.of(...RICH_TEXT));
    const spans = buffer.schema.flatten(Markdown.parse(linked));

    // write each span at the end, then the marks
    buffer.edit((transaction) => {
        const marked: (readonly [from: number, to: number, name: string, mark: JsonValue])[] = [];
        for (const span of spans) {
            const at = transaction.rope.length;
            transaction.change({
                from: at,
                to: at,
                insert: "text" in span ? span.text : span.node,
            });
            for (const [name, mark] of Object.entries("text" in span ? (span.marks ?? {}) : {})) {
                marked.push([at, transaction.rope.length, name, mark]);
            }
        }
        for (const [from, to, name, mark] of marked) {
            transaction.mark(from, to, buffer.schema.markType(name), mark);
        }
    });

    return buffer;
}

/** Read the emails, newest first: the releases and the other threads. */
function emailsOf(story: Story, render: Render): readonly Email[] {
    // write each release as GitHub sends it
    const releases = RELEASES.map(([version, day, hour, changes], index) => ({
        id: `mail-${version}`,
        title: `Destack ${version}`,
        sender: "GitHub",
        topic: "releases" as const,
        mailbox: index < RECENT_RELEASES ? ("inbox" as const) : ("archive" as const),
        isUnread: index === 0,
        letters: [["GitHub", day, hour, changes.join("\n")] as const],
    }));
    const threads = THREADS.map((thread) => ({
        ...thread,
        title: render(thread.title),
        letters: thread.letters.map(
            ([sender, day, hour, body]) => [sender, day, hour, render(body)] as const,
        ),
    }));

    return [...releases, ...threads]
        .map(({ letters, ...thread }): Email => ({
            type: "email",
            body: bufferOf(""),
            ...thread,
            letters: letters.map(([sender, day, hour, body]) => ({
                sender,
                at: story.at(day, wallTimeOf(hour)),
                text: body,
            })),
            summary: "",
            at: Math.max(...letters.map(([, day, hour]) => story.at(day, wallTimeOf(hour)))),
        }))
        .toSorted((one, other) => other.at - one.at);
}

/** Read the events: the week around the website, then the releases. */
function eventsOf(story: Story, render: Render): readonly Event[] {
    return [
        ...PLANS.map(([id, title, calendar, color, day, hours]): Event => ({
            type: "event",
            body: bufferOf(""),
            id,
            title: render(title),
            calendar,
            color,
            span:
                typeof hours === "number"
                    ? { start: story.date(day), end: story.date(hours) }
                    : {
                          start: story.at(day, wallTimeOf(hours[0])),
                          end: story.at(day, wallTimeOf(hours[1])),
                      },
        })),
        ...RELEASES.map(([version, day, hour]): Event => ({
            type: "event",
            body: bufferOf(""),
            id: `release-${version}`,
            title: `Destack ${version}`,
            calendar: "destack",
            color: "green",
            span: {
                start: story.at(day, wallTimeOf(hour)),
                end: story.at(day, wallTimeOf(hour + RELEASE_HOURS)),
            },
        })),
    ];
}

/** Place a shape of a canvas. */
function shape(
    canvas: string,
    id: string,
    x: number,
    y: number,
    label: string,
    form: CanvasForm,
    look: Partial<CanvasStyle> = {},
): CanvasShape {
    return {
        id: `${canvas}/${id}`,
        parent: null,
        x,
        y,
        rotation: 0,
        isLocked: false,
        style: { ...LOOK, ...look },
        label,
        form,
    };
}

/** Embed an object in a card, a square one without a height. */
function embed(
    object: ReturnType<typeof ObjectMention.reference>,
    width: number,
    height = width,
): CanvasForm {
    return {
        kind: "embed",
        width,
        height,
        object,
        radius: CARD_RADIUS,
        crop: ImageCrop.whole,
        isMirrored: false,
        ...ImageAdjustment.none,
    };
}

/** The planet's three drawings, each with the size it shows at. */
export const PLANETS: readonly {
    /** The size, as the mark names it. */
    readonly size: PlanetSize;
    /** The sizes in pixels it shows at. */
    readonly label: Message;
}[] = [
    { size: "large", label: t`from 128 px` },
    { size: "medium", label: t`from 64 px` },
    { size: "small", label: t`below 64 px` },
];

/** The colors of the planet, as swatches from its globe to its night. */
const PLANET_COLORS = ["orange", "foreground", "yellow"] as const;

/** The first sketches of the planet: the tilt of the ring, none at first. */
const SKETCHES = [null, 0, -0.75, -0.35] as const;

/** The distance from one sketch to the next. */
const SKETCH_STEP = 148;

/** The top of the sketches, over the planets. */
const SKETCH_TOP = -112;

/** The size of a planet on the canvas. */
const PLANET_SIDE = 170;

/** The distance from one planet to the next. */
const PLANET_STEP = 240;

/** Place the lines of a doodle around a point of a canvas. */
function doodle(
    canvas: string,
    id: string,
    x: number,
    y: number,
    lines: Doodle,
    look: Partial<CanvasStyle> = {},
): readonly CanvasShape[] {
    return lines.map((points, index) =>
        shape(
            canvas,
            `${id}-${String(index)}`,
            x,
            y,
            "",
            { kind: "stroke", points, isClosed: false, pen: "ink" },
            { color: "foreground", ...look },
        ),
    );
}

/** Point from one shape of a canvas to another. */
function arrow(
    canvas: string,
    [from, fromX, fromY]: readonly [id: string, x: number, y: number],
    [to, toX, toY]: readonly [id: string, x: number, y: number],
    bend: number,
): CanvasShape {
    const end = (id: string, x: number, y: number) =>
        ({ kind: "bound", shape: `${canvas}/${id}`, anchor: { x, y } }) as const;

    return shape(
        canvas,
        `arrow-${from}-${to}`,
        0,
        0,
        "",
        {
            kind: "arrow",
            start: end(from, fromX, fromY),
            end: end(to, toX, toY),
            bend,
            route: "arc",
            startHead: "none",
            endHead: "arrow",
        },
        { color: "orange" },
    );
}

/** Draw how the planet came to be: sketches, the drawings, and the notes about them. */
function planetShapesOf(render: Render): readonly CanvasShape[] {
    return [
        // sketches
        ...SKETCHES.flatMap((tilt, index) =>
            doodle(
                "planet",
                `sketch-${String(index)}`,
                56 + index * SKETCH_STEP,
                SKETCH_TOP,
                doodles.planet(36, tilt),
            ),
        ),
        ...doodle("planet", "shade", 56 + 3 * SKETCH_STEP, SKETCH_TOP, doodles.shade(36), {
            stroke: "small",
        }),
        shape(
            "planet",
            "pick",
            56 + 3 * SKETCH_STEP - 74,
            SKETCH_TOP - 58,
            "",
            { kind: "box", width: 148, height: 116, outline: "ellipse", radius: 0 },
            { color: "orange", fill: "none" },
        ),
        arrow("planet", ["pick", 0.5, 1], ["planet-small", 0.45, 0], 10),

        // sky
        ...doodle("planet", "rocket", 690, -130, doodles.rocket(), { color: "blue" }),
        ...doodle("planet", "moon", 800, -190, doodles.moon(26), { color: "purple" }),
        ...doodle("planet", "star-1", 622, -196, doodles.star(13), { color: "yellow" }),
        ...doodle("planet", "star-2", 766, -96, doodles.star(10), { color: "yellow" }),
        ...doodle("planet", "star-3", 842, -128, doodles.star(8), { color: "yellow" }),

        // colors
        ...PLANET_COLORS.map((name, index) =>
            shape(
                "planet",
                `color-${name}`,
                index * 62,
                370,
                "",
                { kind: "box", width: 48, height: 48, outline: "ellipse", radius: 0 },
                { color: name, background: name, fill: "solid" },
            ),
        ),

        // drawings
        shape(
            "planet",
            "headline",
            0,
            -246,
            render(t.context("title")`The planet`),
            { kind: "text", width: 420 },
            { text: "large", align: "start", verticalAlign: "top" },
        ),
        shape(
            "planet",
            "marker",
            0,
            -208,
            "",
            { kind: "stroke", points: WAVE, isClosed: false, pen: "highlighter" },
            { color: "yellow" },
        ),
        ...PLANETS.flatMap(({ size, label }, index) => [
            shape(
                "planet",
                `planet-${size}`,
                index * PLANET_STEP,
                0,
                "",
                embed(ObjectMention.reference("page", `planet-${size}`), PLANET_SIDE),
            ),
            shape(
                "planet",
                `label-${size}`,
                index * PLANET_STEP,
                PLANET_SIDE + 12,
                render(label),
                { kind: "text", width: PLANET_SIDE },
                { text: "small", verticalAlign: "top" },
            ),
        ]),
        shape(
            "planet",
            "task",
            0,
            250,
            "",
            embed(ObjectMention.reference("task", "TASK-2"), 200, 88),
        ),
        shape(
            "planet",
            "bull",
            PLANET_STEP,
            250,
            "",
            embed(ObjectMention.reference("page", "bull"), 274, 180),
        ),
        shape(
            "planet",
            "note",
            PLANET_STEP * 2 + 214,
            250,
            render(t.context("title")`Favicon`),
            { kind: "note", width: 150, height: 150 },
            { color: "pink", background: "pink", fill: "solid" },
        ),
        shape(
            "planet",
            "calmer",
            PLANET_STEP * 2 + 214,
            14,
            render(t.context("title")`Calmer pixels?`),
            { kind: "note", width: 150, height: 150 },
            { color: "yellow", background: "yellow", fill: "solid" },
        ),
        shape(
            "planet",
            "less",
            PLANET_STEP * 2 + 62,
            262,
            render(t`Draw less, like Picasso`),
            { kind: "text", width: 128 },
            { font: "serif", align: "start", verticalAlign: "top" },
        ),
        arrow("planet", ["less", 0.4, 1], ["bull", 1, 0.7], -18),
    ];
}

/** The size of an emblem on the canvas. */
const EMBLEM_SIDE = 112;

/** The distance from one emblem to the next. */
const EMBLEM_STEP = 156;

/** How many emblems stand in a row. */
const EMBLEM_COLUMNS = 4;

/** Read the app whose emblem a shape embeds, undefined for none. */
export function emblemOf(id: string): App | undefined {
    return [...apps, ...ownApps].find(({ name }) => id === `emblem-${name}`);
}

/** Draw the emblem of every app over its name, the task about them below. */
function emblemShapesOf(render: Render): readonly CanvasShape[] {
    // count the rows
    const all = [...apps, ...ownApps];
    const rows = Math.ceil(all.length / EMBLEM_COLUMNS);

    return [
        shape(
            "emblems",
            "headline",
            0,
            -96,
            render(t.context("title")`App emblems`),
            { kind: "text", width: 420 },
            { text: "large", align: "start", verticalAlign: "top" },
        ),
        ...all.flatMap(({ name, title }, index) => {
            // stand in rows
            const x = (index % EMBLEM_COLUMNS) * EMBLEM_STEP;
            const y = Math.floor(index / EMBLEM_COLUMNS) * (EMBLEM_STEP + 20);

            return [
                shape(
                    "emblems",
                    `emblem-${name}`,
                    x,
                    y,
                    "",
                    embed(ObjectMention.reference("page", `emblem-${name}`), EMBLEM_SIDE),
                ),
                shape(
                    "emblems",
                    `label-${name}`,
                    x - (EMBLEM_STEP - EMBLEM_SIDE) / 2,
                    y + EMBLEM_SIDE + 8,
                    render(title),
                    { kind: "text", width: EMBLEM_STEP },
                    { text: "small", verticalAlign: "top" },
                ),
            ];
        }),
        shape(
            "emblems",
            "task",
            0,
            rows * (EMBLEM_STEP + 20),
            "",
            embed(ObjectMention.reference("task", "TASK-3"), 220, 88),
        ),
    ];
}

/** The points of a highlighter stroke under the headline, as x, y and pressure. */
const WAVE: readonly number[] = Array.from({ length: 18 }, (_, index) => [
    index * 10,
    Math.round(3 * Math.sin(index / 4)),
    0.5,
]).flat();
