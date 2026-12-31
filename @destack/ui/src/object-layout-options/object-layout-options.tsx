import type { IconName } from "@destack/icon";
import { type Message, t } from "@destack/locale";
import { Filter } from "@destack/db";
import {
    type ActionInput,
    Flag,
    FlagSet,
    ObjectCompleted,
    ObjectChildren,
    ObjectDisplay,
    type ObjectType,
    Layout,
    type LayoutArrangement,
    Period,
    type RelationGraph,
} from "@destack/object";
import { present, schema } from "@destack/schema";
import * as style from "@destack/style";
import { color, radius, size, space, stroke, text, weight } from "@destack/theme/tokens.stylex";
import {
    createContext,
    For,
    type JSX,
    type LayoutCatalog,
    Show,
    useContext,
    useActions,
    useLocale,
    useObjectRelations,
} from "@destack/view";
import { Button } from "../button/index.ts";
import { CommandLine } from "../copy-button/index.ts";
import { Field, FieldLabel, FieldSet } from "../field/index.ts";
import { ObjectFieldLabel } from "../object-properties/index.ts";
import type { ObjectFieldValueProperties } from "../value-field/index.ts";
import { Icon } from "../icon/index.ts";
import { ObjectFilterContext } from "../object-filter/state.ts";
import { PopoverContent, PopoverTrigger } from "../popover/index.ts";
import { Hint } from "../tooltip/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../select/index.ts";
import { Separator } from "../separator/index.ts";
import { Switch } from "../switch/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import { inset } from "../position/inset.stylex.ts";

/** The icon beside each layout in the options. */
const ICONS: Readonly<Record<ObjectDisplay["kind"], IconName>> = {
    table: "table",
    list: "rows-3",
    board: "kanban",
    calendar: "calendar",
    timeline: "chart-bar",
    gallery: "layout-grid",
    feed: "newspaper",
};

/** How each choice of finished objects reads. */
const COMPLETED_TITLES: Readonly<Record<ObjectCompleted, Message>> = {
    all: t.context("option")`All`,
    day: t.context("option")`Past day`,
    week: t.context("option")`Past week`,
    month: t.context("option")`Past month`,
    none: t.context("option")`None`,
};

/** The titles of the periods. */
const PERIOD_TITLES: Readonly<Record<Period, Message>> = {
    relative: t.context("option")`Relative`,
    day: t.context("option")`Day`,
    week: t.context("option")`Week`,
    month: t.context("option")`Month`,
    year: t.context("option")`Year`,
};

/** The titles of how a layout shows the children of objects. */
const CHILDREN_TITLES: Readonly<Record<ObjectChildren, Message>> = {
    none: t.context("option")`None`,
    flat: t.context("option")`All`,
    tree: t.context("option")`Tree`,
};

/** The value HTML gives a select's option of none, here no sub-grouping or no slicing. */
const NONE = "";

/** The displays in one row of the popover, one of each kind a type of tasks offers. */
const DISPLAY_COLUMNS = 5;

