import type { IconName } from "@destack/icon";
import { type Message, t } from "@destack/locale";
import {
    ObjectCompleted,
    ObjectChildren,
    ObjectLayout,
    type ObjectType,
    ObjectView,
    type ObjectViewArrangement,
} from "@destack/object";
import { present, schema } from "@destack/schema";
import * as style from "@destack/style";
import { color, radius, size, space, text, weight } from "@destack/theme/tokens.stylex";
import { createContext, For, type JSX, Show, useContext, useLocale } from "@destack/view";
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
const ICONS: Readonly<Record<ObjectLayout["kind"], IconName>> = {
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

/** The titles of how a view shows the children of objects. */
const CHILDREN_TITLES: Readonly<Record<ObjectChildren, Message>> = {
    none: t.context("option")`None`,
    flat: t.context("option")`All`,
    tree: t.context("option")`Tree`,
};

/** The value HTML gives a select's option of none, here no sub-grouping or no slicing. */
const NONE = "";

/** The styles of a view's display options. */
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
    layouts: {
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

/** The view a display arranges, which the parts inside it read. */
interface ObjectDisplayValue {
    /** The type whose objects the view shows. */
    readonly object: ObjectType;
    /** The view. */
    readonly view: ObjectView;
    /** Change the view's arrangement, clearing each option given as undefined. */
    readonly arrange: (change: {
        readonly [Key in keyof ObjectViewArrangement]?: ObjectViewArrangement[Key] | undefined;
    }) => void;
}

/** The display around a part, null outside one. */
const DisplayContext = createContext<ObjectDisplayValue | null>(null);

/** The properties of a view's display options. */
export interface ObjectDisplayProperties {
    /** The type whose objects the view shows. */
    readonly object: ObjectType;
    /** The view. */
    readonly view: ObjectView;
    /** Take the view as the person arranges it. */
    readonly onViewChange: (view: ObjectView) => void;
    /** The options, such as a popover of the layout, grouping and fields. */
    readonly children: JSX.Element;
}

/** Share a view with the options inside that arrange it. */
export function ObjectDisplay(properties: ObjectDisplayProperties): JSX.Element {
    return (
        <DisplayContext
            value={{
                get object() {
                    return properties.object;
                },
                get view() {
                    return properties.view;
                },
                arrange: (change) =>
                    properties.onViewChange(
                        ObjectView.parse(schema.defined({ ...properties.view, ...change })),
                    ),
            }}
        >
            {properties.children}
        </DisplayContext>
    );
}

/** The properties of a part of the display options, its native element's attributes included. */
export type ObjectDisplayElementProperties<Element extends HTMLElement = HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** Render the button that opens the display options in a popover. */
export function ObjectDisplayTrigger(): JSX.Element {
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
export function ObjectDisplayContent(properties: { readonly children: JSX.Element }): JSX.Element {
    return (
        <PopoverContent align="end" xstyle={styles.content}>
            {properties.children}
        </PopoverContent>
    );
}

/** Render a section of the options, such as the grouping and the ordering. */
export function ObjectDisplayGroup(properties: { readonly children: JSX.Element }): JSX.Element {
    return (
        <FieldSet size="sm" xstyle={styles.section}>
            {properties.children}
        </FieldSet>
    );
}

/** Render the choice of layout, of those the caller draws that the type offers. */
export function ObjectDisplayLayout(properties: {
    /** The layouts the caller draws. */
    readonly layouts: readonly ObjectLayout["kind"][];
}): JSX.Element {
    // offer the type's layouts the caller draws
    const locale = useLocale();
    const display = useDisplay();
    const layouts = () =>
        display.object.layouts.filter((layout) => properties.layouts.includes(layout.kind));

    return (
        <ToggleGroup
            size="sm"
            aria-label={locale().render(t.context("label")`Layout`)}
            value={display.view.layout.kind}
            disallowEmptySelection
            onValueChange={(kind) =>
                display.arrange({
                    layout: present(
                        layouts().find((layout) => layout.kind === kind),
                        `the layout '${kind}'`,
                    ),
                })
            }
            xstyle={styles.layouts}
        >
            <For each={layouts()}>
                {(layout) => (
                    <ToggleGroupItem value={layout.kind} xstyle={styles.pill}>
                        <Icon icon={ICONS[layout.kind]} />
                        {locale().render(ObjectLayout.titles[layout.kind])}
                    </ToggleGroupItem>
                )}
            </For>
        </ToggleGroup>
    );
}

/** Render the choice of the field the objects group by. */
export function ObjectDisplayGrouping(): JSX.Element {
    const locale = useLocale();
    const display = useDisplay();

    return (
        <Field orientation="horizontal" xstyle={styles.row}>
            <FieldLabel xstyle={styles.label}>
                {locale().render(t.context("label")`Grouping`)}
            </FieldLabel>
            <Select
                size="sm"
                xstyle={styles.choice}
                disabled={display.view.children === "tree"}
                value={display.view.groupBy?.[0] ?? ""}
                onValueChange={(by) => {
                    // group by the field first, keeping a sub-grouping by another
                    const inner = (display.view.groupBy ?? [])
                        .slice(1)
                        .filter((each) => each !== by);
                    display.arrange({ groupBy: [by, ...inner], collapsed: [] });
                }}
            >
                <SelectTrigger>
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    <For each={display.object.groupings()}>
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
export function ObjectDisplaySubgrouping(): JSX.Element {
    // offer every grouping but the outer one
    const locale = useLocale();
    const display = useDisplay();
    const outer = () => display.view.groupBy?.[0];
    const groupings = () =>
        display.object.groupings().filter((grouping) => grouping.name !== outer());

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
                        value={display.view.groupBy?.[1] ?? NONE}
                        onValueChange={(inner) =>
                            display.arrange({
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

/** Render the choice of the field whose values count the objects beside the view, or none. */
export function ObjectDisplayFacet(): JSX.Element {
    const locale = useLocale();
    const display = useDisplay();

    return (
        <Field orientation="horizontal" xstyle={styles.row}>
            <FieldLabel xstyle={styles.label}>
                {locale().render(t.context("label")`Facet`)}
            </FieldLabel>
            <Select
                size="sm"
                xstyle={styles.choice}
                value={display.view.facets?.[0] ?? NONE}
                onValueChange={(facet) =>
                    display.arrange(facet === NONE ? { facets: undefined } : { facets: [facet] })
                }
            >
                <SelectTrigger>
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value={NONE}>
                        {locale().render(t.context("option")`No facet`)}
                    </SelectItem>
                    <For each={display.object.groupings()}>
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
export function ObjectDisplayOrdering(): JSX.Element {
    // read the order as one field and its direction
    const locale = useLocale();
    const display = useDisplay();
    const ordering = () => Object.entries(display.view.orderBy ?? {}).at(0);
    const direction = () => ordering()?.[1] ?? "asc";
    const order = (name: string, next: "asc" | "desc") =>
        display.arrange({ orderBy: { [name]: next } });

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
                        const [name] = present(ordering(), "the view's order");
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
                    <For each={display.object.sorts()}>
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
export function ObjectDisplayEmptyGroups(): JSX.Element {
    const locale = useLocale();
    const display = useDisplay();

    return (
        <Field orientation="horizontal" xstyle={styles.row}>
            <FieldLabel xstyle={styles.label}>
                {locale().render(t.context("label")`Empty groups`)}
            </FieldLabel>
            <Switch
                size="sm"
                checked={display.view.hasEmptyGroups === true}
                onCheckedChange={(hasEmptyGroups) => display.arrange({ hasEmptyGroups })}
            />
        </Field>
    );
}

/** Render the choice of which objects in a final state show, nothing for a type without states. */
export function ObjectDisplayCompleted(): JSX.Element {
    const locale = useLocale();
    const display = useDisplay();

    return (
        <Show when={display.object.isFinishable}>
            <Field orientation="horizontal" xstyle={styles.row}>
                <FieldLabel xstyle={styles.label}>
                    {locale().render(t.context("label")`Completed`)}
                </FieldLabel>
                <Select
                    size="sm"
                    xstyle={styles.choice}
                    value={display.view.completed ?? "all"}
                    onValueChange={(completed) =>
                        display.arrange({ completed: ObjectCompleted.parse(completed) })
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
export function ObjectDisplayChildren(): JSX.Element {
    const locale = useLocale();
    const display = useDisplay();

    return (
        <Show when={display.object.tree !== undefined}>
            <Field orientation="horizontal" xstyle={styles.row}>
                <FieldLabel xstyle={styles.label}>
                    {locale().render(t.context("label")`Children`)}
                </FieldLabel>
                <Select
                    size="sm"
                    xstyle={styles.choice}
                    value={display.view.children ?? "none"}
                    onValueChange={(children) =>
                        display.arrange({ children: ObjectChildren.parse(children) })
                    }
                >
                    <SelectTrigger>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <For each={ObjectChildren.options}>
                            {(children) => (
                                <SelectItem
                                    value={children}
                                    disabled={
                                        children === "tree" &&
                                        (display.view.groupBy ?? []).length > 0
                                    }
                                >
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
export function ObjectDisplayFields(properties: {
    /** The fields a row or a card can show. */
    readonly fields: readonly string[];
    /** The fields of the active properties people add to the type, by name. */
    readonly properties: ObjectFieldValueProperties["properties"];
}): JSX.Element {
    // offer the fields, then the type's active properties, each by its label
    const locale = useLocale();
    const display = useDisplay();
    const offered = () => [...properties.fields, ...Object.keys(properties.properties)];
    const label = (name: string) =>
        properties.properties[name]?.label ?? display.object.label(name);

    return (
        <>
            <span {...style.attrs(styles.heading)}>
                {locale().render(t.context("label")`Properties`)}
            </span>
            <ToggleGroup
                multiple
                size="sm"
                aria-label={locale().render(t.context("label")`Properties`)}
                value={[...(display.view.fields ?? [])]}
                onValueChange={(values) =>
                    display.arrange({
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
export function ObjectDisplayFooter(
    properties: ObjectDisplayElementProperties<HTMLDivElement>,
): JSX.Element {
    return renderElement("div", "object-display-footer", properties, styles.footer);
}

/** Render a short note in the options, such as "Changed by you". */
export function ObjectDisplayNote(
    properties: ObjectDisplayElementProperties<HTMLSpanElement>,
): JSX.Element {
    return renderElement("span", "object-display-note", properties, [styles.label, styles.note]);
}

/** The properties of the note and buttons for a view the person changed. */
export interface ObjectDisplayChangesProperties {
    /** Whether the person arranged the view their own way. */
    readonly isChanged: boolean;
    /** Drop the person's arrangement, showing the view as the space keeps it. */
    readonly onReset: () => void;
    /** Keep the person's arrangement for everyone in the space. */
    readonly onShare: () => void;
}

/** Render, for a view the person changed, a note and the buttons to reset or share it. */
export function ObjectDisplayChanges(properties: ObjectDisplayChangesProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Show when={properties.isChanged}>
            <Separator />
            <ObjectDisplayFooter>
                <ObjectDisplayNote>{locale().render(t`Changed by you`)}</ObjectDisplayNote>
                <Button variant="ghost" size="sm" onClick={() => properties.onReset()}>
                    {locale().render(t.context("action")`Reset`)}
                </Button>
                <Button variant="outline" size="sm" onClick={() => properties.onShare()}>
                    {locale().render(t.context("action")`Use for everyone`)}
                </Button>
            </ObjectDisplayFooter>
        </Show>
    );
}

/** Read the display around a part. */
function useDisplay(): ObjectDisplayValue {
    const display = useContext(DisplayContext);
    if (display === null) {
        throw new TypeError("a display part needs an object display around it");
    }

    return display;
}
