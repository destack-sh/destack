import { MARGIN } from "./terminal.ts";
import {
    Action,
    type ActionInput,
    type InputPresence,
    Keybinding,
    type MethodKind,
    type ObjectType,
    type Layout,
    type ObjectConnectionState,
} from "@destack/object";
import { Keyboard, type KeyPress } from "@destack/locale";
import { type JsonObject, JsonValue, nth } from "@destack/schema";
import { Cell } from "./cell.ts";
import { Frame } from "./frame.ts";
import { type Page, type PageKey, PageState } from "./page.ts";

/** The keyboard of a terminal, which sends Control for `mod` on every platform. */
const TERMINAL_KEYBOARD = new Keyboard({ isCommand: false });

/** A key's name rather than a character, such as ArrowUp or Backspace. */
const NAMED_KEY = /^[A-Z][a-zA-Z]+$/u;

/** The most actions the palette lists at once. */
const PALETTE_ROWS = 8;

/** The narrowest terminal that shows an object beside the list, 50 columns for each. */
const BESIDE_COLUMNS = 100;

/** The share of a terminal the list takes beside an object. */
const LIST_SHARE = 0.55;

/** The line between the list and the object beside it. */
const DIVIDER = " │ ";

/** The width a terminal is taken to have when it reports none: 80, the VT100's. */
const DEFAULT_COLUMNS = 80;

/** The space between two key hints. */
const HINT_GAP = "  ";

/** The word a person types to confirm an action that removes its targets for good. */
const CONFIRMATION = "yes";

/** The pager's own keys in browsing, by key: moves on the page and the modes they open. */
const BROWSE_KEYS = new Map<
    string,
    PageKey | "quit" | "palette" | "transitions" | "edit" | "layout" | "filter"
>([
    ["ArrowUp", "up"],
    ["k", "up"],
    ["ArrowDown", "down"],
    ["j", "down"],
    ["ArrowLeft", "left"],
    ["h", "left"],
    ["ArrowRight", "right"],
    ["l", "right"],
    ["Enter", "enter"],
    [" ", "select"],
    ["q", "quit"],
    ["Escape", "quit"],
    [":", "palette"],
    ["s", "transitions"],
    ["e", "edit"],
    ["v", "layout"],
    ["/", "filter"],
]);

/** What the pager does with a key: browse, filter, pick an action, or fill its input. */
export type PagerMode =
    | { readonly kind: "browse" }
    | { readonly kind: "filter"; readonly text: string }
    | {
          readonly kind: "palette";
          readonly text: string;
          readonly cursor: number;
          readonly entries: readonly PaletteEntry[];
          readonly targets: readonly JsonObject[];
      }
    | {
          readonly kind: "input";
          readonly action: Action;
          readonly targets: readonly JsonObject[];
          readonly questions: readonly Question[];
          readonly values: JsonObject;
          readonly text: string;
      };

/** The mark and the word of each connection status. */
const CONNECTIONS = {
    connecting: { tone: "warning", word: "connecting" },
    online: { tone: "done", word: "live" },
    failing: { tone: "warning", word: "not up to date" },
    offline: { tone: "danger", word: "offline" },
} as const;

/** One line of the palette: an action to choose, or a state to put its targets in. */
interface PaletteEntry {
    /** The line's title as the person reads it. */
    readonly title: Cell;
    /** The action it runs. */
    readonly action: Action;
    /** The whole input of a state, absent for an action asking its own. */
    readonly input?: JsonObject;
}

/** A question the pager asks before running an action: a value at its path, or a confirmation. */
type Question =
    | {
          /** The input the answer gives, a variant's to ask its kind. */
          readonly input: ActionInput;
          /** Where the answer goes in the action's input, such as `form.end.x`. */
          readonly path: readonly string[];
          /** Whether the person must answer, optional inside an optional struct. */
          readonly presence: InputPresence;
      }
    | "confirmation";

