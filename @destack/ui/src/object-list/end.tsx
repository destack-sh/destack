import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { text } from "@destack/theme/text";
import { color, icon, size, space, swatch, weight } from "@destack/theme/tokens.stylex";
import { t } from "@destack/locale";
import { type JsonValue, schema } from "@destack/schema";
import { Hue } from "@destack/style";
import { type JSX, Show, useLocale } from "@destack/view";
import { ValueType } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import { Avatar, AvatarFallback, ObjectAvatar, ObjectTitle } from "../avatar/index.ts";
import { CounterBadge } from "../counter-badge/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import {
    ObjectFieldValue,
    type ObjectFieldValueProperties,
    useValueType,
} from "../value-field/index.ts";
import { cellMarker } from "../grid-list/marker.stylex.ts";
import { contentMarker, endMarker } from "./marker.stylex.ts";

/** The words of a value, which hide before the value does. */
const LABEL = "[data-slot=object-list-item-label]";

/** A row with a byline before its title. */
const BYLINE = ":has(> [data-slot=object-list-item-byline])";

/** A row of an object the person has not read. */
const UNREAD = ":has(> [data-slot=object-list-item-unread])";

/** The second value of a row and later ones. */
const SECOND =
    ":nth-child(n+2 of :is([data-slot=object-list-item-end], [data-slot=object-list-item-meta]))";

/** The third value of a row and later ones. */
const THIRD =
    ":nth-child(n+3 of :is([data-slot=object-list-item-end], [data-slot=object-list-item-meta]))";

/** The fourth value of a row and later ones. */
const FOURTH =
    ":nth-child(n+4 of :is([data-slot=object-list-item-end], [data-slot=object-list-item-meta]))";

/** The fifth value of a row and later ones. */
const FIFTH =
    ":nth-child(n+5 of :is([data-slot=object-list-item-end], [data-slot=object-list-item-meta]))";

/**
 * The list width under which the second value loses its words.
 *
 * A row uses 12 rem for its title, 14 rem for its insets, icons, key and first value,
 * and 6 rem for each value with words.
 */
const SECOND_WORDS = "@container object-list (28rem < width <= 32rem)";

/** The list width under which the third value loses its words, 6 rem wider. */
const THIRD_WORDS = "@container object-list (28rem < width <= 38rem)";

/** The list width under which the fourth value loses its words, 6 rem wider. */
const FOURTH_WORDS = "@container object-list (28rem < width <= 44rem)";

/** The list width at which the fifth value loses its label. */
const FIFTH_WORDS = "@container object-list (28rem < width <= 50rem)";

/** The list width at which values move below the title. */
const STACKED = "@container object-list (width <= 28rem)";

/** The list width at which the fourth value hides. */
const FOURTH_ICON = "@container object-list (28rem < width <= 30rem)";

/** The list width at which the fifth value hides. */
const FIFTH_ICON = "@container object-list (28rem < width <= 32rem)";

/** The width of a small date with its year, such as "12 Sept 2025", its 12 characters 6 pixels. */
const DATE = "4.5rem";

/** The width of an unread dot, a quarter of the avatar beside it. */
const DOT = "0.375rem";

/** The clip that leaves nothing of an element to see. */
const HIDDEN = "inset(50%)";

