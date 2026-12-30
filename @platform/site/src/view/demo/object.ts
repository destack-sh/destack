import type { IconName } from "@destack/icon";
import { type Message, t } from "@destack/locale";
import type { LocalTextBuffer } from "@destack/object";
import type { PlainDate } from "@destack/schema";
import type { Hue } from "@destack/style";

/** Who works in the space: you, or an assistant. */
export type Author = "florian" | "claude";

/** What every object has. */
type ObjectFields<Type extends string> = {
    /** The type. */
    readonly type: Type;
    /** The identifier, unique in the space. */
    readonly id: string;
    /** The title. */
    readonly title: string;
};

/** A page: its emoji and its text, which you edit in place. */
export type Page = ObjectFields<"page"> & {
    /** The emoji. */
    readonly emoji: string;
    /** The rich text. */
    readonly body: LocalTextBuffer;
};

/** A task's state, from not started to done. */
export type TaskState = "todo" | "started" | "review" | "done";

/** A task. */
export type Task = ObjectFields<"task"> & {
    /** How far it is. */
    readonly state: TaskState;
    /** The identifier of the contact it is assigned to. */
    readonly assignee: string;
    /** The day it is due. */
    readonly due: PlainDate;
    /** What is to do, empty for one its title says all about. */
    readonly description: string;
};

/** An email, its subject as its title. */
export type Email = ObjectFields<"email"> & {
    /** The sender. */
    readonly sender: string;
    /** The text. */
    readonly body: string;
    /** The summary your agent has Mail write, empty before. */
    readonly summary: string;
    /** The day it came. */
    readonly day: PlainDate;
    /** The time it came, empty for one of an earlier day. */
    readonly time: string;
    /** Whether you have not read it. */
    readonly isUnread: boolean;
    /** Whether you archived it. */
    readonly isArchived: boolean;
    /** Your replies, oldest first. */
    readonly replies: readonly string[];
};

/** An event over a time, or over whole days. */
export type Event = ObjectFields<"event"> & {
    /** The hue. */
    readonly color: Hue;
    /** Its start and end. */
    readonly span:
        | { readonly start: number; readonly end: number }
        | { readonly start: PlainDate; readonly end: PlainDate };
};

/** A person or an assistant, the name as its title. */
export type Contact = ObjectFields<"contact"> & {
    /** What they do. */
    readonly role: string;
    /** The email address, empty for an assistant. */
    readonly address: string;
    /** The hue of the avatar. */
    readonly hue: Hue;
    /** The logo of an assistant, none for a person. */
    readonly mark: IconName | null;
};

/** A stretch of work in your time tracker, the title of its task as its title. */
export type Entry = ObjectFields<"entry"> & {
    /** The identifier of the task. */
    readonly task: string;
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
};

/** Any object of the space. */
export type SpaceObject = Page | Task | Email | Event | Contact | Entry | Workout | Book;

/** The type of an object. */
export type ObjectType = SpaceObject["type"];

/** The types the reader creates in the dialog every app shares. */
export const CREATED_TYPES = ["task", "page", "event"] as const satisfies ObjectType[];

/** A type the reader creates in the dialog. */
export type CreatedType = (typeof CREATED_TYPES)[number];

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
    /** Whether it is a comment. */
    readonly isComment: boolean;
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
    contact: { icon: "contact", hue: "blue", app: "Contacts", label: t.context("label")`Contact` },
    entry: { icon: "timer", hue: "cyan", app: "Time", label: t.context("label")`Time entry` },
    workout: {
        icon: "dumbbell",
        hue: "pink",
        app: "Workouts",
        label: t.context("label")`Workout`,
    },
    book: { icon: "book-open", hue: "yellow", app: "Books", label: t.context("label")`Book` },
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
    todo: { label: t.context("option")`Todo`, icon: "circle-dashed", hue: null },
    done: { label: t.context("option")`Done`, icon: "circle-check", hue: "green" },
};

/** The task states in the order the lists group them. */
export const TASK_ORDER = ["started", "review", "todo", "done"] as const satisfies TaskState[];

/** Each shelf with its name, in the order the books show. */
export const SHELVES = {
    reading: t.context("option")`Reading`,
    next: t.context("option")`Want to read`,
    finished: t.context("option")`Finished`,
} as const satisfies Record<Shelf, Message>;

/** The shelves in the order the books show. */
export const SHELF_ORDER = ["reading", "next", "finished"] as const satisfies Shelf[];