/** The styles of a layout's display options. */
const styles = style.create({
    // fit a full row of displays, each as wide as its longest title
    content: {
        width: `calc(${String(DISPLAY_COLUMNS)} * (1.5 * ${size[3]} + ${space[1]}) + 2 * ${space[4]})`,
        [inset.size]: "0px",
    },
    // join the lines around an empty section into one
    section: {
        display: "flex",
        flexDirection: "column",
        gap: 0,
        paddingBlock: { default: space[2], ":empty": 0 },
        marginBlockEnd: { default: null, ":empty": `calc(-1 * ${stroke.border})` },
        paddingInline: space[4],
    },
    displays: (columns: string) => ({
        display: "grid",
        gap: space[1],
        width: "100%",
        gridTemplateColumns: columns,
    }),
    // a tile with its icon above its title
    tile: {
        flexDirection: "column",
        gap: space[1],
        height: "auto",
        minWidth: 0,
        paddingBlock: space[2],
        paddingInline: space[1],
        borderRadius: radius[4],
        fontSize: text.xsFontSize,
        lineHeight: text.xsLineHeight,
        fontWeight: weight.medium,
    },
    tileTitle: {
        maxWidth: "100%",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    row: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: space[2],
        minHeight: size[2],
    },
    label: {
        flexGrow: 1,
        color: color.mutedForeground,
        fontSize: text.smFontSize,
        lineHeight: text.smLineHeight,
        fontWeight: weight.medium,
    },
    note: {
        flexBasis: "100%",
    },
    choice: {
        // end every choice on one line, each as wide as the others
        inlineSize: "50%",
        flexShrink: 0,
        height: size[1],
        borderRadius: radius[4],
        backgroundColor: color.muted,
        borderColor: "transparent",
        fontSize: text.smFontSize,
    },
    labelled: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
    },
    heading: {
        paddingBlock: space[2],
        color: color.mutedForeground,
        fontSize: text.xsFontSize,
        lineHeight: text.xsLineHeight,
        fontWeight: weight.medium,
    },
    fields: {
        flexWrap: "wrap",
        justifyContent: "flex-start",
        gap: space[1],
        paddingBlockEnd: space[2],
    },
    chip: {
        height: size[1],
        paddingInline: space[2],
        borderRadius: radius.full,
        fontSize: text.xsFontSize,
        fontWeight: weight.medium,
        color: { default: color.mutedForeground, ":is([data-pressed])": color.foreground },
        backgroundColor: { default: "transparent", ":is([data-pressed])": color.muted },
        borderColor: { default: color.border, ":is([data-pressed])": "transparent" },
    },
    // set the note on a line of its own, over its actions at the end
    footer: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "flex-end",
        gap: space[1],
        paddingBlock: space[2],
        paddingInline: space[4],
    },
});

/** The layout the options arrange, which the parts inside them read. */
interface ObjectLayoutOptionsValue {
    /** The type whose objects the layout shows. */
    readonly object: ObjectType;
    /** The layout. */
    readonly layout: Layout;
    /** Arrange the layout, clearing each option given as undefined, and give the write. */
    readonly arrange: (change: {
        readonly [Key in keyof LayoutArrangement]?: LayoutArrangement[Key] | undefined;
    }) => unknown;
}

/** The display around a part, null outside one. */
const ObjectLayoutOptionsContext = createContext<ObjectLayoutOptionsValue | null>(null);

/** The properties of a layout's display options. */
export interface ObjectLayoutOptionsProperties {
    /** The type whose objects the layout shows. */
    readonly object: ObjectType;
    /** The layout. */
    readonly layout: Layout;
    /** Take the layout as the person arranges it, giving its write. */
    readonly onLayoutChange: (layout: Layout) => unknown;
    /** The options, such as a popover of the layout, grouping and fields. */
    readonly children: JSX.Element;
}

/** Share a layout with the options inside that arrange it. */
export function ObjectLayoutOptions(properties: ObjectLayoutOptionsProperties): JSX.Element {
    return (
        <ObjectLayoutOptionsContext
            value={{
                get object() {
                    return properties.object;
                },
                get layout() {
                    return properties.layout;
                },
                arrange: (change) =>
                    properties.onLayoutChange(
                        Layout.parse(schema.defined({ ...properties.layout, ...change })),
                    ),
            }}
        >
            {properties.children}
        </ObjectLayoutOptionsContext>
    );
}

/** The properties of a part of the display options, its native element's attributes included. */
export type ObjectLayoutOptionsElementProperties<Element extends HTMLElement = HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** Render the button that opens the display options in a popover. */
export function ObjectLayoutOptionsTrigger(): JSX.Element {
    const locale = useLocale();
    const label = () => locale().render(t.context("action")`Display`);

    return (
        <Hint text={label()}>
            {(hint) => (
                <PopoverTrigger
                    {...hint}
                    render={(attributes) => <Button {...attributes} variant="ghost" size="sm" />}
                >
                    <Icon icon="sliders-horizontal" /> {label()}
                </PopoverTrigger>
            )}
        </Hint>
    );
}

