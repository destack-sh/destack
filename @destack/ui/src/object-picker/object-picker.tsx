import { Search, type JsonCondition } from "@destack/db";
import { argument, t } from "@destack/locale";
import type { Choice, ObjectType, ObjectValue } from "@destack/object";
import * as style from "@destack/style";
import { color, space } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    For,
    type JSX,
    Loading,
    Match,
    Show,
    type SearchState,
    Switch,
    useContext,
    useLocale,
    useSearch,
} from "@destack/view";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { ObjectAvatar } from "../avatar/index.ts";
import {
    CommandEmpty,
    CommandGroup,
    CommandGroupLabel,
    CommandInput,
    CommandItem,
    CommandItemIcon,
    CommandItemMeta,
    CommandList,
    useCommand,
} from "../command/index.ts";
import { Highlight } from "../highlight/index.ts";
import { Icon } from "../icon/index.ts";
import { Value } from "../value-field/value.tsx";

/** The value of the item creating an object, apart from every object's reference. */
const CREATE = "create";

/** The most objects a picker finds, as many as a person reads. */
const FOUND = 50;

/** The styles of an object's values in its row: quiet, a choice by its duotone icon alone. */
const styles = style.create({
    values: {
        display: "inline-flex",
        alignItems: "center",
        gap: space[2],
        minWidth: 0,
        color: color.mutedForeground,
    },
    icon: {
        display: "inline-flex",
    },
});

/** The objects a picker follows, and whether its database searches the text typed. */
export interface ObjectPickerState {
    /** The objects found for the text typed, from the moment the picker opens. */
    readonly found: SearchState;
    /** Whether the database finds the objects by the text, else the list filters them. */
    readonly isSearched: boolean;
}

/** The objects the nearest picker follows. */
const ObjectPickerContext = createContext<ObjectPickerState | null>(null);

/** Follow the objects of some types live in the command around it, by the text typed into it. */
export function ObjectPicker(properties: {
    /** The types of the objects it offers. */
    readonly types: readonly ObjectType[];
    /** The condition the objects meet, any when absent. */
    readonly where?: Accessor<JsonCondition> | undefined;
    /** The scope the objects are in, any of the view when absent. */
    readonly scope?: Accessor<string> | undefined;
    /** The search, the list and anything else of the picker. */
    readonly children: JSX.Element;
}): JSX.Element {
    // list every object from the start: found by the text where every type is searchable,
    //  else filtered by the list as the person types
    const command = useCommand();
    const { types, where, scope } = properties;
    const isSearched = types.every((type) => type.search !== undefined);
    const found = useSearch(() => (isSearched ? command.search.value() : ""), {
        types,
        limit: FOUND,
        ...(where === undefined ? {} : { where }),
        ...(scope === undefined ? {} : { scope }),
    });

    return (
        <ObjectPickerContext value={{ found, isSearched }}>
            {properties.children}
        </ObjectPickerContext>
    );
}

/** Render the search of the nearest picker. */
export function ObjectPickerInput(properties: Parameters<typeof CommandInput>[0]): JSX.Element {
    const locale = useLocale();

    return (
        <CommandInput placeholder={locale().render(t.context("label")`Search…`)} {...properties} />
    );
}

/** Render the list of the nearest picker: its objects, and what else it offers. */
export function ObjectPickerList(properties: {
    /** The objects, then what else it offers, such as creating one. */
    readonly children: JSX.Element;
}): JSX.Element {
    // say what the list waits for, and that the search found nothing
    const locale = useLocale();
    const { found } = useObjectPicker();
    const searching = (
        <CommandEmpty>{locale().render(t.context("option")`Searching…`)}</CommandEmpty>
    );

    return (
        <CommandList>
            <Loading fallback={searching}>
                <CommandEmpty>
                    {found.isPending()
                        ? locale().render(t.context("option")`Searching…`)
                        : locale().render(t.context("title")`No results.`)}
                </CommandEmpty>
                {properties.children}
            </Loading>
        </CommandList>
    );
}

/** Render the objects the nearest picker found, titled by a corrected search, each as drawn. */
export function ObjectPickerItems(properties: {
    /** Draw one object, usually as an item. */
    readonly children: (choice: Choice, index: Accessor<number>) => JSX.Element;
}): JSX.Element {
    const { found } = useObjectPicker();

    return (
        <CommandGroup>
            <CommandGroupLabel>{found.title()}</CommandGroupLabel>
            <For each={found.choices() ?? []}>{properties.children}</For>
        </CommandGroup>
    );
}

