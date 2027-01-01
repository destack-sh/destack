import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, size, space, swatch, weight } from "@destack/theme/tokens.stylex";
import { Item, ItemActions, ItemContent, ItemLink, ItemMedia, ItemTitle } from "../item/index.ts";
import { CounterBadge } from "../counter-badge/index.ts";
import { useObjectNavigation } from "../object-chip/index.ts";
import type { ObjectReference } from "@destack/sync";
import { t } from "@destack/locale";
import { Place } from "@destack/object";
import { createContext, type JSX, place, Show, useContext, useLocale } from "@destack/view";

/** The styles of a line. */
const styles = style.create({
    // set the row higher than a dense list's, close to the edge
    row: {
        minHeight: size[3],
        paddingBlock: 0,
        paddingInline: space[2],
    },
    // line up the titles
    icon: {
        inlineSize: space[5],
        justifyContent: "center",
    },
    // write the title in one line
    content: {
        flexDirection: "row",
        alignItems: "baseline",
        gap: space[2],
        flexBasis: 0,
        minInlineSize: 0,
    },
    title: {
        display: "block",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        fontWeight: weight.regular,
    },
    end: {
        gap: space[3],
        color: color.mutedForeground,
    },
    // line up the times of all rows
    time: {
        minInlineSize: `calc(2 * ${space[6]})`,
        textAlign: "end",
        fontVariantNumeric: "tabular-nums",
    },
    // hang the dot beside the icon, outside the item's text
    unread: {
        position: "absolute",
        insetInlineStart: 0,
        backgroundColor: swatch.blueSolid,
    },
});

/** The properties of a line. */
export interface WidgetLineProperties {
    /** The object behind the link. */
    readonly object: ObjectReference;
    /** Whether the object is new to the person. */
    readonly isUnread?: boolean;
    /** The parts of the line. */
    readonly children: JSX.Element;
}

/** The line around a part. */
const WidgetLineContext = createContext<WidgetLineProperties | null>(null);

/** Render an object as one line of a widget. */
export function WidgetLine(properties: WidgetLineProperties): JSX.Element {
    return (
        <WidgetLineContext value={properties}>
            <Item
                ref={place(() => Place.objects([properties.object]))}
                size="sm"
                xstyle={styles.row}
            >
                <Show when={properties.isUnread}>
                    <CounterBadge
                        aria-hidden="true"
                        badge={{ count: 0, isUrgent: false }}
                        xstyle={styles.unread}
                    />
                </Show>
                {properties.children}
            </Item>
        </WidgetLineContext>
    );
}

/** Render the icon of a line. */
export function WidgetLineMedia(properties: {
    /** The icon. */
    readonly children: JSX.Element;
}): JSX.Element {
    return <ItemMedia xstyle={styles.icon}>{properties.children}</ItemMedia>;
}

/** Render the title of a line, which opens the object. */
export function WidgetLineTitle(properties: {
    /** The title. */
    readonly children: JSX.Element;
}): JSX.Element {
    // open the object of the line
    const line = useContext(WidgetLineContext);
    if (line === null) {
        throw new TypeError("widget line title is invalid: no widget line is around");
    }
    const navigation = useObjectNavigation();
    const locale = useLocale();

    return (
        <ItemContent xstyle={styles.content}>
            <ItemTitle xstyle={styles.title}>
                <ItemLink
                    aria-description={
                        line.isUnread === true
                            ? locale().render(t.context("label")`Unread`)
                            : undefined
                    }
                    {...navigation.link(line.object)}
                >
                    {properties.children}
                </ItemLink>
            </ItemTitle>
        </ItemContent>
    );
}

/** Render the end of a line, such as a project. */
export function WidgetLineEnd(properties: {
    /** The content. */
    readonly children: JSX.Element;
}): JSX.Element {
    return <ItemActions xstyle={[text.sm, styles.end]}>{properties.children}</ItemActions>;
}

/** Render the time of a line, last at the end. */
export function WidgetLineTime(properties: {
    /** The time. */
    readonly children: JSX.Element;
}): JSX.Element {
    return <span {...style.attrs(styles.time)}>{properties.children}</span>;
}
