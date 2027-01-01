import type { TextRope } from "@destack/object";
import type { CanvasShape } from "@destack/ui/canvas";
import { type Accessor, createSignal } from "@destack/view";
import { bufferOf } from "./content";
import type {
    Act,
    Author,
    Change,
    Contact,
    Drawing,
    Sharing,
    Book,
    Entry,
    Workout,
    Email,
    Event,
    Page,
    Payment,
    Recipe,
    SpaceObject,
    Task,
    TaskState,
} from "./object";

/** The contents of a space at a moment. */
export type SpaceContents = {
    /** The pages. */
    readonly pages: readonly Page[];
    /** The text of each object, by its identifier. */
    readonly texts: ReadonlyMap<string, TextRope>;
    /** The tasks. */
    readonly tasks: readonly Task[];
    /** The emails, newest first. */
    readonly emails: readonly Email[];
    /** The events. */
    readonly events: readonly Event[];
    /** The people and assistants. */
    readonly contacts: readonly Contact[];
    /** The time entries. */
    readonly entries: readonly Entry[];
    /** The workouts. */
    readonly workouts: readonly Workout[];
    /** The books. */
    readonly books: readonly Book[];
    /** The payments, newest first. */
    readonly payments: readonly Payment[];
    /** The recipes. */
    readonly recipes: readonly Recipe[];
    /** The canvases. */
    readonly canvases: readonly Drawing[];
    /** The shapes of every canvas, each identified as canvas/shape. */
    readonly shapes: readonly CanvasShape[];
    /** Who has access to each object shared. */
    readonly sharings: readonly Sharing[];
    /** The pairs of linked objects. */
    readonly links: readonly (readonly [string, string])[];
    /** The activity, oldest first. */
    readonly changes: readonly Change[];
};

/** The names of a space's lists of objects. */
type ListName =
    | "pages"
    | "tasks"
    | "emails"
    | "events"
    | "canvases"
    | "contacts"
    | "entries"
    | "workouts"
    | "books"
    | "payments"
    | "recipes";

/** One list of a space's contents, whose items each have an identifier. */
export class Collection<Item extends { readonly id: string }> {
    /** The items. */
    readonly all: Accessor<readonly Item[]>;
    /** Change the items. */
    readonly change: (change: (items: readonly Item[]) => readonly Item[]) => void;

    /** Create a list of some items. */
    constructor(items: readonly Item[]) {
        const [all, setAll] = createSignal(items, { ownedWrite: true });
        this.all = all;
        this.change = (change) => void setAll(change);
    }

    /** Find an item by its identifier. */
    find(id: string): Item | undefined {
        return this.all().find((item) => item.id === id);
    }

    /** Add an item at the end, or first. */
    add(item: Item, place: "first" | "last" = "last"): void {
        this.change((items) => (place === "first" ? [item, ...items] : [...items, item]));
    }

    /** Update some fields of an item. */
    update(id: string, fields: Partial<Item>): void {
        this.change((items) =>
            items.map((item) => (item.id === id ? { ...item, ...fields } : item)),
        );
    }

    /** Remove an item. */
    remove(id: string): void {
        this.change((items) => items.filter((item) => item.id !== id));
    }
}

