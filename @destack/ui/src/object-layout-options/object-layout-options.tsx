import type { IconName } from "@destack/icon";
import { type Localization, type Message, t } from "@destack/locale";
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
    LayoutArrangement,
    LayoutPlacement,
} from "@destack/object";
import { present, schema } from "@destack/schema";
import * as style from "@destack/style";
import { color, radius, size, space, stroke, text, weight } from "@destack/theme/tokens.stylex";
import {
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
import { FieldSet } from "../field/index.ts";
import type { ObjectFieldValueProperties } from "../value-field/index.ts";
import { Icon } from "../icon/index.ts";
import { ObjectFilterContext } from "../object-filter/state.ts";
import { PopoverContent, PopoverTrigger } from "../popover/index.ts";
import { Hint } from "../tooltip/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { Separator } from "../separator/index.ts";
import { Switch } from "../switch/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import { inset } from "../position/inset.stylex.ts";
import { ObjectLayoutOptionsChart } from "./chart.tsx";
import { ObjectLayoutOptionsRow, ObjectLayoutOptionsSelect } from "./row.tsx";
import {
    NONE,
    ObjectLayoutOptionsContext,
    PERIOD_TITLES,
    useGrouping,
    useOptions,
    useSplit,
} from "./state.ts";

/** The icon beside each layout in the options. */
const ICONS: Readonly<Record<ObjectDisplay["kind"], IconName>> = {
    table: "table",
    list: "rows-3",
    board: "kanban",
    calendar: "calendar",
    timeline: "chart-bar",
    gallery: "layout-grid",
    feed: "newspaper",
    chart: "chart-column",
};

/** How each choice of finished objects reads. */
const COMPLETED_TITLES: Readonly<Record<ObjectCompleted, Message>> = {
    all: t.context("option")`All`,
    day: t.context("option")`Past day`,
    week: t.context("option")`Past week`,
    month: t.context("option")`Past month`,
    none: t.context("option")`None`,
};

/** The titles of where objects open. */
const PLACEMENT_TITLES: Readonly<Record<LayoutPlacement, Message>> = {
    here: t.context("option")`Full page`,
    peek: t.context("option")`Side by side`,
};

/** The titles of how a layout shows the children of objects. */
const CHILDREN_TITLES: Readonly<Record<ObjectChildren, Message>> = {
    none: t.context("option")`None`,
    flat: t.context("option")`All`,
    tree: t.context("option")`Tree`,
};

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
        // set the tiles apart from the rows below
        marginBlockEnd: { default: space[2], ":last-child": 0 },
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
                        properties.object.fit(
                            LayoutArrangement.apply(
                                properties.layout,
                                LayoutArrangement.parse(
                                    schema.defined({
                                        ...LayoutArrangement.of(properties.layout),
                                        ...change,
                                    }),
                                ),
                            ),
                        ),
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
    // list the displays with their kinds
    const locale = useLocale();
    const options = useOptions();
    const displays = () => options.object.displays;
    const kinds = () => [...new Set(displays().map(({ kind }) => kind))];

    // show the first display of a kind
    const show = (kind: string) => {
        // find the display
        const display = present(
            displays().find((each) => each.kind === kind),
            `the display '${kind}'`,
        );

        return options.arrange({ display });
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
            <ObjectLayoutOptionsChart />
            <ObjectLayoutOptionsPlacement />
        </>
    );
}

/** Report whether a layout draws a row or a card for each object. */
function hasRows({ display }: Layout): boolean {
    return !ObjectDisplay.isTimed(display) && display.kind !== "chart";
}

/** Report whether a layout draws groups: others than events by time, and a single number. */
function hasGroups({ display }: Layout): boolean {
    return (
        !ObjectDisplay.isTimed(display) && !(display.kind === "chart" && display.form === "number")
    );
}

/** Offer the choice of no field. */
function none(locale: Localization) {
    return { value: NONE, title: locale.render(t.context("option")`None`) };
}

/** Offer fields as choices, each by its title. */
function choicesOf(fields: readonly ActionInput[], locale: Localization) {
    return fields.map((field) => ({ value: field.name, title: field.title(locale) }));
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
    const titleOf = (name: string) =>
        locale().capitalize(
            locale().render(present(options.object.label(name), `the label of '${name}'`)),
        );

    return (
        <Show when={current()}>
            {(calendar) => (
                <ObjectLayoutOptionsSelect
                    icon="calendar"
                    title={locale().render(t.context("label")`Date`)}
                    value={calendar().by}
                    choices={calendars().map(({ by }) => ({ value: by, title: titleOf(by) }))}
                    onValueChange={(by) =>
                        options.arrange({
                            display: present(
                                calendars().find((each) => each.by === by),
                                `the calendar by '${by}'`,
                            ),
                        })
                    }
                />
            )}
        </Show>
    );
}

/** Render the choice of where the objects open. */
function ObjectLayoutOptionsPlacement(): JSX.Element {
    const locale = useLocale();
    const options = useOptions();

    return (
        <ObjectLayoutOptionsSelect
            icon="panel-right-open"
            title={locale().render(t.context("label")`Open`)}
            value={options.layout.placement ?? "here"}
            choices={LayoutPlacement.options.map((placement) => ({
                value: placement,
                title: locale().render(PLACEMENT_TITLES[placement]),
            }))}
            onValueChange={(placement) =>
                options.arrange({ placement: LayoutPlacement.parse(placement) })
            }
        />
    );
}

