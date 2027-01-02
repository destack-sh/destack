import { type MessagePart, t } from "@destack/locale";
import { canonicalize, JsonValue, present } from "@destack/schema";
import {
    ActionInput,
    type Field,
    field,
    type ObjectType,
    type RevisionLine,
    ValueType,
} from "@destack/object";
import { Subject } from "@destack/sync";
import { usePeriod, Value } from "../value-field/index.ts";
import { transition } from "@destack/theme/motion";
import { swatches } from "@destack/theme/swatch";
import type { Hue } from "@destack/style";
import { media } from "@destack/style/media.stylex";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, icon, radius, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { surfaces } from "@destack/theme/surface.stylex";
import {
    createContext,
    createMemo,
    For,
    type JSX,
    Match,
    omit,
    Show,
    Switch,
    useContext,
    useLocale,
} from "@destack/view";
import { type ElementProperties, mergeProperties, renderElement } from "../render/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { state } from "@destack/theme/state";
import { Icon } from "../icon/index.ts";
import { LineText } from "../line-text/index.ts";
import { ObjectPropertyLabel, ObjectPropertyItem } from "../object-properties/index.ts";

/** The change of a field without values. */
const EDITED = t.context("option")`Edited`;

/** The same change after the label of its field. */
const LABELED_EDITED = t.context("label")`edited`;

/** The most lines an item shows of quoted words, or of a value. */
const QUOTE_LINES = 2;

/** The kinds of values that read as words. */
const WORDS: ReadonlySet<ValueType["kind"]> = new Set(["text", "message", "language", "zone"]);

/** The width of a history's list which writes a change after the title of its object. */
const ROW = "@container object-list (width > 28rem)";

/** The width of a long value on a history's row, 22 characters 7 pixels wide. */
const VALUE = "10rem";

/** The width of a share's subject on a history's row, an avatar and 10 characters 7 pixels wide. */
const SUBJECT = "6rem";

