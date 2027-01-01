import { type Accessor, createContext, createSignal, useContext } from "@destack/view";
import { appOf } from "./app";
import { type Author, type CreatedType, type SpaceObject, TYPES } from "./object";
import { FIRST_SCENE, type Form, type Scene, SCENES, type Shot } from "./scene";
import type { Space, SpaceContents } from "./space";
import type { Story } from "./story";

/** The host of your space, as every space has one. */
const SPACE_HOST = "florian.destack.space";

/** A backup of the space: when it was made, and the contents then. */
export type Backup = {
    /** The instant it was made. */
    readonly at: number;
    /** Who made it, null for the schedule. */
    readonly by: Author | null;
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
    /** The scene open. */
    readonly scene: Accessor<Scene>;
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
    /** Whether the reader left the scene, which has a domain of its own. */
    readonly #isAway: Accessor<boolean>;
    /** Leave the scene, or come back to it. */
    readonly #setAway: (isAway: boolean) => void;
    /** Open another scene. */
    readonly #setScene: (scene: Scene) => void;
    /** Show the space in another form. */
    readonly #setForm: (form: Form) => void;

    /** Show a shot of a space in a form and a scene, with the backups made of the space. */
    constructor(
        space: Space,
        story: Story,
        shot: Shot,
        backups: readonly Backup[],
        form: Form = "browser",
        scene: Scene = FIRST_SCENE,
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
        const [current, setCurrent] = createSignal(scene, { ownedWrite: true });
        this.scene = current;
        this.#setScene = (next) => void setCurrent(() => next);
        const [isAway, setAway] = createSignal(false, { ownedWrite: true });
        this.#isAway = isAway;
        this.#setAway = (next) => void setAway(next);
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
        this.form = taken;
        this.#setForm = (next) => void setTaken(next);
    }

    /** Pick a scene: show its shot. */
    pick(scene: Scene): void {
        // come back to it
        this.#setScene(scene);
        this.#setAway(false);
        this.play(scene.shot);
    }

    /** Read the view of Home or the settings that is a place of its own, none in another app. */
    place(): string | undefined {
        // read the view
        const view = this.view();

        return ["Home", "Settings"].includes(this.app()) && view !== "start" ? view : undefined;
    }

    /** Report whether the app is on a domain of its own, without the rest of the space. */
    isStandalone(): boolean {
        // read the scene
        const { domain, shot } = this.scene();

        return domain !== null && !this.#isAway() && this.app() === shot.app;
    }

    /** Read the host of the app shown: its own domain, else the space's. */
    host(): string {
        // read the domain of the scene
        const { domain } = this.scene();

        return domain !== null && this.isStandalone() ? domain : SPACE_HOST;
    }

    /** Read the path of the app shown, the root on a domain of its own. */
    path(): string {
        return this.isStandalone() ? "" : appOf(this.app()).path;
    }

    /** Find the scene that fits what is shown: the one open, else another, else none. */
    match(): Scene | undefined {
        // leave a scene with its app, view or object, and come back to it the same way
        const isIn = ({ shot: { app, view, object, search } }: Scene) =>
            app === this.app() &&
            view === this.place() &&
            (object === undefined || this.opened() !== undefined) &&
            (search === undefined || this.search() !== undefined);
        const scene = this.scene();

        return !this.#isAway() && isIn(scene)
            ? scene
            : SCENES.find(
                  (each) =>
                      each.form === null &&
                      each.domain === null &&
                      each.shot.object === undefined &&
                      isIn(each),
              );
    }

    /** Show a shot. */
    play({ app, view, object, search, creating }: Shot): void {
        // open the app, then what is over it
        this.#showApp(app, view);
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
        // leave a scene on its own domain
        const { domain } = this.scene();
        if (app !== this.app() && domain !== null) {
            this.#setAway(true);
        }
        this.#showApp(app, view);
    }

    /** Show an app, wherever the reader is. */
    #showApp(app: string, view?: string): void {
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
            this.#showApp(app);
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
        const backup: Backup = {
            at: this.story.now,
            by: "florian",
            contents: this.space.contents(),
        };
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
