import { type MessagePart, t } from "@destack/locale";
import { canonicalize, type JsonValue } from "@destack/schema";
import {
    ActionInput,
    type Field,
    field,
    type ObjectType,
    REVISION_MESSAGES,
    type RevisionLine,
    ValueType,
} from "@destack/object";
import type { IconName } from "@destack/icon/name";
import { Subject } from "@destack/sync";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Icon } from "../icon/index.ts";
import { Value } from "../value-field/index.ts";
import { VisuallyHidden } from "../visually-hidden/index.ts";
import { swatches } from "@destack/theme/swatch";
import type { Hue } from "@destack/style";
import { media } from "@destack/style/media.stylex";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { surfaces } from "@destack/theme/surface.stylex";
import {
    createContext,
    For,
    type JSX,
    Match,
    omit,
    Show,
    Switch,
    useContext,
    useLocale,
} from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { state } from "@destack/theme/state";
import { LineText } from "../line-text/index.ts";

/** What happened to a field's value: replaced, or items of its list added or removed. */
const STEPS = {
    changed: { icon: "arrow-right", title: t.context("label")`changed to` },
    added: { icon: "plus", title: t.context("label")`added` },
    removed: { icon: "minus", title: t.context("label")`removed` },
} as const;

/** The icon of each kind of change, beside its line. */
const CHANGE_ICONS: Readonly<Record<RevisionLine["kind"], IconName>> = {
    create: "circle-plus",
    revert: "clock-arrow-left",
    update: "pencil",
    set: "pencil",
    changed: "pencil",
    cleared: "eraser",
    edited: "pencil",
    grant: "user-plus",
    revoke: "user-minus",
};

/** The most lines of quoted words an item shows. */
const QUOTE_LINES = 2;

