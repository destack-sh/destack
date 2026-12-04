import type { IconBodies } from "@destack/icon";
import calendarIcon from "@destack/icon/phosphor/calendar-blank";
import timelineIcon from "@destack/icon/phosphor/chart-bar-horizontal";
import kanbanIcon from "@destack/icon/phosphor/kanban";
import feedIcon from "@destack/icon/phosphor/newspaper";
import rowsIcon from "@destack/icon/phosphor/rows";
import slidersIcon from "@destack/icon/phosphor/sliders-horizontal";
import ascendingIcon from "@destack/icon/phosphor/sort-ascending";
import descendingIcon from "@destack/icon/phosphor/sort-descending";
import galleryIcon from "@destack/icon/phosphor/squares-four";
import tableIcon from "@destack/icon/phosphor/table";
import treeIcon from "@destack/icon/phosphor/tree-structure";
import { type Message, t } from "@destack/locale";
import type { ObjectLayout, ObjectType, ObjectView, ObjectViewArrangement } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { color, radius, size, space, text, weight } from "@destack/theme/tokens.stylex";
import { For, type JSX, Show, useLocale } from "@destack/view";
import { Button } from "../button/index.ts";
import { Field, FieldLabel, FieldSet } from "../field/index.ts";
import { Icon } from "../icon/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../popover/index.ts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../select/index.ts";
import { Separator } from "../separator/index.ts";
import { Switch } from "../switch/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";

/** How each layout reads in the options: its icon and its title. */
const LAYOUTS: Readonly<
    Record<ObjectLayout["kind"], { readonly icon: IconBodies; readonly title: Message }>
> = {
    table: { icon: tableIcon, title: t.context("option")`Table` },
    list: { icon: rowsIcon, title: t.context("option")`List` },
    tree: { icon: treeIcon, title: t.context("option")`Tree` },
    board: { icon: kanbanIcon, title: t.context("option")`Board` },
    calendar: { icon: calendarIcon, title: t.context("option")`Calendar` },
    timeline: { icon: timelineIcon, title: t.context("option")`Timeline` },
    gallery: { icon: galleryIcon, title: t.context("option")`Gallery` },
    feed: { icon: feedIcon, title: t.context("option")`Feed` },
};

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
    footer: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
        paddingBlock: space[2],
        paddingInline: space[4],
    },
});

/** The properties of a view's display options. */
export interface ObjectDisplayProperties {
    /** The type whose objects the view shows. */
    readonly object: ObjectType;
    /** The view. */
    readonly view: ObjectView;
    /** Take the view as the person arranges it. */
    readonly onViewChange: (view: ObjectView) => void;
    /** Whether the person arranged the view apart from the space's. */
    readonly isArranged: boolean;
    /** Drop the person's arrangement. */
    readonly onReset: () => void;
    /** Keep the person's arrangement for everyone in the space. */
    readonly onShare: () => void;
    /** The layouts the caller draws, of those the type offers. */
    readonly layouts: readonly ObjectLayout["kind"][];
    /** The fields a row or a card can show beside the title. */
    readonly fields: readonly string[];
    /** Whether the options show. */
    readonly isOpen: boolean;
    /** Show or hide the options. */
    readonly onOpenChange: (isOpen: boolean) => void;
}

