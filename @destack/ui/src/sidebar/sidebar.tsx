import { field } from "@destack/object";
import { state } from "@destack/theme/state";
import type { Environment } from "@destack/environment";
import { Icon } from "@destack/ui/icon";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import {
    color,
    motion,
    icon,
    radius,
    shadow,
    size,
    space,
    stroke,
    weight,
    width,
} from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    type Accessor,
    createContext,
    createControllableSignal,
    createSignal,
    createUniqueId,
    type JSX,
    merge,
    omit,
    onCleanup,
    onSettled,
    Boundary,
    type Setter,
    Show,
    untrack,
    useActions,
    useContext,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { BoundaryFailure } from "../boundary/index.ts";
import { CollectionBuilder } from "../collection/index.ts";
import { Hover, Move } from "../interaction/index.ts";
import {
    type ElementProperties,
    type RenderEvent,
    mergeProperties,
    type Render,
    renderElement,
} from "../render/index.ts";
import { Button, type ButtonProperties } from "../button/index.ts";
import { toggleInspector, toggleSidebar } from "./actions.ts";
import { ActionButton, type ActionButtonProperties } from "../action/index.ts";
import type { ActionInputs } from "@destack/object";
import { Input, type InputProperties } from "../input/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { entryMarker } from "./marker.stylex.ts";
import { Sheet, SheetContent, SheetTitle } from "../sheet/index.ts";
import { Skeleton } from "../skeleton/index.ts";
import { OpenChange, type OpenReason } from "../layer/index.ts";
import { Tooltip, TooltipContent, TooltipState } from "../tooltip/index.ts";
import { visuallyHiddenStyle } from "../visually-hidden/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The 32-bit FNV-1a offset basis, which starts each skeleton row's hash. */
const FNV_OFFSET = 2_166_136_261;

/** The 32-bit FNV-1a prime, which mixes each character into the hash. */
const FNV_PRIME = 16_777_619;

/** The narrowest a dragged sidebar gets in pixels, 13rem, wide enough to read a project's name. */
const MIN_WIDTH = 208;

/** The widest a dragged sidebar gets in pixels, 25rem, which leaves the page most of the screen. */
const MAX_WIDTH = 400;

/** The viewports where the sidebar opens as a sheet: the theme's narrow screens. */
const MOBILE_QUERY = media.maxMd.slice("@media ".length);

/** The widths of a sidebar by its placement, as the theme sets them. */
const widths = style.create({
    navigation: { width: width.sidebar },
    inspector: { width: width.inspector },
});

/** The sidebar state of the nearest provider, null outside one. */
const SidebarContext = createContext<SidebarState | null>(null);

/** The group that a group label labels. */
interface SidebarGroupControl {
    /** The id of its label. */
    readonly label: string;
    /** Its rendered labels. */
    readonly labels: CollectionBuilder<string>;
}

/** The group around a group label, or undefined outside a group. */
const SidebarGroupContext = createContext<SidebarGroupControl | null>(null);

/** The height of the app: its host's size container, else the small viewport. */
const VIEWPORT_HEIGHT = "100cqh";

/** The selector of a sidebar that holds the main content inset beside it. */
const INSET_SIDEBAR = ':is([data-slot="sidebar"][data-variant="inset"])';

