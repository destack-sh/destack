import type { IconName } from "@destack/icon";
import { type Message, t } from "@destack/locale";
import type { LocalTextBuffer } from "@destack/object";
import type { PlainDate } from "@destack/schema";
import type { Hue } from "@destack/style";

/** Who works in the space: you, someone you invited, or an assistant. */
export type Author = "florian" | "mia" | "claude" | "chatgpt";

/** What someone may do with an object they have access to. */
export type Role = "owner" | "editor" | "commenter" | "viewer";

/** Who has access to an object. */
export type Sharing = {
    /** The identifier of the object. */
    readonly id: string;
    /** Whether everyone in the space reads it, or only those listed. */
    readonly access: "open" | "private";
    /** What anyone with the link may do, null without a link. */
    readonly link: Role | null;
    /** The people and assistants besides you, each by contact or by email. */
    readonly grants: readonly { readonly to: string; readonly role: Role }[];
};

/** What every object has. */
type ObjectFields<Type extends string> = {
    /** The type. */
    readonly type: Type;
    /** The identifier, unique in the space. */
    readonly id: string;
    /** The title. */
    readonly title: string;
    /** The rich text, which you edit in place. */
    readonly body: LocalTextBuffer;
};

/** A page, which is all text under an emoji. */
export type Page = ObjectFields<"page"> & {
    /** The emoji. */
    readonly emoji: string;
    /** The identifier of the page it is in, null for none. */
    readonly parent: string | null;
};

/** A task's state, from an idea to done. */
export type TaskState = "backlog" | "todo" | "started" | "review" | "done";

/** How much a task matters. */
export type Priority = "urgent" | "high" | "medium" | "low";

/** What tasks and emails are about. */
export type Topic = "website" | "icons" | "launch" | "releases";

/** A task. */
export type Task = ObjectFields<"task"> & {
    /** How far it is. */
    readonly state: TaskState;
    /** How much it matters. */
    readonly priority: Priority;
    /** The project it is in. */
    readonly project: Topic;
    /** The identifier of the contact it is assigned to. */
    readonly assignee: string;
    /** The day it is due. */
    readonly due: PlainDate;
};

/** A message of an email thread. */
export type Letter = {
    /** The sender. */
    readonly sender: string;
    /** The instant it came. */
    readonly at: number;
    /** The text. */
    readonly text: string;
};

/** Where an email thread is. */
export type Mailbox = "inbox" | "snoozed" | "sent" | "archive";

/** An email thread, its subject as its title. */
export type Email = ObjectFields<"email"> & {
    /** Who it is with. */
    readonly sender: string;
    /** The messages, oldest first. */
    readonly letters: readonly Letter[];
    /** What it is about, null for nothing in particular. */
    readonly topic: Topic | null;
    /** The summary your agent has Mail write, empty before. */
    readonly summary: string;
    /** The instant the last message came. */
    readonly at: number;
    /** Whether you have not read it. */
    readonly isUnread: boolean;
    /** Where it is. */
    readonly mailbox: Mailbox;
};

/** What a contact is. */
export type ContactKind = "person" | "agent" | "company";

/** The calendar an event is in. */
export type CalendarName = "destack" | "holidays";

/** An event over a time, or over whole days. */
export type Event = ObjectFields<"event"> & {
    /** The hue. */
    readonly color: Hue;
    /** Its calendar. */
    readonly calendar: CalendarName;
    /** Its start and end. */
    readonly span:
        | { readonly start: number; readonly end: number }
        | { readonly start: PlainDate; readonly end: PlainDate };
};

/** A person or an assistant, the name as its title. */
export type Contact = ObjectFields<"contact"> & {
    /** What it is. */
    readonly kind: ContactKind;
    /** What they do. */
    readonly role: string;
    /** The email address, empty for an assistant. */
    readonly address: string;
    /** The hue of the avatar. */
    readonly hue: Hue;
    /** The logo of an assistant or the animal of a person, none for an initial. */
    readonly mark: IconName | null;
};

/** A stretch of work in your time tracker, the title of its task or event as its title. */
export type Entry = ObjectFields<"entry"> & {
    /** Who worked. */
    readonly by: Author;
    /** The project. */
    readonly project: Topic;
    /** The identifier of the task, null for an event. */
    readonly task: string | null;
    /** The instant it starts. */
    readonly start: number;
    /** The instant it ends, none while the timer runs. */
    readonly end: number | null;
};

/** An exercise of a workout. */
export type Exercise = {
    /** Its name. */
    readonly name: string;
    /** The weight in kilograms, zero for your own. */
    readonly weight: number;
    /** How many sets. */
    readonly sets: number;
    /** How many repetitions each. */
    readonly repetitions: number;
    /** How many sets you did. */
    readonly done: number;
};