/** Render the popover of the display options, its sections flush with its edges. */
export function ObjectLayoutOptionsContent(properties: {
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <PopoverContent align="end" xstyle={styles.content}>
            {properties.children}
        </PopoverContent>
    );
}

/** Render a section of the options, such as the grouping and the ordering. */
export function ObjectLayoutOptionsGroup(properties: {
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <FieldSet size="sm" xstyle={styles.section}>
            {properties.children}
        </FieldSet>
    );
}

/** Render the choice of display, among those the type's fields derive. */
export function ObjectLayoutOptionsDisplay(): JSX.Element {
    // group a board by an ordered field
    const locale = useLocale();
    const options = useOptions();
    const relations = useObjectRelations(() => options.object);
    const grouping = () => {
        const groupings = options.object.groupings({}, relations());
        const ordered = groupings.find(
            ({ name }) => options.object.field(name)?.isOrdered === true,
        );

        return (ordered ?? groupings[0])?.name;
    };

    // list the displays with their kinds
    const displays = () => options.object.displays;
    const kinds = () => [...new Set(displays().map(({ kind }) => kind))];

    // show the first display of a kind, a board by the first grouping without one
    const show = (kind: string) => {
        // find the display
        const display = present(
            displays().find((each) => each.kind === kind),
            `the display '${kind}'`,
        );

        // group a board
        const by = grouping();
        const hasGroups = Layout.values(options.layout).length > 0;

        return display.kind === "board" && !hasGroups && by !== undefined
            ? options.arrange({ display, groupBy: [{ field: by, by: "value" }] })
            : options.arrange({ display });
    };

    return (
        <>
            <ToggleGroup
                size="sm"
                aria-label={locale().render(t.context("label")`Layout`)}
                value={options.layout.display.kind}
                disallowEmptySelection
                onValueChange={show}
                xstyle={styles.displays(tileColumns(kinds().length))}
            >
                <For each={kinds()}>
                    {(kind) => (
                        <ToggleGroupItem value={kind} xstyle={styles.tile}>
                            <Icon icon={ICONS[kind]} />
                            <span {...style.attrs(styles.tileTitle)}>
                                {locale().render(ObjectDisplay.titles[kind])}
                            </span>
                        </ToggleGroupItem>
                    )}
                </For>
            </ToggleGroup>
            <ObjectLayoutOptionsDate />
        </>
    );
}

/** Lay tiles out in one row where all their titles fit, else in two even rows. */
function tileColumns(count: number): string {
    // measure one row, and the width a tile has in each case
    const row = `(${String(count)} * (1.5 * ${size[3]} + ${space[1]}) - ${space[1]})`;
    const single = tileWidth(count);
    const double = tileWidth(count > 3 ? Math.ceil(count / 2) : count);

    // grow the difference past both widths, so that the clamp picks one of them
    return `repeat(auto-fit, minmax(clamp(${single}, (${row} - 100%) * 999, ${double}), 1fr))`;
}

/** Divide a row among its tiles, a pixel less each so that rounding does not wrap one. */
function tileWidth(count: number): string {
    return `((100% + ${space[1]}) / ${String(count)} - ${space[1]} - 1px)`;
}

/** Render the choice of a calendar's date, where the type has several. */
function ObjectLayoutOptionsDate(): JSX.Element {
    // read the options
    const locale = useLocale();
    const options = useOptions();

    // find the shown calendar among several
    const calendars = () => options.object.displays.filter((each) => each.kind === "calendar");
    const current = () => {
        const { display } = options.layout;

        return display.kind === "calendar" && calendars().length > 1 ? display : undefined;
    };

    return (
        <Show when={current()}>
            {(calendar) => (
                <Field orientation="horizontal" xstyle={styles.row}>
                    <FieldLabel xstyle={styles.label}>
                        {locale().render(t.context("label")`Date`)}
                    </FieldLabel>
                    <Select
                        size="sm"
                        xstyle={styles.choice}
                        value={calendar().by}
                        onValueChange={(by) =>
                            options.arrange({
                                display: present(
                                    calendars().find((each) => each.by === by),
                                    `the calendar by '${by}'`,
                                ),
                            })
                        }
                    >
                        <SelectTrigger>
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <For each={calendars()}>
                                {({ by }) => (
                                    <SelectItem value={by}>
                                        <ObjectFieldLabel object={options.object} name={by} />
                                    </SelectItem>
                                )}
                            </For>
                        </SelectContent>
                    </Select>
                </Field>
            )}
        </Show>
    );
}

