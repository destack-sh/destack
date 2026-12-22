import { field } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import { t } from "@destack/locale";
import { state } from "@destack/theme/state";
import * as style from "@destack/style";
import { surface } from "@destack/theme/surface";
import { media } from "@destack/style/media.stylex";
import {
    color,
    icon,
    motion,
    radius,
    shadow,
    size,
    space,
    stroke,
    weight,
} from "@destack/theme/tokens.stylex";
import { bar } from "../shell/bands.stylex.ts";
import { text } from "@destack/theme/text";
import {
    type Accessor,
    createContext,
    createEffect,
    createSignal,
    type JSX,
    merge,
    omit,
    onSettled,
    Show,
    untrack,
    useContext,
    useLocale,
} from "@destack/view";
import { CollectionBuilder } from "../collection/index.ts";
import { Icon } from "../icon/index.ts";
import {
    Overflow,
    OverflowContext,
    OverflowEntryContext,
    OverflowMenu,
    type OverflowProperties,
    useOverflowEntry,
} from "../overflow/index.ts";
import {
    type ElementProperties,
    type RenderEvent,
    type Render,
    renderElement,
} from "../render/index.ts";
import { Scroll, scrollFade, ORIENTATION } from "../position/index.ts";
import {
    TabsContext,
    TabsState,
    TabsItemContext,
    type TabsItemState,
    type TabsActivationMode,
    useTabs,
} from "./state.ts";
import { icons } from "../icon/icons.stylex.ts";
import { headerMarker } from "../header/marker.stylex.ts";
import { itemMarker } from "./tabs.stylex.ts";
import {
    type ComponentProperties,
    type RenderProperties,
    defineComponent,
} from "@destack/view/declare";
import { surfaces } from "@destack/theme/surface.stylex";

/** The activation of tabs that set none. */
const DEFAULTS: Required<Pick<TabsAttributes, "activationMode">> = {
    activationMode: "automatic",
};

/** A tab that only its icon fits, its close button and its words left out. */
const NARROW_QUERY = "@container tab (max-width: 4rem)";

/** Select the item of a tab with the focus. */
const FOCUSED = ":has([role=tab]:focus-visible)";

/** Select what a drag shows of a tab. */
const PREVIEW = ":is([data-slot=drag-preview] > *)";

/** Whether the nearest tab narrows and cuts its title. */
const TitleContext = createContext<Accessor<boolean>>(() => false);

/** The look and the sizing of the nearest tab list. */
const TabsListContext = createContext<{
    /** The look. */
    readonly variant: Accessor<TabsVariant>;
    /** How wide an item's tab is. */
    readonly sizing: Accessor<TabsSizing>;
    /** Whether the list stands, so a tab that comes now opens beside the others. */
    readonly isSettled: () => boolean;
}>({ variant: () => "default", sizing: () => "fit", isSettled: () => false });

/** The most width of a tab that is as wide as the others, 200 pixels, as page tabs have it. */
const FIXED_WIDTH = `calc(5 * ${size[3]})`;

/** The least width of a tab that is as wide as the others, 36 pixels, which fits its icon. */
const ICON_WIDTH = `calc(${size[2]} + ${space[1]})`;

/** The least width of a tab that shrinks, which fits its icon, its close button and a letter. */
const LEAST_WIDTH = `calc(2 * ${size[3]})`;

/** The most width of a tab that shrinks, some twenty letters, as browsers draw them. */
const MOST_WIDTH = `calc(7 * ${size[2]})`;

/** The fade of a tab that opens, at its full width so the row measures it once. */
const appear = style.keyframes({
    from: { opacity: 0 },
});

