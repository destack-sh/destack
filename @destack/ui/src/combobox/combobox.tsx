import { contentOr, renderElement, type Render } from "../render/index.ts";
import { Icon } from "@destack/ui/icon";
import { argument, type Direction, t } from "@destack/locale";
import { isSameList } from "@destack/schema";
import * as style from "@destack/style";
import { surface } from "@destack/theme/surface";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import { size, space } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    type Accessor,
    createContext,
    createEffect,
    createMemo,
    createSignal,
    createUniqueId,
    For,
    type JSX,
    omit,
    onCleanup,
    type Setter,
    Show,
    untrack,
    useContext,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { OverlayBoundary } from "../overlay-failure/index.ts";
import { Autocomplete, AutocompleteState } from "../autocomplete/index.ts";
import { Badge } from "../badge/index.ts";
import { CollectionBuilder } from "../collection/index.ts";
import { type InputProperties, verbatim } from "../input/index.ts";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../input-group/index.ts";
import { SearchContext } from "../highlight/context.ts";
import { OpenChange, type OpenProperties, OpenState, Overlay, TopLayer } from "../layer/index.ts";
import {
    ListBox,
    ListBoxContext,
    ListBoxState,
    ListBoxEmpty,
    type ListBoxEmptyProperties,
    ListBoxFilteredContext,
    ListBoxItem,
    type ListBoxItemAttributes,
    ListBoxLoading,
    ListBoxGroup,
    type ListBoxGroupProperties,
    ListBoxSeparator,
} from "../list-box/index.ts";
import { Position } from "../position/index.ts";
import { Selection, type SelectionProperties } from "../selection/index.ts";
import { useFieldValue, readChoices } from "../field/state.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { icons } from "../icon/icons.stylex.ts";
import { ChoiceCheck, type ChoiceCheckProperties } from "../icon/index.ts";

/** The combobox of the nearest combobox root, null outside one. */
const ComboboxContext = createContext<ComboboxState | null>(null);

/** The styles of a combobox's input and list. */
const styles = style.create({
    chips: {
        display: "flex",
        flexWrap: "wrap",
        gap: space[1],
    },
    chip: {
        overflow: { default: "hidden", [media.pointerCoarse]: "visible" },
    },
    remove: {
        display: "inline-flex",
        padding: { default: 0, [media.pointerCoarse]: space[2] },
        margin: { default: 0, [media.pointerCoarse]: `calc(-1 * ${space[2]})` },
        marginInlineStart: { default: 0, [media.pointerCoarse]: `calc(-1 * ${space[1]})` },
    },
    trigger: {
        display: "inline-flex",
        cursor: { default: null, ":disabled": "not-allowed" },
    },
    // start icons at the text's size again, as a layer of its own whatever it opens from
    content: {
        [icons.size]: "1em",
        width: "anchor-size(width)",
        maxHeight: `calc(8 * ${size[3]})`,
        overflowY: "auto",
        inset: "auto",
        padding: space.popupInset,
    },
});

/** A plain-array lookup registered by `ComboboxItems` so labels work without mounted items. */
interface ComboboxSource {
    /** Look up the display text for a chosen value, undefined when absent. */
    readonly labelOf: (value: string) => string | undefined;
    /** Report whether any item has a matching value (lowercase). */
    readonly hasLowered: (lowered: string) => boolean;
}