/** The styles of a row's title and values. */
const styles = style.create({
    // stand in the checkbox's place, else in the row's inset under a finger
    unread: {
        position: "absolute",
        insetInlineStart: {
            default: `calc(${space.rowInset} + (${icon.base} - ${DOT}) / 2)`,
            [media.pointerCoarse]: 0,
        },
        // stand beside the avatar
        insetBlockStart: {
            default: null,
            [STACKED]: `calc(${space[2]} + (${size[1]} - ${DOT}) / 2)`,
        },
        display: "inline-flex",
        opacity: {
            default: 1,
            [style.when.ancestor(":hover", cellMarker)]: { default: null, [media.hover]: 0 },
            [style.when.ancestor(":focus", cellMarker)]: { default: 0, [media.pointerCoarse]: 1 },
            [style.when.ancestor("[aria-selected=true]", cellMarker)]: 0,
        },
        pointerEvents: "none",
    },
    // wrap the values below the title
    content: {
        display: { default: "contents", [STACKED]: "flex" },
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: space[3],
        flexGrow: 1,
        minWidth: 0,
        paddingBlock: space[2],
    },
    // stand out from the words
    dot: {
        inlineSize: DOT,
        blockSize: DOT,
        backgroundColor: swatch.blueSolid,
    },
    // stand beside the first line of a row of several
    avatar: {
        alignSelf: { default: null, [STACKED]: "flex-start" },
        marginBlockStart: { default: null, [STACKED]: space[2] },
    },
    // line up in a column, else open the line above the title
    byline: {
        order: { default: null, [STACKED]: -2 },
        flexGrow: { default: 0, [STACKED]: 1 },
        flexShrink: { default: 0, [STACKED]: 1 },
        flexBasis: { default: "10rem", [STACKED]: 0 },
        minWidth: 0,
        minHeight: "1lh",
        overflow: "hidden",
        textOverflow: "ellipsis",
        unicodeBidi: "plaintext",
        whiteSpace: "nowrap",
        fontWeight: {
            default: null,
            [style.when.ancestor(UNREAD, contentMarker)]: weight.semibold,
        },
    },
    // fill the line after the title, else take the line below
    subtitle: {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: { default: 0, [STACKED]: "100%" },
        minWidth: 0,
        minHeight: "1lh",
        overflow: "hidden",
        textOverflow: "ellipsis",
        unicodeBidi: "plaintext",
        whiteSpace: "nowrap",
        color: color.mutedForeground,
    },
    // line up in a column at the row's end, else beside the byline
    last: {
        order: {
            default: null,
            [style.when.ancestor(BYLINE, contentMarker)]: { default: null, [STACKED]: -1 },
        },
        display: "inline-flex",
        alignItems: "center",
        justifyContent: { default: "flex-end", [STACKED]: "flex-start" },
        flexShrink: 0,
        fontVariantNumeric: "tabular-nums",
        whiteSpace: "nowrap",
        color: color.mutedForeground,
    },
    // line up the values before a time
    time: {
        minWidth: { default: DATE, [STACKED]: 0 },
    },
    // give way after the title has shrunk to its least width
    end: {
        order: {
            default: null,
            [style.when.ancestor(BYLINE, contentMarker)]: { default: null, [STACKED]: -1 },
        },
        display: {
            default: "inline-flex",
            [THIRD]: { default: null, [STACKED]: "none" },
            [FOURTH]: { default: null, [FOURTH_ICON]: "none" },
            [FIFTH]: { default: null, [FIFTH_ICON]: "none" },
            // hide a value of words alone where its words would
            [`${SECOND}:not(:has(${LABEL}))`]: { default: null, [SECOND_WORDS]: "none" },
            [`${THIRD}:not(:has(${LABEL}))`]: { default: null, [THIRD_WORDS]: "none" },
            [`${FOURTH}:not(:has(${LABEL}))`]: { default: null, [FOURTH_WORDS]: "none" },
            [`${FIFTH}:not(:has(${LABEL}))`]: { default: null, [FIFTH_WORDS]: "none" },
        },
        // ignore taps on the second line
        pointerEvents: {
            default: null,
            [media.pointerCoarse]: { default: null, [STACKED]: "none" },
        },
        alignItems: "center",
        gap: space[1],
        position: "relative",
        flexShrink: 1,
        minWidth: 0,
        // leave the height of the byline's line to its words
        height: {
            default: null,
            [style.when.ancestor(BYLINE, contentMarker)]: { default: null, [STACKED]: 0 },
        },
        overflow: {
            default: "hidden",
            [style.when.ancestor(BYLINE, contentMarker)]: {
                default: "hidden",
                [STACKED]: "visible",
            },
        },
        // align the button's label with the title
        marginInlineStart: {
            default: null,
            ":has(button)": { default: null, [STACKED]: `calc(-1 * ${space.controlSm})` },
        },
        color: color.mutedForeground,
    },
    // clip the words where they hide, which assistive technology still reads
    label: {
        position: {
            default: null,
            [style.when.ancestor(SECOND, endMarker)]: { default: null, [SECOND_WORDS]: "absolute" },
            [style.when.ancestor(THIRD, endMarker)]: { default: null, [THIRD_WORDS]: "absolute" },
            [style.when.ancestor(FOURTH, endMarker)]: { default: null, [FOURTH_WORDS]: "absolute" },
            [style.when.ancestor(FIFTH, endMarker)]: { default: null, [FIFTH_WORDS]: "absolute" },
        },
        clipPath: {
            default: null,
            [style.when.ancestor(SECOND, endMarker)]: { default: null, [SECOND_WORDS]: HIDDEN },
            [style.when.ancestor(THIRD, endMarker)]: { default: null, [THIRD_WORDS]: HIDDEN },
            [style.when.ancestor(FOURTH, endMarker)]: { default: null, [FOURTH_WORDS]: HIDDEN },
            [style.when.ancestor(FIFTH, endMarker)]: { default: null, [FIFTH_WORDS]: HIDDEN },
        },
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
});

/** Render a row's title and values. */
export function ObjectListItemContent(
    properties: ElementProperties & JSX.HTMLAttributes<HTMLSpanElement>,
): JSX.Element {
    return renderElement("span", "object-list-item-content", properties, [
        contentMarker,
        styles.content,
    ]);
}

/** The properties of a value of an object in its row. */
export type ObjectListItemValueProperties = Omit<ObjectFieldValueProperties, "time">;

/** Read the object or the person a row's value refers to, none for a text. */
function useReference(
    properties: ObjectListItemValueProperties,
): () => ObjectReference | undefined {
    // read the value by the field's type
    const valueType = useValueType(properties);

    return () => {
        const type = valueType();
        const value = properties.object.value(properties.row, properties.name) ?? null;

        return value !== null && (type.kind === "object" || type.kind === "person")
            ? ValueType.reference(type, value)
            : undefined;
    };
}

/** Render who a row's object is from, in a column before its title. */
export function ObjectListItemByline(properties: ObjectListItemValueProperties): JSX.Element {
    // title an object alone, as its avatar stands before it
    const reference = useReference(properties);

    return (
        <span data-slot="object-list-item-byline" {...style.attrs(styles.byline)}>
            <Show when={reference()} fallback={<PresentValue {...properties} />}>
                {(found) => <ObjectTitle reference={found()} />}
            </Show>
        </span>
    );
}

/** Render who a row's object is from as an avatar, in the icon's place. */
export function ObjectListItemAvatar(properties: ObjectListItemValueProperties): JSX.Element {
    // draw an object by its type, a name by its initials
    const reference = useReference(properties);
    const value = () => properties.object.value(properties.row, properties.name) ?? null;

    return (
        <Show when={reference()} fallback={<NameAvatar name={value()} />}>
            {(found) => <ObjectAvatar size="sm" reference={found()} xstyle={styles.avatar} />}
        </Show>
    );
}

/** Render the initials of a name on its color. */
function NameAvatar(properties: { readonly name: JsonValue }): JSX.Element {
    const name = () => schema.string().nullable().parse(properties.name) ?? "";

    return (
        <Avatar
            size="sm"
            color={name() === "" ? undefined : Hue.of(name())}
            role="img"
            aria-hidden="true"
            xstyle={styles.avatar}
        >
            <AvatarFallback>{Avatar.initials(name(), "sm")}</AvatarFallback>
        </Avatar>
    );
}

/** Render the mark of an object the person has not read. */
export function ObjectListItemUnread(): JSX.Element {
    const locale = useLocale();

    return (
        <span
            data-slot="object-list-item-unread"
            role="img"
            aria-label={locale().render(t.context("label")`Unread`)}
            {...style.attrs(styles.unread)}
        >
            <CounterBadge
                aria-hidden="true"
                badge={{ count: 0, isUrgent: false }}
                xstyle={styles.dot}
            />
        </span>
    );
}

/** Render a row's subtitle after its title. */
export function ObjectListItemSubtitle(properties: ObjectListItemValueProperties): JSX.Element {
    return (
        <span data-slot="object-list-item-subtitle" {...style.attrs(styles.subtitle)}>
            <PresentValue {...properties} />
        </span>
    );
}

/** Render the value a list is ordered by, in a column at the row's end. */
export function ObjectListItemLast(properties: ObjectListItemValueProperties): JSX.Element {
    // give times one width
    const valueType = useValueType(properties);
    const isTime = () => ["time", "date"].includes(valueType().kind);

    return (
        <span
            data-slot="object-list-item-last"
            {...style.attrs(text.xs, styles.last, isTime() && styles.time)}
        >
            <PresentValue {...properties} />
        </span>
    );
}

/** Render an object's value for a field or a property at its row's end, nothing while absent. */
export function ObjectListItemValue(properties: ObjectListItemValueProperties): JSX.Element {
    return (
        <Show when={isPresent(properties)}>
            <ObjectListItemEnd>
                <ObjectFieldValue {...properties} time="timestamp" />
            </ObjectListItemEnd>
        </Show>
    );
}

/** Render an object's value with its times as timestamps, nothing while absent. */
function PresentValue(properties: ObjectListItemValueProperties): JSX.Element {
    return (
        <Show when={isPresent(properties)}>
            <ObjectFieldValue {...properties} time="timestamp" />
        </Show>
    );
}

/** Report whether an object has a value for a field or a property. */
function isPresent({ object, row, name }: ObjectListItemValueProperties): boolean {
    const value = object.value(row, name);

    return value !== undefined && value !== "" && !(Array.isArray(value) && value.length === 0);
}

/** Render one value of a row. */
export function ObjectListItemEnd(
    properties: ElementProperties & JSX.HTMLAttributes<HTMLSpanElement>,
): JSX.Element {
    return renderElement("span", "object-list-item-end", properties, [
        endMarker,
        text.xs,
        styles.end,
    ]);
}

/** Render the words of a value beside its icon, which a narrow list hides. */
export function ObjectListItemLabel(
    properties: ElementProperties & JSX.HTMLAttributes<HTMLSpanElement>,
): JSX.Element {
    return renderElement("span", "object-list-item-label", properties, styles.label);
}