/** A workout of your training log. */
export type Workout = ObjectFields<"workout"> & {
    /** The day. */
    readonly day: PlainDate;
    /** The exercises. */
    readonly exercises: readonly Exercise[];
    /** Whether you did it. */
    readonly isDone: boolean;
};

/** Where a book stands. */
export type Shelf = "reading" | "next" | "finished";

/** What the cover of a book shows. */
export type Art =
    | "dune"
    | "door"
    | "ice"
    | "panels"
    | "cities"
    | "month"
    | "hill"
    | "rings"
    | "stars"
    | "whale"
    | "shapes"
    | "dial"
    | "porthole"
    | "tripod"
    | "leaf";

/** A book of your shelf. */
export type Book = ObjectFields<"book"> & {
    /** The author. */
    readonly author: string;
    /** Where it stands. */
    readonly shelf: Shelf;
    /** The stars out of five, zero for none. */
    readonly rating: number;
    /** The hue of its cover. */
    readonly cover: Hue;
    /** The drawing on it. */
    readonly art: Art;
    /** The page you are on. */
    readonly page: number;
    /** How many pages it has. */
    readonly pages: number;
    /** The day you finished it, null before. */
    readonly finished: PlainDate | null;
    /** The contact who recommended it, null for your own find. */
    readonly advisor: Author | null;
};

/** What a payment is for. */
export type Category = "home" | "food" | "travel" | "fun" | "work";

/** A payment of your household, who or what it went to as its title. */
export type Payment = ObjectFields<"payment"> & {
    /** What it is for. */
    readonly category: Category;
    /** The amount in centimes. */
    readonly amount: number;
    /** The day. */
    readonly day: PlainDate;
    /** Whether you pay it every month. */
    readonly isMonthly: boolean;
};

/** What the picture of a recipe shows. */
export type Dish = "soup" | "pizza" | "fondue" | "risotto" | "curry" | "salad" | "pancakes" | "pie";

/** What a recipe needs for each person. */
export type Ingredient = {
    /** Its name. */
    readonly name: string;
    /** The amount. */
    readonly amount: number;
    /** The unit of the amount, null for pieces. */
    readonly unit: "gram" | "milliliter" | null;
    /** Whether it is on your counter. */
    readonly isReady: boolean;
};

/** A recipe of your cookbook, its steps as its text. */
export type Recipe = ObjectFields<"recipe"> & {
    /** The picture. */
    readonly dish: Dish;
    /** The hue behind the picture. */
    readonly hue: Hue;
    /** The minutes it takes. */
    readonly minutes: number;
    /** How many people it serves. */
    readonly people: number;
    /** What it needs for each of them. */
    readonly ingredients: readonly Ingredient[];
    /** Your rating in stars, from one to five, or zero for none. */
    readonly rating: number;
    /** The day you cooked it last, null for never. */
    readonly cooked: PlainDate | null;
    /** The day you plan to cook it, null for none. */
    readonly day: PlainDate | null;
};

/** A canvas, whose shapes carry its identifier in theirs. */
export type Drawing = ObjectFields<"canvas">;

/** Any object of the space. */
export type SpaceObject =
    | Page
    | Task
    | Email
    | Event
    | Drawing
    | Contact
    | Entry
    | Workout
    | Book
    | Payment
    | Recipe;

/** The type of an object. */
export type ObjectType = SpaceObject["type"];

/** The types the reader creates in the dialog every app shares. */
export const CREATED_TYPES = ["task", "page", "event", "email"] as const satisfies ObjectType[];

/** A type the reader creates in the dialog. */
export type CreatedType = (typeof CREATED_TYPES)[number];

/** What a change did to its object. */
export type Act = "created" | "edited" | "commented";

/** A line of an object's activity. */
export type Change = {
    /** The identifier. */
    readonly id: string;
    /** The identifier of the object. */
    readonly object: string;
    /** Who did it. */
    readonly by: Author;
    /** What they did or wrote. */
    readonly text: string;
    /** The instant. */
    readonly at: number;
    /** What the change did to the object. */
    readonly act: Act;
    /** The state of the task before, null for a change that left it. */
    readonly before: TaskState | null;
    /** The reactions to it, with how many of each. */
    readonly reactions: Readonly<Record<string, number>>;
};

/** How each type shows: its icon, hue and name, and the app that opens it. */
export const TYPES: Readonly<
    Record<
        ObjectType,
        {
            readonly icon: IconName;
            readonly hue: Hue;
            readonly app: string;
            readonly label: Message;
        }
    >