/** An answer read by its question: its value, none for a skipped argument, or invalid. */
type Typed = { readonly value: JsonValue | undefined } | "invalid";

/** What a pager draws: a page in its layout, the changed objects, and the store's connection. */
export interface PagerView {
    /** Draw the page on a frame, as wide as the frame's terminal. */
    readonly page: (frame: Frame) => Page;
    /** The layout shown. */
    readonly layout: Layout;
    /** The keys of the objects that changed a moment ago. */
    readonly changed: ReadonlySet<string>;
    /** Whether the store of the objects answers. */
    readonly connection: ObjectConnectionState["status"];
}

/** What a key asks of the loop driving the pager. */
export type PagerStep =
    | { readonly kind: "draw" }
    | { readonly kind: "quit" }
    | { readonly kind: "layout"; readonly layout: Layout }
    | {
          readonly kind: "run";
          readonly action: Action;
          readonly targets: readonly JsonObject[];
          readonly input: JsonObject;
      };

/** The pager after a key, and what the key asks of the loop. */
export interface PagerAnswer {
    /** The pager after the key. */
    readonly pager: Pager;
    /** What the key asks of the loop. */
    readonly step: PagerStep;
}

/** The method kind each narrowing key lists, the palette listing every kind. */
const NARROWED: Readonly<Record<"transitions" | "edit", MethodKind>> = {
    transitions: "transition",
    edit: "update",
};

/** A page under a person's keys: where they stand, what they type, and the actions they run. */
export class Pager {
    /** The type whose objects the page lists. */
    readonly type: ObjectType;
    /** The actions the type's packages declare, beside those its methods derive. */
    readonly declared: readonly Action[];
    /** The layouts the person switches between. */
    readonly layouts: readonly Layout[];
    /** Where the person stands on the page. */
    readonly state: PageState;
    /** What the next key does. */
    readonly mode: PagerMode;
    /** The text the rows' titles are filtered by, empty for every row. */
    readonly filter: string;
    /** The line telling what the last action did, empty for none. */
    readonly status: string;

    /** Create a pager of a type with its actions and layouts, where the person stands on it. */
    constructor(
        paged: Pick<Pager, "type" | "declared" | "layouts">,
        state: PageState,
        mode: PagerMode,
        filter: string,
        status: string,
    ) {
        // set the type, its actions and layouts, the state, the mode, the filter and the status
        this.type = paged.type;
        this.declared = paged.declared;
        this.layouts = paged.layouts;
        this.state = state;
        this.mode = mode;
        this.filter = filter;
        this.status = status;
    }

    /** Start paging a type's objects on the first line, browsing every row. */
    static start(
        type: ObjectType,
        declared: readonly Action[],
        layouts: readonly Layout[] = type.layouts,
    ): Pager {
        return new Pager(
            { type, declared, layouts },
            PageState.start(),
            { kind: "browse" },
            "",
            "",
        );
    }

    /** Report what an action did, browsing again. */
    told(status: string): Pager {
        return new Pager(this, this.state, { kind: "browse" }, this.filter, status);
    }