/** The styles of an activity and its parts. */
const styles = style.create({
    // show a thread's buttons over its card's corner under a pointer, below its words on touch
    corner: {
        position: { default: "static", [media.hover]: "absolute" },
        insetBlockStart: space[1],
        insetInlineEnd: space[1],
        display: "flex",
        alignSelf: "start",
        // line the first icon up with the words
        marginInlineStart: { default: `calc(-1 * ${space[2]})`, [media.hover]: 0 },
        // cover the time under them
        borderRadius: radius[2],
        backgroundColor: { default: null, [media.hover]: color.background },
        boxShadow: {
            default: null,
            [media.hover]: `0 0 0 ${stroke.border} ${color.border}`,
        },
        opacity: {
            default: null,
            [media.hover]: {
                default: null,
                ":is([data-slot=activity-card]:not(:hover):not(:focus-within) *)": 0,
            },
        },
    },
    actor: {
        display: "inline-flex",
        alignItems: "center",
        gap: "inherit",
        color: color.foreground,
        fontWeight: weight.regular,
    },
    // end the line with its time, in one column down the activity
    time: {
        flexShrink: 0,
        color: color.mutedForeground,
        whiteSpace: "nowrap",
    },
    // the words of a change, its values standing out from them
    change: {
        // flow its words and values into the line
        display: "contents",
        color: color.mutedForeground,
    },
    // write a fold as muted text
    more: {
        appearance: "none",
        padding: 0,
        borderStyle: "none",
        backgroundColor: "transparent",
        font: "inherit",
        color: {
            default: color.mutedForeground,
            ":hover": { default: null, [media.hover]: color.foreground },
        },
    },
    // mark a value among the words, a long one ending in an ellipsis
    value: {
        flexShrink: 0,
        minWidth: 0,
        maxWidth: { default: "100%", [ROW]: SUBJECT },
        color: color.foreground,
        fontWeight: weight.regular,
    },
    // the rows of the objects a session changed
    objects: {
        display: "flex",
        flexDirection: "column",
    },
    // the rows of the fields a session changed, their values in one column
    fields: {
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr)",
        columnGap: space[4],
    },
    // a field's value before, then the one after
    values: {
        display: "flex",
        flexWrap: { default: "wrap", [ROW]: "nowrap" },
        alignItems: "center",
        columnGap: space[2],
        minWidth: 0,
        color: color.mutedForeground,
    },
    // a value no other one follows, struck through
    removed: {
        textDecorationLine: "line-through",
    },
    before: {
        textDecorationLine: "none",
    },
    // end a long value after two lines, on a row after one
    shown: {
        display: { default: "-webkit-box", [ROW]: "block" },
        WebkitBoxOrient: "vertical",
        WebkitLineClamp: QUOTE_LINES,
        minWidth: 0,
        maxWidth: { default: "100%", [ROW]: VALUE },
        overflow: "hidden",
        textOverflow: "ellipsis",
    },
    arrow: {
        flexShrink: 0,
        height: "1lh",
    },
    // write a value beside the words or the arrow before it
    start: {
        display: "flex",
        alignItems: "center",
        columnGap: space[2],
        minWidth: 0,
        maxWidth: "100%",
    },
    // end the words of a change without values in an ellipsis
    edited: {
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
    },
    after: {
        textDecorationLine: "none",
        color: color.foreground,
    },
    // one line of words, such as who changed what and when
    line: {
        display: "flex",
        alignItems: "baseline",
        columnGap: space[2],
        color: color.mutedForeground,
    },
    // wrap the words of a line before its time
    words: {
        display: "flex",
        flexWrap: "wrap",
        flexGrow: 1,
        flexBasis: 0,
        alignItems: "center",
        columnGap: space[2],
        minWidth: 0,
    },
    // the words of an item, such as a comment's
    text: {
        whiteSpace: "pre-wrap",
        color: color.foreground,
    },
    // set quoted words off by a bar, such as the text a comment selects
    quote: {
        borderInlineStartWidth: stroke.mark,
        borderInlineStartStyle: "solid",
        borderInlineStartColor: color.border,
        paddingInlineStart: space[2],
        color: color.mutedForeground,
        overflow: "hidden",
        display: "-webkit-box",
        WebkitBoxOrient: "vertical",
        WebkitLineClamp: QUOTE_LINES,
    },
    // stack an item's words, a button over their corner
    card: {
        position: "relative",
        display: "flex",
        flexDirection: "column",
        gap: space[1],
        borderRadius: radius[3],
        borderWidth: stroke.border,
        borderStyle: "solid",
    },
    // frame a post, such as a project's update
    outline: {
        paddingBlock: space[2],
        paddingInline: space[3],
        borderColor: color.border,
    },
    // set a comment on the page itself, in line with its avatar, and tint it under the pointer
    plain: {
        paddingBlock: `calc((${size[2]} - 1lh) / 2 - ${stroke.border})`,
        paddingInline: space[1],
        marginInline: `calc(-1 * ${space[1]} - ${stroke.border})`,
        borderColor: "transparent",
        backgroundColor: {
            default: "transparent",
            ":hover": {
                default: null,
                [media.hover]: `color-mix(in oklab, ${color.hover} 50%, transparent)`,
            },
        },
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
        // clear the badge where it is wider than the column of the rows' icons
        gap: `calc((${size[1]} - ${icon.base}) / 2 + ${space[1]})`,
        minWidth: 0,
        paddingBlock: space[2],
        // run the line behind the badges, from the first to the last
        "::before": {
            content: "''",
            position: "absolute",
            zIndex: 0,
            insetInlineStart: `calc((${icon.base} - ${stroke.border}) / 2)`,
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
        "::before": { insetBlockEnd: { default: 0, ":last-child": `calc(100% - ${space[4]})` } },
    },
    // begin a feed as far from its heading as a comment does
    condensed: {
        paddingBlockStart: { default: space[1], ":first-child": space[3] },
        paddingBlockEnd: space[1],
    },
    badge: {
        position: "relative",
        zIndex: 1,
        display: "flex",
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        width: size[1],
        height: size[1],
        // centre it in the column of the rows' icons
        marginInline: `calc((${icon.base} - ${size[1]}) / 2)`,
        marginBlock: `calc((${size[2]} - ${size[1]}) / 2)`,
        borderRadius: radius.full,
        // clip an avatar in it to the circle
        overflow: "hidden",
        // cover the line behind the icon
        backgroundColor: surfaces.ground,
        color: color.mutedForeground,
        // keep the line off the badge's edge
        boxShadow: `0 0 0 ${stroke.ring} ${surfaces.ground}`,
        outlineStyle: { default: null, [media.forcedColors]: "solid" },
        outlineWidth: { default: null, [media.forcedColors]: stroke.border },
    },
    condensedBadge: {
        marginBlock: 0,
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
        backgroundColor: surfaces.ground,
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
    /** The swatch it takes, the ground by default. */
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

/** Render the words of a line, which wrap before its time. */
export function ActivityWords(properties: ActivityElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "activity-words", properties, styles.words);
}

/** Render actions on a card or a reply: in its corner on hover, below its words on touch. */
export function ActivityActions(
    properties: ActivityElementProperties<HTMLDivElement>,
): JSX.Element {
    return renderElement("div", "activity-actions", properties, [styles.corner, transition.reveal]);
}

/** How an item's card looks: framed as a post, or plain as something said. */
export type ActivityCardVariant = "outline" | "plain";

/** The properties of an item's card. */
export type ActivityCardProperties = ActivityElementProperties<HTMLDivElement> & {
    /** The look, a post's frame by default. */
    readonly variant?: ActivityCardVariant;
};

/** Render the words of an item apart from the changes, such as an update or a comment. */
export function ActivityCard(properties: ActivityCardProperties): JSX.Element {
    return renderElement("div", "activity-card", omit(properties, "variant"), () => [
        styles.card,
        properties.variant === "plain" ? styles.plain : styles.outline,
    ]);
}

/** Render the words of an item, such as a comment's, as written. */
export function ActivityText(properties: ActivityElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "activity-text", properties, styles.text);
}

/** Render words an item quotes, such as the text a comment selects. */
export function ActivityQuote(
    properties: ActivityElementProperties<HTMLQuoteElement>,
): JSX.Element {
    return renderElement("blockquote", "activity-quote", properties, styles.quote);
}

/** Render who did something in a line, such as their avatar and name. */
export function ActivityActor(properties: ActivityElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "activity-actor", properties, styles.actor);
}