/** Render the choice of the grouping, and of the period of a time. */
export function ObjectLayoutOptionsGrouping(): JSX.Element {
    // group a board and a chart always, and others by choice
    const locale = useLocale();
    const options = useOptions();
    const grouping = useGrouping();
    const isGrouped = () => ["board", "chart"].includes(options.layout.display.kind);

    return (
        <Show when={hasGroups(options.layout)}>
            <ObjectLayoutOptionsSelect
                icon="layers"
                title={locale().render(t.context("label")`Grouping`)}
                value={grouping.field()}
                choices={[
                    ...(isGrouped() ? [] : [none(locale())]),
                    ...choicesOf(grouping.choices(), locale()),
                ]}
                onValueChange={grouping.choose}
            />
            <Show when={grouping.period()}>
                {(current) => (
                    <ObjectLayoutOptionsSelect
                        icon="calendar-days"
                        title={locale().render(t.context("label")`Period`)}
                        value={current()}
                        choices={grouping.periods().map((by) => ({
                            value: by,
                            title: locale().render(PERIOD_TITLES[by]),
                        }))}
                        onValueChange={grouping.choosePeriod}
                    />
                )}
            </Show>
        </Show>
    );
}

/** Render the choice of the field the groups' objects group by inside them, or none. */
export function ObjectLayoutOptionsSubgrouping(): JSX.Element {
    // read the options, and the field inside the groups
    const locale = useLocale();
    const options = useOptions();
    const split = useSplit();

    return (
        <Show when={hasGroups(options.layout) && split.outer() !== undefined}>
            <ObjectLayoutOptionsSelect
                icon="list-tree"
                title={locale().render(t.context("label")`Sub-grouping`)}
                value={split.field()}
                choices={[none(locale()), ...choicesOf(split.choices(), locale())]}
                onValueChange={split.choose}
            />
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
        <Show when={hasRows(options.layout)}>
            <ObjectLayoutOptionsSelect
                icon="funnel"
                title={locale().render(t.context("label")`Facet`)}
                value={options.layout.facets?.[0] ?? NONE}
                choices={[
                    none(locale()),
                    ...choicesOf(options.object.groupings({}, relations()), locale()),
                ]}
                onValueChange={(facet) =>
                    options.arrange(facet === NONE ? { facets: undefined } : { facets: [facet] })
                }
            />
        </Show>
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
    const sort = (orderBy: Layout["orderBy"]) => options.arrange({ orderBy });

    return (
        <Show when={options.layout.display.kind !== "chart"}>
            <ObjectLayoutOptionsSelect
                icon="arrow-up-down"
                title={locale().render(t.context("label")`Ordering`)}
                value={ordering()?.[0] ?? NONE}
                choices={[
                    options.object.ordering === undefined
                        ? none(locale())
                        : {
                              value: NONE,
                              title: locale().render(t.context("option")`Manual`),
                          },
                    ...choicesOf(options.object.sorts({}, relations()), locale()),
                ]}
                onValueChange={(name) => sort(name === NONE ? undefined : { [name]: direction() })}
            >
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
            </ObjectLayoutOptionsSelect>
        </Show>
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
            <ObjectLayoutOptionsRow
                icon="square-dashed"
                title={locale().render(t.context("label")`Empty groups`)}
            >
                <Switch
                    size="sm"
                    checked={Layout.showsEmptyGroups(options.layout)}
                    onCheckedChange={(hasEmptyGroups) => options.arrange({ hasEmptyGroups })}
                />
            </ObjectLayoutOptionsRow>
        </Show>
    );
}

/** Render the choice of which objects in a final state show, nothing for a type without states. */
export function ObjectLayoutOptionsCompleted(): JSX.Element {
    const locale = useLocale();
    const options = useOptions();

    return (
        <Show when={options.object.isFinishable}>
            <ObjectLayoutOptionsSelect
                icon="circle-check"
                title={locale().render(t.context("label")`Completed`)}
                value={options.layout.completed ?? "all"}
                choices={ObjectCompleted.options.map((completed) => ({
                    value: completed,
                    title: locale().render(COMPLETED_TITLES[completed]),
                }))}
                onValueChange={(completed) =>
                    options.arrange({ completed: ObjectCompleted.parse(completed) })
                }
            />
        </Show>
    );
}

/** Render the choice of how the children of objects show, nothing for a type without a tree. */
export function ObjectLayoutOptionsChildren(): JSX.Element {
    const locale = useLocale();
    const options = useOptions();

    return (
        <Show when={options.object.tree !== undefined && hasRows(options.layout)}>
            <ObjectLayoutOptionsSelect
                icon="network"
                title={locale().render(t.context("label")`Children`)}
                value={options.layout.children ?? "none"}
                choices={ObjectChildren.options.map((children) => ({
                    value: children,
                    title: locale().render(CHILDREN_TITLES[children]),
                }))}
                onValueChange={(children) =>
                    options.arrange({ children: ObjectChildren.parse(children) })
                }
            />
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
        <Show when={hasRows(options.layout)}>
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
