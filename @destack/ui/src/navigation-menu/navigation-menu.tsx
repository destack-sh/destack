import caretDownIcon from "@destack/icon/phosphor/caret-down";
import { t } from "@destack/locale";
import { field } from "@destack/object";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import type { Clock } from "@destack/environment";
import { Icon } from "@destack/ui/icon";
import * as style from "@destack/style";
import {
    color,
    motion,
    radius,
    shadow,
    size,
    space,
    stroke,
    weight,
} from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    type Accessor,
    createContext,
    createControllableSignal,
    createSignal,
    createUniqueId,
    type JSX,
    omit,
    Portal,
    type Setter,
    Show,
    useContext,
    useEnvironment,
    useLocale,
    untrack,
} from "@destack/view";
import { Timeout } from "@destack/view/primitives/timer";
import { Hover, type HoverEvent, SafePolygon } from "../interaction/index.ts";
import { type Render, renderElement, mergeProperties } from "../render/index.ts";
import { ListState, tabbablesIn } from "../focus/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The selector of the links and triggers at the top level of a navigation menu. */
const TOP = "[data-navigation-top]";

/** The anchor name of the open trigger, scoped to each navigation menu. */
const ACTIVE_ANCHOR = "--destack-navigation-menu-active";

/** The browsers that place a panel by its anchor, which shifts it into view. */
const ANCHORED = "@supports (position-area: self-block-end span-self-inline-end)";

/** The wait before a resting pointer opens a panel, in milliseconds. */
const DELAY = 200;

/** The time after the pointer leaves a trigger within which the next one opens at once. */
const TIMEOUT = 300;

/** The navigation menu around an element, null outside one. */
const NavigationMenuContext = createContext<NavigationMenuControl | null>(null);

/** Whether the elements around render inside a navigation menu's content. */
const NavigationMenuContentContext = createContext(false);

/** The value of the nearest navigation menu item, null outside one. */
const NavigationMenuItemContext = createContext<string | null>(null);

/** The styles of a navigation menu and its elements. */
const styles = style.create({
    menu: {
        position: "relative",
        display: "flex",
        alignItems: "center",
    },
    list: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
    },
    item: {
        position: "relative",
    },
    trigger: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: space[1],
        height: size[2],
        paddingInline: space[3],
        borderRadius: radius[3],
        backgroundColor: {
            default: color.background,
            ":hover": { default: null, [media.hover]: color.hover },
            ":focus-visible": color.selected,
        },
        color: color.foreground,
        fontWeight: weight.medium,
        cursor: "pointer",
        transitionProperty: "color, background-color",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    turned: {
        transform: "rotate(180deg)",
    },
    chevron: {
        display: "inline-flex",
        transform: "none",
        transitionProperty: "transform",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    menuScope: {
        anchorScope: ACTIVE_ANCHOR,
    },
    anchor: {
        anchorName: ACTIVE_ANCHOR,
    },
    surface: {
        position: { default: "absolute", [ANCHORED]: "fixed" },
        positionAnchor: ACTIVE_ANCHOR,
        positionArea: "self-block-end span-self-inline-end",
        top: { default: "100%", [ANCHORED]: "auto" },
        insetInlineStart: { default: 0, [ANCHORED]: "auto" },
        zIndex: 1,
        marginTop: space[2],
        marginInlineEnd: space[2],
        // stay below the menu and scroll where the page is short
        alignSelf: { default: null, [ANCHORED]: "start" },
        maxHeight: { default: null, [ANCHORED]: `calc(100% - ${space[4]})` },
        overflowY: "auto",
        borderWidth: stroke.border,
        borderColor: color.border,
        borderRadius: radius[4],
        backgroundColor: color.popover,
        color: color.foreground,
        boxShadow: shadow.overlay,
    },
    content: {
        padding: space[2],
    },
    indicator: {
        position: "absolute",
        positionAnchor: ACTIVE_ANCHOR,
        insetBlockStart: "anchor(end)",
        justifySelf: "anchor-center",
        zIndex: 2,
        width: space[2],
        height: space[2],
        marginTop: space[1],
        borderTopStyle: "solid",
        borderTopWidth: stroke.border,
        borderLeftStyle: "solid",
        borderLeftWidth: stroke.border,
        borderColor: color.border,
        backgroundColor: color.popover,
        transform: "rotate(45deg)",
    },
    link: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
        padding: space[2],
        borderRadius: radius[2],
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.hover },
            ":focus-visible": color.selected,
        },
    },
});