/** Render the choice of the grouping. */
export function ObjectLayoutOptionsGrouping(): JSX.Element {
    // read the options and relations
    const locale = useLocale();
    const options = useOptions();
    const relations = useObjectRelations(() => options.object);

    // offer times outside a board
    const times = () =>
        options.layout.display.kind === "board" ? [] : timesOf(options.object, relations());

    return (
        <Show when={!ObjectDisplay.isTimed(options.layout.display)}>
            <Field orientation="horizontal" xstyle={styles.row}>
                <FieldLabel xstyle={styles.label}>
                    {locale().render(t.context("label")`Grouping`)}
                </FieldLabel>
                <Select
                    size="sm"
                    xstyle={styles.choice}
                    value={
                        Layout.period(options.layout)?.field ??
                        Layout.values(options.layout)[0] ??
                        NONE
                    }
                    onValueChange={(by) => {
                        // clear the grouping
                        if (by === NONE) {
                            return options.arrange({ groupBy: undefined, collapsed: [] });
                        }

                        // group by a time alone
                        const time = times().find((each) => each.name === by);
                        if (time !== undefined) {
                            return options.arrange({
                                groupBy: [{ field: by, by: "relative" }],
                                orderBy: { [by]: time.type.kind === "time" ? "desc" : "asc" },
                                collapsed: [],
                            });
                        }

                        // group by the field first, keeping a sub-grouping by another
                        const inner = Layout.values(options.layout)
                            .slice(1)
                            .filter((each) => each !== by);

                        return options.arrange({
                            groupBy: [by, ...inner].map((name) => ({ field: name, by: "value" })),
                            collapsed: [],
                        });
                    }}
                >
                    <SelectTrigger>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <Show when={options.layout.display.kind !== "board"}>
                            <SelectItem value={NONE}>
                                {locale().render(t.context("option")`None`)}
                            </SelectItem>
                        </Show>
                        <For each={[...options.object.groupings({}, relations()), ...times()]}>
                            {(grouping) => (
                                <SelectItem value={grouping.name}>
                                    {grouping.title(locale())}
                                </SelectItem>
                            )}
                        </For>
                    </SelectContent>
                </Select>
            </Field>
            <ObjectLayoutOptionsPeriod />
        </Show>
    );
}

/** List the time and date fields. */
function timesOf(object: ObjectType, relations: RelationGraph): readonly ActionInput[] {
    return object.sorts({}, relations).filter(({ type }) => ["time", "date"].includes(type.kind));
}

/** Render the choice of the period. */
function ObjectLayoutOptionsPeriod(): JSX.Element {
    const locale = useLocale();
    const options = useOptions();

    return (
        <Show when={Layout.period(options.layout)}>
            {(current) => (
                <Field orientation="horizontal" xstyle={styles.row}>
                    <FieldLabel xstyle={styles.label}>
                        {locale().render(t.context("label")`Period`)}
                    </FieldLabel>
                    <Select
                        size="sm"
                        xstyle={styles.choice}
                        value={current().by}
                        onValueChange={(by) =>
                            options.arrange({
                                groupBy: [{ ...current(), by: Period.parse(by) }],
                                collapsed: [],
                            })
                        }
                    >
                        <SelectTrigger>
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <For each={Period.options}>
                                {(by) => (
                                    <SelectItem value={by}>
                                        {locale().render(PERIOD_TITLES[by])}
                                    </SelectItem>
                                )}
                            </For>
                        </SelectContent>
                    </Select>
                </Field>
            )}
        </Show>
    );
}