    /** Answer a key on a page of a type's objects, among its layouts and its declared actions. */
    press(event: KeyPress, page: Page, layout: Layout, frame: Frame, height: number): PagerAnswer {
        // type into a filter, a palette or an input, else browse
        if (this.mode.kind === "filter") {
            return this.#filtering(event);
        } else if (this.mode.kind === "palette") {
            return this.#picking(event, this.mode);
        } else if (this.mode.kind === "input") {
            return this.#filling(event, this.mode);
        }

        // run an action whose key combination the key presses, on the targets
        const targets = this.#targets(page);
        const actions = this.#actions(targets, frame);
        const bound = actions.flatMap((action) =>
            action.keybindings
                .filter((binding) =>
                    Keybinding.on(binding, TERMINAL_KEYBOARD).some((shortcut) =>
                        TERMINAL_KEYBOARD.matches(shortcut, event),
                    ),
                )
                .map(({ input }) => ({ action, input })),
        )[0];
        if (bound !== undefined) {
            return this.#chosen(bound.action, targets, bound.input);
        }

        // quit on ctrl-c, then answer the pager's own keys
        const intent = event.ctrlKey
            ? event.key === "c"
                ? "quit"
                : undefined
            : BROWSE_KEYS.get(event.key);
        if (intent === undefined) {
            return { pager: this, step: { kind: "draw" } };
        } else if (intent === "quit") {
            return { pager: this, step: { kind: "quit" } };
        }
        // open the palette on the targets' states, else on the actions, narrowed by the key
        else if (intent === "palette" || intent === "transitions" || intent === "edit") {
            const listed =
                intent === "palette"
                    ? actions
                    : actions.filter((action) => this.#isOf(action, NARROWED[intent]));
            const [single, ...others] = listed;
            const states = intent === "transitions" ? this.#states(actions, targets, frame) : [];
            const offered = listed.map((action) => ({
                title: Cell.plain(frame.terminal.localization.render(action.title)),
                action,
            }));
            const entries = states.length > 0 ? states : offered;

            // run the one edit at once, else list the actions
            return intent === "edit" && single !== undefined && others.length === 0
                ? this.#chosen(single, targets)
                : this.#with({ kind: "palette", text: "", cursor: 0, entries, targets });
        }
        // switch to the next layout the type offers
        else if (intent === "layout") {
            const { layouts } = this;
            const index = layouts.findIndex((each) => each.name === layout.name);
            const next = layouts[(index + 1) % layouts.length] ?? layout;

            return {
                pager: new Pager(this, PageState.start(), this.mode, this.filter, ""),
                step: { kind: "layout", layout: next },
            };
        } else if (intent === "filter") {
            return this.#with({ kind: "filter", text: this.filter });
        }

        // move on the page
        const state = page.press(this.state, intent, height);

        return {
            pager: new Pager(this, state, this.mode, this.filter, ""),
            step: { kind: "draw" },
        };
    }

    /** Fit the list beside the object under the cursor, which shows its tags, or take it all. */
    static fit(frame: Frame): Frame {
        const columns = frame.terminal.columns ?? DEFAULT_COLUMNS;

        return columns < BESIDE_COLUMNS
            ? frame
            : frame.within(Math.floor(columns * LIST_SHARE), []);
    }

    /** Draw the list and the object under the cursor, below a title and above the keys. */
    draw(view: PagerView, frame: Frame, height: number): string {
        // draw the page in the room the mode's lines leave
        const { terminal } = frame;
        const list = Pager.fit(frame);
        const page = view.page(list);
        const mode = this.#lines(frame);
        const told = this.status === "" ? [] : [`${MARGIN}${terminal.style("dim", this.status)}`];
        const room = height - mode.length - told.length;
        const isBeside = list !== frame;
        const lines = page.paged(this.state, room, list, this.type, {
            changed: view.changed,
            isBeside,
        });

        // set the object under the cursor beside it, as `destack task <key>` draws it
        const count = page.header.length + page.room(room);
        const row = page.at(this.state)?.row;
        const body = isBeside ? this.#beside(lines, row, frame, list, count) : lines;

        return [
            this.#title(view, frame),
            "",
            ...body,
            "",
            page.footer,
            ...told,
            ...(mode.length === 0 ? [this.#hints(page, frame, isBeside)] : mode),
        ].join("\n");
    }

    /** Set an object's drawing beside the list's lines, both as tall as the terminal takes. */
    #beside(
        lines: readonly string[],
        row: JsonObject | undefined,
        frame: Frame,
        list: Frame,
        count: number,
    ): string[] {
        // draw the object in the columns the list leaves, breaking its long lines
        const left = list.terminal.columns ?? DEFAULT_COLUMNS;
        const right = (frame.terminal.columns ?? DEFAULT_COLUMNS) - left - DIVIDER.length;
        const width = right - MARGIN.length;
        const record = row === undefined ? "" : frame.within(right).record(row, this.type);
        const drawn = record.split("\n").flatMap((line) =>
            Bun.wrapAnsi(line.slice(MARGIN.length), width, { hard: true, trim: false })
                .split("\n")
                .map((each) => `${MARGIN}${each}`),
        );
        const divider = frame.terminal.style("dim", DIVIDER);

        return Array.from({ length: count }, (_, index) => {
            const line = lines[index] ?? "";
            const space = " ".repeat(Math.max(0, left - Cell.width(line)));

            return `${line}${space}${divider}${drawn[index] ?? ""}`.trimEnd();
        });
    }

    /** Write the type, the layout and the filter, then whether the store answers. */
    #title({ layout, connection }: PagerView, frame: Frame): string {
        // title it with the type's plural and the layout
        const { terminal } = frame;
        const title =
            typeof layout.title === "string"
                ? layout.title
                : terminal.localization.render(layout.title);
        const filter = this.filter === "" ? "" : terminal.style("dim", `  / ${this.filter}`);
        const shown = `${MARGIN}${terminal.style("bold", titleCase(this.type.plural))}  ${title}${filter}`;

        // set the connection's mark at the end of the line
        const { tone, word } = CONNECTIONS[connection];
        const mark = `${terminal.tone(tone, "●")} ${terminal.style("dim", word)}`;
        const width = (terminal.columns ?? DEFAULT_COLUMNS) - Cell.width(shown) - MARGIN.length;

        return `${shown}${" ".repeat(Math.max(1, width - Cell.width(mark)))}${mark}`;
    }

    /** List the keys that do something here: the pager's own, then the actions' of the targets. */
    #hints(page: Page, frame: Frame, isBeside: boolean): string {
        // list the actions the targets take
        const { terminal } = frame;
        const targets = this.#targets(page);
        const actions = this.#actions(targets, frame);
        const states = this.#states(actions, targets, frame);
        const has = (kind: MethodKind) => actions.some((action) => this.#isOf(action, kind));

        // offer the keys of what the type does
        const hints: (readonly [string, string])[] = [
            ["↑↓", "move"],
            ...(isBeside ? [] : [["enter", "details"] as const]),
            ...(has("transition") || states.length > 0 ? [["s", "state"] as const] : []),
            ...(has("update") ? [["e", "edit"] as const] : []),
            ...(actions.length > 0 ? [[":", "actions"] as const] : []),
            ["space", "select"],
            ["/", "filter"],
            ...(this.layouts.length > 1 ? [["v", "layout"] as const] : []),
        ];

        // leave out the last ones a narrow terminal has no room for, keeping the way out
        const quit = ["q", "quit"] as const;
        const width = (terminal.columns ?? DEFAULT_COLUMNS) - MARGIN.length;
        const written = (shown: readonly (readonly [string, string])[]) =>
            shown
                .map(
                    ([key, word]) =>
                        `${terminal.style("bold", key)} ${terminal.style("dim", word)}`,
                )
                .join(HINT_GAP);
        const count = hints.findLastIndex(
            (_, index) => Cell.width(written([...hints.slice(0, index + 1), quit])) <= width,
        );

        return `${MARGIN}${written([...hints.slice(0, count + 1), quit])}`;
    }

    /** Type a filter's text, applying it on enter and dropping it on escape. */
    #filtering(event: KeyPress): PagerAnswer {
        // apply or drop the filter, else edit its text
        const text = this.mode.kind === "filter" ? this.mode.text : "";
        if (event.key === "Enter") {
            return {
                pager: new Pager(this, PageState.start(), { kind: "browse" }, text, ""),
                step: { kind: "draw" },
            };
        } else if (event.key === "Escape") {
            return {
                pager: new Pager(this, this.state, { kind: "browse" }, "", ""),
                step: { kind: "draw" },
            };
        }

        return this.#with({ kind: "filter", text: edited(text, event) });
    }