/** The styles of tabs and their elements. */
const styles = style.create({
    // stand as high as the rail's header on the shell's chrome, its ground showing through
    header: {
        boxSizing: "border-box",
        flexShrink: 0,
        blockSize: bar.height,
        // set its first button's glyph at the pane's inset, past the row's outdent
        paddingInlineStart: `calc(${space[1]} + ${space[2]} + ${space.rowInset} - (${size[1]} - ${icon.base}) / 2)`,
        paddingInlineEnd: space[2],
    },
    // join a header's row
    tabs: {
        display: {
            default: "flex",
            [style.when.ancestor("[data-slot=header]", headerMarker)]: "contents",
        },
        gap: space[2],
        minWidth: 0,
        maxWidth: "100%",
    },
    // clip the tabs that scroll to the ground's corners, their icons at the theme's size
    list: {
        [icons.size]: icon.base,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "safe center",
        width: "fit-content",
        maxWidth: "100%",
        overflow: "clip",
        color: color.mutedForeground,
    },
    content: {
        position: "relative",
        isolation: "isolate",
        display: "flex",
        flexGrow: 1,
        flexDirection: "inherit",
        alignItems: "inherit",
        justifyContent: "inherit",
        flexWrap: "inherit",
        minWidth: 0,
        minHeight: 0,
    },
    // show every tab where those that do not fit hide
    whole: {
        overflow: "visible",
        alignSelf: "stretch",
        flexShrink: 0,
        maxWidth: "none",
    },
    // stand off the buttons beside it in a row, as far as its tabs stand apart
    bare: {
        marginInline: space[1],
    },
    // add space between the buttons and the first tab
    bareCard: {
        marginInlineStart: { default: 0, ":not(:first-child)": space[3] },
    },
    // narrow with the room, down to the tabs' least widths
    narrow: {
        flexShrink: 1,
        minWidth: 0,
    },
    // take the room its tabs ask for, and less when there is less
    sharing: {
        justifyContent: "flex-start",
    },
    // narrow a tab from the width of its words, at most a few of them
    shrink: {
        flexGrow: 0,
        flexShrink: 1,
        flexBasis: "auto",
        display: "inline-grid",
        gridAutoFlow: "column",
        // ask for no more than the rest of it needs, and at most for its words too
        gridTemplateColumns: "minmax(0, 1fr)",
        gridAutoColumns: "auto",
        minWidth: LEAST_WIDTH,
        maxWidth: MOST_WIDTH,
        overflow: "hidden",
    },
    // share the room evenly, down to the icon alone
    fixed: {
        flexGrow: 0,
        flexShrink: 1,
        // ask for the width itself, as the tab's containment hides its words from the list
        width: FIXED_WIDTH,
        minWidth: ICON_WIDTH,
        containerType: "inline-size",
        containerName: "tab",
    },
    // fade in a tab that opens beside others
    opening: {
        animationName: appear,
        animationDuration: motion.durationShort,
        animationTimingFunction: motion.easingStandard,
    },
    // narrow a tab without an item from the width of its words, as an item narrows
    alone: {
        flexGrow: 0,
        flexShrink: 1,
        flexBasis: "auto",
        minWidth: 0,
    },
    // take the width of a vertical list, whatever the words
    stretch: {
        display: "grid",
        gridAutoFlow: "column",
        gridTemplateColumns: "minmax(0, 1fr)",
        gridAutoColumns: "auto",
        flexShrink: 0,
        minWidth: 0,
        containerType: "inline-size",
        containerName: "tab",
    },
    // show an icon alone in a narrow list
    icon: {
        // move the words out of view
        gap: { default: space[2], [NARROW_QUERY]: space[6] },
    },
    iconClose: {
        display: { default: "inline-flex", [NARROW_QUERY]: "none" },
    },
    // set the words in a pill's middle, at its start once they do not fit
    middle: {
        justifyContent: "safe center",
    },
    // hide what does not fit, the room at the end the title's, which cuts its words
    cut: {
        justifyContent: "flex-start",
        minWidth: 0,
        paddingInlineEnd: 0,
        overflow: "hidden",
    },
    // make the end padding equal to the start padding
    cutCard: {
        paddingInlineEnd: `calc(${space[4]} - ${space[2]})`,
    },
    title: {
        minWidth: 0,
        whiteSpace: "nowrap",
    },
    // cut the words softly where they end in less room, in their own direction
    titleCut: {
        overflow: "hidden",
        paddingInlineEnd: space[2],
        maskImage: {
            default: `linear-gradient(to right, black calc(100% - ${space[2]}), transparent)`,
            ":dir(rtl)": `linear-gradient(to left, black calc(100% - ${space[2]}), transparent)`,
            [media.forcedColors]: "none",
        },
    },
    item: {
        position: "relative",
        zIndex: 1,
        display: "inline-flex",
        alignItems: "center",
        borderWidth: stroke.border,
        borderColor: "transparent",
        borderRadius: radius[3],
        // ring the whole tab where its trigger has the focus
        outlineStyle: { default: "none", [FOCUSED]: "solid" },
        outlineWidth: stroke.ring,
        outlineOffset: `calc(-1 * ${stroke.ring})`,
        outlineColor: color.ring,
        // stand out from what a drag takes it over
        backgroundColor: { default: null, [PREVIEW]: color.card },
        boxShadow: { default: null, [PREVIEW]: shadow.raised },
        // be as wide as the tab that is dragged
        width: { default: null, [PREVIEW]: "100%" },
    },
    // fit inside its item's border
    inside: {
        height: `calc(${size[2]} - 2 * ${stroke.border})`,
        borderWidth: 0,
        outlineStyle: "none",
    },
    close: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        width: `calc(${size[1]} - ${space[1]})`,
        height: `calc(${size[1]} - ${space[1]})`,
        marginInlineEnd: space[1],
        padding: 0,
        borderWidth: 0,
        borderRadius: radius[2],
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.hover },
        },
        color: "inherit",
        cursor: "pointer",
    },
    // put one in the place of the other
    closeFace: {
        display: "inline-flex",
        gridArea: "1 / 1",
    },
    closeFaces: {
        display: "inline-grid",
        placeItems: "center",
    },
    // show the cross on the selected tab, under the pointer or the focus
    cross: {
        opacity: {
            default: 0,
            [style.when.ancestor(":is([data-active])", itemMarker)]: 1,
            [style.when.ancestor(":has(:focus-visible)", itemMarker)]: 1,
            [style.when.ancestor(":hover", itemMarker)]: { default: null, [media.hover]: 1 },
        },
    },
    // show what is there at rest until the pointer or the focus comes
    rest: {
        opacity: {
            default: 1,
            [style.when.ancestor(":has(:focus-visible)", itemMarker)]: 0,
            [style.when.ancestor(":hover", itemMarker)]: { default: null, [media.hover]: 0 },
        },
    },
    // show the cross in place of what is there at rest only then
    over: {
        opacity: {
            default: 0,
            [style.when.ancestor(":has(:focus-visible)", itemMarker)]: 1,
            [style.when.ancestor(":hover", itemMarker)]: { default: null, [media.hover]: 1 },
        },
    },
    // leave the room after it to what is beside it
    beside: {
        paddingInlineEnd: space[1],
    },
    trigger: {
        position: "relative",
        zIndex: 1,
        display: "inline-flex",
        alignItems: "center",
        gap: space[2],
        height: size[2],
        paddingInline: space.controlBase,
        borderWidth: stroke.border,
        borderColor: "transparent",
        borderRadius: radius[3],
        fontWeight: weight.medium,
        color: { default: "inherit", ":hover": { default: null, [media.hover]: color.foreground } },
        whiteSpace: "nowrap",
        cursor: "pointer",
        transitionProperty: "color, background-color, box-shadow",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    selected: {
        forcedColorAdjust: { default: null, [media.forcedColors]: "none" },
        color: { default: color.foreground, [media.forcedColors]: "HighlightText" },
    },
    panel: {
        flex: 1,
    },
    // stack the panels in one cell, so the tallest sets the size
    panels: {
        display: "grid",
        flex: 1,
    },
    // lay a stacked panel's parts in a column, so one can fill the height
    stacked: {
        display: "flex",
        flexDirection: "column",
        gridArea: "1 / 1",
        minWidth: 0,
    },
    // keep a stacked panel's size while another tab shows
    concealed: {
        visibility: "hidden",
    },
});