/** Render when something happened at the end of a line, such as a relative time. */
export function ActivityTime(properties: ActivityElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "activity-time", properties, styles.time);
}

/** Render the muted words of a line, such as what someone did. */
export function ActivityVerb(properties: ActivityElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "activity-verb", properties, styles.change);
}

/** Render a fold's button, such as one that shows more changes. */
export function ActivityMore(
    properties: ActivityElementProperties<HTMLButtonElement>,
): JSX.Element {
    return renderElement(
        "button",
        "activity-more",
        mergeProperties({ type: "button" }, properties),
        [styles.more, state.focus],
    );
}

/** Render a value in a line, such as the state a change picked. */
export function ActivityValue(properties: ActivityElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "activity-value", properties, styles.value);
}

/** Render a change that is of no field, such as a creation or a share, as words. */
export function ActivityChange(properties: {
    /** The change, as its revision writes it. */
    readonly line: RevisionLine;
}): JSX.Element {
    const locale = useLocale();

    return (
        <span data-slot="activity-change" {...style.attrs(styles.change)}>
            <For each={[...locale().renderToParts(properties.line.message)]} keyed={false}>
                {(part) => <>{renderPart(part(), properties.line)}</>}
            </For>
        </span>
    );
}

/** A change of a field, as its revision writes it. */
type FieldLine = Extract<RevisionLine, { readonly field: string }>;