/** The chosen values and open state of a combobox. */
export class ComboboxState {
    /** The search typed into the input, which filters the list box. */
    readonly autocomplete: AutocompleteState;
    /** The list box of options. */
    readonly list: ListBoxState;
    /** The chosen values, controlled or the combobox's own: one for a single combobox. */
    readonly selection: Selection;
    /** Whether the list is open. */
    readonly isOpen: Accessor<boolean>;
    /** The properties of the combobox root, read for its mode and handlers. */
    readonly properties: ComboboxProperties;
    /** The values the combobox's items stand for. */
    readonly items: CollectionBuilder<string>;
    /** The text of each value chosen here, which the chips show. */
    readonly #labels: Map<string, string>;
    /** Plain-array item sources registered by `ComboboxItems` for unmounted label lookups. */
    readonly #sources: CollectionBuilder<ComboboxSource>;
    /** What a person types, undefined while the chosen value shows. */
    readonly #typed: Accessor<string | undefined>;
    /** Replace what a person types. */
    readonly #setTyped: Setter<string | undefined>;
    /** The open state. */
    readonly state: OpenState;
    /** The input. */
    #input: HTMLInputElement | undefined;
    /** The frame around the input, which anchors the list. */
    #anchor: HTMLElement | undefined;
    /** The list element. */
    #content: HTMLElement | undefined;
    /** Whether the list shows. */
    #isShown: boolean;
    /** Stop placing the shown list below the input. */
    #unplace: () => void;

    /** Create a combobox whose list chooses its values, open when its properties ask for it. */
    constructor(properties: ComboboxProperties) {
        // follow the chosen values, the open state and the typed text
        this.properties = properties;
        this.state = new OpenState(properties, createUniqueId());
        this.selection = new Selection(properties);
        this.isOpen = this.state.isOpen;
        this.items = new CollectionBuilder();
        this.#labels = new Map();
        this.#sources = new CollectionBuilder();
        this.#input = undefined;
        this.#anchor = undefined;
        this.#content = undefined;
        this.#isShown = false;
        this.#unplace = () => undefined;
        const [typed, setTyped] = createSignal(
            untrack(() => properties.defaultInputValue),
            { ownedWrite: true },
        );
        this.#typed = typed;
        this.#setTyped = setTyped;
        const shown = (): string => this.#shown();
        this.autocomplete = new AutocompleteState({
            get filter() {
                return typed() === undefined && properties.inputValue === undefined
                    ? null
                    : properties.filter;
            },
            get value() {
                return shown();
            },
            onValueChange: (next) => this.#type(next),
        });

        // choose an option's value with its text from the list box
        this.list = new ListBoxState({
            autocomplete: this.autocomplete,
            onAction: (option) => this.choose(option.value(), option.text()),
        });

        // stop placing the overlay and drop its anchor once its owner goes away
        onCleanup(() => this.#unplace());
    }

    /** Register a plain-array item source for label and creation lookups without mounted items. */
    registerSource(source: ComboboxSource): void {
        this.#sources.add(source);
    }

    /** Return the text of a chosen value, its option's, else the value itself. */
    labelOf(value: string): string {
        // check cached chosen labels first
        const remembered = this.#labels.get(value);
        if (remembered !== undefined) {
            return remembered;
        }

        // check mounted options, then registered plain-array sources
        const option = this.list.options.items().find((each) => each.value() === value);
        if (option !== undefined) {
            return option.text();
        }
        for (const source of this.#sources.items()) {
            const label = source.labelOf(value);
            if (label !== undefined) {
                return label;
            }
        }

        return value;
    }

    /** Leave the search, showing the text of the chosen value again. */
    leave(): void {
        // forget the text typed, which chose nothing
        const before = this.autocomplete.value();
        this.#setTyped(undefined);
        const after = this.#label();
        if (before !== after) {
            this.properties.onInputValueChange?.(after);
        }
    }

    /** Read the text of the input: the owner's, what a person types, else the chosen value's. */
    #shown(): string {
        return this.properties.inputValue ?? this.#typed() ?? this.#label();
    }

    /** Read the text of the chosen value, none in a multiple combobox, whose chips show theirs. */
    #label(): string {
        const [chosen] = this.selection.values();