/** Render the choice of the field the groups' objects group by inside them, or none. */
export function ObjectLayoutOptionsSubgrouping(): JSX.Element {
    // offer every grouping but the outer one
    const locale = useLocale();
    const options = useOptions();
    const relations = useObjectRelations(() => options.object);
    const outer = () =>
        ObjectDisplay.isTimed(options.layout.display)
            ? undefined
            : Layout.values(options.layout)[0];
    const groupings = () =>
        options.object.groupings({}, relations()).filter((grouping) => grouping.name !== outer());

    return (
        <Show when={outer()}>
            {(by) => (
                <Field orientation="horizontal" xstyle={styles.row}>
                    <FieldLabel xstyle={styles.label}>
                        {locale().render(t.context("label")`Sub-grouping`)}
                    </FieldLabel>
                    <Select
                        size="sm"
                        xstyle={styles.choice}
                        value={Layout.values(options.layout)[1] ?? NONE}
                        onValueChange={(inner) =>
                            options.arrange({
                                groupBy: [by(), ...(inner === NONE ? [] : [inner])].map((name) => ({
                                    field: name,
                                    by: "value",
                                })),
                                collapsed: [],
                            })
                        }
                    >
                        <SelectTrigger>
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value={NONE}>
                                {locale().render(t.context("option")`None`)}
                            </SelectItem>
                            <For each={groupings()}>
                                {(grouping) => (
                                    <SelectItem value={grouping.name}>
                                        {grouping.title(locale())}
                                    </SelectItem>
                                )}
                            </For>
                        </SelectContent>
                    </Select>
                </Field>
            )}
        </Show>
    );
}

/** Render the choice of the field whose values count the objects beside the layout, or none. */
export function ObjectLayoutOptionsFacet(): JSX.Element {
    // read the options and relations
    const locale = useLocale();
    const options = useOptions();
    const relations = useObjectRelations(() => options.object);

    return (
        <Field orientation="horizontal" xstyle={styles.row}>
            <FieldLabel xstyle={styles.label}>
                {locale().render(t.context("label")`Facet`)}
            </FieldLabel>
            <Select
                size="sm"
                xstyle={styles.choice}
                value={options.layout.facets?.[0] ?? NONE}
                onValueChange={(facet) =>
                    options.arrange(facet === NONE ? { facets: undefined } : { facets: [facet] })
                }
            >
                <SelectTrigger>
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value={NONE}>
                        {locale().render(t.context("option")`None`)}
                    </SelectItem>
                    <For each={options.object.groupings({}, relations())}>
                        {(grouping) => (
                            <SelectItem value={grouping.name}>
                                {grouping.title(locale())}
                            </SelectItem>
                        )}
                    </For>
                </SelectContent>
            </Select>
        </Field>
    );
}

/** Render the choice of the field the objects are ordered by, or none, and its direction. */
export function ObjectLayoutOptionsOrdering(): JSX.Element {
    // read the order as one field and its direction
    const locale = useLocale();
    const options = useOptions();
    const relations = useObjectRelations(() => options.object);
    const ordering = () => Object.entries(options.layout.orderBy ?? {}).at(0);
    const direction = () => ordering()?.[1] ?? "asc";

    // sort by a field
    const sort = (orderBy: Layout["orderBy"]) =>
        options.arrange({
            orderBy,
            ...(Layout.isPeriodSorted({ groupBy: options.layout.groupBy, orderBy })
                ? {}
                : { groupBy: undefined, collapsed: [] }),
        });

    return (
        <Field orientation="horizontal" xstyle={styles.row}>
            <div {...style.attrs(styles.labelled)}>
                <FieldLabel xstyle={styles.label}>
                    {locale().render(t.context("label")`Ordering`)}
                </FieldLabel>
                <Show when={ordering() !== undefined}>
                    <Button
                        variant="ghost"
                        size="sm"
                        aria-label={locale().render(
                            direction() === "asc"
                                ? t.context("option")`Ascending`
                                : t.context("option")`Descending`,
                        )}
                        onClick={() => {
                            const [name] = present(ordering(), "the layout's order");
                            sort({ [name]: direction() === "asc" ? "desc" : "asc" });
                        }}
                    >
                        <Icon
                            icon={
                                direction() === "asc"
                                    ? "arrow-up-narrow-wide"
                                    : "arrow-down-wide-narrow"
                            }
                        />
                    </Button>
                </Show>
            </div>
            <Select
                size="sm"
                xstyle={styles.choice}
                value={ordering()?.[0] ?? NONE}
                onValueChange={(name) => sort(name === NONE ? undefined : { [name]: direction() })}
            >
                <SelectTrigger>
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value={NONE}>
                        {locale().render(
                            options.object.ordering === undefined
                                ? t.context("option")`None`
                                : t.context("option")`Manual`,
                        )}
                    </SelectItem>
                    <For each={options.object.sorts({}, relations())}>
                        {(field) => (
                            <SelectItem value={field.name}>{field.title(locale())}</SelectItem>
                        )}
                    </For>
                </SelectContent>
            </Select>
        </Field>
    );
}