/** The open item, hover timing and viewport of a navigation menu. */
export class NavigationMenuControl {
    /** The value of the open item, undefined when every item is closed. */
    readonly open: Accessor<string | undefined>;
    /** The element open panels render into, undefined without a viewport. */
    readonly viewport: Accessor<HTMLElement | undefined>;
    /** The top-level links and triggers in document order, which left and right move between. */
    readonly list: ListState;
    /** The properties of the root, read for its hover delays. */
    readonly #properties: NavigationMenuProperties;
    /** Replace the open item and tell the change handler. */
    readonly #setOpen: (item: string | undefined) => void;
    /** The prefix of the ids of the items' triggers and contents. */
    readonly #prefix: string;
    /** Replace the viewport element. */
    readonly #setViewport: Setter<HTMLElement | undefined>;
    /** The page's clock. */
    readonly #clock: Clock;
    /** The way of a pointer from a trigger to its panel. */
    readonly polygon: SafePolygon;
    /** The pending open of a hovered trigger. */
    readonly #timer: Timeout;
    /** The time the pointer last left a trigger, on the page's clock. */
    #leftAt: number;

    /** Create a navigation menu with its open item. */
    constructor(properties: NavigationMenuProperties) {
        // follow the controlled open item or the menu's own
        const [open, setOpen] = createControllableSignal<string | undefined>({
            isControlled: () => "value" in properties,
            value: () => properties.value,
            defaultValue: untrack(() => properties.defaultValue),
            onChange: (next) => properties.onValueChange?.(next),
        });
        const [viewport, setViewport] = createSignal<HTMLElement | undefined>(undefined, {
            ownedWrite: true,
        });
        this.open = open;
        this.viewport = viewport;
        this.list = new ListState({
            orientation: "horizontal",
            isLooping: true,
            isTypeahead: false,
        });
        this.#properties = properties;
        this.#setOpen = setOpen;
        this.#setViewport = setViewport;
        this.#prefix = createUniqueId();
        this.#clock = useEnvironment().clock;
        this.polygon = new SafePolygon();
        this.#timer = new Timeout();
        this.#leftAt = Number.NEGATIVE_INFINITY;
    }

    /** Open an item now, closing the one open before. */
    show(item: string): void {
        this.#timer.clear();
        this.#setOpen(item);
    }

    /** Close every item. */
    hide(): void {
        this.#timer.clear();
        this.#setOpen(undefined);
    }

    /** Open a hovered item after the delay. */
    enter(item: string): void {
        // skip the delay while a panel is open or right after one closed
        const skip = this.#properties.timeout ?? TIMEOUT;
        const isSkipping = this.open() !== undefined || this.#clock.now() - this.#leftAt < skip;
        if (isSkipping) {
            this.show(item);
        } else {
            this.#timer.set(() => this.show(item), this.#properties.delay ?? DELAY);
        }
    }

    /** Cancel a pending open and let the pointer leave a trigger on its way to the open panel. */
    leave(item: string, event: HoverEvent): void {
        // remember when it left
        this.#timer.clear();
        this.#leftAt = this.#clock.now();

        // head for the trigger's own panel
        const document = event.target.ownerDocument;
        const panel = document.getElementById(this.contentId(item));
        const overlay = this.viewport() ?? panel ?? undefined;
        this.polygon.enter(event, untrack(this.open) === item ? overlay : undefined);
    }

    /** Set the element open panels render into. */
    setViewport(element: HTMLElement): void {
        this.#setViewport(element);
    }

    /** Add a top-level link or trigger until it unmounts. */
    join(key: string, element: () => HTMLElement | undefined): void {
        this.list.add({ key, text: () => key, isDisabled: () => false, element });
    }

    /** Move the focus to the top-level entry after one, none past the last. */
    enterAfter(key: string): boolean {
        // read the entry after the key
        const index = this.list.collection.index(key);
        const next = index === undefined ? undefined : this.list.collection.at(index + 1);
        if (next === undefined) {
            return false;
        }
        this.list.focus.enter(next);

        return true;
    }

    /** Build the id of an item's content. */
    contentId(item: string): string {
        return `${this.#prefix}-${item.replaceAll(/\s/gu, "-")}-content`;
    }