/** The ground of each variant's list. */
const variants = style.create({
    default: {},
    // stand on the ground around it, the panels' edge running along its floor
    line: {
        alignSelf: "stretch",
        width: "auto",
        justifyContent: "flex-start",
        paddingInline: space[2],
    },
    // stand on the ground around it, the panels' edge running along its floor
    card: {
        alignSelf: "stretch",
        alignItems: "center",
        width: "auto",
        justifyContent: "flex-start",
    },
    subtle: {},
});

/** The room around each variant's tabs. */
const contents = style.create({
    default: {
        padding: stroke.ring,
    },
    // run as tall as the strip, so the selected tab's line lies on the panels' edge
    line: {
        alignSelf: "stretch",
        gap: space[1],
    },
    // run as tall as the strip, so the selected tab reaches the panel below
    card: {
        alignSelf: "stretch",
        borderInlineStartWidth: stroke.border,
        borderInlineStartStyle: "solid",
        borderInlineStartColor: color.border,
    },
    subtle: {
        gap: space[1],
    },
});

/** The look of each variant's tabs. */
const looks = style.create({
    // nest each tab's corners inside the track's
    default: {
        borderRadius: radius[2],
    },
    // muted until selected or under the pointer, over the panels' edge at its foot
    line: {
        position: "relative",
        alignSelf: "stretch",
        marginBlockEnd: `calc(-1 * ${stroke.border})`,
        color: {
            default: color.mutedForeground,
            ":is([data-active])": color.foreground,
            ":hover": { default: null, [media.hover]: color.foreground },
        },
    },
    // fill the strip's height, a line after each
    card: {
        alignSelf: "stretch",
        marginBlockEnd: `calc(-1 * ${stroke.border})`,
        // center the words on the strip
        paddingBlockEnd: stroke.border,
        borderBlockWidth: 0,
        borderInlineStartWidth: 0,
        borderInlineEndColor: color.border,
        borderRadius: 0,
        backgroundColor: {
            default: null,
            ":hover": { default: null, [media.hover]: color.hover },
        },
    },
    // a pill each, filled under the pointer, as a toolbar's toggles are
    subtle: {
        position: "relative",
        borderRadius: radius.full,
        color: { default: color.mutedForeground, ":is([data-active])": color.foreground },
        backgroundColor: {
            default: null,
            ":hover": { default: null, [media.hover]: color.hover },
        },
    },
});

/** The words of each variant's tabs. */
const words = style.create({
    // fit inside the track's room, so the whole track stands a control tall
    default: {
        height: `calc(${size[2]} - 2 * ${stroke.ring})`,
        borderRadius: radius[2],
    },
    // stand a chrome row tall, filled under the pointer, as a sidebar's rows are
    line: {
        height: size.row,
        paddingInline: space[2],
        borderRadius: radius[2],
        fontWeight: weight.regular,
        backgroundColor: {
            default: null,
            ":hover": { default: null, [media.hover]: color.hover },
        },
    },
    // stand a step shorter than a control, so a bar's tabs keep air above and below
    card: {
        height: `calc(${size[2]} - ${space[1]} - 2 * ${stroke.border})`,
        paddingInline: space[4],
        fontWeight: weight.regular,
    },
    // stand a chrome row tall, as a sidebar's rows do
    subtle: {
        height: size.row,
        paddingInline: space[2],
        fontWeight: weight.regular,
    },
});