        return this.properties.multiple === true || chosen === undefined
            ? ""
            : this.labelOf(chosen);
    }

    /** Take the text a person types, choosing nothing by an empty one. */
    #type(typed: string): void {
        // show it and tell the owner
        this.#setTyped(typed);
        this.properties.onInputValueChange?.(typed);

        // choose none by an empty text
        const isChosen = this.selection.values().length > 0;
        if (typed === "" && isChosen && this.properties.multiple !== true) {
            this.selection.clear();
        }
    }

    /** Set the input. */
    setInput(element: HTMLInputElement): void {
        this.#input = element;
    }

    /** Set the frame the list is placed beside, as wide as it. */
    setAnchor(element: HTMLElement): void {
        this.#anchor = element;
    }

    /** Set the list element. */
    setContent(element: HTMLElement): void {
        this.#content = element;
        this.#isShown = false;
    }

    /** Open or close the list, unless its handler cancels it. */
    open(isOpen: boolean, change = new OpenChange()): void {
        if (isOpen !== this.isOpen()) {
            this.state.set(isOpen, change);
        }
    }

    /** Open or close the list from its button, focusing the input. */
    toggle(event: PointerEvent): void {
        this.#input?.focus();
        this.open(!this.isOpen(), new OpenChange("trigger-press", event));
    }

    /** Show or hide the list element below the input. */
    sync(isOpen: boolean): void {
        if (
            this.#content === undefined ||
            this.#input === undefined ||
            this.#anchor === undefined ||
            isOpen === this.#isShown
        ) {
            return;
        }

        // attach the list to its frame before showing, and place by script once it has a size
        this.#isShown = isOpen;
        this.state.mark(this.#content);
        if (isOpen) {
            const content = this.#content;
            const input = this.#input;
            const anchor = this.#anchor;
            TopLayer.of(content).showPopover(
                content,
                () => {
                    // attach the list, show it, then place it once it has a size
                    this.#unplace();
                    const detach = Position.attach(content, anchor, this.list.id);
                    content.showPopover({ source: input });
                    const unplace = Position.place(content, anchor);
                    this.#unplace = () => {
                        detach();
                        unplace();
                    };
                },
                () => untrack(this.isOpen),
            );
        }
        // hide it, and let go of its place once it is gone
        else {
            const layer = TopLayer.of(this.#content);
            layer.hidePopover(this.#content);
            layer.leave(this.#content, () => this.#unplace());
        }
    }

    /** Take an option. */
    choose(value: string, label: string): void {
        // remember the option's text for the chips
        this.#labels.set(value, label);

        // add or drop the value of a multiple combobox and clear the input for the next search
        if (this.properties.multiple === true) {
            this.selection.toggle(value);
            this.autocomplete.type("");
            if (this.properties.closeOnSelect === true) {
                this.open(false, new OpenChange("item-press"));
            }

            return;
        }

        // set a single combobox's value and close the list on its text
        this.selection.add(value);
        this.properties.onInputValueChange?.(label);
        this.#setTyped(undefined);
        this.open(false, new OpenChange("item-press"));
    }

    /** Report whether no item stands for a text, ignoring case, so an option can create it. */
    isNew(typed: string): boolean {
        // reject empty input and any mounted option matching ignoring case
        const lowered = typed.toLowerCase();
        if (lowered === "" || this.properties.isCreatable?.(typed) === false) {
            return false;
        }
        if (this.items.items().some((item) => item.toLowerCase() === lowered)) {
            return false;
        }

        // check plain-array item sources registered by ComboboxItems
        for (const source of this.#sources.items()) {
            if (source.hasLowered(lowered)) {
                return false;
            }
        }

        return true;
    }
}

/** The properties of a combobox root. */
export type ComboboxProperties = {
    /** The text in the input, which makes it controlled. */
    readonly inputValue?: string;
    /** The text in the input at first while uncontrolled, the chosen value's by default. */
    readonly defaultInputValue?: string;
    /** Report whether an option matches the typed text, null where the owner filters. */
    readonly filter?:
        | ((value: string, text: string, keywords: readonly string[]) => boolean)
        | null;
    /** Handle the person typing, such as to load the options that match. */
    readonly onInputValueChange?: (text: string) => void;
    /** Whether a choice closes the list of a multiple combobox, as it does in a single one. */
    readonly closeOnSelect?: boolean;
    /** Handle the person creating an option from the typed text through `ComboboxCreate`. */
    readonly onCreate?: (text: string) => void;
    /** Whether typed text can become an option, any text by default. */
    readonly isCreatable?: (text: string) => boolean;
    /** The input and list. */
    readonly children?: JSX.Element;
} & OpenProperties &
    SelectionProperties;

/** Read the combobox of the nearest combobox root, refusing elements outside one. */
export function useCombobox(): ComboboxState {
    const combobox = useContext(ComboboxContext);
    if (combobox === null) {
        throw new TypeError("combobox elements need a combobox root around them");
    }

    return combobox;
}

/** The properties of an element of a combobox, the native element's attributes included. */
export type ComboboxElementProperties<Attributes> = Omit<Attributes, "class"> & {
    /** The StyleX styles applied after the element's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
};

/** Hold the chosen value of an input whose list of options filters as the person types. */
export function Combobox(given: ComboboxProperties): JSX.Element {
    // edit the value of the field's form
    const properties = useFieldValue(given, {
        value: "value",
        change: "onValueChange",
        read: readChoices,
        settles: true,
    });

    const combobox = new ComboboxState(properties);

    return (
        <ComboboxContext value={combobox}>
            <Autocomplete state={combobox.autocomplete}>
                <ListBoxContext value={combobox.list}>{properties.children}</ListBoxContext>
            </Autocomplete>
        </ComboboxContext>
    );
}

/** Render the input that filters the list, with its parts such as a trigger at its end. */
export function ComboboxInput(
    properties: ComboboxElementProperties<
        Omit<InputProperties, "value" | "onInput" | "onKeyDown" | "onClick" | "onBlur" | "ref">
    > & {
        /** Handle the person typing, once the combobox has the text. */
        readonly onInput?: (
            event: InputEvent & { readonly currentTarget: HTMLInputElement },
        ) => void;
        /** Handle the person leaving the input, with the typed text still in it. */
        readonly onBlur?: (
            event: FocusEvent & { readonly currentTarget: HTMLInputElement },
        ) => void;
        /** The parts at the input's end, such as its trigger. */
        readonly children?: JSX.Element;
    },
): JSX.Element {
    // read the combobox and the reader's direction
    const combobox = useCombobox();
    const locale = useLocale();
    const rest = omit(properties, "xstyle", "style", "onInput", "onBlur", "children");

    return (
        <InputGroup
            ref={(element) => combobox.setAnchor(element)}
            xstyle={properties.xstyle}
            style={properties.style}
        >
            <InputGroupInput
                data-slot="combobox-input"
                role="combobox"
                aria-expanded={combobox.isOpen() ? "true" : "false"}
                aria-controls={combobox.list.id}
                aria-autocomplete="list"
                aria-activedescendant={
                    combobox.isOpen() ? combobox.list.focus.descendant() : undefined
                }
                autocomplete="off"
                {...verbatim}
                {...rest}
                ref={(element: HTMLInputElement) => combobox.setInput(element)}
                value={combobox.autocomplete.value()}
                onInput={(event) => {
                    // filter by the typed text and show the matches
                    combobox.autocomplete.type(event.currentTarget.value);
                    combobox.open(true, new OpenChange("input", event));
                    properties.onInput?.(event);
                }}
                onKeyDown={(event) => steer(event, combobox, locale().direction)}
                onClick={(event) => {
                    // show every option, the text of the chosen one ready to be typed over
                    const { currentTarget } = event;
                    if (!combobox.isOpen() && !currentTarget.readOnly) {
                        combobox.open(true, new OpenChange("trigger-press", event));
                        currentTarget.select();
                    }
                }}
                onBlur={(event) => {
                    properties.onBlur?.(event);
                    combobox.open(false, new OpenChange("focus-out", event));
                    combobox.leave();
                }}
            />
            <Show when={properties.children}>
                {(content) => <InputGroupAddon align="inline-end">{content()}</InputGroupAddon>}
            </Show>
        </InputGroup>
    );
}

/** Render the button that shows or hides every option, leaving the focus in the input. */
export function ComboboxTrigger(properties: {
    /** Whether the trigger is disabled, as its input is. */
    readonly disabled?: boolean;
}): JSX.Element {
    const combobox = useCombobox();
    const locale = useLocale();

    return (
        <button
            type="button"
            tabindex={-1}
            disabled={properties.disabled === true}
            aria-label={locale().render(t.context("action")`Show options`)}
            aria-expanded={combobox.isOpen() ? "true" : "false"}
            aria-controls={combobox.list.id}
            data-slot="combobox-trigger"
            onPointerDown={(event) => {
                // open from the input, which takes the focus and the keys
                event.preventDefault();
                combobox.toggle(event);
            }}
            {...style.attrs(state.touch, styles.trigger)}
        >
            <Icon icon="chevron-down" />
        </button>
    );
}

/** The properties of a combobox's list content. */
export type ComboboxContentProperties = ComboboxElementProperties<
    Omit<JSX.HTMLAttributes<HTMLDivElement>, "ref" | "onKeyDown" | "onFocusOut">
>;

/** Render the list box of options below the input. */
export function ComboboxContent(properties: ComboboxContentProperties): JSX.Element {
    // show and hide the list as the combobox opens and closes
    const combobox = useCombobox();
    const { scheduler } = useEnvironment();
    createEffect(combobox.isOpen, (isOpen) => untrack(() => combobox.sync(isOpen)));

    // forward the attributes to the list box
    const rest = omit(properties, "children");

    return (
        <Overlay state={combobox.state}>
            <SearchContext value={() => combobox.autocomplete.search()}>
                <ListBox
                    state={combobox.list}
                    popover="manual"
                    data-slot="combobox-content"
                    data-side="bottom"
                    data-align="start"
                    {...rest}
                    ref={(element) => {
                        TopLayer.of(element).watch(element, scheduler);
                        combobox.setContent(element);
                    }}
                    xstyle={[
                        text.sm,
                        surface.overlay,
                        styles.content,
                        Position.beside("bottom", "start"),
                        properties.xstyle,
                    ]}
                >
                    <OverlayBoundary>{properties.children}</OverlayBoundary>
                </ListBox>
            </SearchContext>
        </Overlay>
    );
}

/** The properties of a combobox's plain items, which mount only while they match an open list. */
export interface ComboboxItemsProperties<Item> {
    /** The plain items, filtered before they mount. */
    readonly items: readonly Item[];
    /** Read the value an item stands for. */
    readonly itemValue: (item: Item) => string;
    /** Read the text an item shows and matches, its value by default. */
    readonly itemText?: ((item: Item) => string) | undefined;
    /** Read further words a search matches for an item. */
    readonly itemKeywords?: ((item: Item) => readonly string[]) | undefined;
    /** The most matching items to mount at once, all matches by default. */
    readonly limit?: number | undefined;
    /** Render one matching item. */
    readonly children: (item: Item, index: Accessor<number>) => JSX.Element;
}

/** Render each plain item of a combobox that matches the search, none while the list is closed. */
export function ComboboxItems<Item>(properties: ComboboxItemsProperties<Item>): JSX.Element {
    // write an item's label, its value by default
    const combobox = useCombobox();
    const labelOf = (item: Item) => properties.itemText?.(item) ?? properties.itemValue(item);

    // look items up by value, so the chosen label shows while the list is closed
    combobox.registerSource({
        labelOf: (target) => {
            const found = properties.items.find((item) => properties.itemValue(item) === target);

            return found === undefined ? undefined : labelOf(found);
        },
        hasLowered: (lowered) =>
            properties.items.some((item) => properties.itemValue(item).toLowerCase() === lowered),
    });

    // filter the items in one memo, none while the list is closed
    const shown = createMemo<readonly Item[]>(
        () => {
            // match each item's value, label and keywords without per-item signals
            const items = properties.items;
            if (!combobox.isOpen()) {
                return [];
            }
            const matched = combobox.autocomplete.isFiltering()
                ? items.filter((item) => {
                      const value = properties.itemValue(item);
                      const words = [labelOf(item), ...(properties.itemKeywords?.(item) ?? [])];

                      return combobox.autocomplete.matches(
                          () => value,
                          () => words,
                      );
                  })
                : items;

            // cap mounted items when a limit is requested
            const limit = properties.limit;

            return limit !== undefined && matched.length > limit
                ? matched.slice(0, limit)
                : matched;
        },
        { equals: isSameList },
    );

    return (
        <ListBoxFilteredContext value={true}>
            <For each={shown()}>{properties.children}</For>
        </ListBoxFilteredContext>
    );
}

/** Render an option that a click or Enter chooses as the combobox's value. */
export const ComboboxItem = defineComponent({
    name: "comboboxItem",
    properties: ListBoxItem.properties,
    render(
        properties: RenderProperties<ListBoxItemAttributes, typeof ListBoxItem.properties>,
    ): JSX.Element {
        // join the combobox's items under the item's value
        const combobox = useCombobox();
        const value = untrack(() => properties.value);
        if (value !== undefined) {
            combobox.items.add(value);
        }
        const isChosen = (): boolean =>
            properties.value !== undefined && combobox.selection.isSelected(properties.value);

        return (
            <ComboboxItemContext value={isChosen}>
                <ListBoxItem
                    data-slot="combobox-item"
                    data-selected={isChosen() ? "" : undefined}
                    {...properties}
                />
            </ComboboxItemContext>
        );
    },
});

/** The properties of a combobox's option, the list box option's included. */
export type ComboboxItemProperties = ComponentProperties<typeof ComboboxItem>;

/** Whether the nearest combobox item is chosen, null outside one. */
const ComboboxItemContext = createContext<Accessor<boolean> | null>(null);

/** The properties of a combobox item's indicator, the native element's attributes included. */
export type ComboboxItemIndicatorProperties = Omit<ChoiceCheckProperties, "checked">;

/** Render the check of the nearest combobox item, in the last column its row reserves. */
export function ComboboxItemIndicator(properties: ComboboxItemIndicatorProperties): JSX.Element {
    // read the item, refusing an indicator outside one
    const isChosen = useContext(ComboboxItemContext);
    if (isChosen === null) {
        throw new TypeError("a combobox item indicator needs a combobox item around it");
    }

    return (
        <ChoiceCheck
            data-slot="combobox-item-indicator"
            data-selected={isChosen() ? "" : undefined}
            {...properties}
            checked={isChosen()}
        />
    );
}

/** Render a message while the typed text matches no option. */
export function ComboboxEmpty(properties: ListBoxEmptyProperties): JSX.Element {
    return <ListBoxEmpty data-slot="combobox-empty" {...properties} />;
}

/** Render a group of options under a heading. */
export function ComboboxGroup(properties: ListBoxGroupProperties): JSX.Element {
    return <ListBoxGroup data-slot="combobox-group" {...properties} />;
}

/** Render a line between groups of options while the typed text is empty. */
export function ComboboxSeparator(
    properties: ComboboxElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return <ListBoxSeparator data-slot="combobox-separator" {...properties} />;
}

/** Render the state of options the owner loads, such as a spinner and a message. */
export function ComboboxLoading(
    properties: ComboboxElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return <ListBoxLoading data-slot="combobox-loading" {...properties} />;
}

/** Open, move through, choose from and close the list from the keyboard. */
function steer(event: KeyboardEvent, combobox: ComboboxState, direction: Direction): void {
    // open with the down or up arrow key, else move the focus or choose with Enter
    const isVertical = event.key === "ArrowDown" || event.key === "ArrowUp";
    if (isVertical && !combobox.isOpen()) {
        event.preventDefault();
        combobox.open(true, new OpenChange("trigger-press", event));
    } else if ((isVertical || event.key === "Enter") && combobox.isOpen()) {
        combobox.autocomplete.steer(event, direction);
    }
    // close the list
    else if (event.key === "Escape" && combobox.isOpen()) {
        event.preventDefault();
        combobox.open(false, new OpenChange("escape-key", event));
    }
    // clear the input, leaving the key to the overlay around an empty one
    else if (event.key === "Escape" && combobox.autocomplete.value() !== "") {
        event.preventDefault();
        combobox.autocomplete.type("");
    }
    // drop the last chip of a multiple combobox from an empty input
    else if (
        event.key === "Backspace" &&
        combobox.properties.multiple === true &&
        combobox.autocomplete.value() === ""
    ) {
        const last = combobox.selection.values().at(-1);
        if (last !== undefined) {
            combobox.selection.toggle(last);
        }
    }
}

/** Render the chosen values of a multiple combobox as chips. */
export function ComboboxChips(
    properties: ComboboxElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    const combobox = useCombobox();
    const rest = omit(properties, "children");

    return renderElement("div", "combobox-chips", rest, styles.chips, {
        get children() {
            return contentOr(properties, () => (
                <For each={combobox.selection.values()}>
                    {(value) => <ComboboxChip value={value} />}
                </For>
            ));
        },
    });
}

/** The properties of a chip of a multiple combobox, the native element's attributes included. */
export interface ComboboxChipProperties extends ComboboxElementProperties<
    JSX.HTMLAttributes<HTMLSpanElement>
> {
    /** The chosen value the chip shows. */
    readonly value: string;
}

/** The value of the nearest chip, null outside one. */
const ComboboxChipContext = createContext<string | null>(null);
/** Render one chosen value of a multiple combobox as a chip. */
export function ComboboxChip(properties: ComboboxChipProperties): JSX.Element {
    const combobox = useCombobox();
    const rest = omit(properties, "value", "children");

    return (
        <ComboboxChipContext value={properties.value}>
            {renderElement(
                "span",
                "combobox-chip",
                rest,
                () => [Badge.styles({ variant: "soft", color: "gray" }), styles.chip],
                {
                    get children() {
                        return contentOr(properties, () => (
                            <>
                                {combobox.labelOf(properties.value)}
                                <ComboboxChipRemove />
                            </>
                        ));
                    },
                },
            )}
        </ComboboxChipContext>
    );
}

/** Render the button that drops the nearest chip's value. */
export function ComboboxChipRemove(
    properties: ComboboxElementProperties<
        Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "onClick">
    >,
): JSX.Element {
    // read the chip's value and label the button by its text
    const combobox = useCombobox();
    const locale = useLocale();
    const value = useContext(ComboboxChipContext);
    if (value === null) {
        throw new TypeError("a combobox chip remove button needs a combobox chip around it");
    }
    const rest = omit(properties, "children");

    return renderElement(
        "button",
        "combobox-chip-remove",
        rest,
        [state.touch, state.hoverText, styles.remove],
        {
            type: "button" as const,
            tabindex: -1,
            get "aria-label"() {
                return locale().render(t`Remove ${combobox.labelOf(value)}`);
            },
            onClick: () => combobox.selection.toggle(value),
            get children() {
                return contentOr(properties, () => <Icon icon="x" size="0.75em" />);
            },
        },
    );
}

/** Render an option that creates one from the typed text while no item has that text. */
export function ComboboxCreate(properties: {
    /** The option's text for the typed text, `Create “…”` by default. */
    readonly children?: (text: string) => JSX.Element;
}): JSX.Element {
    // offer the option while the typed text matches no item
    const combobox = useCombobox();
    const locale = useLocale();
    const typed = (): string => combobox.autocomplete.value().trim();

    return (
        <Show when={combobox.isNew(typed())}>
            <ListBoxItem
                data-slot="combobox-create"
                value={typed()}
                textValue={typed()}
                keywords={[typed()]}
                onSelect={(created) => combobox.properties.onCreate?.(created)}
            >
                {properties.children?.(typed()) ??
                    locale().render(t.context("action")`Create “${argument("title")}”`, {
                        title: typed(),
                    })}
            </ListBoxItem>
        </Show>
    );
}
