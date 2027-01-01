import type { IconName } from "@destack/icon";
import { type Message, t } from "@destack/locale";
import { present } from "@destack/schema";
import type { Hue } from "@destack/style";

/** An app of your space. */
export type App = {
    /** Its key. */
    readonly name: string;
    /** Its title. */
    readonly title: Message;
    /** Its icon. */
    readonly icon: IconName;
    /** The hue its tile fills with. */
    readonly color: Hue;
    /** The address of its page in your space. */
    readonly path: string;
};

/** The apps of your space, in the order the rail shows them. */
export const apps: readonly App[] = [
    {
        name: "Pages",
        title: t.context("title")`Pages`,
        icon: "files",
        color: "yellow",
        path: "/pages",
    },
    {
        name: "Tasks",
        title: t.context("title")`Tasks`,
        icon: "square-check",
        color: "green",
        path: "/tasks",
    },
    { name: "Mail", title: t.context("title")`Mail`, icon: "mail", color: "blue", path: "/mail" },
    {
        name: "Calendar",
        title: t.context("title")`Calendar`,
        icon: "calendar",
        color: "red",
        path: "/calendar",
    },
    {
        name: "Canvas",
        title: t.context("title")`Canvas`,
        icon: "palette",
        color: "purple",
        path: "/canvas",
    },
    {
        name: "Contacts",
        title: t.context("title")`Contacts`,
        icon: "contact",
        color: "blue",
        path: "/contacts",
    },
];

/** The apps you built yourself, in a folder of the rail. */
export const ownApps: readonly App[] = [
    {
        name: "Time",
        title: t.context("title")`Time Tracker`,
        icon: "timer",
        color: "cyan",
        path: "/time-tracker",
    },
    {
        name: "Workouts",
        title: t.context("title")`Workouts`,
        icon: "dumbbell",
        color: "pink",
        path: "/workouts",
    },
    {
        name: "Books",
        title: t.context("title")`Books`,
        icon: "book-open",
        color: "yellow",
        path: "/books",
    },
    {
        name: "Finance",
        title: t.context("title")`Finance`,
        icon: "piggy-bank",
        color: "brown",
        path: "/finance",
    },
    {
        name: "Cookbook",
        title: t.context("title")`Cookbook`,
        icon: "cooking-pot",
        color: "pink",
        path: "/cookbook",
    },
];

/** The app of your own that adding one shows, with the notes on building. */
export const SAMPLE = "Time";

/** Your space's Home, which the mark on the rail opens. */
export const home: App = {
    name: "Home",
    title: t.context("title")`Home`,
    icon: "house",
    color: "orange",
    path: "",
};

/** Your settings, which your portrait on the rail opens. */
export const settings: App = {
    name: "Settings",
    title: t.context("title")`Settings`,
    icon: "settings",
    color: "gray",
    path: "/settings",
};

/** Find an app by its name, Home and the settings included. */
export function appOf(name: string): App {
    return present(
        [home, settings, ...apps, ...ownApps].find((app) => app.name === name),
        `app ${name}`,
    );
}
