import { type Message, t } from "@destack/locale";
import { PlainDate } from "@destack/schema";
import type { Accessor } from "@destack/view";
import type { Demo } from "./demo";
import {
    type ObjectType,
    type SpaceObject,
    type Task,
    TASK_STATES,
    type TaskState,
    TYPES,
} from "./object";
import type { Shot } from "./scene";

/** A line a command prints. */
export type Line = {
    /** The cells. */
    readonly cells: readonly string[];
    /** The index of the cell that takes the room left. */
    readonly wide: number;
    /** How the other cells look. */
    readonly tone: "plain" | "done";
};

/** A command that ran, whose output follows the space as `--watch` does. */
export type Run = {
    /** The words typed. */
    readonly words: string;
    /** Read what it prints now. */
    readonly output: () => readonly Line[];
};

/** Render a message in the reader's language. */
type Render = (message: Message) => string;

/** A word of a command, or words between quotes. */
const WORD = /"([^"]*)"|\S+/gu;

/** The first number of a task the command line creates, after those of the demo. */
const FIRST_NUMBER = 10;

/** The plural of each type's noun. */
const PLURALS: Readonly<Record<string, ObjectType>> = {
    tasks: "task",
    pages: "page",
    emails: "email",
    events: "event",
    contacts: "contact",
    entries: "entry",
    workouts: "workout",
    books: "book",
};

/** The most objects a list prints. */
const LIST_LIMIT = 9;

/** The mark before each state. */
const MARKS: Readonly<Record<TaskState, string>> = {
    todo: "○",
    started: "◐",
    review: "◑",
    done: "●",
};

/** The command line of a space: it reads the words typed, and changes the space as the apps do. */
export class CommandLine {
    /** The demo the commands act in. */
    readonly #demo: Accessor<Demo>;
    /** Render a message. */
    readonly #render: Render;
    /** Take back the last change, none before the first. */
    #undo: (() => void) | undefined;

    /** Open a command line on a demo. */
    constructor(demo: Accessor<Demo>, render: Render) {
        this.#demo = demo;
        this.#render = render;
    }

    /** Write the command that prints what a shot shows. */
    commandOf({ app, view, object, search }: Shot): string {
        // search, or print the object open
        const type = Object.entries(TYPES).find(([, each]) => each.app === app)?.[0];
        if (search !== undefined) {
            return `destack search ${this.#render(t.context("label")`planet`)}`;
        } else if (object !== undefined && type !== undefined) {
            return `destack ${type} ${object}`;
        }
        // list the objects of the app
        else if (type !== undefined) {
            const [plural] = Object.entries(PLURALS).find(([, each]) => each === type) ?? [];

            return `destack ${plural ?? ""}${type === "task" ? " --watch" : ""}`;
        }
        // print the settings and Home
        else if (app === "Settings") {
            return view === "backups" ? "destack backups" : "destack status";
        }

        return app === "Canvas" ? "destack canvases" : "destack tasks assignee:@me";
    }