/** The variants whose close button lies over the end of its tab, taking no room of its own. */
const OVERLAID: ReadonlySet<TabsVariant> = new Set(["card", "subtle"]);

/** The mask fading the end of a tab's words under its close button. */
const CLOSE_MASK = `black calc(100% - ${size[1]} - ${space[1]}), transparent calc(100% - ${size[1]} + ${space[1]})`;

/** The styles of a tab whose close button lies over its end. */
const overlays = style.create({
    // show the button under the pointer or the focus where a pointer hovers
    close: {
        position: "absolute",
        zIndex: 2,
        insetInlineEnd: 0,
        opacity: {
            default: null,
            [media.hover]: {
                default: 0,
                [style.when.ancestor(":is(:hover, :has(:focus-visible))", itemMarker)]: 1,
            },
        },
        pointerEvents: {
            default: null,
            [media.hover]: {
                default: "none",
                [style.when.ancestor(":hover", itemMarker)]: "auto",
            },
        },
    },
    // inset the close button from the end of the tab
    closeCard: {
        insetInlineEnd: space[2],
    },
    // always show the close button of the selected tab
    closeSelected: {
        opacity: 1,
        pointerEvents: "auto",
    },
    // add padding for the close button
    wordsCard: {
        paddingInlineEnd: `calc(${size[1]} + ${space[2]})`,
    },
    // leave the button room of its own on a touch screen
    words: {
        paddingInlineEnd: { default: size[1], [media.hover]: space[2] },
    },
    // fade the words under the button
    fade: {
        maskImage: {
            default: null,
            [media.hover]: {
                default: null,
                [style.when.ancestor(":is(:hover, :has(:focus-visible))", itemMarker)]: {
                    default: `linear-gradient(to right, ${CLOSE_MASK})`,
                    ":dir(rtl)": `linear-gradient(to left, ${CLOSE_MASK})`,
                },
            },
        },
    },
});

/** The mark of each variant's selected tab: a ground of its own, a line, or both. */
const marks = style.create({
    default: {},
    line: {
        zIndex: 1,
        backgroundColor: { default: null, [media.forcedColors]: "Highlight" },
        borderRadius: 0,
        boxShadow: {
            default: `inset 0 calc(-1 * ${stroke.ring}) 0 ${color.foreground}`,
            ":is([data-orientation=vertical])": `inset ${stroke.ring} 0 0 ${color.foreground}`,
            ":is([data-orientation=vertical]:dir(rtl))": `inset calc(-1 * ${stroke.ring}) 0 0 ${color.foreground}`,
        },
    },
    // the ground of the panels below, covering their edge at its foot
    card: {
        zIndex: 1,
        backgroundColor: {
            default: surfaces.ground,
            ":hover": { default: null, [media.hover]: surfaces.ground },
            [media.forcedColors]: "Highlight",
        },
    },
    subtle: {
        backgroundColor: { default: color.selected, [media.forcedColors]: "Highlight" },
    },
});

/** Read the styles of a variant's ground: a recessed track by default. */
function groundOf(variant: TabsVariant): style.Styles {
    return [variant === "default" && surface.track, variants[variant]];
}

/** Read the styles of a variant's selected mark: a lifted segment by default, a page for a card. */
function markOf(variant: TabsVariant): style.Styles {
    return [
        variant === "default" && surface.segment,
        variant === "card" && surface.page,
        marks[variant],
    ];
}

/** The direction of each orientation's list above or beside the panels. */
const orientations = style.create({
    horizontal: { flexDirection: "column" },
    vertical: { flexDirection: "row", gap: space[4] },
});

/** The direction of each orientation's tabs within the list. */
const lists = style.create({
    horizontal: { flexDirection: "row" },
    vertical: {
        flexDirection: "column",
        alignItems: "stretch",
        alignSelf: "flex-start",
        justifyContent: "flex-start",
        maxHeight: "100%",
    },
});

/** The scrolling of tabs that do not fit, the sides with more past them faded. */
const scrolls = style.create({
    horizontal: {
        overflowX: "auto",
        scrollbarWidth: "none",
        scrollPaddingInline: space[6],
    },
    vertical: { overflowY: "auto", overscrollBehavior: "contain" },
});

/** The look of a tab list: on a ground, underlined, attached to the panel, or filled lightly. */
export type TabsVariant = keyof typeof variants;

/** How wide an item's tab is: its words, narrowing with the room, or as the others, narrowing. */
export type TabsSizing = "fit" | "shrink" | "fixed";