/** Render the switch for empty groups. */
export function ObjectLayoutOptionsEmptyGroups(): JSX.Element {
    // read the options
    const locale = useLocale();
    const options = useOptions();

    // offer it for groups of values
    const hasValues = () =>
        !ObjectDisplay.isTimed(options.layout.display) &&
        Layout.period(options.layout) === undefined;

    return (
        <Show when={hasValues()}>
            <Field orientation="horizontal" xstyle={styles.row}>
                <FieldLabel xstyle={styles.label}>
                    {locale().render(t.context("label")`Empty groups`)}
                </FieldLabel>
                <Switch
                    size="sm"
                    checked={Layout.showsEmptyGroups(options.layout)}
                    onCheckedChange={(hasEmptyGroups) => options.arrange({ hasEmptyGroups })}
                />
            </Field>
        </Show>
    );
}

/** Render the choice of which objects in a final state show, nothing for a type without states. */
export function ObjectLayoutOptionsCompleted(): JSX.Element {
    const locale = useLocale();
    const options = useOptions();

    return (
        <Show when={options.object.isFinishable}>
            <Field orientation="horizontal" xstyle={styles.row}>
                <FieldLabel xstyle={styles.label}>
                    {locale().render(t.context("label")`Completed`)}
                </FieldLabel>
                <Select
                    size="sm"
                    xstyle={styles.choice}
                    value={options.layout.completed ?? "all"}
                    onValueChange={(completed) =>
                        options.arrange({ completed: ObjectCompleted.parse(completed) })
                    }
                >
                    <SelectTrigger>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <For each={ObjectCompleted.options}>
                            {(completed) => (
                                <SelectItem value={completed}>
                                    {locale().render(COMPLETED_TITLES[completed])}
                                </SelectItem>
                            )}
                        </For>
                    </SelectContent>
                </Select>
            </Field>
        </Show>
    );
}

/** Render the choice of how the children of objects show, nothing for a type without a tree. */
export function ObjectLayoutOptionsChildren(): JSX.Element {
    const locale = useLocale();
    const options = useOptions();

    return (
        <Show
            when={
                options.object.tree !== undefined && !ObjectDisplay.isTimed(options.layout.display)
            }
        >
            <Field orientation="horizontal" xstyle={styles.row}>
                <FieldLabel xstyle={styles.label}>
                    {locale().render(t.context("label")`Children`)}
                </FieldLabel>
                <Select
                    size="sm"
                    xstyle={styles.choice}
                    value={options.layout.children ?? "none"}
                    onValueChange={(children) =>
                        options.arrange({ children: ObjectChildren.parse(children) })
                    }
                >
                    <SelectTrigger>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <For each={ObjectChildren.options}>
                            {(children) => (
                                <SelectItem value={children}>
                                    {locale().render(CHILDREN_TITLES[children])}
                                </SelectItem>
                            )}
                        </For>
                    </SelectContent>
                </Select>
            </Field>
        </Show>
    );
}

