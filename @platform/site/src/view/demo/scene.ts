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
export type Form = "browser" | "desktop" | "phone" | "terminal" | "agent";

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
    /** What it types in the search, null for nothing. */
    readonly words: Message | null;
    /** The form it needs, null for any. */
    readonly form: Form | null;
};

/** The first scene. */
export const FIRST_SCENE: Scene = {
    name: "workspace",
    title: t.context("title")`workspace`,
    shot: { app: "Home" },
    words: null,
    form: null,
};

/** The scenes in order: what you get, what you add, then why it stays yours. */
export const SCENES: readonly Scene[] = [
    FIRST_SCENE,
    {
        name: "relations",
        title: t.context("title")`relations`,
        shot: { app: "Tasks", object: "TASK-6" },
        words: null,
        form: null,
    },
    {
        name: "search",
        title: t.context("title")`search`,
        shot: { app: "Home", search: "" },
        words: t.context("label")`planet`,
        form: null,
    },
    {
        name: "multiplayer",
        title: t.context("title")`multiplayer`,
        shot: { app: "Canvas" },
        words: null,
        form: null,
    },
    {
        name: "builder",
        title: t.context("title")`builder`,
        shot: { app: "Time" },
        words: null,
        form: null,
    },
    {
        name: "forks",
        title: t.context("title")`forks`,
        shot: { app: "Mail" },
        words: null,
        form: "agent",
    },
    {
        name: "agents",
        title: t.context("title")`agents`,
        shot: { app: "Tasks" },
        words: null,
        form: "agent",
    },
    {
        name: "snapshots",
        title: t.context("title")`snapshots`,
        shot: { app: "Settings", view: "backups" },
        words: null,
        form: null,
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
