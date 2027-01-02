import { IconName } from "@destack/icon";
import { type Localization, Shortcut } from "@destack/locale";
import {
    Action,
    ActionInputDescription,
    type ActionInputs,
    type Choice,
    Icon,
    TextSpan,
    type ValuesOf,
} from "@destack/object";
import { DeclarationReference } from "@destack/package/declare";
import { SwatchName } from "@destack/style";
import { JsonValue, present, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { type Accessor, createMemo, latest, mapArray, onCleanup } from "solid-js";
import { ActionRegistry } from "./action.ts";
import { useLocale } from "./locale.ts";
import { useAction } from "./state.ts";

/** What a menu does with an entry: run it, turn it on or off, or ask for its one input. */
export const MenuEntryState = schema.union([
    schema.object({
        /** Run the action as it is. */
        kind: schema.literal("run"),
    }),
    schema.object({
        /** Turn the action's state on or off. */
        kind: schema.literal("check"),
        /** Whether it is on. */
        isOn: schema.boolean(),
    }),
    schema.object({
        /** Pick the input's value from the choices a search finds. */
        kind: schema.literal("pick"),
        /** The input. */
        input: ActionInputDescription,
        /** Whether a person picks several in a row, the menu staying open. */
        isRepeated: schema.boolean(),
        /** The title of creating an object to pick, null where a person cannot. */
        creation: schema.string().nullable(),
    }),
    schema.object({
        /** Enter the input's value in place, as a day or in a field. */
        kind: schema.literal("enter"),
        /** The input. */
        input: ActionInputDescription,
    }),
]);
/** What a menu does with an entry. */
export type MenuEntryState = schema.Infer<typeof MenuEntryState>;

/** Where an entry comes from: a property its object's type lists, the app, or the engine. */
export const MenuEntryOrigin = schema.discriminatedUnion("kind", [
    schema.object({
        /** Set a property the type lists. */
        kind: schema.literal("property"),
        /** The property's label, in the person's language. */
        label: schema.string(),
        /** The place among the properties the type lists. */
        index: schema.number().int().nonnegative(),
    }),
    schema.object({
        /** Run an action the app writes. */
        kind: schema.literal("app"),
    }),
    schema.object({
        /** Run an action the engine derives or handles. */
        kind: schema.literal("engine"),
    }),
]);
/** Where an entry comes from. */
export type MenuEntryOrigin = schema.Infer<typeof MenuEntryOrigin>;

/** An action as a menu lists it, at the element the menu is on. */
export const MenuEntry = schema.object({
    /** The action. */
    action: DeclarationReference,
    /** The sentence at the element, in the person's language. */
    title: schema.string(),
    /** The icon, null for none. */
    icon: IconName.nullable(),
    /** The key combination running it, null for none. */
    shortcut: Shortcut.nullable(),
    /** Whether it removes what it runs on for good, which a person confirms first. */
    isDestructive: schema.boolean(),
    /** Whether it takes what it runs on out of view, as a delete, a trash or an archive does. */
    isRemoval: schema.boolean(),
    /** Whether it brings what it runs on back into view, as a restore or an unarchive does. */
    isRestoration: schema.boolean(),
    /** Whether the action is a main one of its objects. */
    isMain: schema.boolean().default(false),
    /** Where it comes from, the engine for an entry of a page that does not say. */
    origin: MenuEntryOrigin.default({ kind: "engine" }),
    /** Whether a person can press it. */
    isEnabled: schema.boolean(),
    /** What the menu does with it. */
    state: MenuEntryState,
});
/** An action as a menu lists it. */
export type MenuEntry = schema.Infer<typeof MenuEntry>;

/** A choice of an entry's input as it crosses between frames, with the keys picking it. */
export const MenuChoice = Object.assign(
    schema.object({
        /** The value. */
        value: schema.json(),
        /** The title. */
        title: schema.string(),
        /** The icon, absent without one. */
        icon: Icon.exactOptional(),
        /** The color, absent without one. */
        color: SwatchName.exactOptional(),
        /** One sentence on when to choose it, absent without one. */
        description: schema.string().exactOptional(),
        /** The passage a search matched, with its inline nodes, absent without one. */
        excerpt: schema.array(TextSpan).readonly().exactOptional(),
        /** The values an object's card shows by field name, absent for a plain value. */
        card: schema.jsonObject().exactOptional(),
        /** Whether an object's title reads untitled, absent when it has a title. */
        isUntitled: schema.boolean().exactOptional(),
        /** The key combination picking it, null for none. */
        shortcut: Shortcut.nullable(),
    }),
    {
        /** Describe a choice for another frame, leaving out what it does not have. */
        of(choice: Choice, shortcut: Shortcut | null): MenuChoice {
            // keep the fields the choice has
            const { value, title, icon, color, description, excerpt, card, isUntitled } = choice;

            return {
                value,
                title,
                ...(icon === undefined ? {} : { icon }),
                ...(color === undefined ? {} : { color }),
                ...(description === undefined ? {} : { description }),
                ...(excerpt === undefined ? {} : { excerpt }),
                ...(card === undefined ? {} : { card }),
                ...(isUntitled === undefined ? {} : { isUntitled }),
                shortcut,
            };
        },
    },
);
/** A choice of an entry's input as it crosses between frames. */
export type MenuChoice = schema.Infer<typeof MenuChoice>;

/** The actions a menu lists and runs, wherever they live. */
export interface MenuSource {
    /** The entries the menu lists. */
    readonly entries: Accessor<readonly MenuEntry[]>;
    /** Follow the input of a pick or enter entry while its text is not null. */
    readonly follow: (entry: MenuEntry, text: Accessor<string | null>) => MenuInput;
    /** Run an entry, with its input's value where it asks for one. */
    readonly run: (entry: MenuEntry, value: JsonValue | undefined) => void;
    /** Show what an entry would do with a value of its input, or stop showing it at undefined. */
    readonly preview: (entry: MenuEntry, value: JsonValue | undefined) => void;
    /** Create an object with a title for a pick entry, answering its value, none once canceled. */
    readonly create: (entry: MenuEntry, title: string) => Promise<JsonValue | undefined>;
    /** Write the command that runs an entry, with its input's value where it asks for one. */
    readonly command: (entry: MenuEntry, value: JsonValue | undefined) => Promise<string>;
}

/** The input of an entry as a submenu follows it. */
export interface MenuInput {
    /** The choices the text finds. */
    readonly choices: Accessor<readonly Choice[]>;
    /** The values the objects the action runs on have. */
    readonly values: Accessor<readonly JsonValue[]>;
    /** Read the key combination running the action with a value. */
    readonly shortcut: (value: JsonValue) => Shortcut | null;
}

/** The actions of this page's registry at the element a menu is on.
 *
 * Build it in the component that draws the menu, as it reads the locale and memoizes.
 */
export class PageMenu implements MenuSource {
    /** The entries the menu lists. */
    readonly entries: Accessor<readonly MenuEntry[]>;
    /** The page's actions. */
    readonly #actions: ActionRegistry;
    /** The element the menu is on. */
    readonly #element: Accessor<Element | null>;
    /** The actions listed, by their reference's key. */
    readonly #listed: Accessor<ReadonlyMap<string, Action>>;
    /** The values given, the rest from where it runs. */
    readonly #given: Partial<ValuesOf<ActionInputs>>;
    /** The language commands write dates in. */
    readonly #locale: Accessor<Localization>;
    /** Stop the preview showing, absent while none shows. */
    #stop: (() => void) | undefined;

    /** List actions at an element, each with the values given. */
    constructor(
        actions: ActionRegistry,
        element: Accessor<Element | null>,
        listed: Accessor<readonly Action[]>,
        given: Partial<ValuesOf<ActionInputs>> = {},
    ) {
        // keep the actions by key for the entries that come back
        this.#actions = actions;
        this.#element = element;
        this.#given = given;
        this.#listed = createMemo(
            () =>
                new Map(
                    listed().map((action) => [DeclarationReference.key(action.reference), action]),
                ),
        );

        // follow the language
        const locale = useLocale();
        this.#locale = locale;

        // order the actions
        const order = createMemo(() => {
            // list main actions first and deleting last
            const all = [...this.#listed().values()];
            const deletions = all.filter(({ call }) => call?.isDeletion === true);
            const others = all.filter((action) => !deletions.includes(action));
            const main = new Set(Action.main(others));

            return { main, all: [...new Set([...main, ...others, ...deletions])] };
        });

        // describe each action in its own memo
        const described = mapArray(
            () => order().all,
            (action) => {
                // enable one that picks an object once those it is on have any
                const entry = createMemo(() => actions.entry(action, element(), locale(), given));
                const parents = createMemo(
                    () =>
                        entry()?.isEnabled === false ? actions.objectsOf(action, element()) : [],
                    { equals: isSameReferences },
                );
                const isFilled = createMemo<boolean>(
                    () => {
                        // follow nothing for any other action
                        const on = parents();
                        if (on.length === 0) {
                            return false;
                        }

                        // follow them until the menu closes
                        const following = new AbortController();
                        onCleanup(() => following.abort());

                        return actions.isPickable(action, on, following.signal);
                    },
                    { loadingValue: false },
                );

                return createMemo(() => {
                    const own = entry();

                    return own === undefined
                        ? undefined
                        : {
                              ...own,
                              isMain: order().main.has(action),
                              isEnabled: own.isEnabled || isFilled(),
                          };
                });
            },
        );
        this.entries = createMemo(() => described().flatMap((entry) => entry() ?? []));
    }

    /** Follow the input of an entry while its text is not null, in the component calling it. */
    follow(entry: MenuEntry, text: Accessor<string | null>): MenuInput {
        // follow the action's choices by the text, and its values while the text is defined
        const own = useAction(() => {
            const current = text();

            return {
                action: this.#action(entry),
                element: this.#element(),
                given: this.#given,
                isFollowed: current !== null,
                ...(current === null ? {} : { text: current }),
            };
        });

        return {
            choices: own.choices,
            values: own.values,
            shortcut: (value) => {
                // read the keys bound to the value of the entry's input
                const name = own.input()?.name;
                if (name === undefined) {
                    return null;
                }

                return this.#actions.shortcut(this.#action(entry), { [name]: value }) ?? null;
            },
        };
    }

    /** Run an entry where the menu is, with its input's value where it asks for one. */
    run(entry: MenuEntry, value: JsonValue | undefined): void {
        // run the action's latest state, which the page may still load the choices of
        const action = latest(() => this.#action(entry));
        const run = this.#actions.apply(action, this.#element(), this.#values(entry, value));
        run.catch(reportError);

        // stop the preview of the choice
        this.preview(entry, undefined);
    }

    /** Show what an entry would do with a value where the menu is, or stop at undefined. */
    preview(entry: MenuEntry, value: JsonValue | undefined): void {
        // stop the last preview
        this.#stop?.();
        this.#stop = undefined;

        // show the new one
        if (value !== undefined) {
            const action = this.#action(entry);
            this.#stop = this.#actions.preview(action, this.#element(), this.#values(entry, value));
        }
    }

    /** Create an object with a title for a pick entry, answering its reference. */
    async create(entry: MenuEntry, title: string): Promise<JsonValue | undefined> {
        // find the creation of what the entry picks
        const action = this.#action(entry);
        const element = this.#element();
        const input = present(
            this.#actions.single(action, element, this.#given),
            "the input of a pick entry",
        );
        const creation = present(
            this.#actions.creation(action, input, element, JsonValue.object(this.#given)),
            "the creation of a pick entry",
        );

        // run it, telling the person where it fails
        try {
            const made = await this.#actions.create(creation, element, creation.titleValues(title));

            return made?.reference;
        } catch (error) {
            this.#actions.fail(ActionRegistry.change(creation, {}, null), error);

            return undefined;
        }
    }

    /** Write the command that runs an entry where the menu is, with its input's value. */
    async command(entry: MenuEntry, value: JsonValue | undefined): Promise<string> {
        const values = JsonValue.object(this.#values(entry, value));

        return await this.#actions.command(
            this.#action(entry),
            this.#element(),
            values,
            this.#locale(),
        );
    }

    /** Give a value under the input it answers, beside the values given. */
    #values(entry: MenuEntry, value: JsonValue | undefined): Partial<ValuesOf<ActionInputs>> {
        // put the value under the input a pick or an enter asks for
        const { state } = entry;
        const isAsked = state.kind === "pick" || state.kind === "enter";
        const picked = isAsked && value !== undefined ? { [state.input.name]: value } : {};

        return { ...this.#given, ...picked };
    }

    /** Read the action an entry lists. */
    #action(entry: MenuEntry): Action {
        const key = DeclarationReference.key(entry.action);

        return present(this.#listed().get(key), `the action '${key}' of a menu entry`);
    }
}

/** Report whether two lists refer to the same objects in order. */
function isSameReferences(
    one: readonly ObjectReference[],
    other: readonly ObjectReference[],
): boolean {
    return (
        one.length === other.length &&
        one.every((each, index) => ObjectReference.isSame(each, other[index]))
    );
}
