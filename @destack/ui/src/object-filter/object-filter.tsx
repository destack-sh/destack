import { Search } from "@destack/db";
import { ORIENTATION } from "../position/index.ts";
import { argument, type Localization, plural, t } from "@destack/locale";
import {
    type ActionType,
    type Choice,
    type Comparison,
    type FilterField,
    TIME_SPANS,
    ValueType,
} from "@destack/object";
import { isSameList, type JsonValue, PlainDate, type PlainTime, TimeZone } from "@destack/schema";
import { bar } from "../shell/bands.stylex.ts";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, motion, radius, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    type Accessor,
    createContext,
    createEffect,
    createMemo,
    createSignal,
    flush,
    For,
    type JSX,
    omit,
    onCleanup,
    Show,
    untrack,
    useActions,
    useContext,
    useLocale,
} from "@destack/view";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Button, type ButtonProperties } from "../button/index.ts";
import { ButtonGroup, ButtonGroupText } from "../button-group/index.ts";
import {
    Command,
    CommandEmpty,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandItemIcon,
    CommandList,
    CommandSeparator,
} from "../command/index.ts";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "../dropdown-menu/index.ts";
import { ChoiceCheck, Icon } from "../icon/index.ts";
import {
    contentOr,
    type ElementProperties,
    mergeProperties,
    renderElement,
} from "../render/index.ts";
import { Popover, PopoverContent, PopoverTrigger, usePopover } from "../popover/index.ts";
import { Hint } from "../tooltip/index.ts";
import { ValueIcon, ValueInput } from "../value-field/index.ts";
import { addFilter, clearFilter } from "./actions.ts";
import {
    ObjectFilterContext,
    ObjectFilterState,
    type ObjectFilterEntry,
    type ObjectFilterOptions,
    type ObjectFilterRule,
    type ObjectFilterSet,
    useObjectFilter,
} from "./state.ts";
import { ObjectFilterTypeWords, typesOf } from "./types.tsx";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { surface } from "@destack/theme/surface";
import { inset } from "../position/inset.stylex.ts";

/** The time of midnight. */
const MIDNIGHT: PlainTime = "00:00";

/** How many chosen values a filter lists before it counts them. */
const LISTED = 2;

/** The words between a field and the one day it selects. */
const IS = t.context("option")`is`;