    /** Pick an action from the palette by typing its title and moving, choosing it on enter. */
    #picking(event: KeyPress, mode: Extract<PagerMode, { readonly kind: "palette" }>): PagerAnswer {
        // close on escape, choose on enter, move with the arrows, else type
        const matching = mode.entries.filter((entry) => matches(entry, mode.text));
        if (event.key === "Escape") {
            return this.#with({ kind: "browse" });
        } else if (event.key === "Enter") {
            const chosen = matching[mode.cursor];
            if (chosen === undefined) {
                return this.#with({ kind: "browse" });
            }
            const { action, input } = chosen;

            return input === undefined
                ? this.#chosen(action, mode.targets)
                : {
                      pager: this.#browsing(),
                      step: { kind: "run", action, targets: mode.targets, input },
                  };
        } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            const step = event.key === "ArrowUp" ? -1 : 1;
            const cursor = Math.max(0, Math.min(matching.length - 1, mode.cursor + step));

            return this.#with({ ...mode, cursor });
        }

        return this.#with({ ...mode, text: edited(mode.text, event), cursor: 0 });
    }

    /** Fill an action's input one field at a time, running it once every field is given. */
    #filling(event: KeyPress, mode: Extract<PagerMode, { readonly kind: "input" }>): PagerAnswer {
        // cancel on escape, else type until enter
        if (event.key === "Escape") {
            return this.#with({ kind: "browse" });
        } else if (event.key !== "Enter") {
            return this.#with({ ...mode, text: edited(mode.text, event) });
        }

        // read the answer by its question, skipping an optional argument left empty
        const [question, ...rest] = mode.questions;
        const typed = question === undefined ? { value: undefined } : answerOf(question, mode.text);
        if (typed === "invalid") {
            const asked =
                question === "confirmation" ? CONFIRMATION : (question?.path.join(".") ?? "");

            return {
                pager: new Pager(this, this.state, mode, this.filter, `${asked} is invalid`),
                step: { kind: "draw" },
            };
        }
        const isGiven =
            question !== undefined && question !== "confirmation" && typed.value !== undefined;
        const values = isGiven ? assigned(mode.values, question.path, typed.value) : mode.values;

        // ask a chosen kind's members next
        const type = isGiven ? question.input.type : undefined;
        const kind =
            type?.kind === "variant"
                ? type.kinds.find((each) => each.value === typed.value)
                : undefined;
        const next =
            question === undefined || question === "confirmation" || kind === undefined
                ? rest
                : [
                      ...kind.members.flatMap((member) =>
                          questionsOf(
                              member,
                              question.path.slice(0, -1),
                              question.presence === "required" ? member.presence : "optional",
                          ),
                      ),
                      ...rest,
                  ];

        // run once every field is given
        return next.length === 0
            ? {
                  pager: this.#browsing(),
                  step: {
                      kind: "run",
                      action: mode.action,
                      targets: mode.targets,
                      input: values,
                  },
              }
            : this.#with({ ...mode, questions: next, values, text: "" });
    }

    /** Take a chosen action with given values: run it, or ask its input and a confirmation. */
    #chosen(chosen: Action, targets: readonly JsonObject[], given: JsonObject = {}): PagerAnswer {
        // ask the call's arguments, and a confirmation when it removes for good
        const questions: Question[] = [
            ...(chosen.call
                ?.resolve([], given)
                .asked.filter((input) => input.name !== chosen.call?.target)
                .flatMap((input) => questionsOf(input, [], input.presence)) ?? []),
            ...(chosen.isDestructive ? ["confirmation" as const] : []),
        ];

        return questions.length === 0
            ? {
                  pager: this.#browsing(),
                  step: { kind: "run", action: chosen, targets, input: given },
              }
            : this.#with({
                  kind: "input",
                  action: chosen,
                  targets,
                  questions,
                  values: given,
                  text: "",
              });
    }

    /** List the states an edit puts the targets in, those of a type changing its state by edits. */
    #states(
        actions: readonly Action[],
        targets: readonly JsonObject[],
        frame: Frame,
    ): PaletteEntry[] {
        // find the edit taking the state
        const { type } = this;
        const state = Frame.state(type);
        const edit = actions.find(
            (action) =>
                this.#isOf(action, "update") &&
                action.call?.inputs.some((input) => input.name === state) === true,
        );
        const choices = state === undefined ? undefined : type.fields[state]?.valueType;
        if (state === undefined || edit === undefined || choices?.kind !== "choice") {
            return [];
        }

        // leave out the state every target is in, and draw the others as a list does
        return choices.choices
            .filter(({ value }) => targets.some((row) => row[state] !== value))
            .map(({ value }) => ({
                title: nth(frame.cells(type, { ...targets[0], [state]: value }, [state]), 0),
                action: edit,
                input: { [state]: value },
            }));
    }

    /** List the actions the targets take, and the setters of values a person types. */
    #actions(targets: readonly JsonObject[], frame: Frame): Action[] {
        // take what a menu offers
        const { type, declared } = this;
        const actions = type.actions(targets, declared, frame.context);

        // add the setters left out there
        const names = new Set([...declared, ...actions].map(({ name }) => name));
        const setters = [...type.settersOn(targets, frame.context).values()];

        return [...actions, ...setters.filter(({ name }) => !names.has(name))];
    }

    /** Report whether an action calls a method of the type itself of a kind, asking its values. */
    #isOf({ call }: Action, kind: MethodKind): boolean {
        return (
            call !== undefined &&
            !call.isPresetting &&
            call.object.same(this.type) &&
            call.object.method(call.method).kind === kind
        );
    }

    /** List the rows the next action acts on: the selected ones, else the one under the cursor. */
    #targets(page: Page): JsonObject[] {
        // take the selected rows, else the cursor's, else the first line's
        const rows = page.lines.flatMap((line) =>
            line.row === undefined ? [] : [{ key: line.key, row: line.row }],
        );
        const selected = rows.filter((each) => this.state.selected.has(each.key));
        const cursor = rows.find((each) => each.key === page.at(this.state)?.key);

        return selected.length > 0
            ? selected.map((each) => each.row)
            : cursor === undefined
              ? []
              : [cursor.row];
    }

    /** Draw the mode's lines: the filter, the palette's actions, or the field asked for. */
    #lines(frame: Frame): string[] {
        // draw a filter's text, a palette's matches with the cursor's inverted, or the next field
        const { terminal } = frame;
        const mode = this.mode;
        if (mode.kind === "filter") {
            return [`${MARGIN}/ ${mode.text}`];
        } else if (mode.kind === "palette") {
            const matching = mode.entries
                .filter((entry) => matches(entry, mode.text))
                .slice(0, PALETTE_ROWS);
            const listed = matching.map((entry, index) => {
                const title = `${MARGIN}  ${entry.title.paint(entry.title.text)}`;

                return index === mode.cursor
                    ? terminal.style("inverse", `${Bun.stripANSI(title)} `)
                    : title;
            });

            return [
                `${MARGIN}: ${mode.text}`,
                ...(listed.length === 0
                    ? [`${MARGIN}  ${terminal.style("dim", "no actions")}`]
                    : listed),
            ];
        } else if (mode.kind === "input") {
            const [question] = mode.questions;
            const title = terminal.localization.render(mode.action.title);
            const asked =
                question === undefined
                    ? ""
                    : question === "confirmation"
                      ? `type ${CONFIRMATION} to ${title.toLowerCase()} for good`
                      : askedOf(question);

            return [
                `${MARGIN}${terminal.style("bold", title)} ${terminal.style("dim", asked)} ${mode.text}`,
            ];
        }

        return [];
    }

    /** Switch to a mode where the cursor stands. */
    #with(mode: PagerMode): PagerAnswer {
        return {
            pager: new Pager(this, this.state, mode, this.filter, ""),
            step: { kind: "draw" },
        };
    }

    /** Browse again where the cursor stands. */
    #browsing(): Pager {
        return new Pager(this, this.state, { kind: "browse" }, this.filter, "");
    }
}

