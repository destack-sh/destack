import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";
import { color, radius, size, space, stroke } from "@destack/theme/tokens.stylex";
import { type JSX, omit } from "@destack/view";
import {
    Overflow,
    type OverflowAttributes,
    OverflowMenu,
    OverflowMenuContent,
    OverflowMenuTrigger,
    useOverflowEntry,
} from "../overflow/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The styles of a status bar: one row on the window's chrome at its foot, its ends apart. */
const styles = style.create({
    // stand as high as a pane's header, its items as high as the header's tabs
    bar: {
        flexShrink: 0,
        boxSizing: "border-box",
        blockSize: size[3],
        paddingBlock: `calc((${size[3]} - ${size[2]} - ${stroke.border}) / 2)`,
        paddingInline: space[2],
        borderBlockStartWidth: stroke.border,
        borderBlockStartStyle: "solid",
        borderBlockStartColor: color.border,
        color: color.mutedForeground,
        backgroundColor: color.sidebar,
        // take the shell's status row, under its content
        gridArea: "status",
        userSelect: "none",
    },
    group: {
        display: "flex",
        alignItems: "stretch",
        alignSelf: "stretch",
        gap: space[1],
    },
    end: {
        marginInlineStart: "auto",
    },
    item: {
        display: "inline-flex",
        flexShrink: 0,
        alignItems: "center",
        gap: space[2],
        blockSize: "100%",
        paddingInline: space[2],
        borderRadius: radius[3],
        color: "inherit",
        fontSize: "inherit",
        lineHeight: 1,
    },
    button: {
        borderWidth: 0,
        cursor: "default",
        color: { default: "inherit", ":hover": { default: null, [media.hover]: color.foreground } },
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.hover },
        },
    },
});

/** The properties of a status bar's element, the native element's attributes included. */
export type StatusBarElementProperties<Tag extends keyof JSX.IntrinsicElements> = Omit<
    JSX.IntrinsicElements[Tag],
    "class"
> &
    ElementProperties;

/** The properties of a status bar's group: the end of the bar it sits at. */
export type StatusBarGroupProperties = StatusBarElementProperties<"div"> & {
    /** The end it sits at, the start by default. */
    readonly align?: "start" | "end";
};

/** What a status bar's item adds to its element: when it hides, and what the menu calls it. */
interface StatusBarEntry {
    /** The order in which it goes to the menu as the bar narrows, the lowest first. */
    readonly priority?: number;
    /** What the menu calls it, its own words by default. */
    readonly label?: string;
}

/** The properties of a status bar's item that only tells. */
export type StatusBarItemProperties = StatusBarElementProperties<"span"> & StatusBarEntry;

/** The properties of a status bar's item that acts or opens something. */
export type StatusBarButtonProperties = StatusBarElementProperties<"button"> & StatusBarEntry;

/**
 * Render a row of short statuses across the foot of a window, as an editor's status bar.
 *
 * Its items go to an overflow menu as it narrows, the lowest priority first.
 */
export function StatusBar(properties: OverflowAttributes): JSX.Element {
    return (
        <Overflow
            {...properties}
            render={(attributes) => <footer {...attributes} />}
            data-slot="status-bar"
            xstyle={[text.sm, styles.bar, properties.xstyle]}
        />
    );
}

/** Render the items at one end of a status bar. */
export function StatusBarGroup(properties: StatusBarGroupProperties): JSX.Element {
    return renderElement("div", "status-bar-group", omit(properties, "align"), () => [
        styles.group,
        properties.align === "end" && styles.end,
    ]);
}

/** Render a status that only tells, such as a word count. */
export function StatusBarItem(properties: StatusBarItemProperties): JSX.Element {
    // go to the bar's menu where it does not fit
    let element: HTMLElement | undefined;
    useOverflowEntry({
        kind: "item",
        element: () => element,
        priority: () => properties.priority,
        label: () => properties.label,
    });

    return renderElement(
        "span",
        "status-bar-item",
        omit(properties, "priority", "label"),
        styles.item,
        {
            ref: (created: HTMLElement) => {
                element = created;
            },
        },
    );
}

/** Render a status a click acts on, such as a sort to change or a panel to open. */
export function StatusBarButton(properties: StatusBarButtonProperties): JSX.Element {
    // go to the bar's menu where it does not fit, a click there pressing it
    let element: HTMLElement | undefined;
    useOverflowEntry({
        kind: "item",
        element: () => element,
        priority: () => properties.priority,
        label: () => properties.label,
    });

    return renderElement(
        "button",
        "status-bar-button",
        omit(properties, "priority", "label"),
        [styles.item, styles.button, state.hover, state.focusInset, state.disabled],
        {
            type: "button",
            ref: (created: HTMLElement) => {
                element = created;
            },
        },
    );
}

/** Render the menu of the statuses that do not fit, at the end of the bar while any do not. */
export function StatusBarMenu(): JSX.Element {
    return (
        <OverflowMenu>
            <OverflowMenuTrigger
                size="sm"
                xstyle={[styles.item, styles.button, state.focusInset]}
            />
            <OverflowMenuContent align="end" side="top" />
        </OverflowMenu>
    );
}