/** The styles of a filter and its parts. */
const styles = style.create({
    // stand under a list's header as high as a view bar, ruled off from the list
    bar: {
        // hide a bar whose parts show nothing
        display: { default: "flex", ":empty": "none" },
        // put the buttons at the end of the first line, below the conditions on a phone
        flexWrap: { default: "nowrap", [media.maxSm]: "wrap" },
        alignItems: "flex-start",
        columnGap: space[1],
        rowGap: space[1],
        // take the height of every line of conditions, above a list that fills the rest
        flexShrink: 0,
        paddingBlock: space[2],
        // start the conditions and end the buttons' texts on the header's lines
        paddingInlineStart: bar.inset,
        paddingInlineEnd: `calc(${bar.inset} - ${space.controlSm})`,
        borderBlockEndWidth: stroke.border,
        borderBlockEndStyle: "solid",
        borderBlockEndColor: color.border,
    },
    filter: {
        display: "flex",
        // wrap before the buttons beside it
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: { default: 0, [media.maxSm]: "auto" },
        flexWrap: "wrap",
        alignItems: "center",
        gap: space[2],
        minWidth: 0,
    },
    item: {
        maxWidth: "100%",
        animationName: style.keyframes({
            from: { opacity: 0, transform: "scale(0.97)" },
        }),
        animationDuration: motion.durationShort,
        animationTimingFunction: motion.easingStandard,
    },
    field: {
        gap: space[1],
        paddingInline: space[2],
        borderColor: "transparent",
        fontWeight: weight.regular,
        whiteSpace: "nowrap",
    },
    operator: {
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    value: {
        minWidth: 0,
        fontWeight: weight.regular,
    },
    words: {
        overflow: "hidden",
        textOverflow: "ellipsis",
        unicodeBidi: "plaintext",
        whiteSpace: "nowrap",
        maxWidth: `calc(56 * ${space[1]})`,
    },
    menu: {
        [inset.size]: "0px",
    },
    editor: {
        display: "grid",
        gap: space[2],
        padding: space.surfaceInset,
        paddingBlockStart: inset.top,
    },
    count: {
        marginInlineStart: "auto",
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
    },
    group: {
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-start",
        gap: space[2],
        minWidth: 0,
    },
    nested: {
        padding: space[2],
        borderWidth: stroke.border,
        borderColor: color.border,
        borderRadius: radius[4],
    },
    footer: {
        display: "flex",
        gap: space[1],
    },
    row: {
        display: "flex",
        flexWrap: { default: "nowrap", [media.maxSm]: "wrap" },
        alignItems: "flex-start",
        gap: space[2],
        maxWidth: "100%",
    },
    connective: {
        display: "flex",
        alignItems: "center",
        flexShrink: 0,
        minWidth: `calc(14 * ${space[1]})`,
        height: size[1],
        paddingInline: space[2],
        color: color.mutedForeground,
    },
    panel: {
        width: "max-content",
        maxWidth: `min(calc(12 * ${size[4]}), calc(100vw - 2 * ${space[1]}))`,
    },
    of: {
        color: color.mutedForeground,
    },
    // keep the search in view at the list's bottom
    search: {
        position: "sticky",
        insetBlockEnd: `calc(-1 * ${space.popupInset})`,
        marginInline: `calc(-1 * ${space.popupInset})`,
        marginBlockEnd: `calc(-1 * ${space.popupInset})`,
        padding: space.popupInset,
    },
    // divide the search from the matches above it
    divided: {
        borderTopStyle: "solid",
        borderTopWidth: stroke.border,
        borderTopColor: color.border,
    },
    // sit quiet at the bar's end, after the conditions
    clear: {
        marginInlineStart: "auto",
        color: color.mutedForeground,
    },
});

/** The set of conditions parts add to, null for the filter's own. */
const SetContext = createContext<(() => ObjectFilterSet) | null>(null);

/** The condition parts are of, null outside one. */
const ItemContext = createContext<(() => ObjectFilterEntry) | null>(null);

/** The place of a condition among those of its set, null outside a vertical list. */
const IndexContext = createContext<(() => number) | null>(null);

/** The properties of a filter: its parts, laid out by the caller, else its element's attributes. */
export type ObjectFilterProperties = ObjectFilterOptions &
    (
        | { readonly children: JSX.Element }
        | (Omit<
              JSX.HTMLAttributes<HTMLDivElement>,
              "class" | "children" | keyof ObjectFilterOptions
          > &
              ElementProperties)
    );

/** Render a condition a person edits: its parts, or those of a usual filter. */
export function ObjectFilter(properties: ObjectFilterProperties): JSX.Element {
    // share the conditions with the parts, finding objects through the page
    const actions = useActions();
    const locale = useLocale();
    const state = new ObjectFilterState(properties, (value, typed) =>
        actions.search(value, typed, undefined, untrack(locale)),
    );

    // clear the conditions while any are set
    onCleanup(
        actions.handle(clearFilter, {
            isEnabled: () => state.root().items.length > 0,
            run: () => state.clear(),
        }),
    );

    // give composed parts the filter alone, as they lay themselves out where the caller puts them
    if ("children" in properties) {
        return <ObjectFilterContext value={state}>{properties.children}</ObjectFilterContext>;
    }

    // else draw the usual parts in a row, as a group
    const rest = omit(
        properties,
        "filters",
        "choices",
        "count",
        "value",
        "defaultValue",
        "onValueChange",
    );

    return (
        <ObjectFilterContext value={state}>
            {renderElement("div", "filter", rest, styles.filter, {
                role: "group" as const,
                get "aria-label"() {
                    return locale().render(t.context("title")`Filter`);
                },
                children: (
                    <>
                        <ObjectFilterList />
                        <ObjectFilterAdd />
                        <ObjectFilterMatch />
                        <ObjectFilterClear />
                    </>
                ),
            })}
        </ObjectFilterContext>
    );
}

/** The properties people change in a filter list's controls and inspector. */
const FILTER_LIST_PROPERTIES = {
    orientation: ORIENTATION.described(
        t`Whether the conditions sit beside each other, or below with how they combine before each.`,
    ).default("horizontal"),
};

/** The properties of a filter list besides its declared ones: how it renders a condition. */
export interface ObjectFilterListAttributes {
    /** Render a condition, the usual parts by default. */
    readonly children?: (item: Accessor<ObjectFilterEntry>) => JSX.Element;
}

/** Render the conditions of the nearest set. */
export const ObjectFilterList = defineComponent({
    name: "filterList",
    properties: FILTER_LIST_PROPERTIES,
    render(
        properties: RenderProperties<ObjectFilterListAttributes, typeof FILTER_LIST_PROPERTIES>,
    ): JSX.Element {
        // follow each condition by its id as it changes
        const state = useObjectFilter();
        const set = useContext(SetContext) ?? (() => state.root());
        const ids = createMemo(() => set().items.map(({ id }) => id), { equals: isSameList });
        const isVertical = (): boolean => properties.orientation === "vertical";

        // draw each condition as the direction asks
        const conditions = () => (
            <For each={ids()}>
                {(id, index) => {
                    let last = untrack(() => set().items.find((each) => each.id === id));
                    const item = (): ObjectFilterEntry | undefined => {
                        last = set().items.find((each) => each.id === id) ?? last;

                        return last;
                    };

                    return (
                        <Show when={item()}>
                            {(entry) => (
                                <ItemContext value={entry}>
                                    <Show
                                        when={isVertical()}
                                        fallback={
                                            properties.children?.(entry) ??
                                            (untrack(entry).kind === "set" ? (
                                                <ObjectFilterSummary />
                                            ) : (
                                                <ObjectFilterItem />
                                            ))
                                        }
                                    >
                                        <div data-slot="filter-row" {...style.attrs(styles.row)}>
                                            <IndexContext value={index}>
                                                <ObjectFilterMatch />
                                            </IndexContext>
                                            {properties.children?.(entry) ??
                                                (untrack(entry).kind === "set" ? (
                                                    <ObjectFilterGroup />
                                                ) : (
                                                    <ObjectFilterItem />
                                                ))}
                                        </div>
                                    </Show>
                                </ItemContext>
                            )}
                        </Show>
                    );
                }}
            </For>
        );

        // wrap a row of conditions by itself, beside the buttons of its bar
        return (
            <Show when={!isVertical()} fallback={conditions()}>
                <Show when={ids().length > 0}>
                    <div data-slot="filter-list" {...style.attrs(styles.filter)}>
                        {conditions()}
                    </div>
                </Show>
            </Show>
        );
    },
});

/** The properties of a list of conditions. */
export type ObjectFilterListProperties = ComponentProperties<typeof ObjectFilterList>;

/** The properties of an element of a filter, with its own attributes. */
export type ObjectFilterElementProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> &
    ElementProperties;

/** Render one condition joined into one control: its parts, or the usual ones. */
export function ObjectFilterItem(properties: ObjectFilterElementProperties): JSX.Element {
    // call the group as the field it is on
    const state = useObjectFilter();
    const locale = useLocale();
    const item = useObjectFilterItem();
    const rest = omit(properties, "children", "xstyle");
    const label = (): string | undefined => {
        const entry = item();

        return entry.kind === "rule" ? state.filter(entry.field)?.input.title(locale()) : undefined;
    };

    return (
        <ButtonGroup
            divided
            data-slot="filter-item"
            aria-label={label()}
            {...rest}
            xstyle={[styles.item, properties.xstyle]}
        >
            {contentOr(properties, () => (
                <>
                    <ObjectFilterField />
                    <ObjectFilterOperator />
                    <ObjectFilterValue />
                    <ObjectFilterRemove />
                </>
            ))}
        </ButtonGroup>
    );
}

/** Render the field of the nearest condition. */
export function ObjectFilterField(properties: ObjectFilterElementProperties): JSX.Element {
    // read the condition's field
    const state = useObjectFilter();
    const locale = useLocale();
    const item = useObjectFilterItem();
    const field = (): FilterField | undefined => {
        const entry = item();

        return entry.kind === "rule" ? state.filter(entry.field) : undefined;
    };
    const isType = () => typesOf(ruleOf(item())?.values ?? []) !== undefined;

    return (
        <ButtonGroupText
            data-slot="filter-field"
            {...properties}
            xstyle={[styles.field, properties.xstyle]}
        >
            {contentOr(properties, () => (
                <Show
                    when={field()}
                    fallback={locale().render(t.context("label")`Another condition`)}
                >
                    {(each) => (
                        <>
                            <ValueIcon type={each().input.type} icon={each().input.icon} />
                            {isType()
                                ? locale().render(t.context("title")`Type`)
                                : each().input.title(locale())}
                        </>
                    )}
                </Show>
            ))}
        </ButtonGroupText>
    );
}

/** Render how the nearest condition compares, which a menu changes. */
export function ObjectFilterOperator(properties: ButtonProperties): JSX.Element {
    // list how the field compares
    const state = useObjectFilter();
    const locale = useLocale();
    const item = useObjectFilterItem();
    const rule = (): ObjectFilterRule | undefined => ruleOf(item());
    const title = (comparison: Comparison, count: number): string =>
        comparison.title(locale(), count);
    const comparisons = (): readonly Comparison[] => state.comparisons(rule()?.field ?? "");

    return (
        <Show when={rule()}>
            {(each) => (
                <DropdownMenu>
                    <DropdownMenuTrigger
                        render={(attributes) => (
                            <Button
                                {...attributes}
                                variant="secondary"
                                size="sm"
                                {...properties}
                                xstyle={[styles.operator, properties.xstyle]}
                            />
                        )}
                        data-slot="filter-operator"
                    >
                        {daysOf(each(), state, locale())?.length === 1
                            ? locale().render(IS)
                            : title(
                                  state.comparison(each()) ?? present(comparisons()),
                                  each().values.length,
                              )}
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                        <DropdownMenuRadioGroup
                            value={each().comparison}
                            onValueChange={(name) => {
                                const chosen = comparisons().find((other) => other.name === name);
                                if (chosen !== undefined) {
                                    state.compare(each(), chosen);
                                }
                            }}
                        >
                            <For each={comparisons()}>
                                {(comparison) => (
                                    <DropdownMenuRadioItem value={comparison.name}>
                                        {title(comparison, each().values.length)}
                                    </DropdownMenuRadioItem>
                                )}
                            </For>
                        </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
        </Show>
    );
}

/** The condition around a value's parts, null outside one. */
const ValueContext = createContext<Accessor<ObjectFilterRule> | null>(null);

/** Read the condition around a value's part. */
export function useObjectFilterValue(): Accessor<ObjectFilterRule> {
    const rule = useContext(ValueContext);
    if (rule === null) {
        throw new TypeError("a filter value part needs a filter value around it");
    }

    return rule;
}

/** Render what the nearest condition compares with, its trigger and editor by default. */
export function ObjectFilterValue(properties: {
    /** The parts: the trigger and the popover's content. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // read the condition, where it compares with something
    const state = useObjectFilter();
    const item = useObjectFilterItem();
    const rule = (): ObjectFilterRule | undefined => {
        const found = ruleOf(item());

        return found !== undefined && state.comparison(found)?.arity !== "none" ? found : undefined;
    };

    // find the objects its values name, which a search has not listed
    createEffect(
        () => ({ field: rule()?.field ?? "", values: rule()?.values }),
        ({ field, values }) => (values === undefined ? undefined : state.resolve(field, values)),
    );

    return (
        <Show when={rule()}>
            {(each) => (
                <ValueContext value={each}>
                    <Popover>
                        {contentOr(properties, () => (
                            <>
                                <ObjectFilterValueTrigger />
                                <ObjectFilterValueContent />
                            </>
                        ))}
                    </Popover>
                </ValueContext>
            )}
        </Show>
    );
}

/** Render the button that opens a value's editor, its icons and words by default. */
export function ObjectFilterValueTrigger(properties: ButtonProperties): JSX.Element {
    const rule = useObjectFilterValue();
    const rest = omit(properties, "xstyle", "children");

    return (
        <PopoverTrigger
            render={(attributes) => (
                <Button
                    {...attributes}
                    variant="secondary"
                    size="sm"
                    {...rest}
                    xstyle={[styles.value, properties.xstyle]}
                />
            )}
            data-slot="filter-value"
            data-rule={rule().id}
        >
            {contentOr(properties, () => (
                <>
                    <ObjectFilterValueIcons />
                    <ObjectFilterValueWords />
                </>
            ))}
        </PopoverTrigger>
    );
}

/** Render the icons of the objects and options a value names. */
export function ObjectFilterValueIcons(): JSX.Element {
    // read the choices of the value's field
    const state = useObjectFilter();
    const locale = useLocale();
    const rule = useObjectFilterValue();

    return (
        <For each={listed(rule(), state.choices(rule().field, locale()))}>
            {(choice) => <ChoiceIcon choice={choice} />}
        </For>
    );
}

/** Render what a value compares with, in words by default, cut short where it runs long. */
export function ObjectFilterValueWords(
    properties: Omit<JSX.HTMLAttributes<HTMLSpanElement>, "class"> & ElementProperties,
): JSX.Element {
    // write the value with the choices of its field
    const state = useObjectFilter();
    const locale = useLocale();
    const rule = useObjectFilterValue();

    return renderElement("span", "filter-value-words", properties, styles.words, {
        get children() {
            return contentOr(properties, () => (
                <Show
                    when={typesOf(rule().values)}
                    fallback={wordsOf(
                        rule(),
                        state.choices(rule().field, locale()),
                        state,
                        locale(),
                    )}
                >
                    {(types) => <ObjectFilterTypeWords types={types()} most={LISTED} />}
                </Show>
            ));
        },
    });
}

/** Render the popover that changes a value, the editor by the field's kind by default. */
export function ObjectFilterValueContent(properties: {
    readonly children?: JSX.Element;
}): JSX.Element {
    const rule = useObjectFilterValue();

    return (
        <PopoverContent align="start" xstyle={styles.menu}>
            {contentOr(properties, () => (
                <ObjectFilterEditor rule={rule()} />
            ))}
        </PopoverContent>
    );
}

/** Render what a person gives a condition's value by: a list to choose from, or a field. */
export function ObjectFilterEditor(properties: {
    /** The condition. */
    readonly rule: ObjectFilterRule;
}): JSX.Element {
    // read what the field has, and how it compares
    const state = useObjectFilter();
    const popover = usePopover();
    const locale = useLocale();
    const field = (): FilterField | undefined => state.filter(properties.rule.field);
    const arity = (): Comparison["arity"] | undefined => state.comparison(properties.rule)?.arity;
    const name = createMemo(() => properties.rule.field);
    const title = (): string | undefined => field()?.input.title(locale());
    const spans = createMemo(() =>
        TIME_SPANS.map((span) => ({
            value: span.name,
            title: locale().render(span.title),
        })),
    );

    // find the objects of an object filter as it opens, before the person types
    untrack(() => state.search(name(), ""));
    const listing = createMemo(() => state.choices(name(), locale()));
    const entered = (): ActionType | undefined => {
        // type what is not chosen from a list
        const type = field()?.input.type;

        return type === undefined || type.kind === "choice" || type.kind === "object"
            ? undefined
            : type;
    };
    const choices = (): readonly Choice[] => (arity() === "span" ? spans() : listing());
    const isListed = (): boolean =>
        arity() === "many" || arity() === "span" || choices().length > 0;
    const labelOf = (place: number, label: string): string =>
        arity() !== "range"
            ? label
            : place === 0
              ? locale().render(t`${label}, from`)
              : locale().render(t`${label}, to`);
    const tally = (value: JsonValue): string => {
        const count = state.count(name(), value);

        return count === undefined ? "" : locale().count(count);
    };
    const toggle = (value: JsonValue): void => {
        // add or drop one of several, else take it alone
        const { rule } = properties;
        const isOn = rule.values.includes(value);
        state.set(
            rule,
            arity() !== "many"
                ? [value]
                : isOn
                  ? rule.values.filter((each) => each !== value)
                  : [...rule.values, value],
        );
        if (arity() !== "many") {
            popover.close();
        }
    };
    const setAt = (place: number, value: JsonValue | undefined): void => {
        // leave the other end in its place
        const ends = [0, 1].map((each) =>
            each === place ? (value ?? null) : (properties.rule.values[each] ?? null),
        );
        state.set(properties.rule, arity() === "range" ? ends : [ends[0] ?? null]);
    };

    return (
        <Show
            when={isListed()}
            fallback={
                <div
                    {...style.attrs(styles.editor)}
                    onKeyDown={(event) => {
                        // take Enter as done, not as a press of what takes the focus back
                        if (event.key === "Enter") {
                            event.preventDefault();
                            popover.close();
                        }
                    }}
                >
                    <For each={arity() === "range" ? [0, 1] : [0]}>
                        {(place) => (
                            <Show when={entered()}>
                                {(type) => (
                                    <ValueInput
                                        mixed={false}
                                        aria-label={labelOf(place, title() ?? "")}
                                        disabled={undefined}
                                        type={type()}
                                        value={properties.rule.values[place] ?? undefined}
                                        onValueChange={(value) => setAt(place, value)}
                                    />
                                )}
                            </Show>
                        )}
                    </For>
                </div>
            }
        >
            <Command aria-label={title()} shouldFilter={!state.isSearched(name())}>
                <CommandInput
                    placeholder={title()}
                    onValueChange={(typed) => state.search(name(), typed)}
                />
                <CommandList>
                    <CommandEmpty status="complete">
                        {locale().render(t.context("title")`No results`)}
                    </CommandEmpty>
                    <CommandGroup>
                        <For each={choices()}>
                            {(choice) => (
                                <CommandItem
                                    value={JSON.stringify(choice.value)}
                                    keywords={[choice.title]}
                                    aria-checked={
                                        properties.rule.values.includes(choice.value)
                                            ? "true"
                                            : "false"
                                    }
                                    onSelect={() => toggle(choice.value)}
                                >
                                    <CommandItemIcon>
                                        <ChoiceIcon choice={choice} />
                                    </CommandItemIcon>
                                    {choice.title}
                                    <span {...style.attrs(styles.count)}>
                                        {tally(choice.value)}
                                    </span>
                                    <ChoiceCheck
                                        checked={properties.rule.values.includes(choice.value)}
                                    />
                                </CommandItem>
                            )}
                        </For>
                    </CommandGroup>
                </CommandList>
            </Command>
        </Show>
    );
}

/** Render the button that removes the nearest condition, the focus left on the next. */
export function ObjectFilterRemove(properties: ButtonProperties): JSX.Element {
    // remove the condition or the set
    const state = useObjectFilter();
    const locale = useLocale();
    const item = useObjectFilterItem();
    const remove = ({ currentTarget }: { readonly currentTarget: HTMLElement }): void => {
        // find where it is, as it goes away with the condition
        const root = currentTarget.closest("[data-slot=filter-group], [data-slot=filter]");
        const buttons = (): HTMLElement[] => [
            ...(root?.querySelectorAll<HTMLElement>("[data-slot=filter-remove]") ?? []),
        ];
        const place = buttons().indexOf(currentTarget);
        state.remove(item().id);
        flush();

        // focus the next condition's button, else the one before, else the menu
        const left = buttons();
        const menu = root?.querySelector<HTMLElement>("[data-slot=filter-add]");
        (left[place] ?? left.at(-1) ?? menu)?.focus();
    };

    return (
        <Button
            isIconOnly
            data-slot="filter-remove"
            variant="secondary"
            size="sm"
            aria-label={locale().render(t.context("action")`Remove filter`)}
            {...mergeProperties({ onClick: remove }, properties)}
        >
            {contentOr(properties, () => (
                <Icon icon="x" />
            ))}
        </Button>
    );
}

/** The properties of the button that adds conditions. */
export type ObjectFilterAddProperties = ButtonProperties & {
    /** Whether it offers sets of conditions of which any holds. */
    readonly groups?: boolean;
};

/** Render the button that adds a condition to the nearest set, its fields and values searched. */
export function ObjectFilterAdd(properties: ObjectFilterAddProperties): JSX.Element {
    // read the filter and the typed words
    const state = useObjectFilter();
    const locale = useLocale();
    const set = useContext(SetContext);
    const [isOpen, setOpen] = createSignal(false, { ownedWrite: true });
    const [typed, setTyped] = createSignal("", { ownedWrite: true });
    const rest = omit(properties, "groups", "children");
    const filters = createMemo(() => state.filters());
    const label = (): string => locale().render(t.context("action")`Filter`);
    let trigger: HTMLElement | undefined;

    // rank the fields and values by the typed words
    const search = createMemo(() => Search.of(typed()));
    const matches = createMemo(() => {
        // offer each field but the text search, which has its own row
        const fields = filters()
            .filter((filter) => filter !== state.textFilter())
            .map(({ input }) => ({ input, choice: undefined }));

        // offer the values once the person types
        const values = search().isEmpty
            ? []
            : filters().flatMap(({ input }) =>
                  state.suggestions(input.name, locale()).map((choice) => ({ input, choice })),
              );

        return search().rank([...fields, ...values], ({ input, choice }) =>
            choice === undefined ? [input.title(locale())] : [choice.title, input.title(locale())],
        );
    });

    // open by its key where it adds to the filter itself
    if (set === null) {
        const actions = useActions();
        onCleanup(actions.handle(addFilter, { run: () => void setOpen(true) }));
    }

    // add to the set, and open what a condition without a value asks for
    const add = (create: (set: number) => number, isAsked: boolean): void => {
        // close the menu and add it
        setOpen(false);
        const id = create((set ?? (() => state.root()))().id);
        flush();

        // focus what it compares with
        const root = trigger?.getRootNode();
        const scope =
            trigger?.closest("[data-slot=filter-group], [data-slot=filter]") ??
            (root instanceof Document || root instanceof ShadowRoot ? root : undefined);
        const value = scope?.querySelector<HTMLElement>(`[data-rule="${String(id)}"]`);
        value?.focus();
        if (isAsked) {
            value?.click();
        }
    };

    return (
        <Popover open={isOpen()} onOpenChange={(next) => void setOpen(next)}>
            <Hint text={label()}>
                {(hint) => (
                    <PopoverTrigger
                        {...mergeProperties(hint, {
                            ref: (element: HTMLElement) => (trigger = element),
                            "data-slot": "filter-add",
                        })}
                        render={(attributes) => (
                            <Button {...attributes} variant="ghost" size="sm" {...rest} />
                        )}
                    >
                        {contentOr(properties, () => (
                            <>
                                <Icon icon={set === null ? "funnel" : "plus"} />
                                {label()}
                            </>
                        ))}
                    </PopoverTrigger>
                )}
            </Hint>
            <PopoverContent align="start" xstyle={styles.menu}>
                <Command aria-label={label()} shouldFilter={false}>
                    <CommandInput
                        placeholder={locale().render(
                            state.textFilter() === undefined
                                ? t.context("label")`Filter by`
                                : t.context("label")`Search or filter`,
                        )}
                        onValueChange={(next) => void setTyped(next)}
                    />
                    <CommandList>
                        <CommandEmpty status="complete">
                            {locale().render(t.context("title")`No results`)}
                        </CommandEmpty>
                        <CommandGroup>
                            <For each={matches()}>
                                {({ input, choice }) => (
                                    <Show
                                        when={choice}
                                        fallback={
                                            <CommandItem
                                                value={input.name}
                                                onSelect={() =>
                                                    add((id) => state.add(input.name, [], id), true)
                                                }
                                            >
                                                <CommandItemIcon>
                                                    <ValueIcon
                                                        type={input.type}
                                                        icon={input.icon}
                                                    />
                                                </CommandItemIcon>
                                                {input.title(locale())}
                                            </CommandItem>
                                        }
                                    >
                                        {(value) => (
                                            <CommandItem
                                                value={`${input.name} ${JSON.stringify(value().value)}`}
                                                onSelect={() =>
                                                    add(
                                                        (id) =>
                                                            state.add(
                                                                input.name,
                                                                [value().value],
                                                                id,
                                                            ),
                                                        false,
                                                    )
                                                }
                                            >
                                                <CommandItemIcon>
                                                    <ValueIcon
                                                        type={input.type}
                                                        icon={input.icon}
                                                    />
                                                </CommandItemIcon>
                                                <span {...style.attrs(styles.of)}>
                                                    {input.title(locale())}
                                                </span>
                                                <ChoiceIcon choice={value()} />
                                                {value().title}
                                            </CommandItem>
                                        )}
                                    </Show>
                                )}
                            </For>
                        </CommandGroup>
                        {/* Search of the objects' text, kept in view while the person types */}
                        <Show when={state.textFilter() !== undefined && typed().trim()}>
                            {(phrase) => (
                                <CommandGroup
                                    xstyle={[
                                        [surface.popover, styles.search],
                                        matches().length > 0 && styles.divided,
                                    ]}
                                >
                                    <CommandItem
                                        forceMount
                                        value="search"
                                        onSelect={() =>
                                            add((id) => state.addSearch(phrase(), id), false)
                                        }
                                    >
                                        <CommandItemIcon>
                                            <Icon icon="search" />
                                        </CommandItemIcon>
                                        {locale().render(
                                            t.context("action")`Search “${argument("text")}”`,
                                            { text: phrase() },
                                        )}
                                    </CommandItem>
                                </CommandGroup>
                            )}
                        </Show>
                        <Show
                            when={
                                properties.groups === true &&
                                search().score([
                                    locale().render(t.context("title")`Filter group`),
                                ]) !== undefined
                            }
                        >
                            <CommandSeparator />
                            <CommandGroup>
                                <CommandItem
                                    value="group"
                                    onSelect={() => add((id) => state.addSet(id), true)}
                                >
                                    <CommandItemIcon>
                                        <Icon icon="list-plus" />
                                    </CommandItemIcon>
                                    {locale().render(t.context("title")`Filter group`)}
                                </CommandItem>
                            </CommandGroup>
                        </Show>
                    </CommandList>
                </Command>
            </PopoverContent>
        </Popover>
    );
}

/** Render the button that shows every condition in a panel, counting them. */
export function ObjectFilterMenu(properties: ButtonProperties): JSX.Element {
    // count the conditions
    const state = useObjectFilter();
    const locale = useLocale();
    const count = createMemo(() => countOf(state.root()));
    const rest = omit(properties, "children");

    return (
        <Popover>
            <PopoverTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        variant={count() > 0 ? "secondary" : "ghost"}
                        size="sm"
                        {...rest}
                    />
                )}
                data-slot="filter-menu"
            >
                {contentOr(properties, () => (
                    <>
                        <Icon icon="funnel" />
                        {count() === 0
                            ? locale().render(t.context("action")`Filter`)
                            : countWords(count(), locale())}
                    </>
                ))}
            </PopoverTrigger>
            <PopoverContent align="start" xstyle={styles.panel}>
                <ObjectFilterGroup />
            </PopoverContent>
        </Popover>
    );
}

/** Render the nearest set of conditions as one item, its conditions in a panel. */
export function ObjectFilterSummary(properties: ObjectFilterElementProperties): JSX.Element {
    // count the set's conditions
    const locale = useLocale();
    const item = useObjectFilterItem();
    const count = (): number => {
        const entry = item();

        return entry.kind === "set" ? countOf(entry) : 1;
    };

    return (
        <ButtonGroup
            divided
            data-slot="filter-summary"
            {...properties}
            xstyle={[styles.item, properties.xstyle]}
        >
            <Popover>
                <PopoverTrigger
                    render={(attributes) => (
                        <Button
                            {...attributes}
                            variant="secondary"
                            size="sm"
                            xstyle={styles.value}
                        />
                    )}
                    data-rule={item().id}
                >
                    <Icon icon="list-plus" />
                    {countWords(count(), locale())}
                </PopoverTrigger>
                <PopoverContent align="start" xstyle={styles.panel}>
                    <ObjectFilterGroup removable={false} />
                </PopoverContent>
            </Popover>
            <ObjectFilterRemove />
        </ButtonGroup>
    );
}

/** Render the conditions in a row under a header, hidden while its parts show nothing. */
export function ObjectFilterBar(properties: ObjectFilterElementProperties): JSX.Element {
    return renderElement("div", "filter-bar", properties, styles.bar);
}

/** Render the button that removes every condition, nothing without any. */
export function ObjectFilterClear(properties: ButtonProperties): JSX.Element {
    const state = useObjectFilter();
    const locale = useLocale();

    return (
        <Show when={state.root().items.length > 0}>
            <Button
                data-slot="filter-clear"
                variant="ghost"
                size="sm"
                {...mergeProperties({ onClick: () => state.clear() }, properties)}
                xstyle={[styles.clear, properties.xstyle]}
            >
                {contentOr(properties, () => locale().render(t.context("action")`Clear`))}
            </Button>
        </Show>
    );
}

/** The properties of a group of conditions. */
export type ObjectFilterGroupProperties = ObjectFilterElementProperties & {
    /** Whether a person removes a nested group by its button, true by default. */
    readonly removable?: boolean;
};

/** Render a set of conditions below each other: the nearest set's, or every one. */
export function ObjectFilterGroup(properties: ObjectFilterGroupProperties): JSX.Element {
    // let the parts inside add to the set
    const state = useObjectFilter();
    const item = useContext(ItemContext);
    const set = (): ObjectFilterSet => {
        const entry = item?.();

        return entry?.kind === "set" ? entry : state.root();
    };
    const isNested = untrack(() => item !== null && properties.removable !== false);
    const rest = omit(properties, "children", "removable");

    return (
        <SetContext value={set}>
            {renderElement("div", "filter-group", rest, [styles.group, isNested && styles.nested], {
                role: "group" as const,
                get children() {
                    return contentOr(properties, () => (
                        <>
                            <ObjectFilterList orientation="vertical" />
                            <div {...style.attrs(styles.footer)}>
                                <ObjectFilterAdd groups />
                                <Show when={isNested}>
                                    <ObjectFilterRemove variant="ghost" />
                                </Show>
                            </div>
                        </>
                    ));
                },
            })}
        </SetContext>
    );
}

/** Render how the nearest set's conditions combine, which a press changes, nothing for one. */
export function ObjectFilterMatch(properties: ButtonProperties): JSX.Element {
    // switch between all and any
    const state = useObjectFilter();
    const locale = useLocale();
    const set = useContext(SetContext) ?? (() => state.root());
    const index = useContext(IndexContext);
    const isAll = (): boolean => set().match === "AND";
    const word = (): string =>
        isAll()
            ? locale().render(t.context("label")`and`)
            : locale().render(t.context("label")`or`);
    const words = (): string => {
        // say how all combine beside a list, and before a condition how it joins the others
        if (index !== null) {
            return word();
        }

        return isAll()
            ? locale().render(t.context("action")`Match all`)
            : locale().render(t.context("action")`Match any`);
    };

    return (
        <Show
            when={index === null || index() === 1}
            fallback={
                <span data-slot="filter-match" {...style.attrs(text.sm, styles.connective)}>
                    {index?.() === 0 ? locale().render(t.context("label")`Where`) : word()}
                </span>
            }
        >
            <Show when={set().items.length > 1}>
                <Button
                    data-slot="filter-match"
                    variant={index === null ? "ghost" : "secondary"}
                    size="sm"
                    {...mergeProperties(
                        { onClick: () => state.match(set(), isAll() ? "OR" : "AND") },
                        properties,
                    )}
                    xstyle={[
                        styles.operator,
                        index !== null && styles.connective,
                        properties.xstyle,
                    ]}
                >
                    {contentOr(properties, () => words())}
                </Button>
            </Show>
        </Show>
    );
}

/** Read the condition parts are of, refusing a part outside one. */
export function useObjectFilterItem(): () => ObjectFilterEntry {
    const item = useContext(ItemContext);
    if (item === null) {
        throw new TypeError("a part of a filter's item needs an item around it");
    }

    return item;
}

/** Count the conditions of a set, those of its own sets included. */
function countOf(set: ObjectFilterSet): number {
    return set.items.reduce((count, item) => count + (item.kind === "set" ? countOf(item) : 1), 0);
}

/** Write a count of conditions in words. */
function countWords(count: number, locale: Localization): string {
    return locale.render(t`${plural(count, { one: "# filter", other: "# filters" })}`);
}

/** Read an entry that is a condition on one field, undefined for another. */
function ruleOf(entry: ObjectFilterEntry): ObjectFilterRule | undefined {
    return entry.kind === "rule" ? entry : undefined;
}

/** Read the first of some comparisons, refusing a filter without any. */
function present(comparisons: readonly Comparison[]): Comparison {
    const [first] = comparisons;
    if (first === undefined) {
        throw new TypeError("a filter has no comparisons");
    }

    return first;
}

/** List the choices a condition shows, none where it counts them. */
function listed(rule: ObjectFilterRule, choices: readonly Choice[]): readonly Choice[] {
    const chosen = choices.filter(({ value }) => rule.values.includes(value));

    return chosen.length > LISTED ? [] : chosen;
}

/** Write what a condition compares with, in words. */
function wordsOf(
    rule: ObjectFilterRule,
    choices: readonly Choice[],
    state: ObjectFilterState,
    locale: Localization,
): string {
    // write whole days by their dates
    const days = daysOf(rule, state, locale);
    if (days !== undefined) {
        return days.map((date) => locale.plainDate(date, { dateStyle: "medium" })).join(" – ");
    }

    // write each value as its field's kind is read, and count many
    const held = state.filter(rule.field)?.input.type;
    const arity = state.comparison(rule)?.arity;
    const words = rule.values
        .filter((value) => value !== null)
        .map((each) => wordOf(each, choices, held, arity, locale));
    if (words.length === 0) {
        return locale.render(t.context("label")`Choose`);
    } else if (arity === "range") {
        return words.join(" – ");
    }

    return words.length > LISTED
        ? locale.render(t`${locale.number(words.length)} chosen`)
        : locale.list(words, { type: "disjunction" });
}

/** Read the first and the last day of a range of whole days. */
function wholeDays(
    [start, end]: readonly JsonValue[],
    timeZone: string,
): readonly PlainDate[] | undefined {
    if (typeof start !== "number" || typeof end !== "number") {
        return undefined;
    }

    // compare the times with the edges of the days
    const first = TimeZone.date(timeZone, start);
    const last = TimeZone.date(timeZone, end);
    const next = PlainDate.add(last, { days: 1 });
    const isWhole =
        start === TimeZone.instant(timeZone, first, MIDNIGHT) &&
        end === TimeZone.instant(timeZone, next, MIDNIGHT) - 1;

    return isWhole ? [...new Set([first, last])] : undefined;
}

/** Read the whole days a condition selects, absent for one that compares other times. */
function daysOf(
    rule: ObjectFilterRule,
    state: ObjectFilterState,
    locale: Localization,
): readonly PlainDate[] | undefined {
    const isTime = state.filter(rule.field)?.input.type.kind === "time";
    const isRange = state.comparison(rule)?.arity === "range";

    return isTime && isRange ? wholeDays(rule.values, locale.timeZone) : undefined;
}

/** Write one value of a condition, in words. */
function wordOf(
    value: JsonValue,
    choices: readonly Choice[],
    held: ActionType | undefined,
    arity: Comparison["arity"] | undefined,
    locale: Localization,
): string {
    // write a span and a choice by their titles
    const span = TIME_SPANS.find(({ name }) => arity === "span" && name === value);
    const choice = choices.find((each) => each.value === value);
    if (span !== undefined) {
        return locale.render(span.title);
    } else if (choice !== undefined) {
        return choice.title;
    } else if (typeof value === "number" && held?.kind === "time") {
        return locale.date(value, { dateStyle: "medium", timeStyle: "short" });
    } else if (typeof value === "string" && held?.kind === "date") {
        return locale.plainDate(value, { dateStyle: "medium" });
    } else if (typeof value === "number") {
        return locale.number(value, held?.kind === "number" ? held.format : undefined);
    }

    return ValueType.plain(held ?? ValueType.any, value, locale);
}