/** Return the StyleX styles of a variant's ground, such as for a row with more than its tabs. */
export function tabsListVariants(options: {
    /** The look, tabs on a muted ground by default. */
    readonly variant?: TabsVariant;
}): style.Styles {
    return groundOf(options.variant ?? "default");
}

/** The room and alignment of each orientation's tabs: sharing the row, or set at their start. */
const triggers = style.create({
    horizontal: { flex: 1, justifyContent: "center" },
    vertical: { flexGrow: 1, flexShrink: 0, justifyContent: "flex-start" },
});

/** The properties of a tabs root, the native element's attributes included. */
export interface TabsAttributes extends Omit<
    JSX.HTMLAttributes<HTMLDivElement>,
    "class" | "onClose"
> {
    /** The selected tab's value, which makes the selection controlled. */
    readonly value?: string;
    /** The tab selected at first when the selection is uncontrolled. */
    readonly defaultValue?: string;
    /** Handle another tab being selected. */
    readonly onValueChange?: (value: string) => void;
    /** Read the object a tab stands for, which actions on its type take, absent for none. */
    readonly reference?: ((value: string) => ObjectReference | undefined) | undefined;
    /** Handle a person moving a tab by an action, its promise settled once rendered. */
    readonly onMove?: (value: string, index: number) => unknown;
    /** Handle a person opening the tab closed last again. */
    readonly onReopen?: (() => void) | undefined;
    /** What the ids of the tabs and panels start with, one of their own by default. */
    readonly idPrefix?: string;
    /** Handle a person closing a tab, its promise settled once its owner removes it. */
    readonly onClose?: (value: string) => unknown;
    /** Whether focusing a tab selects it or Enter and Space do, automatic by default. */
    readonly activationMode?: TabsActivationMode;
    /** The state the parts share, one of the root's own from these properties by default. */
    readonly state?: TabsState;
    /** The StyleX styles applied after the root's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
}

/** The properties of an element of a set of tabs, the native element's attributes included. */
export type TabsElementProperties<Attributes> = Omit<Attributes, "class"> & ElementProperties;

/** The properties of a tab or a tab's panel. */
export type TabsValueProperties<Attributes> = TabsElementProperties<Omit<Attributes, "value">> & {
    /** The value the tab and its panel stand for. */
    readonly value: string;
};

/** The properties people change in tabs's controls and inspector. */
const TABS_PROPERTIES = {
    orientation: ORIENTATION.described(t`Whether the tabs lie in a row or a column.`).default(
        "horizontal",
    ),
};

/** Track the selected tab of a list of tabs and their panels. */
export const Tabs = defineComponent({
    name: "tabs",
    properties: TABS_PROPERTIES,
    render(properties: RenderProperties<TabsAttributes, typeof TABS_PROPERTIES>): JSX.Element {
        // share one set of tabs with the list, tabs and panels
        const tabs = merge(DEFAULTS, properties);
        const locale = useLocale();
        const rest = omit(
            tabs,
            "value",
            "defaultValue",
            "onValueChange",
            "onClose",
            "onMove",
            "reference",
            "onReopen",
            "idPrefix",
            "orientation",
            "activationMode",
            "state",
        );
        const strip = untrack(() => properties.state) ?? new TabsState(tabs);

        return (
            <TabsContext value={strip}>
                {renderElement(
                    "div",
                    "tabs",
                    rest,
                    () => [styles.tabs, orientations[strip.properties.orientation]],
                    {
                        get "data-orientation"() {
                            return strip.properties.orientation;
                        },
                        ref: TabsState.handlers(
                            () => strip,
                            () => locale().direction,
                            (value) => strip.properties.reference?.(value),
                        ),
                    },
                )}
            </TabsContext>
        );
    },
});

/** The properties of a tab list, the native element's attributes included. */
export type TabsListAttributes = TabsElementProperties<JSX.HTMLAttributes<HTMLDivElement>>;

/** The properties people change in a tab list's controls and inspector. */
const TABS_LIST_PROPERTIES = {
    variant: field
        .enum({
            default: {
                title: t.context("option")`Default`,
                description: t`Tabs on a track, the shown one raised.`,
            },
            line: {
                title: t.context("option")`Line`,
                description: t`Tabs over a rule, the shown one underlined.`,
            },
            card: {
                title: t.context("option")`Card`,
                description: t`Tabs in a strip over their panels, the shown one filled.`,
            },
            subtle: {
                title: t.context("option")`Subtle`,
                description: t`Quiet tabs, the shown one filled.`,
            },
        })
        .labeled(t.context("label")`variant`)
        .described(t`How the tabs set the shown one apart.`)
        .default("default"),
    sizing: field
        .enum({
            fit: {
                title: t.context("option")`Fit`,
                description: t`Each tab as wide as its label.`,
            },
            shrink: {
                title: t.context("option")`Shrink`,
                description: t`Tabs narrow to fit their list, their labels cut short.`,
            },
            fixed: {
                title: t.context("option")`Fixed`,
                description: t`Every tab as wide as the others.`,
            },
        })
        .labeled(t.context("label")`sizing`)
        .described(t`How wide each tab is.`)
        .default("fit"),
};

/** Render the tab list, which arrow keys, Home and End move through. */
export const TabsList = defineComponent({
    name: "tabsList",
    properties: TABS_LIST_PROPERTIES,
    render(
        properties: RenderProperties<TabsListAttributes, typeof TABS_LIST_PROPERTIES>,
    ): JSX.Element {
        // move the focus among the list's tabs, selecting them when activation is automatic
        const strip = useTabs();
        const locale = useLocale();
        let element: HTMLElement | undefined;
        const move = (event: KeyboardEvent) => {
            // leave keys with modifiers to the actions
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
                return;
            }
            const target = strip.list.focus.move(event, locale().direction);
            if (target !== undefined && strip.properties.activationMode === "automatic") {
                strip.select(target);
            }
        };

        // bring the selected tab into view
        createEffect(
            () => {
                const value = strip.value();

                return value === undefined ? undefined : strip.element(value);
            },
            (selected) => {
                if (selected !== undefined && element !== undefined) {
                    Scroll.reveal(element, selected);
                }
            },
        );

        // show every tab in an overflow, else mark the sides it scrolls to
        const isWhole = useContext(OverflowContext) !== null;
        createEffect(
            () => strip.list.items.items().length,
            () => (element === undefined || isWhole ? undefined : Scroll.follow(element)),
        );

        // share the look with the tabs
        const variant = (): TabsVariant => properties.variant;
        const sizing = (): TabsSizing => properties.sizing;

        // tell the tabs of its first render from those opened later
        let isSettled = false;
        onSettled(() => {
            isSettled = true;
        });

        // leave the ground to a row of more than tabs
        const isBare = (): boolean => isWhole && OVERLAID.has(variant());

        return (
            <TabsListContext value={{ variant, sizing, isSettled: () => isSettled }}>
                {renderElement(
                    "div",
                    "tabs-list",
                    omit(properties, "variant", "sizing", "children"),
                    () => [
                        styles.list,
                        isBare()
                            ? [styles.bare, variant() === "card" && styles.bareCard]
                            : groundOf(variant()),
                        lists[strip.properties.orientation],
                        isWhole && styles.whole,
                        sizing() !== "fit" && styles.narrow,
                        sizing() === "fixed" && styles.sharing,
                    ],
                    {
                        role: "tablist",
                        get children() {
                            return (
                                <div
                                    role="presentation"
                                    ref={(created) => {
                                        element = created;
                                        strip.setElement(created);
                                    }}
                                    {...style.attributes([
                                        styles.content,
                                        contents[variant()],
                                        !isWhole && [
                                            scrolls[strip.properties.orientation],
                                            scrollFade.sides,
                                        ],
                                    ])}
                                >
                                    {properties.children}
                                </div>
                            );
                        },
                        get "data-variant"() {
                            return variant();
                        },
                        get "data-orientation"() {
                            return strip.properties.orientation;
                        },
                        get "aria-orientation"() {
                            return strip.properties.orientation;
                        },
                        onKeyDown: move,
                        onFocusIn: (event) => {
                            if (element !== undefined && event.target instanceof HTMLElement) {
                                Scroll.reveal(element, event.target);
                            }
                        },
                        onFocusOut: (event) => strip.list.focus.focusOut(event),
                    },
                )}
            </TabsListContext>
        );
    },
});