    /** Run a command. */
    run(typed: string): Run {
        // read the words, with or without the program's own name
        const words = [...typed.matchAll(WORD)].map(([word, quoted]) => quoted ?? word);
        const [noun = "", ...rest] = words[0] === "destack" ? words.slice(1) : words;
        const listed = PLURALS[noun];
        const type = Object.values(PLURALS).find((each) => each === noun);
        const lines = (print: () => readonly Line[]): Run => ({ words: typed, output: print });

        // list or search objects
        if (listed !== undefined) {
            return lines(() => this.#list(listed, rest));
        } else if (noun === "search") {
            return lines(() => this.#search(rest.join(" ")));
        }
        // create, change or print one
        else if (type === "task" && rest[0] === "new") {
            return lines(this.#create(valueOf(rest, "--title") ?? rest.slice(1).join(" ")));
        } else if (type === "task" && rest[1] === "update") {
            return lines(this.#update(rest[0] ?? "", valueOf(rest, "--status")));
        } else if (type !== undefined && rest[0] !== undefined) {
            return lines(() => this.#print(type, rest[0] ?? ""));
        }
        // take back the last change
        else if (noun === "undo") {
            const undo = this.#undo;
            this.#undo = undefined;
            undo?.();

            return lines(() => [
                undo === undefined
                    ? this.#say(t`nothing to undo`)
                    : this.#say(t`took back your last change`, "done"),
            ]);
        }

        return lines(() => this.#other(noun));
    }

    /** List the objects of a type that have the words, or the fields, of a filter. */
    #list(type: ObjectType, filter: readonly string[]): readonly Line[] {
        // keep the objects every word fits
        const words = filter.filter((word) => !word.startsWith("--"));
        const isKept = (object: SpaceObject) =>
            words.every((word) => {
                // compare a field, else find the word in the title
                const [field, value = ""] = word.split(":");
                if (object.type === "task" && field === "status") {
                    return object.state === value;
                } else if (object.type === "task" && field === "assignee") {
                    return object.assignee === (value === "@me" ? "florian" : value);
                }

                return object.title.toLowerCase().includes(word.toLowerCase());
            });
        const found = this.#demo()
            .space.objects()
            .filter((object) => object.type === type && isKept(object));

        return this.#rows(found);
    }

    /** Find objects of any type by their title, and what is linked to them. */
    #search(words: string): readonly Line[] {
        // print each object once
        const { space } = this.#demo();
        const found = space
            .objects()
            .filter(({ title }) => title.toLowerCase().includes(words.toLowerCase()));

        return this.#rows([...new Set([...found, ...found.flatMap(({ id }) => space.linked(id))])]);
    }

    /** Print objects, a line for each. */
    #rows(objects: readonly SpaceObject[]): readonly Line[] {
        return objects.length === 0
            ? [this.#say(t.context("label")`nothing found`)]
            : objects.slice(0, LIST_LIMIT).map((object) => ({
                  cells:
                      object.type === "task"
                          ? [object.id, object.title, this.#stateOf(object)]
                          : [this.#render(TYPES[object.type].label), object.title],
                  wide: 1,
                  tone: object.type === "task" && object.state === "done" ? "done" : "plain",
              }));
    }

    /** Print an object with what is linked to it. */
    #print(type: ObjectType, id: string): readonly Line[] {
        // find the object
        const { space } = this.#demo();
        const object = space.find(id);
        if (object === undefined || object.type !== type) {
            return [this.#say(t.context("label")`nothing found`)];
        }

        return [...this.#rows([object]), ...this.#rows(space.linked(id)).map(indented)];
    }

    /** Create a task now, and print it. */
    #create(title: string): () => readonly Line[] {
        // require a title
        if (title === "") {
            return () => [this.#say(t`--title is required`)];
        }

        // number it after the last one
        const { space, story } = this.#demo();
        const numbers = space.tasks.all().map(({ id }) => Number(id.replace("TASK-", "")));
        const next = Math.max(
            FIRST_NUMBER,
            ...numbers.filter(Number.isInteger).map((number) => number + 1),
        );
        const id = `TASK-${String(next)}`;
        const due = PlainDate.add(story.monday, { days: 1 });
        const task: Task = {
            type: "task",
            id,
            title,
            state: "todo",
            assignee: "florian",
            due,
            description: "",
        };
        space.tasks.add(task, "first");
        this.#undo = () => space.tasks.remove(id);

        return () => [{ cells: ["✓", title, id], wide: 1, tone: "done" }];
    }

    /** Change the status of a task now, and print it. */
    #update(id: string, status: string | undefined): () => readonly Line[] {
        // require a task and a status
        const { space } = this.#demo();
        const task = space.tasks.find(id);
        const state = Object.keys(TASK_STATES).find((each): each is TaskState => each === status);
        if (task === undefined) {
            return () => [this.#say(t.context("label")`nothing found`)];
        } else if (state === undefined) {
            return () => [this.#say(t`--status is todo, started, review or done`)];
        }

        // change it as Tasks does, and back the same way
        const move = (next: TaskState) => {
            const name = this.#render(TASK_STATES[next].label);
            space.tasks.update(id, { state: next });
            space.log(id, "florian", this.#render(t`moved this to ${name}`));
        };
        move(state);
        this.#undo = () => move(task.state);

        return () => this.#rows([{ ...task, state }]);
    }

    /** Print what is not an object: the backups, the canvases, the session, or the help. */
    #other(noun: string): readonly Line[] {
        // print the backups with their time
        if (noun === "backups") {
            return this.#demo()
                .backups()
                .map(({ at }) => ({
                    cells: [new Date(at).toISOString().slice(0, 16).replace("T", " ")],
                    wide: 0,
                    tone: "plain",
                }));
        } else if (noun === "canvases") {
            return [this.#say(t.context("title")`The planet`)];
        } else if (noun === "status") {
            return [this.#say(t`signed in to destack.space/@florian`)];
        } else if (noun === "" || noun === "--help") {
            return [...Object.keys(PLURALS), "search", "backups", "undo"].map((each) => ({
                cells: [`destack ${each}`],
                wide: 0,
                tone: "plain",
            }));
        }

        return [this.#say(t`unknown command, try destack --help`)];
    }

    /** Write a task's state with its mark. */
    #stateOf({ state }: Task): string {
        return `${MARKS[state]} ${this.#render(TASK_STATES[state].label)}`;
    }

    /** Print a message. */
    #say(message: Message, tone: Line["tone"] = "plain"): Line {
        const said = this.#render(message);

        return tone === "done"
            ? { cells: ["✓", said], wide: 1, tone }
            : { cells: [said], wide: 0, tone };
    }
}

/** Read the word after a flag. */
function valueOf(words: readonly string[], flag: string): string | undefined {
    const at = words.indexOf(flag);

    return at === -1 ? undefined : words[at + 1];
}

/** Indent a line under the one before. */
function indented(line: Line): Line {
    return { ...line, cells: ["└", ...line.cells], wide: line.wide + 1 };
}