/** Render the fields a session changed, one row each, nothing without any. */
export function ActivityFieldList(properties: {
    /** The object's type, which draws its fields' values. */
    readonly object: ObjectType;
    /** The session's changes. */
    readonly lines: readonly RevisionLine[];
    /** The fields of the type's properties, as queries name them. */
    readonly properties: Readonly<Record<string, Field>>;
}): JSX.Element {
    // take the changes of fields
    const lines = () => properties.lines.flatMap((line) => ("field" in line ? [line] : []));

    return (
        <Show when={lines().length > 0}>
            <div data-slot="activity-field-list" {...style.attrs(styles.fields)}>
                <For each={lines()} keyed={(line) => line.field}>
                    {(line) => (
                        <ActivityField
                            object={properties.object}
                            line={line()}
                            properties={properties.properties}
                        />
                    )}
                </For>
            </div>
        </Show>
    );
}

/** The properties of a field a session changed. */
export interface ActivityFieldProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The change. */
    readonly line: FieldLine;
    /** The fields of the type's properties. */
    readonly properties: Readonly<Record<string, Field>>;
}

/** Render a changed field: its label, then its value before and after. */
function ActivityField(properties: ActivityFieldProperties): JSX.Element {
    return (
        <ObjectPropertyItem>
            <ObjectPropertyLabel>
                <ActivityFieldLabel {...properties} />
            </ObjectPropertyLabel>
            <ActivityFieldValue {...properties} />
        </ObjectPropertyItem>
    );
}

/** Render the label of a changed field. */
export function ActivityFieldLabel(properties: ActivityFieldProperties): JSX.Element {
    const locale = useLocale();
    const label = () => {
        const { object, line, properties: fields } = properties;
        const own = object.label(line.field) ?? fields[line.field]?.label;

        return locale().capitalize(locale().render(present(own, `the label of '${line.field}'`)));
    };

    return <>{label()}</>;
}

/** Render the value of a changed field before and after, behind any words that start its line. */
export function ActivityFieldValue(
    properties: ActivityFieldProperties & {
        /** The words, such as the field's label. */
        readonly children?: JSX.Element;
        /** The styles of each value, such as those of one line. */
        readonly xstyle?: style.Styles;
    },
): JSX.Element {
    // read the field's type
    const locale = useLocale();
    const type = () => properties.object.valueType(properties.line.field, properties.properties);

    // read the values, those a list gained and lost, none for members
    const values = createMemo(
        () => {
            const { line } = properties;

            return !("before" in line) || ValueType.isStructure(ActionInput.item(type()) ?? type())
                ? undefined
                : {
                      before: valueOf(line.before, line.after),
                      after: valueOf(line.after, line.before),
                  };
        },
        { equals: (one, other) => JsonValue.equals(one, other) },
    );

    // follow one value with the next, except what a list lost and what an override replaced
    const isFollowed = () => {
        const { line } = properties;
        const isList = "before" in line && Array.isArray(line.before ?? line.after);

        return line.kind === "changed" && !isList;
    };
    const draw = (value: JsonValue) => (
        <ChangedValue
            object={properties.object}
            field={properties.line.field}
            type={type()}
            value={value}
        />
    );

    return (
        <span data-slot="activity-field" {...style.attrs(styles.values)}>
            <Show
                when={values()}
                fallback={
                    <span {...style.attrs(styles.edited)}>
                        {properties.children}{" "}
                        {locale().render(
                            properties.children === undefined ? EDITED : LABELED_EDITED,
                        )}
                    </span>
                }
            >
                {(shown) => (
                    <>
                        {/* The words and the first value on one line */}
                        <span {...style.attrs(styles.start)}>
                            {properties.children}
                            <Show
                                when={shown().before}
                                fallback={
                                    <Show when={shown().after}>
                                        {(value) => (
                                            <ins
                                                {...style.attrs(
                                                    styles.after,
                                                    styles.shown,
                                                    properties.xstyle,
                                                )}
                                            >
                                                {draw(value().value)}
                                            </ins>
                                        )}
                                    </Show>
                                }
                            >
                                {(value) => (
                                    <del
                                        {...style.attrs(
                                            isFollowed() ? styles.before : styles.removed,
                                            styles.shown,
                                            properties.xstyle,
                                        )}
                                    >
                                        {draw(value().value)}
                                    </del>
                                )}
                            </Show>
                        </span>

                        {/* The value after another, behind an arrow where it follows one */}
                        <Show when={shown().before === undefined ? undefined : shown().after}>
                            {(value) => (
                                <span {...style.attrs(styles.start)}>
                                    <Show when={isFollowed()}>
                                        <Icon icon="arrow-right" xstyle={styles.arrow} />
                                    </Show>
                                    <ins
                                        {...style.attrs(
                                            styles.after,
                                            styles.shown,
                                            properties.xstyle,
                                        )}
                                    >
                                        {draw(value().value)}
                                    </ins>
                                </span>
                            )}
                        </Show>
                    </>
                )}
            </Show>
        </span>
    );
}

