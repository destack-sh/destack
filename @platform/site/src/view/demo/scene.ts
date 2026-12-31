import type { IconName } from "@destack/icon";
import { type Message, t } from "@destack/locale";
import type { CreatedType } from "./object";

/** What the demo shows: an app in a view, an object open, and what is over it. */
export type Shot = {
    /** The name of the app. */
    readonly app: string;
    /** The view of the app, its first one while undefined. */
    readonly view?: string | undefined;
    /** The identifier of the object open. */
    readonly object?: string | undefined;
    /** The text typed in the search open over it. */
    readonly search?: string | undefined;
    /** The type of the object being created over it. */
    readonly creating?: CreatedType | undefined;
};

/** What the space runs in: a window of its own, or a window beside the browser. */
export type Form = "browser" | "desktop" | "apps" | "phone" | "terminal" | "agent";

/** Each form with its icon and title, in the order the switcher shows them. */
export const FORMS: readonly {
    /** The form. */
    readonly name: Form;
    /** The icon. */
    readonly icon: IconName;
    /** The title. */
    readonly title: Message;
}[] = [
    { name: "browser", icon: "app-window", title: t.context("title")`Browser` },
    { name: "desktop", icon: "laptop", title: t.context("title")`Desktop app` },
    { name: "apps", icon: "columns-2", title: t.context("title")`Two apps` },
    { name: "phone", icon: "smartphone", title: t.context("title")`Phone` },
    { name: "terminal", icon: "terminal", title: t.context("title")`Terminal` },
    { name: "agent", icon: "bot", title: t.context("title")`Your agent` },
];

/** A scene of the demo: a feature, with what shows it. */
export type Scene = {
    /** Its key, which the page's address ends with. */
    readonly name: string;
    /** Its title. */
    readonly title: Message;
    /** What it shows. */
    readonly shot: Shot;
    /** The shots it goes on to one after the other, none to stay on its own. */
    readonly tour: readonly Shot[];
    /** What it types in the search, null for nothing. */
    readonly words: Message | null;
    /** The form it needs, null for any. */
    readonly form: Form | null;
    /** The domain its app has to itself, null inside the space. */
    readonly domain: string | null;
};

/** Objects of apps that ship with the space and of your own, all with the same inspector. */
const STANDARDS: readonly Shot[] = [
    { app: "Tasks", object: "TASK-5" },
    { app: "Mail", object: "mail-planet" },
    { app: "Workouts", object: "workout-lower-0" },
    { app: "Books", object: "book-1" },
];

/** The first scene. */
export const FIRST_SCENE: Scene = {
    name: "all-in-one",
    title: t.context("title")`all-in-one`,
    shot: { app: "Home" },
    tour: [],
    words: null,
    form: null,
    domain: null,
};

/** The scenes in order: what you get, what you add, then why it stays yours. */
export const SCENES: readonly Scene[] = [
    FIRST_SCENE,
    {
        name: "standardisation",
        title: t.context("title")`standardisation`,
        shot: { app: "Tasks", object: "TASK-5" },
        tour: STANDARDS,
        words: null,
        form: null,
        domain: null,
    },
    {
        name: "integration",
        title: t.context("title")`integration`,
        shot: { app: "Tasks", object: "TASK-12" },
        tour: [],
        words: null,
        form: "apps",
        domain: null,
    },
    {
        name: "search",
        title: t.context("title")`search`,
        shot: { app: "Home", search: "" },
        tour: [],
        words: t.context("label")`planet`,
        form: null,
        domain: null,
    },
    {
        name: "collaboration",
        title: t.context("title")`collaboration`,
        shot: { app: "Canvas" },
        tour: [],
        words: null,
        form: null,
        domain: null,
    },
    {
        name: "building",
        title: t.context("title")`building`,
        shot: { app: "Time" },
        tour: [],
        words: null,
        form: null,
        domain: null,
    },
    {
        name: "publishing",
        title: t.context("title")`publishing`,
        shot: { app: "Time" },
        tour: [],
        words: null,
        form: null,
        domain: "florian-time-tracker.com",
    },
    {
        name: "customisation",
        title: t.context("title")`customisation`,
        shot: { app: "Mail" },
        tour: [],
        words: null,
        form: "agent",
        domain: null,
    },
    {
        name: "agents",
        title: t.context("title")`agents`,
        shot: { app: "Tasks" },
        tour: [],
        words: null,
        form: "agent",
        domain: null,
    },
    {
        name: "history",
        title: t.context("title")`history`,
        shot: { app: "Home", view: "history" },
        tour: [],
        words: null,
        form: null,
        domain: null,
    },
];

/** Report whether two shots show the same place, whatever is typed in the search. */
export function isSameShot(one: Shot, other: Shot): boolean {
    return (
        one.app === other.app &&
        one.view === other.view &&
        one.object === other.object &&
        (one.search === undefined) === (other.search === undefined) &&
        one.creating === other.creating
    );
}