    /** Build the id of an item's trigger. */
    triggerId(item: string): string {
        return `${this.#prefix}-${item.replaceAll(/\s/gu, "-")}-trigger`;
    }
}

/** The properties of an element of a navigation menu, the native element's attributes included. */
export type NavigationMenuElementProperties<Attributes> = Omit<Attributes, "class"> & {
    /** The StyleX styles applied after the element's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
};

/** The properties of a navigation menu. */
export type NavigationMenuProperties = NavigationMenuElementProperties<
    JSX.HTMLAttributes<HTMLElement>
> & {
    /** The value of the open item, which makes the open item controlled. */
    readonly value?: string | undefined;
    /** The value of the item open at first while uncontrolled, every item closed by default. */
    readonly defaultValue?: string;
    /** Handle an item opening, or every item closing with undefined. */
    readonly onValueChange?: (value: string | undefined) => void;
    /** Whether open panels render into one viewport below the list, true by default. */
    readonly viewport?: boolean;
    /** The wait before a resting pointer opens a panel in milliseconds, 200 by default. */
    readonly delay?: number;
    /** The time after leaving a trigger within which the next opens at once. */
    readonly timeout?: number;
};

/** Return the StyleX styles of a navigation menu's trigger, for its top-level links. */
export function navigationMenuTriggerStyle(): style.Styles {
    return [text.sm, state.focus, styles.trigger];
}

/** Read the navigation menu around an element, refusing elements outside one. */
export function useNavigationMenu(): NavigationMenuControl {
    const control = useContext(NavigationMenuContext);
    if (control === null) {
        throw new TypeError("navigation menu elements need a navigation menu around them");
    }

    return control;
}

/** Read the item around an element, refusing elements outside one. */
export function useNavigationMenuItem(): string {
    const item = useContext(NavigationMenuItemContext);
    if (item === null) {
        throw new TypeError("a navigation menu trigger or content needs an item around it");
    }

    return item;
}

/** Render a site's navigation, whose items disclose panels of links. */
export function NavigationMenu(properties: NavigationMenuProperties): JSX.Element {
    // close the open panel as the pointer leaves the navigation
    const control = new NavigationMenuControl(properties);
    const rest = omit(
        properties,
        "value",
        "defaultValue",
        "onValueChange",
        "viewport",
        "delay",
        "timeout",
        "children",
    );
    const hover: Hover = new Hover({
        onHoverStart: () => control.polygon.stop(),
        onHoverEnd: () => {
            control.polygon.defer(
                () => !hover.isHovered(),
                () => control.hide(),
            );
        },
    });

    return (
        <NavigationMenuContext value={control}>
            {renderElement(
                "nav",
                "navigation-menu",
                rest,
                [styles.menu, styles.menuScope],
                mergeProperties(hover.attributes(), {
                    get "data-viewport"() {
                        return properties.viewport === false ? undefined : "";
                    },
                    onFocusOut: (event: FocusEvent & { readonly currentTarget: HTMLElement }) => {
                        // close once the focus leaves the navigation
                        if (
                            !(event.relatedTarget instanceof Node) ||
                            !event.currentTarget.contains(event.relatedTarget)
                        ) {
                            control.hide();
                        }
                    },
                    onKeyDown: (event: KeyboardEvent & { readonly currentTarget: HTMLElement }) => {
                        // close on Escape and return the focus to the open item's trigger
                        const item = control.open();
                        if (event.key === "Escape" && item !== undefined) {
                            control.hide();
                            event.currentTarget.ownerDocument
                                .getElementById(control.triggerId(item))
                                ?.focus();
                        }
                    },
                    get children() {
                        return (
                            <>
                                {properties.children}
                                <Show when={properties.viewport !== false}>
                                    <NavigationMenuViewport />
                                </Show>
                            </>
                        );
                    },
                }),
            )}
        </NavigationMenuContext>
    );
}

/** Render the list of top-level links and triggers. */
export function NavigationMenuList(
    properties: NavigationMenuElementProperties<
        Omit<JSX.HTMLAttributes<HTMLUListElement>, "onKeyDown" | "onFocusOut">
    >,
): JSX.Element {
    // move between the top-level entries in the reading direction
    const control = useNavigationMenu();
    const locale = useLocale();

    return renderElement("ul", "navigation-menu-list", properties, styles.list, {
        onKeyDown: (event) => {
            // move between the top-level links and triggers
            if (event.target instanceof Element && event.target.matches(TOP)) {
                control.list.focus.move(event, locale.direction);
            }
        },
        onFocusOut: (event) => control.list.focus.focusOut(event),
    });
}

/** The properties of a navigation menu's item, the native element's attributes included. */
export type NavigationMenuItemProperties = NavigationMenuElementProperties<
    Omit<JSX.LiHTMLAttributes<HTMLLIElement>, "value">
> & {
    /** The value that opens the item's panel, a generated one by default. */
    readonly value?: string;
};

/** Render one top-level entry of a navigation menu. */
export function NavigationMenuItem(properties: NavigationMenuItemProperties): JSX.Element {
    const item = properties.value ?? createUniqueId();
    const rest = omit(properties, "value");

    return (
        <NavigationMenuItemContext value={item}>
            {renderElement("li", "navigation-menu-item", rest, styles.item)}
        </NavigationMenuItemContext>
    );
}

/** Render the button that discloses its item's panel on click, or on hover after the delay. */
export function NavigationMenuTrigger(
    properties: NavigationMenuElementProperties<
        Omit<
            JSX.ButtonHTMLAttributes<HTMLButtonElement>,
            "onClick" | "onPointerEnter" | "onPointerLeave" | "onKeyDown" | "onFocus" | "ref"
        >
    >,
): JSX.Element {
    // read the menu and the item the trigger opens
    const control = useNavigationMenu();
    const item = useNavigationMenuItem();
    const rest = omit(properties, "children");
    const isOpen = (): boolean => control.open() === item;
    let element: HTMLButtonElement | undefined;
    control.join(item, () => element);
    const hover: Hover = new Hover({
        onHoverStart: () =>
            control.polygon.defer(
                () => hover.isHovered(),
                () => control.enter(item),
            ),
        onHoverEnd: (event) => control.leave(item, event),
    });

    return renderElement(
        "button",
        "navigation-menu-trigger",
        rest,
        () => [
            text.sm,
            state.focus,
            styles.trigger,
            isOpen() && state.selected,
            isOpen() && styles.anchor,
        ],
        mergeProperties(hover.attributes(), {
            type: "button" as const,
            get id() {
                return control.triggerId(item);
            },
            get "aria-expanded"() {
                return isOpen() ? "true" : "false";
            },
            get "aria-controls"() {
                return control.contentId(item);
            },
            "data-navigation-top": "" as const,
            get "data-popup-open"() {
                return isOpen() ? "" : undefined;
            },
            ref: (button: HTMLButtonElement) => (element = button),
            onFocus: () => control.list.focus.focusIn(item),
            onClick: () => (isOpen() ? control.hide() : control.show(item)),
            onKeyDown: (event: KeyboardEvent & { readonly currentTarget: HTMLElement }) => {
                // move Tab from an open trigger into its panel, wherever the panel renders
                const panel = event.currentTarget.ownerDocument.getElementById(
                    control.contentId(item),
                );
                const first = panel === null ? undefined : tabbablesIn(panel)[0];
                if (
                    event.key === "Tab" &&
                    !event.shiftKey &&
                    isOpen() &&
                    first !== null &&
                    first !== undefined
                ) {
                    event.preventDefault();
                    first.focus();
                }
            },
            get children() {
                return (
                    <>
                        {properties.children}
                        <span {...style.attrs(styles.chevron, isOpen() && styles.turned)}>
                            <Icon icon={caretDownIcon} />
                        </span>
                    </>
                );
            },
        }),
    );
}

/** Render the panel of links its item's trigger discloses. */
export function NavigationMenuContent(
    properties: NavigationMenuElementProperties<
        Omit<JSX.HTMLAttributes<HTMLDivElement>, "onKeyDown">
    >,
): JSX.Element {
    // read the menu and the item the panel belongs to
    const control = useNavigationMenu();
    const item = useNavigationMenuItem();
    const rest = omit(properties, "children");

    // build the panel, framed on its own without a viewport
    const panel = (isFramed: boolean) =>
        renderElement(
            "div",
            "navigation-menu-content",
            rest,
            () => [isFramed && styles.surface, styles.content],
            {
                get id() {
                    return control.contentId(item);
                },
                get hidden() {
                    return control.open() !== item;
                },
                onKeyDown: (event) => leavePanel(event, control, item),
                get children() {
                    return (
                        <NavigationMenuContentContext value={true}>
                            {properties.children}
                        </NavigationMenuContentContext>
                    );
                },
            },
        );

    return (
        <Show when={control.viewport()} fallback={panel(true)}>
            {(viewport) => <Portal mount={viewport()}>{panel(false)}</Portal>}
        </Show>
    );
}

/** Render the frame below the list that the open panel shows in. */
export function NavigationMenuViewport(
    properties: NavigationMenuElementProperties<Omit<JSX.HTMLAttributes<HTMLDivElement>, "ref">>,
): JSX.Element {
    const control = useNavigationMenu();

    return renderElement("div", "navigation-menu-viewport", properties, styles.surface, {
        get hidden() {
            return control.open() === undefined;
        },
        ref: (element) => control.setViewport(element),
    });
}

/** Render the arrow under the open item's trigger, through CSS anchor positioning. */
export function NavigationMenuIndicator(
    properties: NavigationMenuElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    const control = useNavigationMenu();

    return renderElement("div", "navigation-menu-indicator", properties, styles.indicator, {
        "aria-hidden": "true",
        get hidden() {
            return control.open() === undefined;
        },
    });
}

/** The properties people change in a navigation link's controls and inspector. */
const NAVIGATION_MENU_LINK_PROPERTIES = {
    active: field
        .boolean()
        .labeled(t.context("label")`Active`)
        .described(t`Marks the link to the page a person is on.`)
        .default(false),
};

/** The properties of a navigation link besides its declared ones: the native link's attributes. */
export type NavigationMenuLinkAttributes = NavigationMenuElementProperties<
    JSX.AnchorHTMLAttributes<HTMLAnchorElement>
> & {
    /** Render another element with the link's attributes, such as a router's link. */
    readonly render?: Render;
};

/** Render a link of a navigation menu, marked as the current page when active. */
export const NavigationMenuLink = defineComponent({
    name: "navigationMenuLink",
    properties: NAVIGATION_MENU_LINK_PROPERTIES,
    render(
        properties: RenderProperties<
            NavigationMenuLinkAttributes,
            typeof NAVIGATION_MENU_LINK_PROPERTIES
        >,
    ): JSX.Element {
        // join a top-level link to the menu's entries, and mark it and the current page over its styles
        const menu = useNavigationMenu();
        const isTop = !useContext(NavigationMenuContentContext);
        const key = createUniqueId();
        let element: HTMLElement | undefined;
        if (isTop) {
            menu.join(key, () => element);
        }
        const rest = omit(properties, "active");

        return renderElement(
            "a",
            "navigation-menu-link",
            rest,
            [text.sm, state.focus, styles.link],
            {
                get "aria-current"() {
                    return properties.active ? "page" : undefined;
                },
                get "data-active"() {
                    return properties.active ? "" : undefined;
                },
                "data-navigation-top": isTop ? "" : undefined,
                ref: (link: HTMLElement) => {
                    element = link;
                },
                onFocus: () => {
                    // follow the focus onto a top-level link
                    if (isTop) {
                        menu.list.focus.focusIn(key);
                    }
                },
            },
        );
    },
});

/** The properties of a navigation link, the native link's attributes included. */
export type NavigationMenuLinkProperties = ComponentProperties<typeof NavigationMenuLink>;

/** Move Tab past a panel's ends to its trigger and to the next top-level entry. */
function leavePanel(
    event: KeyboardEvent & { readonly currentTarget: HTMLDivElement },
    control: NavigationMenuControl,
    item: string,
): void {
    // read the panel's ends and the trigger it belongs to
    const tabbable = tabbablesIn(event.currentTarget);
    const trigger = event.currentTarget.ownerDocument.getElementById(control.triggerId(item));
    if (event.key !== "Tab" || trigger === null) {
        return;
    }

    // go back to the trigger from the first element, and on to the next entry from the last
    if (event.shiftKey && document.activeElement === tabbable[0]) {
        event.preventDefault();
        trigger.focus();
    } else if (!event.shiftKey && document.activeElement === tabbable.at(-1)) {
        if (control.enterAfter(item)) {
            event.preventDefault();
        }
    }
}