/** The properties of a tab, the native button's attributes included. */
export type TabsTriggerAttributes = TabsElementProperties<
    Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "value" | "disabled">
> & {
    /** The value the tab and its panel stand for, its item's in an item. */
    readonly value?: string;
    /** Render another element with the tab's attributes, the native button by default. */
    readonly render?: Render;
};

/** The properties of a tab with what is beside it, the native element's attributes included. */
export type TabsItemProperties = TabsValueProperties<JSX.HTMLAttributes<HTMLDivElement>>;

/** Render a tab and what is beside it, such as its close button. */
export function TabsItem(properties: TabsItemProperties): JSX.Element {
    // wrap one tab
    const strip = useTabs();
    const { variant, sizing, isSettled } = useContext(TabsListContext);
    const [isOpening, setOpening] = createSignal(isSettled());
    const value = untrack(() => properties.value);
    const closes = new CollectionBuilder<symbol>();
    let element: HTMLElement | undefined;
    const around = useContext(OverflowEntryContext);
    const entry = useOverflowEntry({ kind: "item", element: () => element }) ?? around;
    const item: TabsItemState = {
        value,
        element: () => element,
        isClosable: () => closes.size() > 0,
        addClose: () => void closes.add(Symbol("close")),
        isHidden: () => entry?.isHidden() === true,
    };
    strip.items.add(item);
    const isSelected = (): boolean => strip.value() === value;

    return (
        <TabsItemContext value={item}>
            <OverflowEntryContext value={entry}>
                {renderElement(
                    "div",
                    "tabs-item",
                    omit(properties, "value"),
                    () => [
                        itemMarker,
                        styles.item,
                        looks[variant()],
                        sizing() !== "fit" && [
                            strip.properties.orientation === "vertical"
                                ? styles.stretch
                                : [
                                      styles.shrink,
                                      sizing() === "fixed" && styles.fixed,
                                      isOpening() && styles.opening,
                                  ],
                        ],
                        isSelected() && [styles.selected, markOf(variant())],
                    ],
                    {
                        role: "presentation",
                        "data-tab": value,
                        get "data-active"() {
                            return isSelected() ? "" : undefined;
                        },
                        get "data-orientation"() {
                            return strip.properties.orientation;
                        },
                        ref: (created) => {
                            element = created;
                        },
                        onAnimationEnd: (event) => {
                            // stop once it has appeared, so a tab that moves fades in only once
                            if (event.target === event.currentTarget) {
                                setOpening(false);
                            }
                        },
                        onMouseDown: (event) => {
                            // close by the middle button in place of the browser's scrolling
                            if (event.button === 1 && untrack(item.isClosable)) {
                                event.preventDefault();
                            }
                        },
                        onAuxClick: (event) => {
                            if (event.button === 1) {
                                strip.close(value);
                            }
                        },
                    },
                )}
            </OverflowEntryContext>
        </TabsItemContext>
    );
}

