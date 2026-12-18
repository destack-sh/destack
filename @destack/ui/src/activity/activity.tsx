import { type MessagePart, t } from "@destack/locale";
import { type Field, field, type ObjectType, type RevisionLine, ValueType } from "@destack/object";
import type { IconName } from "@destack/icon/name";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Icon } from "../icon/index.ts";
import { Value } from "../value-field/index.ts";
import { swatches } from "@destack/theme/swatch";
import type { Hue } from "@destack/style";
import { media } from "@destack/style/media.stylex";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { type JsonValue, present } from "@destack/schema";
import { createContext, For, type JSX, omit, useContext, useLocale } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The icon of each kind of change, beside its line. */
const CHANGE_ICONS: Readonly<Record<RevisionLine["kind"], IconName>> = {
    create: "circle-plus",
    revert: "clock-arrow-left",
    update: "pencil",
    set: "pencil",
    changed: "pencil",
    cleared: "eraser",
    edited: "pencil",
};

/** The styles of an activity and its parts. */
const styles = style.create({
    actor: {
        display: "inline-flex",
        alignItems: "center",
        gap: "inherit",
        color: color.foreground,
        fontWeight: weight.medium,
    },
    time: {
        color: color.mutedForeground,
    },
    // the words of a change, its values standing out from them
    change: {
        gridColumn: "1 / -1",
        color: color.mutedForeground,
    },
    // set a value apart from the words before it
    value: {
        marginInlineStart: space[1],
        color: color.foreground,
        fontWeight: weight.medium,
    },
    // the changes of a session in columns, each field's label beside its value
    changes: {
        display: "grid",
        gridTemplateColumns: "max-content minmax(0, 1fr)",
        columnGap: space[3],
        rowGap: space[1],
        alignItems: "center",
    },
    field: {
        color: color.mutedForeground,
    },
    // the value before and after a change, an arrow between them
    shift: {
        display: "inline-flex",
        alignItems: "center",
        gap: space[1],
        minWidth: 0,
        color: color.foreground,
        fontWeight: weight.medium,
    },
    before: {
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    cleared: {
        textDecorationLine: "line-through",
    },
    arrow: {
        color: color.mutedForeground,
    },
    // one line of words, such as who changed what and when
    line: {
        display: "inline-flex",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: space[2],
        color: color.mutedForeground,
    },
    // the words of an item, such as a comment's
    text: {
        whiteSpace: "pre-wrap",
        paddingBlockStart: space[1],
        color: color.foreground,
    },
    // end the feed with room before what follows it, such as a composer
    activity: {
        display: "flex",
        flexDirection: "column",
        margin: 0,
        padding: 0,
        paddingBlockEnd: space[3],
        listStyleType: "none",
        minWidth: 0,
    },
    item: {
        position: "relative",
        display: "flex",
        alignItems: "flex-start",
        gap: space[3],
        minWidth: 0,
        paddingBlock: space[2],
        // run the line behind the badges, from the first to the last
        "::before": {
            content: "''",
            position: "absolute",
            zIndex: 0,
            insetInlineStart: `calc((${size[2]} - ${stroke.border}) / 2)`,
            insetBlockStart: 0,
            insetBlockEnd: 0,
            borderInlineStartWidth: stroke.border,
            borderInlineStartStyle: "solid",
            borderInlineStartColor: color.border,
        },
    },
    // begin and end the line at the badges
    clipStart: {
        "::before": { insetBlockStart: { default: 0, ":first-child": space[4] } },
    },
    clipEnd: {
        "::before": { height: { default: null, ":last-child": space[4] } },
    },
    condensed: {
        paddingBlock: space[1],
    },
    badge: {
        position: "relative",
        zIndex: 1,
        display: "flex",
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        width: size[2],
        height: size[2],
        borderRadius: radius.full,
        backgroundColor: color.muted,
        color: color.mutedForeground,
        // keep the line off the badge's edge
        boxShadow: `0 0 0 ${stroke.ring} ${color.background}`,
        outlineStyle: { default: null, [media.forcedColors]: "solid" },
        outlineWidth: { default: null, [media.forcedColors]: stroke.border },
    },
    condensedBadge: {
        width: size[1],
        height: size[1],
        marginInline: `calc((${size[2]} - ${size[1]}) / 2)`,
    },
    condensedRow: {
        minHeight: size[1],
    },
    hue: (background: string, foreground: string) => ({
        backgroundColor: background,
        color: foreground,
    }),
    body: {
        // cover the line where nothing of it stands beside a badge
        position: "relative",
        zIndex: 1,
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        gap: space[1],
        minWidth: 0,
        minHeight: size[2],
        justifyContent: "center",
        color: color.mutedForeground,
        overflowWrap: "anywhere",
    },
    actions: {
        display: "flex",
        flexShrink: 0,
        alignItems: "center",
        gap: space[1],
        minHeight: size[2],
    },
    break: {
        position: "relative",
        zIndex: 1,
        height: space[3],
        marginInlineStart: 0,
        borderBlockStartWidth: stroke.border,
        borderBlockStartStyle: "solid",
        borderBlockStartColor: color.border,
        backgroundColor: color.background,
    },
});

/** The ends of the nearest line that end at an item. */
const ClipContext = createContext<() => boolean | "start" | "end" | "both">(() => true);

/** Whether the nearest item takes less room. */
const CondensedContext = createContext<() => boolean>(() => false);

/** The properties of an element of an activity, the native element's attributes included. */
export type ActivityElementProperties<Target extends HTMLElement> = Omit<
    JSX.HTMLAttributes<Target>,
    "class"
> &
    ElementProperties;

/** The properties of an activity. */
export type ActivityProperties = ActivityElementProperties<HTMLOListElement> & {
    /** Whether the line ends at the first and the last item, as it does at both by default. */
    readonly clip?: boolean | "start" | "end" | "both";
};

/** Render what happened to something, in order along a line. */
export function Activity(properties: ActivityProperties): JSX.Element {
    const rest = omit(properties, "clip");

    return (
        <ClipContext value={() => properties.clip ?? true}>
            {renderElement("ol", "activity", rest, styles.activity)}
        </ClipContext>
    );
}

/** The properties people change in an activity item's controls and inspector. */
const ACTIVITY_ITEM_PROPERTIES = {
    condensed: field
        .boolean()
        .labeled(t.context("label")`condensed`)
        .described(t`Takes less room, as small changes between bigger ones do.`)
        .default(false),
};

/** Render one thing that happened: its badge beside its body and actions. */
export const ActivityItem = defineComponent({
    name: "activityItem",
    properties: ACTIVITY_ITEM_PROPERTIES,
    render(
        properties: RenderProperties<
            ActivityElementProperties<HTMLLIElement>,
            typeof ACTIVITY_ITEM_PROPERTIES
        >,
    ): JSX.Element {
        // end the line where the list does
        const clip = useContext(ClipContext);
        const isClipped = (end: "start" | "end"): boolean =>
            clip() === true || clip() === "both" || clip() === end;
        const rest = omit(properties, "condensed");

        return (
            <CondensedContext value={() => properties.condensed}>
                {renderElement(
                    "li",
                    "activity-item",
                    rest,
                    () => [
                        styles.item,
                        isClipped("start") && styles.clipStart,
                        isClipped("end") && styles.clipEnd,
                        properties.condensed && styles.condensed,
                    ],
                    {
                        get "data-condensed"() {
                            return properties.condensed ? "" : undefined;
                        },
                    },
                )}
            </CondensedContext>
        );
    },
});

/** The properties of one thing that happened, its native attributes included. */
export type ActivityItemProperties = ComponentProperties<typeof ActivityItem>;

/** The properties of the badge on the line. */
export type ActivityBadgeProperties = ActivityElementProperties<HTMLDivElement> & {
    /** The swatch it takes, the muted colors by default. */
    readonly color?: Hue | undefined;
};

/** Render the badge of an item on the line, such as an icon or an avatar. */
export function ActivityBadge(properties: ActivityBadgeProperties): JSX.Element {
    const isCondensed = useContext(CondensedContext);
    const rest = omit(properties, "color");

    return renderElement("div", "activity-badge", rest, () => [
        styles.badge,
        isCondensed() && styles.condensedBadge,
        properties.color !== undefined &&
            styles.hue(swatches[properties.color].tint, swatches[properties.color].tintText),
    ]);
}

/** Render what happened, in words or as a card. */
export function ActivityBody(properties: ActivityElementProperties<HTMLDivElement>): JSX.Element {
    const isCondensed = useContext(CondensedContext);

    return renderElement("div", "activity-body", properties, () => [
        text.sm,
        styles.body,
        isCondensed() && styles.condensedRow,
    ]);
}

/** Render the actions of an item at its end. */
export function ActivityAddon(properties: ActivityElementProperties<HTMLDivElement>): JSX.Element {
    const isCondensed = useContext(CondensedContext);

    return renderElement("div", "activity-addon", properties, () => [
        styles.actions,
        isCondensed() && styles.condensedRow,
    ]);
}

/** Render a break in the line, such as before the box to comment in. */
export function ActivityBreak(properties: ActivityElementProperties<HTMLLIElement>): JSX.Element {
    return renderElement("li", "activity-break", properties, styles.break, {
        role: "presentation" as const,
    });
}

/** Render one line of words in an item, such as who changed what and when. */
export function ActivityLine(properties: ActivityElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "activity-line", properties, styles.line);
}