/** A space in memory, shared by every app of the demo and gone with the page. */
export class Space {
    /** The pages. */
    readonly pages: Collection<Page>;
    /** The tasks. */
    readonly tasks: Collection<Task>;
    /** The emails, newest first. */
    readonly emails: Collection<Email>;
    /** The events. */
    readonly events: Collection<Event>;
    /** The people and assistants. */
    readonly contacts: Collection<Contact>;
    /** The time entries. */
    readonly entries: Collection<Entry>;
    /** The workouts. */
    readonly workouts: Collection<Workout>;
    /** The books. */
    readonly books: Collection<Book>;
    /** The payments, newest first. */
    readonly payments: Collection<Payment>;
    /** The recipes. */
    readonly recipes: Collection<Recipe>;
    /** The canvases. */
    readonly canvases: Collection<Drawing>;
    /** The shapes of every canvas, each identified as canvas/shape. */
    readonly shapes: Collection<CanvasShape>;
    /** The activity, oldest first. */
    readonly changes: Collection<Change>;
    /** Who has access to each object shared. */
    readonly sharings: Collection<Sharing>;
    /** The pairs of linked objects. */
    readonly links: Accessor<SpaceContents["links"]>;
    /** Replace the links. */
    readonly #setLinks: (change: (links: SpaceContents["links"]) => SpaceContents["links"]) => void;
    /** The instant the space stands at. */
    readonly #now: number;
    /** The identifiers created so far. */
    #created = 0;

    /** Open a space on some contents, at an instant. */
    constructor(contents: SpaceContents, now: number) {
        // fill the lists
        this.#now = now;
        this.pages = new Collection(contents.pages);
        this.tasks = new Collection(contents.tasks);
        this.emails = new Collection(contents.emails);
        this.events = new Collection(contents.events);
        this.contacts = new Collection(contents.contacts);
        this.entries = new Collection(contents.entries);
        this.workouts = new Collection(contents.workouts);
        this.books = new Collection(contents.books);
        this.payments = new Collection(contents.payments);
        this.recipes = new Collection(contents.recipes);
        this.canvases = new Collection(contents.canvases);
        this.shapes = new Collection(contents.shapes);
        this.changes = new Collection(contents.changes);
        this.sharings = new Collection(contents.sharings);
        const [links, setLinks] = createSignal(contents.links, { ownedWrite: true });
        this.links = links;
        this.#setLinks = (change) => void setLinks(change);
    }

    /** Read every object. */
    objects(): readonly SpaceObject[] {
        return [
            ...this.tasks.all(),
            ...this.pages.all(),
            ...this.canvases.all(),
            ...this.contacts.all(),
            ...this.events.all(),
            ...this.entries.all(),
            ...this.workouts.all(),
            ...this.books.all(),
            ...this.payments.all(),
            ...this.recipes.all(),
            ...this.emails.all(),
        ];
    }

    /** Find an object of any type by its identifier. */
    find(id: string): SpaceObject | undefined {
        return this.objects().find((object) => object.id === id);
    }

    /** Create the identifier of a new object. */
    newId(): string {
        this.#created += 1;

        return `new-${String(this.#created)}`;
    }

    /** Add a task under the next number, yours to do unless given. */
    plan(fields: Pick<Task, "title" | "due"> & Partial<Task>): Task {
        // number it after the last one
        const numbers = this.tasks.all().map(({ id }) => Number(id.replace("TASK-", "")));
        const task: Task = {
            type: "task",
            body: bufferOf(""),
            id: `TASK-${String(Math.max(0, ...numbers) + 1)}`,
            state: "todo",
            priority: "medium",
            project: "website",
            assignee: "florian",
            ...fields,
        };
        this.tasks.add(task, "first");

        return task;
    }

    /** Stop the entry that runs, undefined for none. */
    stopTimer(at: number): Entry | undefined {
        const running = this.entries.all().find(({ end }) => end === null);
        if (running !== undefined) {
            this.entries.update(running.id, { end: at });
        }

        return running;
    }

    /** Start an entry on a task, linked to it, once the one that runs has stopped. */
    startTimer(task: Task, at: number): Entry {
        // stop the other
        this.stopTimer(at);

        // start this one
        const entry: Entry = {
            type: "entry",
            body: bufferOf(""),
            id: this.newId(),
            title: task.title,
            by: "florian",
            project: task.project,
            task: task.id,
            start: at,
            end: null,
        };
        this.entries.add(entry, "first");
        this.link(entry.id, task.id);

        return entry;
    }

    /** Read who has access to an object, everyone in the space for a new one. */
    sharing(id: string): Sharing {
        return this.sharings.find(id) ?? { id, access: "open", link: null, grants: [] };
    }