/** Render the button that closes the tab of its item, its content what it shows at rest. */
export function TabsClose(
    properties: TabsElementProperties<JSX.ButtonHTMLAttributes<HTMLButtonElement>>,
): JSX.Element {
    // close the tab around it
    const strip = useTabs();
    const locale = useLocale();
    const item = useContext(TabsItemContext);
    if (item === null) {
        throw new TypeError("a tab's close button needs a tab's item around it");
    }
    item.addClose();
    const { variant } = useContext(TabsListContext);
    const rest = omit(properties, "children");

    return renderElement(
        "button",
        "tabs-close",
        rest,
        () => [
            state.focusInset,
            state.touch,
            styles.close,
            styles.iconClose,
            OVERLAID.has(variant()) && overlays.close,
            variant() === "card" && [
                overlays.closeCard,
                strip.value() === item.value && overlays.closeSelected,
            ],
        ],
        {
            type: "button" as const,
            tabindex: -1,
            get "aria-label"() {
                return locale().render(t.context("action")`Close`);
            },
            get "aria-describedby"() {
                return strip.tabId(item.value);
            },
            onClick: () => strip.close(item.value),
            get children() {
                // show the cross in place of what is there at rest
                return "children" in properties ? (
                    <span {...style.attributes([styles.closeFaces])}>
                        <span {...style.attributes([styles.closeFace, styles.rest])}>
                            {properties.children}
                        </span>
                        <span {...style.attributes([styles.closeFace, styles.over])}>
                            <Icon icon="x" />
                        </span>
                    </span>
                ) : (
                    <span {...style.attributes([styles.closeFace, styles.cross])}>
                        <Icon icon="x" />
                    </span>
                );
            },
        },
    );
}

/** The properties people change in a tab's controls and inspector. */
const TABS_TRIGGER_PROPERTIES = {
    disabled: field
        .boolean()
        .labeled(t.context("label")`disabled`)
        .described(t`Refuses the focus and presses where the tab cannot show now.`)
        .default(false),
};

/** Render a tab that selects its panel on click, or on focus when activation is automatic. */
export const TabsTrigger = defineComponent({
    name: "tabsTrigger",
    properties: TABS_TRIGGER_PROPERTIES,
    render(
        properties: RenderProperties<TabsTriggerAttributes, typeof TABS_TRIGGER_PROPERTIES>,
    ): JSX.Element {
        // take its own value, or its item's
        const strip = useTabs();
        const { variant, sizing } = useContext(TabsListContext);
        const item = useContext(TabsItemContext);
        const value = untrack(() => properties.value) ?? item?.value;
        if (value === undefined) {
            throw new TypeError("a tab is invalid: has neither a value nor an item around it");
        }

        // join the tabs and read whether this one is selected
        let element: HTMLElement | undefined;
        const entry = useOverflowEntry({ kind: "item", element: () => element });
        strip.list.add({
            key: value,
            text: () => value,
            isDisabled: () =>
                properties.disabled || entry?.isHidden() === true || item?.isHidden() === true,
            element: () => element,
        });
        const rest = omit(properties, "value");
        const isSelected = (): boolean => strip.value() === value;
        const isCut = (): boolean => sizing() !== "fit";

        return (
            <TitleContext value={isCut}>
                {renderElement(
                    "button",
                    "tabs-trigger",
                    rest,
                    () => [
                        text.chrome,
                        state.focusInset,
                        state.disabled,
                        styles.trigger,
                        triggers[strip.properties.orientation],
                        item === null ? looks[variant()] : styles.inside,
                        words[variant()],
                        item?.isClosable() === true &&
                            (OVERLAID.has(variant())
                                ? variant() !== "card" && [overlays.words, overlays.fade]
                                : styles.beside),
                        item === null &&
                            isCut() &&
                            strip.properties.orientation === "horizontal" && [
                                styles.alone,
                                sizing() === "fixed" && styles.fixed,
                            ],
                        isCut() &&
                            (strip.properties.orientation === "vertical" || sizing() === "fixed"
                                ? [styles.cut, styles.icon]
                                : styles.cut),
                        variant() === "card" && [
                            isCut() && styles.cutCard,
                            item?.isClosable() === true && overlays.wordsCard,
                        ],
                        variant() === "subtle" && styles.middle,
                        isSelected() && [
                            item === null && styles.selected,
                            item === null && markOf(variant()),
                        ],
                    ],
                    {
                        type: "button" as const,
                        role: "tab" as const,
                        get id() {
                            return strip.tabId(value);
                        },
                        get "aria-controls"() {
                            return strip.panelId(value);
                        },
                        get "aria-selected"() {
                            return isSelected() ? "true" : "false";
                        },
                        get "aria-keyshortcuts"() {
                            return item?.isClosable() === true ? "Delete" : undefined;
                        },
                        get tabindex() {
                            return strip.list.focus.isActive(value) ? 0 : -1;
                        },
                        ref: (target: HTMLElement) => {
                            element = target;
                        },
                        get "data-active"() {
                            return isSelected() ? "" : undefined;
                        },
                        get "data-value"() {
                            return value;
                        },
                        get "data-orientation"() {
                            return strip.properties.orientation;
                        },
                        onClick: () => strip.select(value),
                        onFocus: () => strip.list.focus.enter(value),
                        onKeyDown: (event: RenderEvent<KeyboardEvent>) => {
                            if (event.key === "Delete") {
                                strip.close(value);
                            }
                        },
                    },
                )}
            </TitleContext>
        );
    },
});