/** Render the words of an item, such as a comment's, as written. */
export function ActivityText(properties: ActivityElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "activity-text", properties, styles.text);
}

/** Render who did something in a line, such as their avatar and name. */
export function ActivityActor(properties: ActivityElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "activity-actor", properties, styles.actor);
}

/** Render when something happened in a line, such as a relative time. */
export function ActivityTime(properties: ActivityElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "activity-time", properties, styles.time);
}

/** The properties of one change of an object's revision. */
export interface ActivityChangeProperties {
    /** The object's type, which draws its fields' values. */
    readonly object: ObjectType;
    /** The change, as its revision writes it. */
    readonly line: RevisionLine;
    /** The fields of the type's properties, as queries name them. */
    readonly properties: Readonly<Record<string, Field>>;
}

/** Render one change of a revision in words, each value as its field draws it. */
export function ActivityChange(properties: ActivityChangeProperties): JSX.Element {
    const locale = useLocale();

    return (
        <span data-slot="activity-change" {...style.attrs(styles.change)}>
            <For each={[...locale().renderToParts(properties.line.message)]} keyed={false}>
                {(part) => (
                    <>{placed(part(), properties.object, properties.line, properties.properties)}</>
                )}
            </For>
        </span>
    );
}

/** Render the changes of a session in columns, each field's label beside its value. */
export function ActivityChanges(
    properties: ActivityElementProperties<HTMLDivElement>,
): JSX.Element {
    return renderElement("div", "activity-changes", properties, styles.changes);
}

