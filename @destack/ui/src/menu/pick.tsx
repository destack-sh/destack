import { argument, type Shortcut, t } from "@destack/locale";
import { Choice } from "@destack/object";
import { canonicalize, type JsonValue, present } from "@destack/schema";
import * as style from "@destack/style";
import { ObjectReference } from "@destack/sync";
import { color, space } from "@destack/theme/tokens.stylex";
import {
    createContext,
    createMemo,
    For,
    type JSX,
    Loading,
    type MenuInput,
    Show,
    untrack,
    useActions,
    useContext,
    useLocale,
} from "@destack/view";
import { AutocompleteContext } from "../autocomplete/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Icon } from "../icon/index.ts";
import { OpenChange } from "../layer/index.ts";
import { Loader } from "../loader/index.ts";
import {
    MenuCheckboxItem,
    MenuChoice,
    MenuEmpty,
    MenuItem,
    MenuMedia,
    MenuRadioGroup,
    MenuRadioItem,
    MenuSearch,
    MenuSeparator,
    MenuShortcut,
    useMenu,
} from "./menu.tsx";

/** The styles of a menu's choices. */
const styles = style.create({
    // step back from the values
    none: {
        color: color.mutedForeground,
    },
    // describe a choice at its end, quietly
    description: {
        marginInlineStart: "auto",
        paddingInlineStart: space[4],
        color: color.mutedForeground,
    },
});

/** Create a choice from a menu's search text. */
const MenuChoiceCreateContext = createContext<Omit<MenuChoiceCreateProperties, "children"> | null>(
    null,
);

/** Render a search titled by an input, then the choices it finds. */
export function MenuPick(properties: {
    /** The title of the input, which the search shows. */
    readonly title: string;
    /** The input as the menu follows it. */
    readonly input: MenuInput;
    /** Whether a person picks several in a row, the menu staying open. */
    readonly isRepeated: boolean;
    /** Run with a value. */
    readonly run: (value: JsonValue) => void;
    /** Show what a value would do, or stop showing it at undefined. */
    readonly preview: (value: JsonValue | undefined) => void;
}): JSX.Element {
    const menu = useMenu();
    const search = useContext(AutocompleteContext);

    return (
        <>
            {/* Search where the menu has one */}
            <Show when={search}>
                <MenuSearch aria-label={properties.title} placeholder={properties.title} />
                <MenuSeparator />
            </Show>

            {/* Choices, loaded at each opening */}
            <Show when={menu.root().isOpen()}>
                <Loading fallback={<Loader />}>
                    <MenuChoices
                        input={properties.input}
                        isRepeated={properties.isRepeated}
                        run={properties.run}
                        preview={properties.preview}
                    />
                    <MenuChoiceOffer input={properties.input} run={properties.run} />
                    <MenuEmpty />
                </Loading>
            </Show>
        </>
    );
}

/** Follow the choices a search finds by the text of the menu around. */
export function useMenuInput(
    find: (text: string) => Promise<readonly Choice[]>,
    values: () => readonly JsonValue[],
): MenuInput {
    // search as the text changes, none while closed
    const menu = useMenu();
    const search = useContext(AutocompleteContext);
    const choices = createMemo(
        (): readonly Choice[] | Promise<readonly Choice[]> =>
            menu.root().isOpen() ? find(search?.value() ?? "") : [],
        { equals: (one, other) => Choice.reuse(one, other) === one },
    );

    return { choices, values, shortcut: () => null };
}

/** Render an item's keys, or a command's mark while Option is held. */
export function MenuEntryKeys(properties: {
    /** The keys running the item, null for none. */
    readonly keys: Shortcut | null;
}): JSX.Element {
    const actions = useActions();

    return (
        <Show
            when={!actions.isAlternate()}
            fallback={
                <MenuChoice>
                    <Icon icon="terminal" />
                </MenuChoice>
            }
        >
            <Show when={properties.keys}>{(pressed) => <MenuShortcut keys={pressed()} />}</Show>
        </Show>
    );
}

/** Render a choice's icon and title in a menu item. */
function MenuChoiceLabel(properties: {
    /** The choice. */
    readonly choice: Choice;
}): JSX.Element {
    const isObject = () => ObjectReference.safeParse(properties.choice.value).success;

    return (
        <>
            <MenuMedia>
                <ChoiceIcon choice={properties.choice} />
            </MenuMedia>
            <span {...style.attrs(properties.choice.value === null && styles.none)}>
                {properties.choice.title}
            </span>

            {/* What a found object says of itself, a choice of a field saying it elsewhere */}
            <Show when={isObject() ? properties.choice.description : undefined}>
                {(description) => <span {...style.attrs(styles.description)}>{description()}</span>}
            </Show>
        </>
    );
}