/** Render a header of tabs on the shell's chrome, those that do not fit in its menu. */
export function TabsHeader(properties: OverflowProperties): JSX.Element {
    return (
        <Overflow
            {...omit(properties, "children", "xstyle")}
            xstyle={[groundOf("card"), styles.header, properties.xstyle]}
        >
            {properties.children}
            <OverflowMenu />
        </Overflow>
    );
}

/** Render the words of a tab, cut in their own direction where the tab narrows. */
export function TabsTitle(
    properties: TabsElementProperties<JSX.HTMLAttributes<HTMLSpanElement>>,
): JSX.Element {
    const isCut = useContext(TitleContext);

    return renderElement(
        "span",
        "tabs-title",
        properties,
        () => [styles.title, isCut() && styles.titleCut],
        {
            dir: "auto",
        },
    );
}

/** Whether the panels around are stacked in tab panels, which keep them all. */
const TabsPanelsContext = createContext(false);

/** Render tab panels in one cell, each kept while hidden, so the tabs keep the tallest size. */
export function TabsPanels(
    properties: TabsElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return (
        <TabsPanelsContext value={true}>
            {renderElement("div", "tabs-panels", properties, [styles.panels])}
        </TabsPanelsContext>
    );
}

/** Render the panel of a tab, hidden while another tab is selected, and empty unless stacked. */
export function TabsContent(
    properties: TabsValueProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    // read whether its tab is selected, and whether its panel stays while hidden
    const strip = useTabs();
    const isStacked = useContext(TabsPanelsContext);
    const rest = omit(properties, "value", "children");
    const isSelected = () => strip.value() === properties.value;

    // focus a stacked panel's autofocus field as its tab is chosen, as a dialog does on open
    let element: HTMLElement | undefined;
    createEffect(isSelected, (isShown, wasShown) => {
        if (isStacked && isShown && wasShown === false) {
            element?.querySelector<HTMLElement>("[autofocus]")?.focus({ preventScroll: true });
        }
    });

    return renderElement(
        "div",
        "tabs-content",
        rest,
        () => [
            state.focus,
            styles.panel,
            isStacked && styles.stacked,
            isStacked && !isSelected() && styles.concealed,
        ],
        {
            ref: (created: HTMLElement) => (element = created),
            role: "tabpanel" as const,
            get id() {
                return strip.panelId(properties.value);
            },
            get "aria-labelledby"() {
                return strip.tabId(properties.value);
            },
            tabindex: 0,
            // hide a stacked panel by its style, which keeps its size, else by the attribute
            get hidden() {
                return !isStacked && !isSelected();
            },
            get "data-hidden"() {
                return isSelected() ? undefined : "";
            },
            // render the content while its tab is selected, or always when stacked
            get children() {
                return <Show when={isStacked || isSelected()}>{properties.children}</Show>;
            },
            get "data-orientation"() {
                return strip.properties.orientation;
            },
        },
    );
}

/** The properties of tabs, its native attributes included. */
export type TabsProperties = ComponentProperties<typeof Tabs>;

/** The properties of a tab list, its native attributes included. */
export type TabsListProperties = ComponentProperties<typeof TabsList>;

/** The properties of a tab, its native attributes included. */
export type TabsTriggerProperties = ComponentProperties<typeof TabsTrigger>;
