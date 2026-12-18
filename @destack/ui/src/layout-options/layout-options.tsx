import type { IconName } from "@destack/icon";
import { type Message, t } from "@destack/locale";
import {
    ObjectCompleted,
    ObjectChildren,
    ObjectDisplay,
    type ObjectType,
    Layout,
    type LayoutArrangement,
} from "@destack/object";
import { present, schema } from "@destack/schema";
import * as style from "@destack/style";
import { color, radius, size, space, text, weight } from "@destack/theme/tokens.stylex";
import {
    createContext,
    For,
    type JSX,
    type LayoutCatalog,
    Show,
    useContext,
    useLocale,
} from "@destack/view";
import { Button } from "../button/index.ts";
import { Field, FieldLabel, FieldSet } from "../field/index.ts";
import type { ObjectFieldValueProperties } from "../value-field/index.ts";
import { Icon } from "../icon/index.ts";
import { PopoverContent, PopoverTrigger } from "../popover/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../select/index.ts";
import { Separator } from "../separator/index.ts";
import { Switch } from "../switch/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";

/** The icon beside each layout in the options. */
const ICONS: Readonly<Record<ObjectDisplay["kind"], IconName>> = {
    table: "table",
    list: "rows-3",
    tree: "network",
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

/** The titles of how a layout shows the children of objects. */
const CHILDREN_TITLES: Readonly<Record<ObjectChildren, Message>> = {
    none: t.context("option")`None`,
    flat: t.context("option")`All`,
    tree: t.context("option")`Tree`,
};

/** The value HTML gives a select's option of none, here no sub-grouping or no slicing. */
const NONE = "";

/** The styles of a layout's display options. */
const styles = style.create({
    content: {
        padding: 0,
    },
    section: {
        display: "flex",
        flexDirection: "column",
        gap: 0,
        paddingBlock: space[2],
        paddingInline: space[4],
    },
    displays: {
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(0, 1fr))",
        gap: space[1],
        width: "100%",
    },
    // a small control drawn as a pill, its icon beside its title
    pill: {
        borderRadius: radius.full,
        fontSize: text.xsFontSize,
        lineHeight: text.xsLineHeight,
        fontWeight: weight.medium,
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
        fontSize: text.xsFontSize,
        lineHeight: text.xsLineHeight,
        fontWeight: weight.medium,
    },
    note: {
        flexBasis: "100%",
    },
    choice: {
        flexBasis: "40%",
        flexShrink: 0,
        height: size[1],
        borderRadius: radius[4],
        backgroundColor: color.muted,
        borderColor: "transparent",
        fontSize: text.xsFontSize,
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
        borderColor: "transparent",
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
interface LayoutOptionsValue {
    /** The type whose objects the layout shows. */
    readonly object: ObjectType;
    /** The layout. */
    readonly layout: Layout;
    /** Change the layout's arrangement, clearing each option given as undefined. */
    readonly arrange: (change: {
        readonly [Key in keyof LayoutArrangement]?: LayoutArrangement[Key] | undefined;
    }) => void;
}

/** The display around a part, null outside one. */
const LayoutOptionsContext = createContext<LayoutOptionsValue | null>(null);

/** The properties of a layout's display options. */
export interface LayoutOptionsProperties {
    /** The type whose objects the layout shows. */
    readonly object: ObjectType;
    /** The layout. */
    readonly layout: Layout;
    /** Take the layout as the person arranges it. */
    readonly onLayoutChange: (layout: Layout) => void;
    /** The options, such as a popover of the layout, grouping and fields. */
    readonly children: JSX.Element;
}

/** Share a layout with the options inside that arrange it. */
export function LayoutOptions(properties: LayoutOptionsProperties): JSX.Element {
    return (
        <LayoutOptionsContext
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
        </LayoutOptionsContext>
    );
}

/** The properties of a part of the display options, its native element's attributes included. */
export type LayoutOptionsElementProperties<Element extends HTMLElement = HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** Render the button that opens the display options in a popover. */
export function LayoutOptionsTrigger(): JSX.Element {
    const locale = useLocale();

    return (
        <PopoverTrigger
            render={(attributes) => <Button {...attributes} variant="ghost" size="sm" />}
        >
            <Icon icon="sliders-horizontal" /> {locale().render(t.context("action")`Display`)}
        </PopoverTrigger>
    );
}

/** Render the popover of the display options, its sections flush with its edges. */
export function LayoutOptionsContent(properties: { readonly children: JSX.Element }): JSX.Element {
    return (
        <PopoverContent align="end" xstyle={styles.content}>
            {properties.children}
        </PopoverContent>
    );
}

/** Render a section of the options, such as the grouping and the ordering. */
export function LayoutOptionsGroup(properties: { readonly children: JSX.Element }): JSX.Element {
    return (
        <FieldSet size="sm" xstyle={styles.section}>
            {properties.children}
        </FieldSet>
    );
}

/** Render the choice of display, of those the caller draws that the type offers. */
export function LayoutOptionsDisplay(properties: {
    /** The displays the caller draws. */
    readonly displays: readonly ObjectDisplay["kind"][];
}): JSX.Element {
    // offer the type's displays the caller draws
    const locale = useLocale();
    const options = useOptions();
    const displays = () =>
        options.object.displays.filter((display) => properties.displays.includes(display.kind));

    return (
        <ToggleGroup
            size="sm"
            aria-label={locale().render(t.context("label")`Layout`)}
            value={options.layout.display.kind}
            disallowEmptySelection
            onValueChange={(kind) =>
                options.arrange({
                    display: present(
                        displays().find((display) => display.kind === kind),
                        `the display '${kind}'`,
                    ),
                })
            }
            xstyle={styles.displays}
        >
            <For each={displays()}>
                {(display) => (
                    <ToggleGroupItem value={display.kind} xstyle={styles.pill}>
                        <Icon icon={ICONS[display.kind]} />
                        {locale().render(ObjectDisplay.titles[display.kind])}
                    </ToggleGroupItem>
                )}
            </For>
        </ToggleGroup>
    );
}

/** Render the choice of the field the objects group by. */
export function LayoutOptionsGrouping(): JSX.Element {
    const locale = useLocale();
    const options = useOptions();

    return (
        <Field orientation="horizontal" xstyle={styles.row}>
            <FieldLabel xstyle={styles.label}>
                {locale().render(t.context("label")`Grouping`)}
            </FieldLabel>
            <Select
                size="sm"
                xstyle={styles.choice}
                value={options.layout.groupBy?.[0] ?? ""}
                onValueChange={(by) => {
                    // group by the field first, keeping a sub-grouping by another
                    const inner = (options.layout.groupBy ?? [])
                        .slice(1)
                        .filter((each) => each !== by);
                    options.arrange({ groupBy: [by, ...inner], collapsed: [] });
                }}
            >
                <SelectTrigger>
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    <For each={options.object.groupings()}>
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

/** Render the choice of the field the groups' objects group by inside them, or none. */
export function LayoutOptionsSubgrouping(): JSX.Element {
    // offer every grouping but the outer one
    const locale = useLocale();
    const options = useOptions();
    const outer = () => options.layout.groupBy?.[0];
    const groupings = () =>
        options.object.groupings().filter((grouping) => grouping.name !== outer());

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
                        value={options.layout.groupBy?.[1] ?? NONE}
                        onValueChange={(inner) =>
                            options.arrange({
                                groupBy: inner === NONE ? [by()] : [by(), inner],
                                collapsed: [],
                            })
                        }
                    >
                        <SelectTrigger>
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value={NONE}>
                                {locale().render(t.context("option")`No grouping`)}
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
export function LayoutOptionsFacet(): JSX.Element {
    const locale = useLocale();
    const options = useOptions();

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
                        {locale().render(t.context("option")`No facet`)}
                    </SelectItem>
                    <For each={options.object.groupings()}>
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

/** Render the choice of the field the objects are ordered by, and its direction. */
export function LayoutOptionsOrdering(): JSX.Element {
    // read the order as one field and its direction
    const locale = useLocale();
    const options = useOptions();
    const ordering = () => Object.entries(options.layout.orderBy ?? {}).at(0);
    const direction = () => ordering()?.[1] ?? "asc";
    const order = (name: string, next: "asc" | "desc") =>
        options.arrange({ orderBy: { [name]: next } });

    return (
        <Field orientation="horizontal" xstyle={styles.row}>
            <div {...style.attrs(styles.labelled)}>
                <FieldLabel xstyle={styles.label}>
                    {locale().render(t.context("label")`Ordering`)}
                </FieldLabel>
                <Button
                    variant="ghost"
                    size="sm"
                    disabled={ordering() === undefined}
                    aria-label={locale().render(
                        direction() === "asc"
                            ? t.context("option")`Ascending`
                            : t.context("option")`Descending`,
                    )}
                    onClick={() => {
                        const [name] = present(ordering(), "the layout's order");
                        order(name, direction() === "asc" ? "desc" : "asc");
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
            </div>
            <Select
                size="sm"
                xstyle={styles.choice}
                value={ordering()?.[0] ?? ""}
                onValueChange={(name) => order(name, direction())}
            >
                <SelectTrigger>
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    <For each={options.object.sorts()}>
                        {(sort) => (
                            <SelectItem value={sort.name}>{sort.title(locale())}</SelectItem>
                        )}
                    </For>
                </SelectContent>
            </Select>
        </Field>
    );
}

/** Render the switch that shows groups without objects. */
export function LayoutOptionsEmptyGroups(): JSX.Element {
    const locale = useLocale();
    const options = useOptions();

    return (
        <Field orientation="horizontal" xstyle={styles.row}>
            <FieldLabel xstyle={styles.label}>
                {locale().render(t.context("label")`Empty groups`)}
            </FieldLabel>
            <Switch
                size="sm"
                checked={options.layout.hasEmptyGroups === true}
                onCheckedChange={(hasEmptyGroups) => options.arrange({ hasEmptyGroups })}
            />
        </Field>
    );
}

/** Render the choice of which objects in a final state show, nothing for a type without states. */
export function LayoutOptionsCompleted(): JSX.Element {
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
export function LayoutOptionsChildren(): JSX.Element {
    const locale = useLocale();
    const options = useOptions();

    return (
        <Show when={options.object.tree !== undefined}>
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

/** Render the choice of fields a row or a card shows beside the title. */
export function LayoutOptionsFields(properties: {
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
        <>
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
        </>
    );
}

/** Render the row at the end of the options, such as what to do with the person's arrangement. */
export function LayoutOptionsFooter(
    properties: LayoutOptionsElementProperties<HTMLDivElement>,
): JSX.Element {
    return renderElement("div", "layout-options-footer", properties, styles.footer);
}

/** Render a short note in the options, such as "Changed by you". */
export function LayoutOptionsNote(
    properties: LayoutOptionsElementProperties<HTMLSpanElement>,
): JSX.Element {
    return renderElement("span", "layout-options-note", properties, [styles.label, styles.note]);
}

/** Render, for a layout the person changed, a note and the buttons to reset or share it. */
export function LayoutOptionsChanges(properties: {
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
            <LayoutOptionsFooter>
                <LayoutOptionsNote>{locale().render(t`Changed by you`)}</LayoutOptionsNote>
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
            </LayoutOptionsFooter>
        </Show>
    );
}

/** Read the layout options around a part. */
function useOptions(): LayoutOptionsValue {
    const options = useContext(LayoutOptionsContext);
    if (options === null) {
        throw new TypeError("layout options part is invalid: it stands outside layout options");
    }

    return options;
}