/** Render how a view looks at its objects: its layout, groups, order and fields. */
export function ObjectDisplay(properties: ObjectDisplayProperties): JSX.Element {
    // arrange the view as the person changes it, the type's layouts the caller draws first
    const locale = useLocale();
    const type = () => properties.object;
    const arrange = (change: Partial<ObjectViewArrangement>) =>
        properties.onViewChange({ ...properties.view, ...change });
    const layouts = () =>
        type().layouts.filter((layout) => properties.layouts.includes(layout.kind));

    // read the order as one field and its direction
    const ordering = () => Object.entries(properties.view.orderBy ?? {}).at(0);
    const direction = () => ordering()?.[1] ?? "asc";
    const order = (name: string, next: "asc" | "desc") => arrange({ orderBy: { [name]: next } });

    return (
        <Popover open={properties.isOpen} onOpenChange={properties.onOpenChange}>
            <PopoverTrigger
                render={(attributes) => <Button {...attributes} variant="ghost" size="sm" />}
            >
                <Icon icon={slidersIcon} /> {locale.render(t.context("action")`Display`)}
            </PopoverTrigger>
            <PopoverContent align="end" xstyle={styles.content}>
                {/* Layout */}
                <div {...style.attrs(styles.section)}>
                    <ToggleGroup
                        size="sm"
                        aria-label={locale.render(t.context("label")`Layout`)}
                        value={properties.view.layout.kind}
                        disallowEmptySelection
                        onValueChange={(kind) =>
                            arrange({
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
                                    <Icon icon={LAYOUTS[layout.kind].icon} />
                                    {locale.render(LAYOUTS[layout.kind].title)}
                                </ToggleGroupItem>
                            )}
                        </For>
                    </ToggleGroup>
                </div>
                <Separator />

                {/* Grouping and ordering */}
                <FieldSet size="sm" xstyle={styles.section}>
                    <Field orientation="horizontal" xstyle={styles.row}>
                        <FieldLabel xstyle={styles.label}>
                            {locale.render(t.context("label")`Grouping`)}
                        </FieldLabel>
                        <Select
                            size="sm"
                            xstyle={styles.choice}
                            value={properties.view.groupBy ?? ""}
                            onValueChange={(groupBy) => arrange({ groupBy, collapsed: [] })}
                        >
                            <SelectTrigger>
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <For each={type().groupings()}>
                                    {(grouping) => (
                                        <SelectItem value={grouping.name}>
                                            {grouping.title(locale)}
                                        </SelectItem>
                                    )}
                                </For>
                            </SelectContent>
                        </Select>
                    </Field>
                    <Field orientation="horizontal" xstyle={styles.row}>
                        <div {...style.attrs(styles.labelled)}>
                            <FieldLabel xstyle={styles.label}>
                                {locale.render(t.context("label")`Ordering`)}
                            </FieldLabel>
                            <Button
                                variant="ghost"
                                size="sm"
                                disabled={ordering() === undefined}
                                aria-label={locale.render(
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
                                    icon={direction() === "asc" ? ascendingIcon : descendingIcon}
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
                                <For each={type().sorts()}>
                                    {(sort) => (
                                        <SelectItem value={sort.name}>
                                            {sort.title(locale)}
                                        </SelectItem>
                                    )}
                                </For>
                            </SelectContent>
                        </Select>
                    </Field>
                </FieldSet>
                <Separator />

                {/* Empty groups and nested objects */}
                <FieldSet size="sm" xstyle={styles.section}>
                    <Field orientation="horizontal" xstyle={styles.row}>
                        <FieldLabel xstyle={styles.label}>
                            {locale.render(t.context("label")`Empty groups`)}
                        </FieldLabel>
                        <Switch
                            size="sm"
                            checked={properties.view.hasEmptyGroups === true}
                            onCheckedChange={(hasEmptyGroups) => arrange({ hasEmptyGroups })}
                        />
                    </Field>
                    <Show when={type().tree !== undefined}>
                        <Field orientation="horizontal" xstyle={styles.row}>
                            <FieldLabel xstyle={styles.label}>
                                {locale.render(t.context("label")`Nested`)}
                            </FieldLabel>
                            <Switch
                                size="sm"
                                checked={properties.view.hasNested === true}
                                onCheckedChange={(hasNested) => arrange({ hasNested })}
                            />
                        </Field>
                    </Show>
                </FieldSet>
                <Separator />

                {/* Fields beside the title */}
                <div {...style.attrs(styles.section)}>
                    <span {...style.attrs(styles.heading)}>
                        {locale.render(t.context("label")`Properties`)}
                    </span>
                    <ToggleGroup
                        multiple
                        size="sm"
                        aria-label={locale.render(t.context("label")`Properties`)}
                        value={[...(properties.view.fields ?? [])]}
                        onValueChange={(values) =>
                            arrange({
                                fields: properties.fields.filter((name) => values.includes(name)),
                            })
                        }
                        xstyle={styles.fields}
                    >
                        <For each={properties.fields}>
                            {(name) => (
                                <ToggleGroupItem value={name} xstyle={styles.chip}>
                                    {locale.render(
                                        present(type().label(name), `the label of '${name}'`),
                                    )}
                                </ToggleGroupItem>
                            )}
                        </For>
                    </ToggleGroup>
                </div>

                {/* The person's own arrangement: drop it, or keep it for everyone */}
                <Show when={properties.isArranged}>
                    <Separator />
                    <div {...style.attrs(styles.footer)}>
                        <span {...style.attrs(styles.label)}>
                            {locale.render(t`Changed by you`)}
                        </span>
                        <Button variant="ghost" size="sm" onClick={() => properties.onReset()}>
                            {locale.render(t.context("action")`Reset`)}
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => properties.onShare()}>
                            {locale.render(t.context("action")`Use for everyone`)}
                        </Button>
                    </div>
                </Show>
            </PopoverContent>
        </Popover>
    );
}