/** Write a plural with a capital first letter. */
function titleCase(plural: string): string {
    return `${plural.slice(0, 1).toUpperCase()}${plural.slice(1)}`;
}

/** Report whether an entry's title contains typed text, ignoring case. */
function matches(entry: PaletteEntry, text: string): boolean {
    return entry.title.text.toLowerCase().includes(text.toLowerCase());
}

/** Edit typed text by a key: a character appended, the last one taken back by backspace. */
function edited(text: string, event: KeyPress): string {
    // take back the last character, append a typed one, and leave the text for any other key
    if (event.key === "Backspace") {
        return text.slice(0, -1);
    } else if (!NAMED_KEY.test(event.key) && !event.ctrlKey) {
        return `${text}${event.key}`;
    }

    return text;
}

/** Read an answer by its question: a value, none for a skipped argument, or invalid. */
function answerOf(question: Question, text: string): Typed {
    // confirm by the word, and skip an optional argument left empty
    if (question === "confirmation") {
        return text === CONFIRMATION ? { value: undefined } : "invalid";
    } else if (text === "") {
        return question.presence === "required" ? "invalid" : { value: undefined };
    }
    const { input } = question;

    // read a number or a time, a boolean, a choice, a variant's kind or text by the input's kind
    const number = Number(text);
    if (
        input.type.kind === "number" ||
        input.type.kind === "time" ||
        input.type.kind === "duration"
    ) {
        return Number.isFinite(number) && input.accepts(number) ? { value: number } : "invalid";
    } else if (input.type.kind === "date") {
        return input.accepts(text) ? { value: text } : "invalid";
    } else if (input.type.kind === "boolean") {
        return text === "yes" ? { value: true } : text === "no" ? { value: false } : "invalid";
    } else if (input.type.kind === "choice" || input.type.kind === "variant") {
        const choices = input.type.kind === "choice" ? input.type.choices : input.type.kinds;

        return choices.some((each) => each.value === text) ? { value: text } : "invalid";
    }

    return { value: text };
}

