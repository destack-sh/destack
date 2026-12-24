import { Search, type JsonCondition } from "@destack/db";
import { argument, t } from "@destack/locale";
import { type Choice, type ObjectType, ValueType } from "@destack/object";
import { type JsonValue, present } from "@destack/schema";
import * as style from "@destack/style";
import { ObjectTypeReference, Subject } from "@destack/sync";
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
    useMount,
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
    CommandItemSkeleton,
    CommandItemMeta,
    CommandItemTitle,
    CommandList,
    useCommand,
} from "../command/index.ts";
import { AutocompleteContext } from "../autocomplete/index.ts";
import { OverlayContext } from "../layer/index.ts";
import { Icon } from "../icon/index.ts";
import { Value } from "../value-field/value.tsx";
import { LineText } from "../line-text/index.ts";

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
    /** The types of the objects it offers, those the view knows for any type. */
    readonly types: readonly ObjectType[];
}

/** The objects the nearest picker follows. */
const ObjectPickerContext = createContext<ObjectPickerState | null>(null);

/** Follow the objects of some types live in the command around it, by the text typed into it. */
export function ObjectPicker(properties: {
    /** The types of the objects it offers, `any` for every type its space searches. */
    readonly types: readonly ObjectType[] | "any";
    /** The condition the objects meet, any when absent. */
    readonly where?: Accessor<JsonCondition> | undefined;
    /** The permission the person also has on them, only reading them when absent. */
    readonly permission?: string | undefined;
    /** The scope the objects are in, any of the view when absent. */
    readonly scope?: Accessor<string> | undefined;
    /** The search, the list and anything else of the picker. */
    readonly children: JSX.Element;
}): JSX.Element {
    // list every object from the start: found by the text where every type is searchable,
    //  else filtered by the list as the person types
    const command = useCommand();
    const listed = () => (properties.types === "any" ? undefined : properties.types);
    const isSearched = () => listed()?.every((type) => type.search !== undefined) !== false;
    const found = useSearch(() => (isSearched() ? command.search.value() : ""), {
        get types() {
            return listed();
        },
        limit: FOUND,
        get where() {
            return properties.where;
        },
        get permission() {
            return properties.permission;
        },
        get scope() {
            return properties.scope;
        },
    });

    // hide the overlay around until the first objects arrive
    useContext(OverlayContext)?.wait(() => found.choices() !== undefined);

    return (
        <ObjectPickerContext
            value={{
                found,
                get isSearched() {
                    return isSearched();
                },
                get types() {
                    return listed() ?? found.types();
                },
            }}
        >
            {properties.children}
        </ObjectPickerContext>
    );
}

/** Render the search of the nearest picker, titled by its one type, else as a search. */
export function ObjectPickerInput(properties: Parameters<typeof CommandInput>[0]): JSX.Element {
    // title it by the one type it picks
    const locale = useLocale();
    const picker = useObjectPicker();
    const title = () => {
        const [only] = picker.types.length === 1 ? picker.types : [];

        return only === undefined
            ? locale().render(t.context("label")`Search`)
            : locale().capitalize(locale().render(only.declared.title, { count: 1 }));
    };

    return <CommandInput placeholder={title()} {...properties} />;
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
                        : locale().render(t.context("title")`No results`)}
                </CommandEmpty>
                {properties.children}

                {/* A scope still searching */}
                <Show when={found.choices() !== undefined && !found.isComplete()}>
                    <CommandItemSkeleton />
                </Show>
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