/** The styles of a sidebar and its elements. */
const styles = style.create({
    // take the sidebar's color around an inset card, so the card stands on it
    wrapper: {
        display: "flex",
        minHeight: VIEWPORT_HEIGHT,
        width: "100%",
        backgroundColor: { default: null, [style.when.descendant(INSET_SIDEBAR)]: color.sidebar },
    },
    // leave the scrolling to what is inside, as tall as the app
    contained: {
        height: VIEWPORT_HEIGHT,
        overflow: "hidden",
    },
    // leave narrow screens to the sheet before any script runs, as a server render cannot measure
    collapsing: {
        display: { default: "flex", [media.maxMd]: "none" },
    },
    sidebar: {
        position: "sticky",
        top: 0,
        display: "flex",
        flexDirection: "column",
        flexShrink: 0,
        height: VIEWPORT_HEIGHT,
        overflow: "hidden",
        backgroundColor: color.sidebar,
        color: color.foreground,
        transitionProperty: "width",
        transitionDuration: motion.durationMedium,
        transitionTimingFunction: motion.easingStandard,
    },
    left: {
        borderInlineEndStyle: "solid",
        borderInlineEndWidth: stroke.border,
        borderInlineEndColor: color.border,
    },
    right: {
        order: 1,
        borderInlineStartStyle: "solid",
        borderInlineStartWidth: stroke.border,
        borderInlineStartColor: color.border,
    },
    // sit flush on the chrome, the main content inset beside it as the card
    flush: {
        borderInlineStartWidth: 0,
        borderInlineEndWidth: 0,
    },
    floating: {
        height: `calc(${VIEWPORT_HEIGHT} - 2 * ${space[2]})`,
        margin: space[2],
        borderWidth: stroke.border,
        borderColor: color.border,
        borderRadius: radius[4],
    },
    inner: {
        display: "flex",
        flexDirection: "column",
        height: "100%",
    },
    // start level with the card beside an inset sidebar
    insetInner: {
        paddingBlockStart: space[2],
    },
    sized: (pixels: number) => ({ width: `${String(pixels)}px` }),
    // fill the box its container sizes, as a sidebar that never collapses
    fill: { width: "100%" },
    resizing: { transitionDuration: "0s" },
    offcanvas: { width: 0, borderWidth: 0 },
    icon: { width: width.sidebarIcon },
    sheet: { padding: 0 },
    rail: {
        position: "absolute",
        top: 0,
        bottom: 0,
        zIndex: 1,
        width: space[4],
        insetInlineEnd: { default: 0, [style.when.ancestor('[data-side="right"]')]: "auto" },
        insetInlineStart: { default: "auto", [style.when.ancestor('[data-side="right"]')]: 0 },
        cursor: "ew-resize",
        borderStyle: "solid",
        borderColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.border },
        },
        borderWidth: 0,
        borderInlineEndWidth: {
            default: stroke.ring,
            [style.when.ancestor('[data-side="right"]')]: 0,
        },
        borderInlineStartWidth: {
            default: 0,
            [style.when.ancestor('[data-side="right"]')]: stroke.ring,
        },
    },
    inset: {
        display: "flex",
        flex: 1,
        flexDirection: "column",
        minWidth: 0,
        backgroundColor: color.background,
    },
    // sit as a card on the chrome beside an inset sidebar
    card: {
        height: {
            default: null,
            [style.when.siblingBefore(INSET_SIDEBAR)]: `calc(${VIEWPORT_HEIGHT} - 2 * ${space[2]})`,
        },
        margin: { default: null, [style.when.siblingBefore(INSET_SIDEBAR)]: space[2] },
        marginInlineStart: { default: null, [style.when.siblingBefore(INSET_SIDEBAR)]: 0 },
        overflow: { default: null, [style.when.siblingBefore(INSET_SIDEBAR)]: "hidden" },
        borderStyle: { default: null, [style.when.siblingBefore(INSET_SIDEBAR)]: "solid" },
        borderWidth: { default: null, [style.when.siblingBefore(INSET_SIDEBAR)]: stroke.border },
        borderColor: { default: null, [style.when.siblingBefore(INSET_SIDEBAR)]: color.border },
        borderRadius: { default: null, [style.when.siblingBefore(INSET_SIDEBAR)]: radius[5] },
        boxShadow: { default: null, [style.when.siblingBefore(INSET_SIDEBAR)]: shadow.raised },
    },
    header: { display: "flex", flexDirection: "column", gap: space[2], padding: space[2] },
    footer: { display: "flex", flexDirection: "column", gap: space[2], padding: space[2] },
    content: {
        display: "flex",
        flex: 1,
        flexDirection: "column",
        gap: space[2],
        minHeight: 0,
        overflow: "auto",
    },
    input: {
        width: "100%",
        backgroundColor: color.background,
        boxShadow: "none",
    },
    separator: {
        height: 0,
        marginInline: space[2],
        borderTopStyle: "solid",
        borderTopWidth: stroke.border,
        borderTopColor: color.border,
    },
    // center a first row in the band under a bar, as a rail's first place
    group: {
        position: "relative",
        display: "flex",
        flexDirection: "column",
        padding: space[2],
        paddingBlockStart: {
            default: space[2],
            ":first-child": `calc((${size[3]} - ${size[2]}) / 2)`,
        },
    },
    // set group labels and rows in by one indent, so a label starts where its rows' icons do
    indent: { paddingInline: space[2] },
    groupLabel: {
        display: "flex",
        alignItems: "center",
        height: size[2],
        color: color.mutedForeground,
        fontWeight: weight.medium,
        whiteSpace: "nowrap",
        transitionProperty: "opacity",
        transitionDuration: motion.durationMedium,
        transitionTimingFunction: motion.easingStandard,
    },
    fade: { opacity: 0 },
    groupAction: { position: "absolute", insetBlockStart: space[3], insetInlineEnd: space[3] },
    menu: {
        display: "flex",
        flexDirection: "column",
        gap: stroke.border,
    },
    menuItem: { position: "relative" },
    // lay out a row's icon and words, the icon at the theme's size
    menuButton: {
        [icons.size]: icon.base,
        display: "flex",
        alignItems: "center",
        // show the icon alone in a square while the sidebar collapses to its icons
        gap: { default: space[2], [style.when.ancestor('[data-collapsible="icon"]')]: space[6] },
        width: { default: "100%", [style.when.ancestor('[data-collapsible="icon"]')]: space[6] },
        overflow: "hidden",
        borderRadius: radius[3],
        color: {
            default: color.mutedForeground,
            ":hover": { default: null, [media.hover]: color.foreground },
        },
        textAlign: "start",
        whiteSpace: "nowrap",
        cursor: "pointer",
    },
    menuAction: { position: "absolute", insetBlockStart: space[1], insetInlineEnd: space[1] },
    menuBadge: {
        position: "absolute",
        display: "flex",
        alignItems: "center",
        insetBlock: 0,
        insetInlineEnd: space[2],
        color: {
            default: color.mutedForeground,
            [media.forcedColors]: {
                default: "CanvasText",
                [style.when.ancestor(":has([data-active])", entryMarker)]: "HighlightText",
            },
        },
        forcedColorAdjust: { default: null, [media.forcedColors]: "none" },
        fontVariantNumeric: "tabular-nums",
        pointerEvents: "none",
    },
    skeleton: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        height: size[2],
        paddingInline: space[2],
    },
    skeletonIcon: {
        width: space[4],
        height: space[4],
        borderRadius: radius[2],
    },
    skeletonText: {
        flex: 1,
    },
    skeletonWidth: (textWidth: string) => ({
        width: textWidth,
    }),
    skeletonLine: {
        width: "100%",
        height: space[4],
    },
    menuSub: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
        marginInlineStart: space[4],
        paddingInlineStart: space[2],
        borderInlineStartStyle: "solid",
        borderInlineStartWidth: stroke.border,
        borderInlineStartColor: color.border,
    },
});