/** Render a value before or after a change: a title as titles show, others by their type. */
function ChangedValue(properties: {
    /** The type of the changed object. */
    readonly object: ObjectType;
    /** The name of the changed field. */
    readonly field: string;
    /** What the value is. */
    readonly type: ValueType;
    /** The value, absent for none. */
    readonly value: JsonValue | undefined;
}): JSX.Element {
    // read a title's text
    const title = () =>
        properties.field === properties.object.presentation.title &&
        typeof properties.value === "string"
            ? properties.value
            : undefined;

    // write a period as its time
    const read = usePeriod();
    const period = () =>
        read({ object: properties.object, name: properties.field }, properties.value);

    // write words as text, which wraps
    const locale = useLocale();
    const words = () => {
        const { type, value } = properties;

        return value !== undefined && isWords(type, value)
            ? ValueType.plain(type, value, locale())
            : undefined;
    };

    return (
        <Switch fallback={<Value type={properties.type} value={properties.value} />}>
            <Match when={title()}>{(shown) => <LineText text={shown()} />}</Match>
            <Match when={period()}>{(shown) => <>{shown()}</>}</Match>
            <Match when={words()}>{(shown) => <>{shown()}</>}</Match>
        </Switch>
    );
}

/** Report whether a value reads as words, without a face of its own. */
function isWords(type: ValueType, value: JsonValue): boolean {
    // leave texts in a list to their badges
    if (Array.isArray(value)) {
        return ActionInput.item(type)?.kind !== "text";
    }
    // leave a glyph and a file to their pictures
    else if (type.kind === "json") {
        return (
            ValueType.glyph(type, value) === undefined && ValueType.file(type, value) === undefined
        );
    }

    return WORDS.has(type.kind);
}

/** Read a side of a change without the items of a list on both sides, absent for nothing. */
function valueOf(value: JsonValue, other: JsonValue): { readonly value: JsonValue } | undefined {
    // take any value but a list as it is
    if (!Array.isArray(value)) {
        return JsonValue.isEmpty(value) ? undefined : { value };
    }
    const others = new Set((Array.isArray(other) ? other : []).map((each) => canonicalize(each)));
    const items = value.filter((each) => !others.has(canonicalize(each)));

    return items.length === 0 ? undefined : { value: items };
}

/** Render the objects a session changed, one row each. */
export function ActivityObjectList(
    properties: ActivityElementProperties<HTMLDivElement>,
): JSX.Element {
    return renderElement("div", "activity-object-list", properties, styles.objects);
}

/** Render a part of a change: its words, or the subject of a share. */
function renderPart(part: MessagePart, line: RevisionLine): JSX.Element {
    // write the words and labels as they read
    if (part.kind === "text" || part.text !== undefined) {
        return part.text;
    }
    // draw the subject of a share
    else if (part.name === "subject" && "subject" in line) {
        return (
            <ActivityValue>
                <ActivitySubject subject={line.subject} />
            </ActivityValue>
        );
    }

    throw new TypeError(`a revision line has no argument '${part.name}'`);
}

/** Render a share's subject: its chip, or anyone with the link. */
function ActivitySubject(properties: { readonly subject: Subject }): JSX.Element {
    const locale = useLocale();

    return (
        <Show
            when={!Subject.isWildcard(properties.subject)}
            fallback={locale().render(t`anyone with the link`)}
        >
            <Value type={{ kind: "person" }} value={properties.subject} />
        </Show>
    );
}