/** The styles of an activity and its parts. */
const styles = style.create({
    // show a thread's buttons over its card's corner while the person points at or works in it
    corner: {
        position: "absolute",
        insetBlockStart: space[1],
        insetInlineEnd: space[1],
        display: "flex",
        // cover the time under them
        borderRadius: radius[2],
        backgroundColor: color.background,
        boxShadow: `0 0 0 ${stroke.border} ${color.border}`,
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
        fontWeight: weight.medium,
    },
    // follow the change with its time, after a dot, on one line
    time: {
        color: color.mutedForeground,
        whiteSpace: "nowrap",
        "::before": {
            content: "'·'",
            marginInlineEnd: space[2],
        },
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
    // write a change's field and arrow quieter than its values
    quiet: {
        color: color.mutedForeground,
    },
    // mark a value among the words
    value: {
        color: color.foreground,
        fontWeight: weight.medium,
    },
    // the changes of a session, one sentence each
    changes: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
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
        paddingInline: space[2],
        marginInline: `calc(-1 * ${space[2]} - ${stroke.border})`,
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
        "::before": { insetBlockEnd: { default: 0, ":last-child": `calc(100% - ${space[4]})` } },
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
        // clip an avatar in it to the circle
        overflow: "hidden",
        backgroundColor: color.muted,
        color: color.mutedForeground,
        // keep the line off the badge's edge
        boxShadow: `0 0 0 ${stroke.ring} ${surfaces.ground}`,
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

/** Render actions on a card or a reply in its corner, shown on hover, where they take no room. */
export function ActivityActions(
    properties: ActivityElementProperties<HTMLDivElement>,
): JSX.Element {
    return renderElement("div", "activity-actions", properties, styles.corner);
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

/** Render when something happened in a line, such as a relative time. */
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
    return renderElement("button", "activity-more", { type: "button", ...properties }, [
        styles.more,
        state.focus,
    ]);
}

/** Render a value in a line, such as the state a change picked. */
export function ActivityValue(properties: ActivityElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "activity-value", properties, styles.value);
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

/** Render one change of a revision: a field's name and values, else its words. */
export function ActivityChange(properties: ActivityChangeProperties): JSX.Element {
    // write in the reader's language
    const locale = useLocale();

    // read the changed field's name and type, where the change is to a field
    const fieldChange = () => {
        // skip a change that sets no field, such as a creation
        const { line } = properties;
        if (!("field" in line) || !("after" in line)) {
            return undefined;
        }

        // read its name from the property, else the type
        const label =
            properties.properties[line.field]?.label ?? properties.object.label(line.field);
        const type = properties.object.valueType(line.field, properties.properties);

        // write a change of members, or of a list of them, as an edit
        if (ValueType.isStructure(ActionInput.item(type) ?? type)) {
            return undefined;
        }

        // leave out the items of a list that stay
        const { before, after } = line;
        const own = { before: left(before, after), after: left(after, before) };

        return label === undefined
            ? undefined
            : { ...own, line, type, label: locale().capitalize(locale().render(label)) };
    };

    // read the words of any other change, one of a field's members as an edit of the field
    const words = () => {
        const { message } = properties.line;

        return "before" in properties.line && "field" in properties.line
            ? { ...REVISION_MESSAGES.edited, values: message.values }
            : message;
    };

    // tell a value taken away, given or replaced
    const step = (changed: NonNullable<ReturnType<typeof fieldChange>>) =>
        !Array.isArray(changed.line.before ?? changed.line.after)
            ? STEPS.changed
            : changed.before === undefined
              ? STEPS.added
              : changed.after === undefined
                ? STEPS.removed
                : STEPS.changed;

    return (
        <span data-slot="activity-change" {...style.attrs(styles.change)}>
            <Show
                when={fieldChange()}
                fallback={
                    <For each={[...locale().renderToParts(words())]} keyed={false}>
                        {(part) => (
                            <>
                                {placed(
                                    part(),
                                    properties.object,
                                    properties.line,
                                    properties.properties,
                                )}
                            </>
                        )}
                    </For>
                }
            >
                {(changed) => (
                    <>
                        {/* Field */}
                        <span {...style.attrs(styles.quiet)}>{changed().label}</span>{" "}
                        {/* Value before, if any, ahead of what replaces it */}
                        <Show when={step(changed()) === STEPS.changed && changed().before}>
                            {(before) => (
                                <>
                                    <ActivityValue>
                                        <ChangedValue
                                            object={properties.object}
                                            field={changed().line.field}
                                            type={changed().type}
                                            value={before()}
                                        />
                                    </ActivityValue>{" "}
                                </>
                            )}
                        </Show>
                        {/* Icon that reads as "changed to", "added" or "removed" */}
                        <Icon icon={step(changed()).icon} xstyle={styles.quiet} />
                        <VisuallyHidden>
                            {locale().render(step(changed()).title)}
                        </VisuallyHidden>{" "}
                        {/* Value after, else what was removed */}
                        <ActivityValue>
                            <ChangedValue
                                object={properties.object}
                                field={changed().line.field}
                                type={changed().type}
                                value={
                                    step(changed()) === STEPS.removed
                                        ? changed().before
                                        : changed().after
                                }
                            />
                        </ActivityValue>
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

    // write a list as text, which wraps, except one of texts, which show as badges
    const locale = useLocale();
    const list = () =>
        Array.isArray(properties.value) && ActionInput.item(properties.type)?.kind !== "text"
            ? ValueType.plain(properties.type, properties.value, locale())
            : undefined;

    return (
        <Switch fallback={<Value type={properties.type} value={properties.value} />}>
            <Match when={title()}>{(shown) => <LineText text={shown()} />}</Match>
            <Match when={list()}>{(shown) => <>{shown()}</>}</Match>
        </Switch>
    );
}

/** Read a side of a change without the items of a list on both sides, absent for nothing. */
function left(value: JsonValue, other: JsonValue): JsonValue | undefined {
    // take any value but a list as it is
    if (!Array.isArray(value)) {
        return value ?? undefined;
    }
    const others = new Set((Array.isArray(other) ? other : []).map((each) => canonicalize(each)));
    const items = value.filter((each) => !others.has(canonicalize(each)));

    return items.length === 0 ? undefined : items;
}

/** Render the changes of a session, one sentence each. */
export function ActivityChanges(
    properties: ActivityElementProperties<HTMLDivElement>,
): JSX.Element {
    return renderElement("div", "activity-changes", properties, styles.changes);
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
    // draw the subject of a share
    else if (part.name === "subject" && "subject" in line) {
        return (
            <ActivityValue>
                <ActivitySubject subject={line.subject} />
            </ActivityValue>
        );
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
        <ActivityValue>
            <ChangedValue
                object={object}
                field={line.field}
                type={object.valueType(line.field, properties)}
                value={value ?? undefined}
            />
        </ActivityValue>
    );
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