/** The height of a menu button in each size. */
const sizes = style.create({
    default: { height: size[2] },
    sm: { height: size[1] },
    lg: { height: size[4] },
});

/** The side of the screen a sidebar sits on. */
export type SidebarSide = keyof typeof SIDEBAR_SIDES;

/** The look of a sidebar: against the edge, floating, or inset around the main content. */
export type SidebarVariant = keyof typeof SIDEBAR_VARIANTS;

/** How a sidebar collapses: off the screen, down to its icons, or not at all. */
export type SidebarCollapsible = keyof typeof SIDEBAR_COLLAPSES;

/** The open state of a sidebar on wide and on narrow screens, which its elements share. */
export class SidebarState {
    /** The id of the sidebar element. */
    readonly id: string;
    /** Whether the sidebar is open on wide screens, controlled or the provider's own. */
    readonly isOpen: Accessor<boolean>;
    /** Whether the viewport is narrow enough to open the sidebar as a sheet. */
    readonly isMobile: Accessor<boolean>;
    /** Whether the sheet of a narrow viewport is open. */
    readonly isMobileOpen: Accessor<boolean>;
    /** The properties of the provider, read for its controlled state and change handler. */
    readonly #properties: SidebarProviderProperties;
    /** The tooltip of every entry, which tells its text while the sidebar shows icons alone. */
    readonly tooltip: TooltipState<JSX.Element>;
    /** Where it stands: the navigation, or the inspector of what the person is at. */
    readonly placement: "navigation" | "inspector";
    /** The action that shows or hides it, by its placement. */
    readonly toggleAction: typeof toggleSidebar;
    /** Replace the open state on wide screens. */
    readonly #setOpen: (isOpen: boolean) => void;
    /** Replace the open state of the sheet. */
    readonly #setMobileOpen: (isOpen: boolean) => void;
    /** Replace whether the viewport is narrow. */
    readonly #setMobile: (isMobile: boolean) => void;
    /** The page's environment, whose display the sidebar follows. */
    readonly #environment: Environment<"display">;
    /** The sidebar's width in pixels: the drag's, else the given one, else none for the theme's. */
    readonly width: Accessor<number | undefined>;
    /** Whether the sidebar follows a drag of its rail, its width transition off meanwhile. */
    readonly isResizing: Accessor<boolean>;
    /** Replace the width a drag ends at, which the owner keeps while it gives one. */
    readonly #setGiven: (pixels: number | undefined) => void;
    /** The width of the drag in progress. */
    readonly #dragged: Accessor<number | undefined>;
    /** Replace the width of the drag in progress. */
    readonly #setDragged: Setter<number | undefined>;
    /** Whether the keyboard toggled it last, which no motion follows. */
    readonly isInstant: Accessor<boolean>;
    /** Set whether the keyboard did. */
    readonly #setInstant: Setter<boolean>;
    /** Replace whether the sidebar follows a drag. */
    readonly #setResizing: Setter<boolean>;

    /** Create the state of a sidebar. */
    constructor(properties: SidebarProviderProperties) {
        // toggle by the action of its placement
        this.placement = properties.placement ?? "navigation";
        this.toggleAction = this.placement === "inspector" ? toggleInspector : toggleSidebar;

        // start from the defaults a server renders too
        const [isOpen, setOpen] = createControllableSignal({
            isControlled: () => properties.open !== undefined,
            value: () => properties.open === true,
            defaultValue: untrack(() => properties.defaultOpen) !== false,
        });
        const [isMobileOpen, setMobileOpen] = createSignal(false);
        const [isMobile, setMobile] = createSignal(false);
        const [given, setGiven] = createControllableSignal<number | undefined>({
            isControlled: () => properties.width !== undefined,
            value: () =>
                properties.width === undefined ? undefined : this.#clamp(properties.width),
            defaultValue: undefined,
        });
        const [dragged, setDragged] = createSignal<number | undefined>(undefined, {
            ownedWrite: true,
        });
        const [isResizing, setResizing] = createSignal(false, { ownedWrite: true });
        const [isInstant, setInstant] = createSignal(false, { ownedWrite: true });

        // store the state
        this.id = createUniqueId();
        this.isInstant = isInstant;
        this.#setInstant = setInstant;
        this.tooltip = new TooltipState({ delay: 0 });
        this.isOpen = isOpen;
        this.isMobile = isMobile;
        this.isMobileOpen = isMobileOpen;
        this.#properties = properties;
        this.#setOpen = setOpen;
        this.#setMobileOpen = setMobileOpen;
        this.#setMobile = setMobile;
        this.#environment = useEnvironment();
        this.width = () => (isResizing() ? dragged() : given());
        this.isResizing = isResizing;
        this.#setGiven = setGiven;
        this.#dragged = dragged;
        this.#setDragged = setDragged;
        this.#setResizing = setResizing;
    }