/** Render the creation of an object by the text typed, or without text where none is found. */
export function ObjectPickerCreate(properties: {
    /** The type of the object. */
    readonly type: ObjectType;
    /** Create the object titled by the text, empty for none. */
    readonly onCreate: (title: string) => void;
}): JSX.Element {
    // read the text typed
    const locale = useLocale();
    const command = useCommand();
    const { found } = useObjectPicker();
    const typed = () => command.search.value().trim();

    // offer it once the search answers, unless an object has it as its title
    const isOffered = () => {
        // compare titles without their case
        const text = typed().toLocaleLowerCase();
        const choices = found.choices();
        const isTaken = choices?.some((choice) => choice.title.toLocaleLowerCase() === text);

        return text === "" ? choices?.length === 0 : isTaken === false;
    };

    // say what it creates, from the text where there is any
    const title = () =>
        typed() === ""
            ? locale().render(present(properties.type.creation(), "the type's creation").title)
            : locale().render(
                  t.context("action")`Create ${argument("type")} '${argument("title")}'`,
                  {
                      type: locale().render(properties.type.declared.title, { count: 1 }),
                      title: typed(),
                  },
              );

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
                    {title()}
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
    const picker = useObjectPicker();
    const autocomplete = useContext(AutocompleteContext);

    return (
        <CommandItem
            value={JSON.stringify(properties.choice.value)}
            keywords={[properties.choice.title]}
            forceMount={picker.isSearched}
            onSelect={() => properties.onSelect(properties.choice)}
        >
            <CommandItemIcon>
                <ChoiceIcon choice={properties.choice} />
            </CommandItemIcon>
            <CommandItemTitle>
                <LineText
                    text={properties.choice.title}
                    search={
                        picker.isSearched ? searchOf(picker.found.text()) : autocomplete?.search()
                    }
                />
            </CommandItemTitle>
            <CommandItemMeta>{properties.children}</CommandItemMeta>
        </CommandItem>
    );
}

/** Render the values an object's card shows beside its title, each as small as it reads. */
export function ObjectPickerValues(properties: {
    /** The object. */
    readonly choice: Choice;
}): JSX.Element {
    // find the object's type among the view's, none for another app's, whose icons the view lacks
    const mount = useMount();
    const type = () => {
        // read a group's choice as the group
        const reference = Subject.object(Subject.parse(properties.choice.value));
        const key = ObjectTypeReference.key(reference);

        return mount().relations.objects.find(
            (each) => ObjectTypeReference.key(each.typeReference) === key,
        );
    };
    const shown = () =>
        Object.entries(properties.choice.card ?? {}).flatMap(([name, value]) => {
            // leave out the values of a type the view does not know
            const valueType = type()?.valueType(name);
            if (valueType === undefined) {
                return [];
            }
            const isHidden =
                value === undefined || (valueType.kind === "boolean" && value !== true);

            return isHidden ? [] : [{ type: valueType, value }];
        });

    return (
        <span data-slot="object-picker-values" {...style.attrs(styles.values)}>
            <For each={shown()}>
                {(each) => <ObjectPickerValue type={each.type} value={each.value} />}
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
    /** What the value is. */
    readonly type: ValueType;
    /** The value. */
    readonly value: JsonValue;
}): JSX.Element {
    // read a choice as it looks, and another object or a principal by its reference
    const locale = useLocale();
    const chosen = () => {
        const { type, value } = properties;

        return type.kind === "choice" ? ValueType.choice(type, value, locale()) : undefined;
    };
    const referenced = () => {
        const { type, value } = properties;

        return type.kind === "object" || type.kind === "person"
            ? ValueType.reference(type, value)
            : undefined;
    };

    return (
        <Switch fallback={<Value type={properties.type} value={properties.value} />}>
            {/* A choice or a state, titled for those who hover or hear it */}
            <Match when={chosen()}>
                {(choice) => (
                    <span
                        role="img"
                        aria-label={choice().title}
                        title={choice().title}
                        {...style.attrs(styles.icon)}
                    >
                        <ChoiceIcon choice={choice()} />
                    </span>
                )}
            </Match>

            {/* Another object or a principal */}
            <Match when={referenced()}>
                {(reference) => <ObjectAvatar reference={reference()} size="sm" />}
            </Match>
        </Switch>
    );
}

/** Read the search the database took, the nearest list's without one. */
function searchOf(typed: string | undefined): Search | undefined {
    return typed === undefined ? undefined : Search.of(typed);
}