/** List the questions of an input at a path: a struct's members, a variant's kind, or its value. */
function questionsOf(
    input: ActionInput,
    path: readonly string[],
    presence: InputPresence,
): Question[] {
    // ask a struct's members in turn, optional inside an optional struct
    const at = [...path, input.name];
    const { type } = input;
    if (type.kind === "struct") {
        return type.members.flatMap((member) =>
            questionsOf(member, at, presence === "required" ? member.presence : "optional"),
        );
    }
    // ask a variant's kind under its tag, and its value otherwise
    else if (type.kind === "variant") {
        return [{ input, path: [...at, type.tag], presence }];
    }

    return [{ input, path: at, presence }];
}

/** Write what a question asks: its path, with the choices or words it takes. */
function askedOf(question: Exclude<Question, "confirmation">): string {
    // name it by its path, with a choice's, a kind's or a boolean's words
    const name = question.path.join(".");
    const { type } = question.input;
    if (type.kind === "choice" || type.kind === "variant") {
        const choices = type.kind === "choice" ? type.choices : type.kinds;

        return `${name} (${choices.map((each) => each.value).join("/")})`;
    } else if (type.kind === "boolean") {
        return `${name} (yes/no)`;
    }

    return name;
}

/** Set a value at a path within an object, making the objects on the way. */
function assigned(object: JsonObject, path: readonly string[], value: JsonValue): JsonObject {
    // take the first key, and the object below it to set the rest in
    const [head, ...rest] = path;
    if (head === undefined) {
        return object;
    }
    const inner = object[head];
    const nested = inner !== undefined && JsonValue.isObject(inner) ? inner : {};

    return { ...object, [head]: rest.length === 0 ? value : assigned(nested, rest, value) };
}