    /** Follow the viewport's width. */
    follow(): () => void {
        // follow the viewport's width
        const query = this.#environment.display.media(MOBILE_QUERY);
        const follow = (event: MediaQueryListEvent) => this.#setMobile(event.matches);
        this.#setMobile(query.matches);
        query.addEventListener("change", follow);

        return () => query.removeEventListener("change", follow);
    }

    /** Open or close the sidebar on wide screens and tell the change handler. */
    setOpen(isOpen: boolean): void {
        this.#setOpen(isOpen);
        this.#properties.onOpenChange?.(isOpen);
    }

    /** Open or close the sheet of a narrow viewport. */
    setMobileOpen(isOpen: boolean): void {
        this.#setMobileOpen(isOpen);
    }

    /** Follow a drag to a width in pixels, collapsing below half the narrowest. */
    resize(pixels: number): void {
        // collapse a sidebar dragged well past its narrowest
        if (pixels < this.#minimum() / 2) {
            if (this.isOpen()) {
                this.setOpen(false);
            }
        }
        // open a collapsed sidebar dragged back out, at a width within its limits
        else {
            if (!this.isOpen()) {
                this.setOpen(true);
            }
            this.#setDragged(this.#clamp(pixels));
        }
    }

    /** Start or end following a drag, keeping the width it ends at and telling the owner. */
    setResizing(isResizing: boolean): void {
        // start the drag from the width shown
        const dragged = this.#dragged();
        if (isResizing) {
            this.#setDragged(this.width());
        }
        // keep the width it ended at, and tell the owner
        else if (dragged !== undefined) {
            this.#setGiven(dragged);
            this.#properties.onWidthCommit?.(dragged);
        }
        this.#setResizing(isResizing);
    }

    /** Keep a width within the sidebar's limits. */
    #clamp(pixels: number): number {
        return Math.min(Math.max(pixels, this.#minimum()), this.#properties.maxWidth ?? MAX_WIDTH);
    }

    /** Read the narrowest the sidebar gets. */
    #minimum(): number {
        return this.#properties.minWidth ?? MIN_WIDTH;
    }

    /** Toggle the sheet on narrow screens and the sidebar on wide ones, at once by the keyboard. */
    toggle(isInstant = false): void {
        // leave out the motion people would wait for each time
        this.#setInstant(isInstant);
        if (this.isMobile()) {
            this.#setMobileOpen(!this.isMobileOpen());
        } else {
            this.setOpen(!this.isOpen());
        }
    }
}

/** The properties of a sidebar provider, the native element's attributes included. */
export interface SidebarProviderProperties extends Omit<
    JSX.HTMLAttributes<HTMLDivElement>,
    "class"
