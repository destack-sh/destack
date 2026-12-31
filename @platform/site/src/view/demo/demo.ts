import { type Accessor, createContext, createSignal, useContext } from "@destack/view";
import { type CreatedType, type SpaceObject, TYPES } from "./object";
import type { Form, Shot } from "./scene";
import type { Space, SpaceContents } from "./space";
import type { Story } from "./story";

/** A backup of the space: when it was made, and the contents then. */
export type Backup = {
    /** The instant it was made. */
    readonly at: number;
    /** The contents. */
    readonly contents: SpaceContents;
};

/** What the demo shows: a space, the app and object open in it, and the search over it. */
export class Demo {
    /** The space. */
    readonly space: Space;
    /** The week the space is in. */
    readonly story: Story;
    /** The backups, newest first. */
    readonly backups: Accessor<readonly Backup[]>;
    /** The name of the app shown. */
    readonly app: Accessor<string>;
    /** The view of the app shown, its first one while undefined. */
    readonly view: Accessor<string | undefined>;
    /** The identifier of the object open, undefined for none. */
    readonly opened: Accessor<string | undefined>;
    /** The text typed in the search, undefined while it is closed. */
    readonly search: Accessor<string | undefined>;
    /** The type of the object being created, undefined for none. */
    readonly creating: Accessor<CreatedType | undefined>;
    /** The shots the demo goes through by itself, none once the reader looks around. */
    readonly tour: Accessor<readonly Shot[]>;
    /** The form the space is in. */
    readonly form: Accessor<Form>;

    /** Replace the backups. */
    readonly #setBackups: (change: (all: readonly Backup[]) => readonly Backup[]) => void;
    /** Show another app. */
    readonly #setApp: (app: string) => void;
    /** Show the view of the app. */
    readonly #setView: (view: string | undefined) => void;
    /** Open an object. */
    readonly #setOpened: (id: string | undefined) => void;
    /** Type in the search, or close it. */
    readonly #setSearch: (typed: string | undefined) => void;
    /** Start creating an object, or stop. */
    readonly #setCreating: (type: CreatedType | undefined) => void;
    /** Go through other shots. */
    readonly #setTour: (shots: readonly Shot[]) => void;
    /** Show the space in another form. */
    readonly #setForm: (form: Form) => void;

    /** Show a shot of a space in a form, with the backups made of the space. */
    constructor(
        space: Space,
        story: Story,
        shot: Shot,
        backups: readonly Backup[],
        form: Form = "browser",
    ) {
        // set the space and its backups
        this.space = space;
        this.story = story;
        const [all, setAll] = createSignal(backups, { ownedWrite: true });
        this.backups = all;
        this.#setBackups = (change) => void setAll(change);

        // follow what is shown
        const [shown, setShown] = createSignal(shot.app, { ownedWrite: true });
        const [view, setView] = createSignal(shot.view, { ownedWrite: true });
        const [opened, setOpened] = createSignal(shot.object, {
            ownedWrite: true,
        });
        const [search, setSearch] = createSignal(shot.search, { ownedWrite: true });
        const [creating, setCreating] = createSignal(shot.creating, { ownedWrite: true });
        const [tour, setTour] = createSignal<readonly Shot[]>([], { ownedWrite: true });
        const [taken, setTaken] = createSignal(form, { ownedWrite: true });
        this.app = shown;
        this.view = view;
        this.opened = opened;
        this.search = search;
        this.creating = creating;
        this.#setApp = (name) => void setShown(name);
        this.#setView = (name) => void setView(name);
        this.#setOpened = (id) => void setOpened(id);
        this.#setSearch = (typed) => void setSearch(typed);
        this.#setCreating = (type) => void setCreating(type);
        this.tour = tour;
        this.#setTour = (shots) => void setTour(shots);
        this.form = taken;
        this.#setForm = (next) => void setTaken(next);
    }

    /** Go through shots one after the other, from the first. */
    travel(shots: readonly Shot[]): void {
        this.#setTour(shots);
    }

    /** Stay on what is shown. */
    stay(): void {
        this.#setTour([]);
    }

    /** Show a shot. */
    play({ app, view, object, search, creating }: Shot): void {
        // open the app, then what is over it
        this.show(app, view);
        this.#setOpened(object);
        this.#setSearch(search);
        this.#setCreating(creating);
    }

    /** Read the shot shown. */
    shot(): Shot {
        return {
            app: this.app(),
            view: this.view(),
            object: this.opened(),
            search: this.search(),
            creating: this.creating(),
        };
    }

    /** Show the space in another form. */
    setForm(form: Form): void {
        this.#setForm(form);
    }

    /** Show another view of the app. */
    setView(view: string): void {
        this.close();
        this.#setView(view);
    }

    /** Type in the search, an empty text to open it. */
    find(typed: string): void {
        this.#setCreating(undefined);
        this.#setSearch(typed);
    }

    /** Close the search. */
    closeSearch(): void {
        this.#setSearch(undefined);
    }

    /** Start creating an object of a type. */
    create(type: CreatedType): void {
        this.closeSearch();
        this.#setCreating(type);
    }

    /** Stop creating. */
    closeCreation(): void {
        this.#setCreating(undefined);
    }

    /** Show an app in one of its views, its first one by default. */
    show(app: string, view?: string): void {
        // open the app
        this.#setApp(app);
        this.#setView(view);
        this.#setOpened(undefined);
        this.#setCreating(undefined);
        this.closeSearch();
    }

    /** Open an object in the app of its type. */
    open(object: SpaceObject): void {
        // show its app
        const { app } = TYPES[object.type];
        if (app !== this.app()) {
            this.show(app);
        }

        // read an email once opened
        this.#setCreating(undefined);
        this.closeSearch();
        this.#setOpened(object.id);
        if (object.type === "email") {
            this.space.emails.update(object.id, { isUnread: false });
        }
    }

    /** Close the object open. */
    close(): void {
        this.#setOpened(undefined);
    }

    /** Make a backup. */
    backUp(): void {
        const backup = { at: this.story.now, contents: this.space.contents() };
        this.#setBackups((all) => [backup, ...all]);
    }
}

/** The demo the home page shows. */
export const DemoContext = createContext<Accessor<Demo> | null>(null);

/** Read the demo around, refusing a view outside one. */
export function useDemo(): Accessor<Demo> {
    const demo = useContext(DemoContext);
    if (demo === null) {
        throw new TypeError("a view of the demo needs a demo around it");
    }

    return demo;
}