/** Render the choice of fields rows and cards show, nothing for bars and events. */
export function ObjectLayoutOptionsFields(properties: {
    /** The fields a row or a card can show. */
    readonly fields: readonly string[];
    /** The fields of the active properties people add to the type, by name. */
    readonly properties: ObjectFieldValueProperties["properties"];
}): JSX.Element {
    // offer the fields, then the type's active properties, each by its label
    const locale = useLocale();
    const options = useOptions();
    const offered = () => [...properties.fields, ...Object.keys(properties.properties)];
    const label = (name: string) =>
        properties.properties[name]?.label ?? options.object.label(name);

    return (
        <Show when={!ObjectDisplay.isTimed(options.layout.display)}>
            <span {...style.attrs(styles.heading)}>
                {locale().render(t.context("label")`Properties`)}
            </span>
            <ToggleGroup
                multiple
                size="sm"
                aria-label={locale().render(t.context("label")`Properties`)}
                value={[...(options.layout.fields ?? [])]}
                onValueChange={(values) =>
                    options.arrange({
                        fields: offered().filter((name) => values.includes(name)),
                    })
                }
                xstyle={styles.fields}
            >
                <For each={offered()}>
                    {(name) => (
                        <ToggleGroupItem value={name} xstyle={styles.chip}>
                            {locale().capitalize(
                                locale().render(present(label(name), `the label of '${name}'`)),
                            )}
                        </ToggleGroupItem>
                    )}
                </For>
            </ToggleGroup>
        </Show>
    );
}

/** Render the row at the end of the options, such as what to do with the person's arrangement. */
export function ObjectLayoutOptionsFooter(
    properties: ObjectLayoutOptionsElementProperties<HTMLDivElement>,
): JSX.Element {
    return renderElement("div", "layout-options-footer", properties, styles.footer);
}

/** Render a short note in the options, such as "Changed by you". */
export function ObjectLayoutOptionsNote(
    properties: ObjectLayoutOptionsElementProperties<HTMLSpanElement>,
): JSX.Element {
    return renderElement("span", "layout-options-note", properties, [styles.label, styles.note]);
}

/** Render, for a layout the person changed, a note and the buttons to reset or share it. */
export function ObjectLayoutOptionsChanges(properties: {
    /** The layouts of the type, which keep the person's changes. */
    readonly catalog: LayoutCatalog;
}): JSX.Element {
    // read the layout the options arrange
    const locale = useLocale();
    const options = useOptions();
    const name = () => options.layout.name;

    return (
        <Show when={properties.catalog.isArranged(name())}>
            <Separator />
            <ObjectLayoutOptionsFooter>
                <ObjectLayoutOptionsNote>
                    {locale().render(t`Changed by you`)}
                </ObjectLayoutOptionsNote>
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void properties.catalog.reset(name())}
                >
                    {locale().render(t.context("action")`Reset`)}
                </Button>
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void properties.catalog.share(name())}
                >
                    {locale().render(t.context("action")`Use for everyone`)}
                </Button>
            </ObjectLayoutOptionsFooter>
        </Show>
    );
}

/** Render, while Option is held, the command that lists the objects as shown, to copy. */
export function ObjectLayoutOptionsCommand(): JSX.Element {
    // read the layout, and the filter around it where one is
    const options = useOptions();
    const filter = useContext(ObjectFilterContext);
    const actions = useActions();
    const relations = useObjectRelations(() => options.object);

    // write the filter's condition as one filter, and the layout by its name
    const command = (): string => {
        const where = filter?.where() ?? {};
        const written =
            Object.keys(where).length === 0
                ? []
                : [Filter.format(where, FlagSet.options(options.object, relations()))];

        return ["destack", options.object.plural, ...written, "--layout", options.layout.name]
            .map((word) => Flag.quote(word))
            .join(" ");
    };

    return (
        <Show when={actions.isAlternate()}>
            <Separator />
            <ObjectLayoutOptionsFooter>
                <CommandLine value={command} />
            </ObjectLayoutOptionsFooter>
        </Show>
    );
}

/** Read the layout options around a part. */
function useOptions(): ObjectLayoutOptionsValue {
    const options = useContext(ObjectLayoutOptionsContext);
    if (options === null) {
        throw new TypeError("layout options part is invalid: it stands outside layout options");
    }

    return options;
}