/** Render the choices of an entry's input as a submenu's items, marking those it has. */
function MenuChoices(properties: {
    /** The input as the submenu follows it. */
    readonly input: MenuInput;
    /** Whether a person picks several in a row, the menu staying open. */
    readonly isRepeated: boolean;
    /** Run the entry with a value. */
    readonly run: (value: JsonValue) => void;
    /** Show what the entry would do with a value, or stop showing it at undefined. */
    readonly preview: (value: JsonValue | undefined) => void;
}): JSX.Element {
    // read the values the targets have, one shared value keyed for the radio group
    const locale = useLocale();
    const input = untrack(() => properties.input);
    const keys = createMemo(() => new Set(input.values().map((value) => canonicalize(value))));
    const shared = () => {
        const [first, ...others] = input.values();

        return first === undefined || others.length > 0 ? undefined : canonicalize(first);
    };
    const isMixed = (choice: Choice) =>
        shared() === undefined && keys().has(canonicalize(choice.value));
    const valueOf = (key: string) => {
        const choice = input.choices().find((each) => canonicalize(each.value) === key);

        return present(choice, `the choice '${key}'`).value;
    };
    const pick = (key: string) => properties.run(valueOf(key));
    const preview = (key: string | undefined) =>
        properties.preview(key === undefined ? undefined : valueOf(key));

    return (
        <Show
            when={!properties.isRepeated}
            fallback={
                // check the targets' values, and stay open
                <For each={input.choices()}>
                    {(choice) => (
                        <MenuCheckboxItem
                            checked={keys().has(canonicalize(choice.value))}
                            onCheckedChange={() => properties.run(choice.value)}
                            onSelect={(event) => event.preventDefault()}
                        >
                            <MenuChoiceLabel choice={choice} />
                            <MenuEntryKeys keys={input.shortcut(choice.value)} />
                        </MenuCheckboxItem>
                    )}
                </For>
            }
        >
            {/* Mark the one value the targets share, previewing each as it is highlighted */}
            <MenuRadioGroup value={shared()} onValueChange={pick} onHighlightChange={preview}>
                <For each={input.choices()}>
                    {(choice) => (
                        <MenuRadioItem value={canonicalize(choice.value)}>
                            <MenuChoiceLabel choice={choice} />
                            <Show when={isMixed(choice)}>
                                <MenuChoice>
                                    <Icon
                                        icon="minus"
                                        label={locale().render(t.context("option")`Mixed`)}
                                    />
                                </MenuChoice>
                            </Show>
                            <MenuEntryKeys keys={input.shortcut(choice.value)} />
                        </MenuRadioItem>
                    )}
                </For>
            </MenuRadioGroup>
        </Show>
    );
}

/** The properties of a menu's creation of choices. */
export interface MenuChoiceCreateProperties {
    /** The title of a creation without text, offered in a menu without choices, none by default. */
    readonly title?: string | undefined;
    /** Create a choice from the text, answering its value, none once the person cancels. */
    readonly onCreate: (title: string) => Promise<JsonValue | undefined>;
    /** The menus inside, whose searches offer it. */
    readonly children: JSX.Element;
}

/** Offer to create a choice from the search text in the menus inside. */
export function MenuChoiceCreate(properties: MenuChoiceCreateProperties): JSX.Element {
    return (
        <MenuChoiceCreateContext value={properties}>{properties.children}</MenuChoiceCreateContext>
    );
}

/** Render the item that creates a choice from the search text. */
function MenuChoiceOffer(properties: {
    /** The input as the submenu follows it. */
    readonly input: MenuInput;
    /** Run the entry with a value. */
    readonly run: (value: JsonValue) => void;
}): JSX.Element {
    // offer new text only, never a title the choices have, or a creation without any of both
    const menu = useMenu();
    const create = useContext(MenuChoiceCreateContext);
    const search = useContext(AutocompleteContext);
    const locale = useLocale();
    const typed = () => search?.value().trim() ?? "";
    const isOffered = () => {
        const lowered = typed().toLocaleLowerCase();
        const choices = properties.input.choices().filter((each) => each.value !== null);

        return lowered === ""
            ? create?.title !== undefined && choices.length === 0
            : !choices.some((each) => each.title.toLocaleLowerCase() === lowered);
    };

    // say what it creates, from the text where there is any
    const label = () =>
        typed() === ""
            ? create?.title
            : locale().render(t.context("action")`Create “${argument("title")}”`, {
                  title: typed(),
              });

    // create the choice and pick it, then close every menu
    const pick = async (event: Event, title: string) => {
        event.preventDefault();
        const value = await present(create, "a menu's creation of choices").onCreate(title);
        if (value !== undefined) {
            properties.run(value);
            menu.root().close(true, new OpenChange("item-press"));
        }
    };

    return (
        <Show when={create !== null && isOffered()}>
            <MenuItem onSelect={(event) => void pick(event, typed())}>
                <MenuMedia>
                    <Icon icon="plus" />
                </MenuMedia>
                {label()}
            </MenuItem>
        </Show>
    );
}
