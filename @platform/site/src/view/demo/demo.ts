import { type Accessor, createContext, createSignal, useContext } from "@destack/view";
import { type CreatedType, type SpaceObject, TYPES } from "./object";
import type { Scene } from "./scene";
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
    /** The scene shown, undefined once the reader looks around. */
    readonly scene: Accessor<Scene | undefined>;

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
    /** Show a scene, or none. */
    readonly #setScene: (scene: Scene | undefined) => void;

    /** Show a scene in a space, with the backups made of it. */
    constructor(space: Space, story: Story, scene: Scene, backups: readonly Backup[]) {
        // set the space and its backups
        this.space = space;
        this.story = story;
        const [all, setAll] = createSignal(backups, { ownedWrite: true });
        this.backups = all;
        this.#setBackups = (change) => void setAll(change);

        // follow what is shown
        const [shown, setShown] = createSignal(scene.shot.app, { ownedWrite: true });
        const [view, setView] = createSignal(scene.shot.view, { ownedWrite: true });
        const [opened, setOpened] = createSignal(scene.shot.object, {
            ownedWrite: true,
        });
        const [search, setSearch] = createSignal(scene.shot.search, { ownedWrite: true });
        const [creating, setCreating] = createSignal(scene.shot.creating, { ownedWrite: true });
        const [playing, setPlaying] = createSignal<Scene | undefined>(scene, { ownedWrite: true });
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
        this.scene = playing;
        this.#setScene = (next) => void setPlaying(next);
    }

    /** Play a scene. */
    play(scene: Scene): void {
        // open the app of the scene
        const { app, view, object, search, creating } = scene.shot;
        this.show(app, view);
        this.#setOpened(object);
        this.#setSearch(search);
        this.#setCreating(creating);
        this.#setScene(scene);
    }

    /** Show another view of the app. */
    setView(view: string): void {
        this.#setView(view);
        this.#setScene(undefined);
    }

    /** Type in the search, an empty text to open it. */
    find(typed: string): void {
        // leave the scene once the search opens over it
        if (this.search() === undefined) {
            this.#setScene(undefined);
        }

        this.#setCreating(undefined);
        this.#setSearch(typed);
    }

    /** Close the search. */
    closeSearch(): void {
        this.#setSearch(undefined);
        this.#setScene(undefined);
    }

    /** Start creating an object of a type. */
    create(type: CreatedType): void {
        this.closeSearch();
        this.#setCreating(type);
    }

    /** Stop creating. */
    closeCreation(): void {
        this.#setCreating(undefined);
        this.#setScene(undefined);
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
        this.#setScene(undefined);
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