/** Render the creation of an object titled by the text typed, absent while an object has it. */
export function ObjectPickerCreate(properties: {
    /** The type of the object. */
    readonly type: ObjectType;
    /** Create the object titled by the text. */
    readonly onCreate: (title: string) => void;
}): JSX.Element {
    // offer the text typed, unless empty or an object found has it as its title
    const locale = useLocale();
    const command = useCommand();
    const { found } = useObjectPicker();
    const typed = () => command.search.value().trim();
    const isOffered = () => {
        const text = typed().toLocaleLowerCase();
        const choices = found.choices() ?? [];

        return text !== "" && !choices.some((each) => each.title.toLocaleLowerCase() === text);
    };

    return (
        <Show when={isOffered()}>
            <CommandGroup>
                <CommandItem
                    value={CREATE}
                    forceMount
                    onSelect={() => properties.onCreate(typed())}
                >
                    <CommandItemIcon>
                        <Icon icon="plus" />
                    </CommandItemIcon>
                    {locale().render(
                        t.context("action")`Create ${argument("type")} '${argument("title")}'`,
                        {
                            type: locale().render(properties.type.declared.title, { count: 1 }),
                            title: typed(),
                        },
                    )}
                </CommandItem>
            </CommandGroup>
        </Show>
    );
}

/** Render an object of the nearest picker: its icon, its title as typed, then its children. */
export function ObjectPickerItem(properties: {
    /** The object. */
    readonly choice: Choice;
    /** Take the object a person picks. */
    readonly onSelect: (choice: Choice) => void;
    /** What shows after its title, such as its values. */
    readonly children?: JSX.Element;
}): JSX.Element {
    const { found, isSearched } = useObjectPicker();

    return (
        <CommandItem
            value={JSON.stringify(properties.choice.value)}
            keywords={[properties.choice.title]}
            forceMount={isSearched}
            onSelect={() => properties.onSelect(properties.choice)}
        >
            <CommandItemIcon>
                <ChoiceIcon choice={properties.choice} />
            </CommandItemIcon>
            <Highlight
                text={properties.choice.title}
                search={isSearched ? searchOf(found.text()) : undefined}
            />
            <CommandItemMeta>{properties.children}</CommandItemMeta>
        </CommandItem>
    );
}

/** Render the values an object's card shows beside its title, each as small as it reads. */
export function ObjectPickerValues(properties: {
    /** The object. */
    readonly choice: Choice;
}): JSX.Element {
    return (
        <span data-slot="object-picker-values" {...style.attrs(styles.values)}>
            <For each={(properties.choice.card ?? []).filter((value) => isShown(value))}>
                {(value) => <ObjectPickerValue value={value} />}
            </For>
        </span>
    );
}

/** Read the nearest picker, failing outside one. */
export function useObjectPicker(): ObjectPickerState {
    const picker = useContext(ObjectPickerContext);
    if (picker === null) {
        throw new TypeError("object picker parts need an object picker around them");
    }

    return picker;
}

/** Render one value: a choice by its icon, an object by its avatar, else as text. */
function ObjectPickerValue(properties: {
    /** The value, never absent. */
    readonly value: ObjectValue;
}): JSX.Element {
    return (
        <Switch fallback={<Value value={properties.value} />}>
            {/* A choice or a state, titled for those who hover or hear it */}
            <Match
                when={
                    properties.value.kind === "choice" || properties.value.kind === "state"
                        ? properties.value
                        : undefined
                }
            >
                {(chosen) => (
                    <span
                        role="img"
                        aria-label={chosen().title}
                        title={chosen().title}
                        {...style.attrs(styles.icon)}
                    >
                        <ChoiceIcon choice={chosen()} />
                    </span>
                )}
            </Match>

            {/* Another object or a principal */}
            <Match
                when={
                    properties.value.kind === "reference" || properties.value.kind === "subject"
                        ? properties.value.value
                        : undefined
                }
            >
                {(reference) => <ObjectAvatar reference={reference()} size="sm" />}
            </Match>
        </Switch>
    );
}

/** Read the search the database took, the nearest list's without one. */
function searchOf(typed: string | undefined): Search | undefined {
    return typed === undefined ? undefined : Search.of(typed);
}

/** Report whether a row shows a value: one stored, and a boolean only when true. */
function isShown(value: ObjectValue): boolean {
    return value.kind !== "absent" && !(value.kind === "boolean" && !value.value);
}