> = {
    page: { icon: "file-text", hue: "yellow", app: "Pages", label: t.context("label")`Page` },
    task: { icon: "square-check", hue: "green", app: "Tasks", label: t.context("label")`Task` },
    email: { icon: "mail", hue: "blue", app: "Mail", label: t.context("label")`Email` },
    event: { icon: "calendar", hue: "red", app: "Calendar", label: t.context("label")`Event` },
    canvas: { icon: "palette", hue: "purple", app: "Canvas", label: t.context("label")`Canvas` },
    contact: { icon: "contact", hue: "blue", app: "Contacts", label: t.context("label")`Contact` },
    entry: { icon: "timer", hue: "cyan", app: "Time", label: t.context("label")`Time entry` },
    workout: {
        icon: "dumbbell",
        hue: "pink",
        app: "Workouts",
        label: t.context("label")`Workout`,
    },
    book: { icon: "book-open", hue: "yellow", app: "Books", label: t.context("label")`Book` },
    payment: {
        icon: "receipt",
        hue: "brown",
        app: "Finance",
        label: t.context("label")`Payment`,
    },
    recipe: {
        icon: "cooking-pot",
        hue: "pink",
        app: "Cookbook",
        label: t.context("label")`Recipe`,
    },
};

/** Each task state with its name, icon and hue, in the order the lists group them. */
export const TASK_STATES: Readonly<
    Record<
        TaskState,
        { readonly label: Message; readonly icon: IconName; readonly hue: Hue | null }
    >
> = {
    started: { label: t.context("option")`Started`, icon: "contrast", hue: "yellow" },
    review: { label: t.context("option")`In review`, icon: "contrast", hue: "blue" },
    todo: { label: t.context("option")`Todo`, icon: "circle", hue: null },
    backlog: { label: t.context("option")`Backlog`, icon: "circle-dashed", hue: null },
    done: { label: t.context("option")`Done`, icon: "circle-check", hue: "green" },
};

/** The task states in the order the lists group them. */
export const TASK_ORDER = [
    "started",
    "review",
    "todo",
    "backlog",
    "done",
] as const satisfies TaskState[];

/** Each priority with its name and icon, in the order the lists group them. */
export const PRIORITIES: Readonly<
    Record<Priority, { readonly label: Message; readonly icon: IconName; readonly hue: Hue | null }>
> = {
    urgent: { label: t.context("option")`Urgent`, icon: "circle-alert", hue: "red" },
    high: { label: t.context("option")`High`, icon: "signal-high", hue: null },
    medium: { label: t.context("option")`Medium`, icon: "signal-medium", hue: null },
    low: { label: t.context("option")`Low`, icon: "signal-low", hue: null },
};

/** The priorities in the order the lists group them. */
export const PRIORITY_ORDER = ["urgent", "high", "medium", "low"] as const satisfies Priority[];

/** Each topic with its name, icon and hue, the same in every app. */
export const TOPICS: Readonly<
    Record<Topic, { readonly label: Message; readonly icon: IconName; readonly hue: Hue }>
> = {
    website: { label: t.context("title")`Website`, icon: "globe", hue: "blue" },
    icons: { label: t.context("title")`Icons`, icon: "pencil", hue: "purple" },
    launch: { label: t.context("title")`Launch`, icon: "rocket", hue: "orange" },
    releases: { label: t.context("title")`Releases`, icon: "package", hue: "green" },
};

/** The topics that are projects with tasks. */
export const PROJECTS = ["website", "icons", "launch"] as const satisfies Topic[];

/** Each shelf with its name, in the order the books show. */
export const SHELVES = {
    reading: t.context("option")`Reading`,
    next: t.context("option")`Want to read`,
    finished: t.context("option")`Finished`,
} as const satisfies Record<Shelf, Message>;

/** The currency of the payments, that of Switzerland. */
export const CURRENCY = "CHF";

/** Each category with its name, icon and hue. */
export const CATEGORIES: Readonly<
    Record<Category, { readonly label: Message; readonly icon: IconName; readonly hue: Hue }>
> = {
    home: { label: t.context("option")`Home`, icon: "house", hue: "orange" },
    food: { label: t.context("option")`Food`, icon: "shopping-basket", hue: "green" },
    travel: { label: t.context("option")`Travel`, icon: "train-front", hue: "blue" },
    fun: { label: t.context("option")`Fun`, icon: "ticket", hue: "pink" },
    work: { label: t.context("option")`Work`, icon: "server", hue: "purple" },
};

/** The categories in the order the budgets show. */
export const CATEGORY_ORDER = [
    "home",
    "food",
    "travel",
    "fun",
    "work",
] as const satisfies Category[];

/** The shelves in the order the books show. */
export const SHELF_ORDER = ["reading", "next", "finished"] as const satisfies Shelf[];
