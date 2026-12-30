import type { TextRope } from "@destack/object";
import type { CanvasShape } from "@destack/ui/canvas";
import { type Accessor, createSignal } from "@destack/view";
import type {
    Author,
    Change,
    Contact,
    Book,
    Entry,
    Workout,
    Email,
    Event,
    Page,
    SpaceObject,
    Task,
} from "./object";

/** The contents of a space at a moment. */
export type SpaceContents = {
    /** The pages. */
    readonly pages: readonly Page[];
    /** The text of each page, by its identifier. */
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
    /** The shapes of the canvas. */
    readonly shapes: readonly CanvasShape[];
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
    | "contacts"
    | "entries"
    | "workouts"
    | "books";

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
    /** The shapes of the canvas. */
    readonly shapes: Collection<CanvasShape>;
    /** The activity, oldest first. */
    readonly changes: Collection<Change>;
    /** The pairs of linked objects. */
    readonly links: Accessor<SpaceContents["links"]>;
    /** Replace the links. */
    readonly #setLinks: (change: (links: SpaceContents["links"]) => SpaceContents["links"]) => void;
    /** The identifiers created so far. */
    #created = 0;

    /** Open a space on some contents. */
    constructor(contents: SpaceContents) {
        // fill the lists
        this.pages = new Collection(contents.pages);
        this.tasks = new Collection(contents.tasks);
        this.emails = new Collection(contents.emails);
        this.events = new Collection(contents.events);
        this.contacts = new Collection(contents.contacts);
        this.entries = new Collection(contents.entries);
        this.workouts = new Collection(contents.workouts);
        this.books = new Collection(contents.books);
        this.shapes = new Collection(contents.shapes);
        this.changes = new Collection(contents.changes);
        const [links, setLinks] = createSignal(contents.links, { ownedWrite: true });
        this.links = links;
        this.#setLinks = (change) => void setLinks(change);
    }

    /** Read every object. */
    objects(): readonly SpaceObject[] {
        return [
            ...this.tasks.all(),
            ...this.pages.all(),
            ...this.contacts.all(),
            ...this.events.all(),
            ...this.entries.all(),
            ...this.workouts.all(),
            ...this.books.all(),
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
    log(object: string, by: Author, text: string, isComment = false): void {
        this.changes.add({ id: this.newId(), object, by, text, isComment, reactions: {} });
    }

    /** Read the contents now, such as for a backup. */
    contents(): SpaceContents {
        return {
            pages: this.pages.all(),
            texts: new Map(this.pages.all().map(({ id, body }) => [id, body.read()])),
            tasks: this.tasks.all(),
            emails: this.emails.all(),
            events: this.events.all(),
            contacts: this.contacts.all(),
            entries: this.entries.all(),
            workouts: this.workouts.all(),
            books: this.books.all(),
            shapes: this.shapes.all(),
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
            "contacts",
            "entries",
            "workouts",
            "books",
        ];
        const changed = names.flatMap((name) => {
            const before = new Set<SpaceObject>(earlier[name]);
            const after = new Set<SpaceObject>(now[name]);

            return [...before.symmetricDifference(after)].map(({ id }) => id);
        });

        // compare the text of each page
        const written = now.pages.filter(({ id }) => now.texts.get(id) !== earlier.texts.get(id));

        return new Set([...changed, ...written.map(({ id }) => id)]).size;
    }

    /** Restore earlier contents in place. */
    restore(earlier: SpaceContents): void {
        // restore the text of each page
        for (const { id, body } of earlier.pages) {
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
        this.shapes.change(() => earlier.shapes);
        this.changes.change(() => earlier.changes);
        this.#setLinks(() => earlier.links);
    }
}