    /** Change who has access to an object. */
    share(id: string, fields: Partial<Sharing>): void {
        const sharing = { ...this.sharing(id), ...fields };
        this.sharings.change((all) => [...all.filter((each) => each.id !== id), sharing]);
    }

    /** Link two objects, once. */
    link(one: string, other: string): void {
        this.#setLinks((links) =>
            links.some((pair) => pair.includes(one) && pair.includes(other))
                ? links
                : [...links, [one, other]],
        );
    }

    /** Read the objects linked to one, either way. */
    linked(id: string): readonly SpaceObject[] {
        return this.links()
            .filter((pair) => pair.includes(id))
            .flatMap(([one, other]) => this.find(one === id ? other : one) ?? []);
    }

    /** Log what someone did to an object. */
    log(
        object: string,
        by: Author,
        text: string,
        act: Act = "edited",
        before: TaskState | null = null,
    ): void {
        const at = this.#now;
        this.changes.add({ id: this.newId(), object, by, text, at, act, before, reactions: {} });
    }

    /** Move a task to another state, and log what it was before. */
    move(id: string, by: Author, state: TaskState, text: string): void {
        const before = this.tasks.find(id)?.state ?? null;
        this.tasks.update(id, { state });
        this.log(id, by, text, "edited", before);
    }

    /** Read the contents now, such as for a backup. */
    contents(): SpaceContents {
        return {
            pages: this.pages.all(),
            texts: new Map(this.objects().map(({ id, body }) => [id, body.read()])),
            tasks: this.tasks.all(),
            emails: this.emails.all(),
            events: this.events.all(),
            contacts: this.contacts.all(),
            entries: this.entries.all(),
            workouts: this.workouts.all(),
            books: this.books.all(),
            payments: this.payments.all(),
            recipes: this.recipes.all(),
            canvases: this.canvases.all(),
            shapes: this.shapes.all(),
            sharings: this.sharings.all(),
            links: this.links(),
            changes: this.changes.all(),
        };
    }

    /** Count the objects that differ from earlier contents. */
    difference(earlier: SpaceContents): number {
        // compare each list by its unchanged items
        const now = this.contents();
        const names: readonly ListName[] = [
            "pages",
            "tasks",
            "emails",
            "events",
            "canvases",
            "contacts",
            "entries",
            "workouts",
            "books",
            "payments",
            "recipes",
        ];
        const changed = names.flatMap((name) => {
            const before = new Set<SpaceObject>(earlier[name]);
            const after = new Set<SpaceObject>(now[name]);

            return [...before.symmetricDifference(after)].map(({ id }) => id);
        });

        // compare the text of each object
        const written = [...now.texts].flatMap(([id, text]) =>
            text === earlier.texts.get(id) ? [] : [id],
        );

        return new Set([...changed, ...written]).size;
    }

    /** Restore earlier contents in place, but leave the activity, which only grows. */
    restore(earlier: SpaceContents): void {
        // restore the text of each object
        for (const { id, body } of this.objects()) {
            const text = earlier.texts.get(id);
            if (text !== undefined) {
                body.edit((transaction) => transaction.restore(text));
            }
        }

        // restore the lists
        this.pages.change(() => earlier.pages);
        this.tasks.change(() => earlier.tasks);
        this.emails.change(() => earlier.emails);
        this.events.change(() => earlier.events);
        this.contacts.change(() => earlier.contacts);
        this.entries.change(() => earlier.entries);
        this.workouts.change(() => earlier.workouts);
        this.books.change(() => earlier.books);
        this.payments.change(() => earlier.payments);
        this.recipes.change(() => earlier.recipes);
        this.canvases.change(() => earlier.canvases);
        this.shapes.change(() => earlier.shapes);
        this.sharings.change(() => earlier.sharings);
        this.#setLinks(() => earlier.links);
    }
}