> {
    /** Whether the sidebar is open, which makes the state controlled. */
    readonly open?: boolean;
    /** Whether the sidebar starts open when uncontrolled, true by default. */
    readonly defaultOpen?: boolean;
    /** Handle the sidebar opening or closing on wide screens. */
    readonly onOpenChange?: (open: boolean) => void;
    /** The sidebar's width in pixels, taken whenever it changes, none for the theme's. */
    readonly width?: number | undefined;
    /** Handle a finished drag of the rail, with the width it left in pixels. */
    readonly onWidthCommit?: (width: number) => void;
    /** The narrowest a dragged sidebar gets in pixels, 208 by default. */
    readonly minWidth?: number;
    /** The widest a dragged sidebar gets in pixels, 400 by default. */
    readonly maxWidth?: number;
    /** What scrolls: the page by default, or what is inside an app as tall as its host. */
    readonly scroll?: "page" | "inset";
    /** Which sidebar it keeps: the navigation by default, or the inspector across from it. */
    readonly placement?: "navigation" | "inspector";
    /** The StyleX styles applied after the wrapper's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
}

/** The sides of the screen a sidebar sits on. */
const SIDEBAR_SIDES = {
    left: { title: t.context("option")`Left` },
    right: { title: t.context("option")`Right` },
};

/** The looks of a sidebar. */
const SIDEBAR_VARIANTS = {
    sidebar: {
        title: t.context("option")`Sidebar`,
        description: t`Against the edge of the screen.`,
    },
    floating: {
        title: t.context("option")`Floating`,
        description: t`A card apart from the edge.`,
    },
    inset: {
        title: t.context("option")`Inset`,
        description: t`Around the main content, which sits on it as a card.`,
    },
};

/** The ways a sidebar collapses. */
const SIDEBAR_COLLAPSES = {
    offcanvas: {
        title: t.context("option")`Off canvas`,
        description: t`Off the screen.`,
    },
    icon: {
        title: t.context("option")`Icon`,
        description: t`Down to its icons.`,
    },
    none: {
        title: t.context("option")`None`,
        description: t`Stays open, as wide as its container.`,
    },
};

/** The properties people change in a sidebar's controls and inspector. */
const SIDEBAR_PROPERTIES = {
    side: field
        .enum(SIDEBAR_SIDES)
        .labeled(t.context("label")`Side`)
        .described(t`The side of the screen it sits on.`)
        .default("left"),
    variant: field
        .enum(SIDEBAR_VARIANTS)
        .labeled(t.context("label")`Variant`)
        .described(t`Whether it sits against the edge, floats, or holds the content inset.`)
        .default("sidebar"),
    collapsible: field
        .enum(SIDEBAR_COLLAPSES)
        .labeled(t.context("label")`Collapse`)
        .described(t`How it collapses as a person closes it.`)
        .default("offcanvas"),
};

/** The properties of a sidebar besides its declared ones: its native attributes. */
export interface SidebarAttributes extends Omit<
    JSX.HTMLAttributes<HTMLDivElement>,
    "class" | "id"
> {
    /** The StyleX styles applied after the sidebar's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
}

/** The properties of an element of a sidebar, the native element's attributes included. */
export type SidebarElementProperties<Attributes> = Omit<Attributes, "class"> & ElementProperties;

/** The properties people change in a sidebar entry's controls and inspector. */
const SIDEBAR_MENU_BUTTON_PROPERTIES = {
    active: field
        .boolean()
        .labeled(t.context("label")`Active`)
        .described(t`Marks the link to the page a person is on.`)
        .default(false),
    size: field
        .enum({
            sm: { title: t.context("option")`Small` },
            default: { title: t.context("option")`Default` },
            lg: { title: t.context("option")`Large` },
        })
        .labeled(t.context("label")`Size`)
        .described(t`How tall the entry is.`)
        .default("default"),
};

/** The properties of a sidebar entry besides its declared ones: its link and tooltip. */
export type SidebarMenuButtonAttributes = SidebarElementProperties<
    JSX.ButtonHTMLAttributes<HTMLButtonElement> & JSX.AnchorHTMLAttributes<HTMLAnchorElement>
> & {
    /** The link target, which renders the button as a link. */
    readonly href?: string | undefined;
    /** The name a tooltip shows while the sidebar is collapsed to its icons. */
    readonly tooltip?: string | undefined;
    /** Render another element with the button's attributes, such as a router's link. */
    readonly render?: Render | undefined;
};

/** The properties people change in a nested sidebar entry's controls and inspector. */
const SIDEBAR_MENU_SUB_BUTTON_PROPERTIES = {
    active: field
        .boolean()
        .labeled(t.context("label")`Active`)
        .described(t`Marks the link to the page a person is on.`)
        .default(false),
};

/** The properties of a nested sidebar entry besides its declared ones: its link's. */
export type SidebarMenuSubButtonAttributes = SidebarElementProperties<
    JSX.AnchorHTMLAttributes<HTMLAnchorElement>
> & {
    /** Render another element with the link's attributes, such as a router's link. */
    readonly render?: Render;
};

/** Read the sidebar state of the nearest provider, refusing elements outside one. */
export function useSidebar(): SidebarState {
    const control = useContext(SidebarContext);
    if (control === null) {
        throw new TypeError("sidebar elements need a sidebar provider around them");
    }

    return control;
}

/** Keep the open state of a page's sidebar. */
export function SidebarProvider(properties: SidebarProviderProperties): JSX.Element {
    // share one state with the sidebar
    const control = new SidebarState(properties);
    const rest = omit(
        properties,
        "open",
        "defaultOpen",
        "onOpenChange",
        "width",
        "onWidthCommit",
        "minWidth",
        "maxWidth",
        "scroll",
        "placement",
    );

    // follow the viewport's width once mounted, and the person's keys for its placement
    onSettled(() => control.follow());
    const actions = useActions();
    onCleanup(actions.handle(control.toggleAction, { run: () => control.toggle(true) }));

    return (
        <SidebarContext value={control}>
            {renderElement("div", "sidebar-wrapper", rest, () => [
                styles.wrapper,
                properties.scroll === "inset" && styles.contained,
            ])}
            <Tooltip control={control.tooltip}>
                {(hint) => <TooltipContent side="right">{hint()}</TooltipContent>}
            </Tooltip>
        </SidebarContext>
    );
}

/** Render the sidebar. */
export const Sidebar = defineComponent({
    name: "sidebar",
    properties: SIDEBAR_PROPERTIES,
    render(
        properties: RenderProperties<SidebarAttributes, typeof SIDEBAR_PROPERTIES>,
    ): JSX.Element {
        // read the state and the look
        const control = useSidebar();
        const locale = useLocale();
        const rest = omit(properties, "side", "variant", "collapsible", "children");
        const dragged = () => {
            const pixels = control.width();

            return pixels === undefined ? widths[control.placement] : styles.sized(pixels);
        };
        const sizing = () => {
            // fill the container
            if (properties.collapsible === "none") {
                return styles.fill;
            }
            // follow the drag or the theme while open
            else if (control.isOpen()) {
                return dragged();
            }
            // collapse to icons or away
            else {
                return styles[properties.collapsible === "icon" ? "icon" : "offcanvas"];
            }
        };

        return (
            <>
                {/* The sidebar beside the page, which CSS hides on narrow screens */}
                {renderElement(
                    "div",
                    "sidebar",
                    rest,
                    () => [
                        style.defaultMarker(),
                        text.sm,
                        styles.sidebar,
                        properties.collapsible !== "none" && styles.collapsing,
                        styles[properties.side],
                        properties.variant === "floating" && styles.floating,
                        properties.variant === "inset" && styles.flush,
                        sizing(),
                        (control.isResizing() || control.isInstant()) && styles.resizing,
                    ],
                    {
                        id: control.id,
                        get "data-open"() {
                            return control.isOpen() ? "" : undefined;
                        },
                        get "data-closed"() {
                            return control.isOpen() ? undefined : "";
                        },
                        get "data-collapsible"() {
                            return control.isOpen() ? undefined : properties.collapsible;
                        },
                        get "data-variant"() {
                            return properties.variant;
                        },
                        get "data-side"() {
                            return properties.side;
                        },
                        get inert() {
                            return !control.isOpen() && properties.collapsible === "offcanvas";
                        },
                        get children() {
                            return (
                                <div
                                    {...style.attrs(
                                        styles.inner,
                                        properties.variant === "inset" && styles.insetInner,
                                        properties.collapsible === "none" ? styles.fill : dragged(),
                                    )}
                                >
                                    {properties.children}
                                </div>
                            );
                        },
                    },
                )}

                {/* The sheet it opens as on narrow screens, closed until its trigger opens it */}
                <Show when={control.isMobile() && properties.collapsible !== "none"}>
                    <Sheet
                        open={control.isMobileOpen()}
                        onOpenChange={(isOpen) => control.setMobileOpen(isOpen)}
                    >
                        <SheetContent
                            side={properties.side}
                            data-slot="sidebar"
                            data-mobile="true"
                            xstyle={[styles.sheet, widths[control.placement]]}
                        >
                            <SheetTitle xstyle={visuallyHiddenStyle()}>
                                {locale().render(
                                    control.placement === "inspector"
                                        ? t.context("title")`Inspector`
                                        : t.context("title")`Sidebar`,
                                )}
                            </SheetTitle>
                            <div {...style.attrs(styles.inner, widths[control.placement])}>
                                {properties.children}
                            </div>
                        </SheetContent>
                    </Sheet>
                </Show>
            </>
        );
    },
});

/** The properties of a sidebar, its native attributes included. */
export type SidebarProperties = ComponentProperties<typeof Sidebar>;

/** Render the button that opens and closes the sidebar. */
export function SidebarTrigger(properties: Omit<ButtonProperties, "onClick">): JSX.Element {
    const control = useSidebar();
    const locale = useLocale();

    return (
        <Button
            isIconOnly
            variant="ghost"
            aria-label={locale().render(control.toggleAction.title)}
            aria-controls={control.id}
            aria-expanded={
                (control.isMobile() ? control.isMobileOpen() : control.isOpen()) ? "true" : "false"
            }
            data-slot="sidebar-trigger"
            {...mergeProperties(
                {
                    onClick: (event: MouseEvent) =>
                        control.toggle(new OpenChange("trigger-press", event).isByKeyboard),
                },
                properties,
            )}
        >
            <Icon icon="panel-left" />
        </Button>
    );
}

/** Render the strip along the sidebar's inner edge that toggles it on click. */
export function SidebarRail(
    properties: SidebarElementProperties<
        Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "onClick">
    >,
): JSX.Element {
    // read the sidebar and the locale
    const control = useSidebar();
    const locale = useLocale();

    // resize the sidebar by the pointer's travel from the width it had, mirrored at the end
    let start = 0;
    let sign = 1;
    let isDragged = false;
    const move = new Move(
        {
            onMoveStart: (event) => {
                // start from the sidebar's width, on the side it sits
                const sidebar = event.target.closest<HTMLElement>("[data-slot=sidebar]");
                if (sidebar === null) {
                    throw new TypeError("sidebar rail is invalid: renders outside a sidebar");
                }
                start = sidebar.getBoundingClientRect().width;
                const isRight =
                    (sidebar.dataset["side"] === "right") !== (locale().direction === "rtl");
                sign = isRight ? -1 : 1;
                isDragged = true;
                control.setResizing(true);
            },
            onMove: (event) => control.resize(start + sign * event.offsetX),
            onMoveEnd: () => control.setResizing(false),
        },
        useEnvironment().clock,
    );

    // toggle on a plain click, leaving the click that ends a drag alone, each press starting undragged
    const press = {
        onPointerDown: () => {
            isDragged = false;
        },
        onClick: () => {
            if (isDragged) {
                isDragged = false;
            } else {
                control.toggle();
            }
        },
    };

    return renderElement(
        "button",
        "sidebar-rail",
        properties,
        styles.rail,
        mergeProperties(
            {
                type: "button" as const,
                tabindex: -1,
                get "aria-label"() {
                    return locale().render(t.context("action")`Toggle sidebar`);
                },
            },
            mergeProperties(move.attributes(), press),
        ),
    );
}

/** Render the main content beside the sidebar. */
export function SidebarInset(
    properties: SidebarElementProperties<JSX.HTMLAttributes<HTMLElement>>,
): JSX.Element {
    return renderElement("main", "sidebar-inset", properties, [styles.inset, styles.card]);
}

/** Render the top of the sidebar. */
export function SidebarHeader(
    properties: SidebarElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return renderElement(
        "div",
        "sidebar-header",
        merge(properties, {
            get children() {
                return <Boundary fallback={BoundaryFailure}>{properties.children}</Boundary>;
            },
        }),
        styles.header,
    );
}

/** Render the bottom of the sidebar. */
export function SidebarFooter(
    properties: SidebarElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return renderElement(
        "div",
        "sidebar-footer",
        merge(properties, {
            get children() {
                return <Boundary fallback={BoundaryFailure}>{properties.children}</Boundary>;
            },
        }),
        styles.footer,
    );
}

/** Render the scrolling middle of the sidebar with its groups. */
export function SidebarContent(
    properties: SidebarElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return renderElement(
        "div",
        "sidebar-content",
        merge(properties, {
            get children() {
                return <Boundary fallback={BoundaryFailure}>{properties.children}</Boundary>;
            },
        }),
        styles.content,
    );
}

/** Render a search or filter field of the sidebar, an input sized to it. */
export function SidebarInput(properties: InputProperties): JSX.Element {
    return (
        <Input
            data-slot="sidebar-input"
            {...properties}
            xstyle={[styles.input, properties.xstyle]}
        />
    );
}

/** Render a line between parts of the sidebar. */
export function SidebarSeparator(
    properties: SidebarElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return renderElement("div", "sidebar-separator", properties, styles.separator, {
        role: "separator",
    });
}

/** Render a group of the sidebar's menus. */
export function SidebarGroup(
    properties: SidebarElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    // label the group by its rendered label
    const group: SidebarGroupControl = {
        label: createUniqueId(),
        labels: new CollectionBuilder<string>(),
    };

    return (
        <SidebarGroupContext value={group}>
            {renderElement("div", "sidebar-group", properties, styles.group, {
                role: "group",
                get "aria-labelledby"() {
                    return group.labels.size() > 0 ? group.label : undefined;
                },
            })}
        </SidebarGroupContext>
    );
}

/** Render the label of a group, faded while the sidebar shows only icons. */
export function SidebarGroupLabel(
    properties: SidebarElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    // label the group around it while it renders
    const control = useSidebar();
    const group = useContext(SidebarGroupContext);
    group?.labels.add(group.label);

    return renderElement(
        "div",
        "sidebar-group-label",
        properties,
        () => [
            text.xs,
            styles.groupLabel,
            styles.indent,
            !control.isOpen() && !control.isMobile() && styles.fade,
            control.isInstant() && styles.resizing,
        ],
        { id: group?.label },
    );
}

/** Render a button in the corner of a group running an action, such as one that adds an entry. */
export function SidebarGroupAction<Inputs extends ActionInputs>(
    properties: ActionButtonProperties<Inputs>,
): JSX.Element {
    return (
        <ActionButton
            isIconOnly
            variant="ghost"
            size="sm"
            {...properties}
            xstyle={[styles.groupAction, properties.xstyle]}
        />
    );
}

/** Render the body of a group. */
export function SidebarGroupContent(
    properties: SidebarElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return renderElement("div", "sidebar-group-content", properties, null);
}

/** Render a list of menu entries. */
export function SidebarMenu(
    properties: SidebarElementProperties<JSX.HTMLAttributes<HTMLUListElement>>,
): JSX.Element {
    return renderElement("ul", "sidebar-menu", properties, styles.menu);
}

/** Render one entry of a menu. */
export function SidebarMenuItem(
    properties: SidebarElementProperties<JSX.LiHTMLAttributes<HTMLLIElement>>,
): JSX.Element {
    return renderElement("li", "sidebar-menu-item", properties, [entryMarker, styles.menuItem]);
}

/** Render an entry's button, or its link with `href`. */
export const SidebarMenuButton = defineComponent({
    name: "sidebarMenuButton",
    properties: SIDEBAR_MENU_BUTTON_PROPERTIES,
    render(
        properties: RenderProperties<
            SidebarMenuButtonAttributes,
            typeof SIDEBAR_MENU_BUTTON_PROPERTIES
        >,
    ): JSX.Element {
        // show the entry's text in the sidebar's tooltip, which only a collapsed sidebar does
        const control = useSidebar();
        const { tooltip } = control;
        const isHinting = (): boolean =>
            properties.tooltip !== undefined && !control.isOpen() && !control.isMobile();
        const rest = omit(properties, "tooltip", "active", "size");
        let element: HTMLElement | undefined;
        const hint = (reason: OpenReason, target: HTMLElement) => {
            if (isHinting()) {
                const trigger = { element: target, payload: properties.tooltip };
                tooltip.open(new OpenChange(reason, undefined, trigger));
            }
        };
        const hover = new Hover({
            onHoverStart: (event) => hint("trigger-hover", event.target),
            onHoverEnd: () => tooltip.close(new OpenChange("trigger-hover")),
        });
        onCleanup(() => tooltip.drop(element));

        // render a link for an address, else a button
        return renderElement(
            () => (properties.href === undefined ? "button" : "a"),
            "sidebar-menu-button",
            rest,
            () => [
                state.focus,
                state.hover,
                styles.menuButton,
                styles.indent,
                sizes[properties.size],
                properties.active && state.current,
            ],
            merge(hover.attributes(), {
                get type() {
                    return properties.href === undefined ? "button" : undefined;
                },
                get "data-active"() {
                    return properties.active ? "" : undefined;
                },
                get "aria-current"() {
                    return properties.active ? "page" : undefined;
                },
                get "aria-describedby"() {
                    return isHinting() && tooltip.state.isFrom(element) ? tooltip.id : undefined;
                },
                ref: (target: HTMLElement) => (element = target),
                onFocus: (event: RenderEvent<Event>) => hint("trigger-focus", event.currentTarget),
                onBlur: (event: FocusEvent) => tooltip.close(new OpenChange("focus-out", event)),
            }),
        );
    },
});

/** The properties of a sidebar entry, its native attributes included. */
export type SidebarMenuButtonProperties = ComponentProperties<typeof SidebarMenuButton>;

/** Render placeholder rows of a menu while its entries load, through the shared skeleton. */
export function SidebarMenuSkeleton(
    properties: SidebarElementProperties<JSX.HTMLAttributes<HTMLDivElement>> & {
        /** Whether the row shows a square in place of an icon. */
        readonly showIcon?: boolean;
    },
): JSX.Element {
    // vary the text's width between rows
    const rest = omit(properties, "showIcon", "children");
    const textWidth = `${50 + (hashOf(createUniqueId()) % 40)}%`;

    return renderElement("div", "sidebar-menu-skeleton", rest, styles.skeleton, {
        get children() {
            return (
                <>
                    <Show when={properties.showIcon === true}>
                        <Skeleton data-sidebar="menu-skeleton-icon" xstyle={styles.skeletonIcon} />
                    </Show>
                    <div {...style.attrs(styles.skeletonText, styles.skeletonWidth(textWidth))}>
                        <Skeleton data-sidebar="menu-skeleton-text" xstyle={styles.skeletonLine} />
                    </div>
                </>
            );
        },
    });
}

/** Render a button at the end of an entry running an action, such as one that adds below it. */
export function SidebarMenuAction<Inputs extends ActionInputs>(
    properties: ActionButtonProperties<Inputs>,
): JSX.Element {
    return (
        <ActionButton
            isIconOnly
            variant="ghost"
            size="sm"
            {...properties}
            xstyle={[styles.menuAction, properties.xstyle]}
        />
    );
}

/** Render a count or status at the end of an entry. */
export function SidebarMenuBadge(
    properties: SidebarElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return renderElement("div", "sidebar-menu-badge", properties, [text.xs, styles.menuBadge]);
}

/** Render a nested list of an entry's sub-entries. */
export function SidebarMenuSub(
    properties: SidebarElementProperties<JSX.HTMLAttributes<HTMLUListElement>>,
): JSX.Element {
    return renderElement("ul", "sidebar-menu-sub", properties, styles.menuSub);
}

/** Render one sub-entry. */
export function SidebarMenuSubItem(
    properties: SidebarElementProperties<JSX.LiHTMLAttributes<HTMLLIElement>>,
): JSX.Element {
    return renderElement("li", "sidebar-menu-sub-item", properties, styles.menuItem);
}

/** Render a sub-entry's link, marked as the current page when active. */
export const SidebarMenuSubButton = defineComponent({
    name: "sidebarMenuSubButton",
    properties: SIDEBAR_MENU_SUB_BUTTON_PROPERTIES,
    render(
        properties: RenderProperties<
            SidebarMenuSubButtonAttributes,
            typeof SIDEBAR_MENU_SUB_BUTTON_PROPERTIES
        >,
    ): JSX.Element {
        const rest = omit(properties, "active");

        return renderElement(
            "a",
            "sidebar-menu-sub-button",
            rest,
            () => [
                state.focus,
                state.hover,
                styles.menuButton,
                styles.indent,
                sizes.sm,
                properties.active && state.current,
            ],
            {
                get "aria-current"() {
                    return properties.active ? "page" : undefined;
                },
                get "data-active"() {
                    return properties.active ? "" : undefined;
                },
            },
        );
    },
});

/** The properties of a nested sidebar entry, the native link's attributes included. */
export type SidebarMenuSubButtonProperties = ComponentProperties<typeof SidebarMenuSubButton>;

/** Hash an identifier to a whole number, alike on the server and in the hydrating page. */
function hashOf(id: string): number {
    // mix each character into the FNV-1a hash
    let hash = FNV_OFFSET;
    for (const character of id) {
        hash = Math.imul(hash ^ character.charCodeAt(0), FNV_PRIME) >>> 0;
    }

    return hash;
}