/** Render the label of the field a change set. */
export function ActivityField(properties: ActivityChangeProperties): JSX.Element {
    const locale = useLocale();
    const title = () => {
        // read the field's label from the type, else from its property
        const { line, object } = properties;
        const name = present("field" in line ? line.field : undefined, "a change's field");
        const label = present(
            object.label(name) ?? properties.properties[name]?.label,
            "a change's field label",
        );

        return locale().capitalize(typeof label === "string" ? label : locale().render(label));
    };

    return (
        <span data-slot="activity-field" {...style.attrs(styles.field)}>
            {title()}
        </span>
    );
}

/** Render a change's value: the new one, the old one before it, or the one it cleared. */
export function ActivityValue(properties: ActivityChangeProperties): JSX.Element {
    // draw a value as the field draws it
    const locale = useLocale();
    const drawn = (value: JsonValue) => {
        // read the type of the field it changed
        const { line } = properties;
        const name = present("field" in line ? line.field : undefined, "a change's field");
        const type = properties.object.valueType(name, properties.properties);

        return <Value type={type} value={value ?? undefined} />;
    };

    // show the change by its kind
    const shown = (): JSX.Element => {
        const { line } = properties;

        // show a new value
        if (line.kind === "set") {
            return drawn(line.after);
        }
        // show the old value, an arrow, then the new one
        else if (line.kind === "changed") {
            return (
                <>
                    <span {...style.attrs(styles.before)}>{drawn(line.before)}</span>
                    <Icon icon="arrow-right" xstyle={styles.arrow} />
                    {drawn(line.after)}
                </>
            );
        }
        // strike through the value it cleared
        else if (line.kind === "cleared") {
            return (
                <span {...style.attrs(styles.before, styles.cleared)}>{drawn(line.before)}</span>
            );
        }
        // write that it edited the text
        else {
            return (
                <span {...style.attrs(styles.before)}>
                    {locale().render(t.context("option")`edited`)}
                </span>
            );
        }
    };

    return (
        <span data-slot="activity-value" {...style.attrs(styles.shift)}>
            {shown()}
        </span>
    );
}

/** Render a part of a change: its words, or the value before or after as its field draws it. */
function placed(
    part: MessagePart,
    object: ObjectType,
    line: RevisionLine,
    properties: Readonly<Record<string, Field>>,
): JSX.Element {
    // write the words as they read
    if (part.kind === "text") {
        return part.text;
    }

    // draw the value the part names, absent where the field had none
    const value =
        part.name === "before" && "before" in line
            ? line.before
            : part.name === "after" && "after" in line
              ? line.after
              : undefined;
    if (value === undefined || !("field" in line)) {
        throw new TypeError(`a revision line has no argument '${part.name}'`);
    }

    return (
        <span {...style.attrs(styles.value)}>
            <Value type={object.valueType(line.field, properties)} value={value ?? undefined} />
        </span>
    );
}

/** Render a change's icon: the choice it picked, such as a status, else what it did. */
export function ActivityChangeIcon(properties: ActivityChangeProperties): JSX.Element {
    const locale = useLocale();
    const icon = (): JSX.Element => {
        // show a picked choice by its icon or color, where it has one
        const { line, object } = properties;
        const type =
            "field" in line ? object.valueType(line.field, properties.properties) : undefined;
        const choice =
            type?.kind === "choice" && "after" in line && line.after !== null
                ? ValueType.choice(type, line.after, locale())
                : undefined;
        if (choice?.icon !== undefined || choice?.color !== undefined) {
            return <ChoiceIcon choice={choice} />;
        }

        return <Icon icon={CHANGE_ICONS[line.kind]} />;
    };

    return <>{icon()}</>;
}
