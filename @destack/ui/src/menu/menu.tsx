import { state } from "@destack/theme/state";
import { Icon } from "@destack/ui/icon";
import * as style from "@destack/style";
import { surface } from "@destack/theme/surface";
import { media } from "@destack/style/media.stylex";
import {
    color,
    icon,
    radius,
    space,
    stroke,
    weight,
    size,
    swatch,
} from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    flush,
    useActions,
    type Accessor,
    Boundary,
    createMemo,
    Match,
    type MenuEntry,
    type MenuInput,
    type MenuSource,
    PageMenu,
    Switch,
    createContext,
    createEffect,
    createSignal,
    createUniqueId,
    For,
    Loading,
    onCleanup,
    onSettled,
    type JSX,
    merge,
    omit,
    type Setter,
    Show,
    untrack,
    useContext,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { OverlayFailure } from "../overlay-failure/index.ts";
import { canonicalize, type JsonValue, PlainDate, present } from "@destack/schema";
import { Timeout } from "@destack/view/primitives/timer";
import { Hover, type HoverEvent, SafePolygon } from "../interaction/index.ts";
import {
    type ElementProperties,
    type RenderEvent,
    type Render,
    renderElement,
    mergeProperties,
} from "../render/index.ts";
import { argument, type Direction, t } from "@destack/locale";
import {
    type Action,
    ActionInput,
    type ActionInputs,
    type Choice,
    field,
    type ValuesOf,
    type ValueType,
} from "@destack/object";
import {
    Autocomplete,
    AutocompleteContext,
    type AutocompleteState,
    AutocompleteInput,
    type AutocompleteInputProperties,
} from "../autocomplete/index.ts";
import { Calendar } from "../calendar/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { gutter } from "./gutter.stylex.ts";
import { Field, FieldLabel, FieldSizeContext } from "../field/index.ts";
import type { LabelProperties } from "../label/index.ts";
import { Input } from "../input/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Loader } from "../loader/index.ts";
import { ListState, tabbablesIn } from "../focus/index.ts";
import {
    type Anchor,
    type Point,
    Position,
    PositionAnchor,
    ANCHOR_PROPERTIES,
} from "../position/index.ts";
import {
    Dismissal,
    OpenChange,
    type OpenChildren,
    type OpenProperties,
    OpenState,
    type OpenTrigger,
    Overlay,
    TopLayer,
} from "../layer/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The wait before a hovered trigger opens its submenu, in milliseconds. */
const SUBMENU_DELAY = 100;

/** The distance a held pointer moves before letting it go chooses an item, in pixels. */
const DRAG_DISTANCE = 4;

/** The time a pointer is held before letting it go chooses an item, in milliseconds. */
const DRAG_TIME = 200;

/** The time after a release in which the platform may dismiss the menu, in milliseconds. */
const KEEP_TIME = 100;

/** The input types of the kinds a menu takes in a field, other kinds as text. */
const MENU_INPUT_TYPES: Partial<Record<ValueType["kind"], "number" | "url" | "email" | "tel">> = {
    number: "number",
    url: "url",
    email: "email",
    phone: "tel",
};

/** The properties people change in a menu's controls and inspector. */
const MENU_CONTENT_PROPERTIES = {
    side: ANCHOR_PROPERTIES.side.default("bottom"),
    align: ANCHOR_PROPERTIES.align.default("start"),
};

/** The properties people change in a menu item's controls and inspector. */
const MENU_ITEM_PROPERTIES = {
    variant: field
        .enum({
            default: { title: t.context("option")`Default` },
            destructive: {
                title: t.context("option")`Destructive`,
                description: t`An item that deletes or cannot be undone.`,
            },
        })
        .labeled(t.context("label")`variant`)
        .described(t`Whether the item marks a destructive action.`)
        .default("default"),
    disabled: field
        .boolean()
        .labeled(t.context("label")`disabled`)
        .described(t`Refuses the item where its action cannot run now.`)
        .default(false),
};

/** The properties people change in a checking menu item's controls and inspector. */
const MENU_CHECK_ITEM_PROPERTIES = {
    disabled: MENU_ITEM_PROPERTIES.disabled,
};

/** The menu of the nearest menu, null outside one. */
const MenuContext = createContext<MenuState | null>(null);

/** The selected value of the nearest radio group of a menu, null outside one. */
const MenuRadioContext = createContext<MenuRadioState | null>(null);

/** The item around a shortcut, which takes the shortcut's keys. */
const MenuItemContext = createContext<MenuItemJoin | null>(null);

/** Create a choice titled by a menu's search text, giving the value it picks. */
const MenuChoiceCreateContext = createContext<((title: string) => Promise<void>) | null>(null);

/** A shortcut whose item has a check, which pushes both to the end. */
const BEFORE_CHECK = ":is(:has(~ [data-slot=menu-indicator]))";

/** The width of a row's media, as wide as a small avatar so that icons and avatars share it. */
const MEDIA_WIDTH = size[1];

/** The start of a row's text: its inset, then the menu's room for media. */
const INSET = `calc(${space.rowInset} + ${gutter.width})`;

/** A mark after an item's shortcut or choice, which either pushes to the end. */
const AFTER_TRAILING = ":is([data-menu-trailing] ~ *)";

/** The styles of a menu and its elements. */
const styles = style.create({
    // show the focus on the highlighted item, never around the popup
    content: {
        outlineStyle: "none",
        minWidth: `calc(16 * ${space[4]})`,
        maxWidth: `calc(100vw - 2 * ${space[1]})`,
        maxHeight: `calc(100dvh - 2 * ${space[1]})`,
        overflowY: "auto",
        inset: "auto",
        padding: space.popupInset,
        // reserve room for the media before every row's text while any row shows some
        [gutter.width]: {
            default: "0px",
            ":is([data-media])": `calc(${MEDIA_WIDTH} + ${space.rowGap})`,
        },
    },
    submenu: {
        marginBlockStart: `calc(-1 * (${space[1]} + ${stroke.border}))`,
    },
    // lay out a row's media and words, its icon at the theme's size
    item: {
        [icons.size]: icon.base,
        position: "relative",
        display: "flex",
        alignItems: "center",
        minHeight: size.row,
        gap: space.rowGap,
        paddingBlock: space.rowBlock,
        paddingInline: space.rowInset,
        paddingInlineStart: INSET,
        borderRadius: radius[2],
        outlineStyle: "none",
        backgroundColor: {
            default: "transparent",
            ":focus": { default: color.selected, [media.forcedColors]: "Highlight" },
        },
        color: {
            default: "inherit",
            ":focus": { default: color.foreground, [media.forcedColors]: "HighlightText" },
        },
        forcedColorAdjust: {
            default: null,
            ":focus": { default: null, [media.forcedColors]: "none" },
        },
        [color.mutedForeground]: {
            default: null,
            ":focus": { default: null, [media.forcedColors]: "HighlightText" },
        },
        cursor: "default",
        userSelect: "none",
    },
    open: {
        backgroundColor: { default: color.selected, [media.forcedColors]: "Highlight" },
        color: { default: color.foreground, [media.forcedColors]: "HighlightText" },
        forcedColorAdjust: { default: null, [media.forcedColors]: "none" },
        [color.mutedForeground]: { default: null, [media.forcedColors]: "HighlightText" },
    },
    destructive: {
        color: { default: swatch.destructiveText, ":focus": swatch.destructiveText },
        backgroundColor: {
            default: "transparent",
            ":focus": swatch.destructiveTint,
        },
    },
    indicator: {
        display: "inline-flex",
        marginInlineStart: "auto",
        color: color.mutedForeground,
    },
    empty: {
        paddingBlock: space.rowBlock,
        paddingInline: space.rowInset,
        paddingInlineStart: INSET,
        color: color.mutedForeground,
    },
    // line up a label's text with the items' text
    label: {
        display: "flex",
        alignItems: "center",
        gap: space.rowGap,
        minHeight: size.row,
        paddingBlock: space.rowBlock,
        paddingInline: space.rowInset,
        paddingInlineStart: INSET,
        fontWeight: weight.medium,
    },
    // line up a control and its label with the items, the label taking the room between
    field: {
        gap: space[6],
        minHeight: size.row,
        paddingInline: space.rowInset,
        paddingInlineStart: INSET,
    },
    fieldLabel: {
        gap: space.rowGap,
        flexGrow: 1,
        fontWeight: weight.regular,
    },
    // a search field lined up with the items' text
    search: {
        minHeight: size.row,
        paddingInline: space.rowInset,
        paddingInlineStart: INSET,
    },
    // center a row's icon or avatar in the menu's room before the text, back from the text's start
    media: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        width: MEDIA_WIDTH,
        marginInlineStart: `calc(-1 * ${gutter.width})`,
    },
    separator: {
        height: 0,
        marginBlock: space[1],
        marginInline: `calc(-1 * ${space.popupInset})`,
        borderTopStyle: "solid",
        borderTopWidth: stroke.border,
        borderTopColor: color.border,
    },
    // set a shortcut or choice apart from the item's text, at the end
    trailing: {
        paddingInlineStart: space[6],
    },
    shortcut: {
        // show after a check, so that the keys of every item line up
        order: 1,
        marginInlineStart: { default: "auto", [BEFORE_CHECK]: 0 },
        color: color.mutedForeground,
        letterSpacing: "0.1em",
    },
    // show a choice at the end, before a submenu's chevron
    choice: {
        order: 1,
        marginInlineStart: "auto",
        color: color.mutedForeground,
    },
    chevron: {
        // show after the keys
        order: 2,
        marginInlineStart: {
            default: "auto",
            [AFTER_TRAILING]: 0,
        },
        display: "inline-flex",
    },
});

/** What a newly opened menu focuses: its first or last item, the menu itself, or nothing. */
export type MenuFocus = "first" | "last" | "menu" | "none";

/** A pointer held down since it opened a menu, which chooses the item it is let go over. */
export class MenuRelease {
    /** The menu the pointer opened. */
    readonly #menu: MenuState;
    /** Stop waiting for the pointer to be let go. */
    #stop: () => void;
    /** Whether the next click is the one the press that opened the menu leaves behind. */
    #isClickSwallowed: boolean;
    /** Whether the menu outlasts the platform's dismissal. */
    #isKeeping: boolean;
    /** The time the menu outlasts it. */
    readonly #timer: Timeout;

    /** Create a release of a menu, waiting for no pointer. */
    constructor(menu: MenuState) {
        // start with the pointer up
        this.#menu = menu;
        this.#stop = () => undefined;
        this.#isClickSwallowed = false;
        this.#isKeeping = false;
        this.#timer = new Timeout();
        onCleanup(() => this.#stop());
    }

    /** Open the menu as a mouse presses its trigger, leaving a finger and other buttons alone. */
    press(event: PointerEvent, trigger?: OpenTrigger): void {
        // leave a press that closes the menu to its click
        this.#isClickSwallowed = false;
        const isPlain = event.button === 0 && !event.ctrlKey;
        const isOpen = untrack(() => this.#menu.state.isFrom(trigger?.element));
        if (event.pointerType !== "mouse" || !isPlain || isOpen) {
            return;
        }

        // open it on the menu itself, highlighting no item, and wait for the pointer
        this.#isClickSwallowed = true;
        this.#menu.open("menu", new OpenChange("trigger-press", event, trigger));
        this.await(event);
    }

    /** Open or close the menu on a click, unless its press opened it. */
    click(event: MouseEvent, trigger?: OpenTrigger): void {
        // leave the click of the press that opened the menu alone, never a key's
        const isSwallowed = this.#isClickSwallowed && event.detail !== 0;
        this.#isClickSwallowed = false;
        if (isSwallowed) {
            this.#menu.keep();

            return;
        }

        // close the menu, open it on its first item for a key, or on the menu itself for a pointer
        const change = new OpenChange("trigger-press", event, trigger);
        if (untrack(() => this.#menu.state.isFrom(trigger?.element))) {
            this.#menu.close(true, change);
        } else {
            this.#menu.open(event.detail === 0 ? "first" : "menu", change);
        }
    }

    /** Wait for a held pointer to be let go: over an item it chooses it, elsewhere it closes. */
    await(event: Pick<PointerEvent, "clientX" | "clientY" | "timeStamp" | "view">): void {
        // follow one pointer at a time
        this.#stop();
        const document = event.view?.document;
        const up = (released: PointerEvent) => {
            // leave a click in place, which moves and takes little, alone
            this.#stop();
            const distance = Math.hypot(
                released.clientX - event.clientX,
                released.clientY - event.clientY,
            );
            const isClick =
                distance < DRAG_DISTANCE || released.timeStamp - event.timeStamp < DRAG_TIME;
            if (isClick || !(released.target instanceof Element)) {
                this.#keep();

                return;
            }

            // choose the item under it, else close the menu unless a trigger or menu is under it
            const item = released.target.closest<HTMLElement>("[data-menu-item]");
            const isWithin = released.target.closest("[role=menu], [aria-haspopup=menu]") !== null;
            if (item !== null) {
                item.click();
            } else if (isWithin) {
                this.#keep();
            } else {
                this.#menu.close(true, new OpenChange("outside-press", released));
            }
        };
        document?.addEventListener("pointerup", up, true);
        this.#stop = () => document?.removeEventListener("pointerup", up, true);
    }

    /** Report whether the menu outlasts the platform's dismissal. */
    isKeeping(): boolean {
        return this.#isKeeping;
    }

    /** Let the menu outlast the platform's dismissal for a moment. */
    #keep(): void {
        this.#isKeeping = true;
        this.#timer.set(() => (this.#isKeeping = false), KEEP_TIME);
    }
}

/** The open state, elements and focus of a menu or submenu. */
export class MenuState<Payload = unknown> {
    /** The id of the menu element. */
    readonly id: string;
    /** The open state, and the trigger it opened from. */
    readonly state: OpenState<Payload>;
    /** The menu this one is a submenu of, null for a top menu. */
    readonly parent: MenuState | null;
    /** Whether the menu is open. */
    readonly isOpen: Accessor<boolean>;
    /** The point a context menu opens at, undefined for a menu that opens beside its trigger. */
    readonly point: Accessor<Point | undefined>;
    /** The menu's own items in document order. */
    readonly list: ListState;
    /** The search that filters the items, undefined for a menu without one. */
    readonly search: AutocompleteState | undefined;
    /** Choose the item a pointer that opened the menu is let go over, after a drag to it. */
    readonly release: MenuRelease;
    /** Handle a horizontal arrow key a top menu leaves unused. */
    onCross: ((event: KeyboardEvent, direction: Direction) => void) | undefined;
    /** The element the menu is placed beside in place of its trigger. */
    #anchor: HTMLElement | undefined;
    /** The menu element. */
    #content: HTMLElement | undefined;
    /** The item to focus once the menu shows with its entries. */
    #focus: MenuFocus;
    /** Whether the menu's entries are in the page, which they are only while it is present. */
    #isSettled: boolean;
    /** Whether the pointer has stayed still since the menu opened. */
    #isPointerStill: boolean;
    /** The last hover the still pointer made, applied once it moves. */
    #held: (() => void) | undefined;
    /** Whether the trigger takes the focus back once the menu hides. */
    #isReturningFocus: boolean;
    /** How the menu opens and closes. */
    readonly #options: MenuOptions;
    /** Stop placing the shown menu beside its trigger. */
    #unplace: () => void;
    /** The way of a pointer from a submenu's trigger to its submenu. */
    readonly polygon: SafePolygon;
    /** The pending open of a submenu whose trigger is hovered. */
    readonly #timer: Timeout;
    /** The open submenus. */
    readonly #children: Set<MenuState>;
    /** Why the platform closes the menu. */
    readonly #dismissal: Dismissal;
    /** Replace the point a context menu opens at. */
    readonly #setPoint: Setter<Point | undefined>;
    /** The count of the menu's own rows showing media. */
    readonly #media: Accessor<number>;
    /** Replace the count of the menu's own rows showing media. */
    readonly #setMedia: Setter<number>;

    /** Create a closed menu, a submenu under a parent, filtered by a given search. */
    constructor(parent: MenuState | null, options: MenuOptions = {}, search?: AutocompleteState) {
        // follow the controlled state, else the menu's own, without elements yet
        this.id = createUniqueId();
        this.state = new OpenState(options, this.id);
        this.#dismissal = new Dismissal();
        const [point, setPoint] = createSignal(untrack(() => options.defaultPoint));
        const [mediaCount, setMediaCount] = createSignal(0, { ownedWrite: true });
        this.parent = parent;
        this.isOpen = this.state.isOpen;
        this.point = point;
        this.search = search;
        this.list = new ListState({
            orientation: "vertical",
            isLooping: true,
            isTypeahead: search === undefined,
            mode: search === undefined ? "roving" : "virtual",
            isShown: (item) =>
                search?.matches(
                    () => item.text(),
                    () => [],
                ) ?? true,
        });
        this.onCross = undefined;
        this.#anchor = undefined;
        this.#content = undefined;
        this.#focus = "first";
        this.#isSettled = false;
        this.#isPointerStill = false;
        this.#held = undefined;
        this.#isReturningFocus = false;
        this.#options = options;
        this.#unplace = () => undefined;
        this.#children = new Set();
        this.polygon = new SafePolygon();
        this.release = new MenuRelease(this);
        this.#timer = new Timeout();
        this.#setPoint = setPoint;
        this.#media = mediaCount;
        this.#setMedia = setMediaCount;

        // run the highlighted item as Enter in the search asks
        search?.connect({
            id: this.id,
            focus: this.list.focus,
            isVertical: true,
            act: (key) => this.list.collection.item(key)?.element()?.click(),
        });

        // stop placing the overlay and drop its anchor once its owner goes away
        onCleanup(() => {
            this.#dismissal.stop();
            this.#unplace();
        });
    }

    /** Set the element that opens the menu and anchors it. */
    setTrigger(element: HTMLElement): void {
        this.state.setTrigger(element);
    }

    /** Set the element the menu is placed beside in place of its trigger. */
    setAnchor(element: HTMLElement | undefined): void {
        this.#anchor = element;
    }

    /** Set the menu element and show or hide it as the menu opens and closes. */
    setContent(element: HTMLElement): void {
        this.#content = element;
    }

    /** Show or hide the menu element for an open state. */
    sync(isOpen: boolean): void {
        // wait for the menu element to mount
        const content = this.#content;
        if (content === undefined) {
            return;
        }

        // show it beside its trigger, or at its point, and focus the item asked for
        this.state.mark(content);
        if (isOpen) {
            TopLayer.of(content).showPopover(
                content,
                () => this.#show(content),
                () => untrack(this.isOpen),
            );
        } else {
            this.#dismissal.stop();
            this.#unplace();
            TopLayer.of(content).hidePopover(content);

            // move the focus where the owner asks
            const finalFocus = untrack(() => this.#options.finalFocus);
            if (this.#isReturningFocus && finalFocus !== undefined) {
                finalFocus();
            }
            // else back to the trigger
            else if (this.#isReturningFocus) {
                focusIn(untrack(this.state.trigger)?.element);
            }
        }
        this.#isReturningFocus = false;
    }

    /** Show the menu element beside its trigger, or at its point, and focus the item asked for. */
    #show(content: HTMLElement): void {
        // place it beside its anchor, or fit it at its point
        const trigger = untrack(this.state.trigger)?.element;
        const point = untrack(this.point);
        const anchor = this.#anchor ?? trigger;
        const isBeside = anchor !== undefined && point === undefined;
        const detach = isBeside ? Position.attach(content, anchor, this.id) : () => undefined;
        content.showPopover(isBeside && trigger !== undefined ? { source: trigger } : undefined);
        const unplace = isBeside ? Position.place(content, anchor) : () => undefined;
        const unfit = point === undefined ? () => undefined : Position.fit(content, point);
        this.#unplace = () => {
            detach();
            unplace();
            unfit();
        };

        // dismiss it from outside, hold hovers until the pointer moves
        this.#dismissal.start(content);
        this.#isPointerStill = true;
        this.#held = undefined;

        // focus the item asked for once the entries are in the page
        if (this.#isSettled) {
            untrack(() => this.#focusItem(content));
        }
    }

    /** Follow the menu's entries into and out of the page, focusing the item once both show. */
    settle(isSettled: boolean): void {
        // focus once both shown and settled, in either order
        this.#isSettled = isSettled;
        const content = this.#content;
        if (isSettled && content?.matches(":popover-open") === true) {
            untrack(() => this.#focusItem(content));
        }
    }

    /** Close the menu as the trigger it is open from goes away. */
    drop(element: HTMLElement | undefined): void {
        if (element !== undefined && untrack(() => this.isOpen() && this.state.isFrom(element))) {
            this.close(false, new OpenChange("none", undefined, undefined, false));
        }
    }

    /** Read where the top menu opened: its trigger, null without one. */
    origin(): Element | null {
        return this.root().state.trigger()?.element ?? null;
    }

    /** Show an open menu again, as the platform dismisses one that opened during a press. */
    keep(): void {
        if (untrack(this.isOpen) && this.#content?.matches(":popover-open") === false) {
            this.#unplace();
            this.sync(true);
        }
    }

    /** Focus what a newly shown menu asks for: its search, the menu itself, or an end item. */
    #focusItem(content: HTMLElement): void {
        // leave the focus alone
        if (this.#focus === "none") {
            return;
        }
        // take typed text in the search
        else if (this.search !== undefined) {
            focusControl(content);
        }
        // take the menu itself
        else if (this.#focus === "menu") {
            content.focus();
        }
        // take the first or last available item, else a control, such as a submenu's field
        else {
            const delegate = this.list.delegate;
            const target = this.#focus === "first" ? delegate.first() : delegate.last();
            // take a control while no item is available
            if (target === undefined) {
                focusControl(content);
            }
            // take the item
            else {
                this.list.focus.enter(target);
            }
        }
    }

    /** Open the menu beside its trigger, or at a point for a context menu, focusing an item. */
    open(focus: MenuFocus, change: OpenChange<Payload> = new OpenChange(), point?: Point): void {
        // remember what to focus before opening and joining the parent's open submenus
        this.#focus = focus;
        this.#setPoint(point);

        // render the items for where it opens, so it measures and focuses those, then show it
        this.state.show(change);
        if (this.parent !== null) {
            this.parent.#children.add(this);
        }
    }

    /** Close the menu and its submenus. */
    close(isReturningFocus: boolean, change: OpenChange<Payload> = new OpenChange()): void {
        // close the submenus first
        this.closeSubmenus();

        // close the menu and forget where the pointer headed
        this.#timer.clear();
        this.polygon.stop();
        this.#isReturningFocus = isReturningFocus;
        this.list.focus.leave();
        this.state.set(false, change);
        this.search?.type("");
        if (this.parent !== null) {
            this.parent.#children.delete(this);
        }
    }

    /** Take a pointer's move over the menu, applying a hover it held once the pointer travels. */
    move(event: PointerEvent): void {
        // apply the held hover once, skipping the moves a browser sends as content shows under the pointer
        const isTravelled = event.movementX !== 0 || event.movementY !== 0;
        if (this.#isPointerStill && isTravelled) {
            const held = this.#held;
            this.#isPointerStill = false;
            this.#held = undefined;
            held?.();
        }
    }

    /** Focus a hovered item in place of an open submenu, unless the pointer heads for that one. */
    hover(element: HTMLElement, applies: () => boolean): void {
        // hold a hover of a still pointer, as a menu shown under one fires hovers
        if (this.#isPointerStill) {
            this.#held = () => this.hover(element, applies);

            return;
        }

        // focus the item once the pointer stops heading for a submenu
        this.polygon.defer(applies, () => {
            this.#highlight(element);
            this.closeSubmenus();
        });
    }

    /** Open the submenu of a hovered trigger a moment later, in place of any other. */
    hoverTrigger(element: HTMLElement, applies: () => boolean): void {
        // hold a hover of a still pointer
        const parent = present(this.parent, "the submenu's parent menu");
        if (parent.#isPointerStill) {
            parent.#held = () => this.hoverTrigger(element, applies);

            return;
        }
        // return to the trigger of an open submenu
        else if (untrack(this.isOpen)) {
            parent.polygon.stop();
            parent.#highlight(element);

            return;
        }

        // close the other submenus once the pointer stops heading for one
        parent.polygon.defer(applies, () => {
            parent.#highlight(element);
            parent.closeSubmenus();
            this.#timer.set(() => this.open("none"), SUBMENU_DELAY);
        });
    }

    /** Let the pointer leave the trigger of an open submenu on its way to it. */
    leaveTrigger(event: HoverEvent): void {
        // follow the way to this submenu once open, leaving the way to another open one alone
        this.#timer.clear();
        const parent = present(this.parent, "the submenu's parent menu");
        const content = this.#content;
        if (untrack(this.isOpen) && content !== undefined) {
            parent.polygon.enter(event, content);
        }
    }

    /** Highlight an item: the DOM focus, or the search's highlight in a menu with a search. */
    #highlight(element: HTMLElement): void {
        const item = this.list.items.items().find((each) => each.element() === element);
        if (this.search !== undefined && item !== undefined) {
            this.list.focus.focus(item.key);
        } else {
            element.focus();
        }
    }

    /** Report whether a search filters the items. */
    isSearching(): boolean {
        return this.search !== undefined && this.search.value() !== "";
    }

    /** Close the open submenus of this menu. */
    closeSubmenus(): void {
        for (const child of this.#children) {
            child.close(false);
        }
        this.#children.clear();
    }

    /** Follow the platform closing the menu, such as on a click outside. */
    follow(event: ToggleEvent): void {
        // leave a menu its state closed, or one whose element left the document as it unmounts
        const content = this.#content;
        if (
            event.newState !== "closed" ||
            content === undefined ||
            !content.isConnected ||
            !untrack(this.isOpen)
        ) {
            return;
        }
        const trigger = untrack(this.state.trigger)?.element;
        const change = this.#dismissal.change(content, trigger);
        const isKeeping = this.release.isKeeping();
        if (!isKeeping) {
            this.close(false, change);
            flush();
        }

        // show it again where it stays open
        if (isKeeping || change.isCancelable) {
            this.keep();
        }
    }

    /** Report whether any of the menu's own rows shows media, its submenus' aside. */
    hasMedia(): boolean {
        return this.#media() > 0;
    }

    /** Count a row's media while it shows, which opens the menu's room for media. */
    addMedia(): void {
        this.#setMedia((count) => count + 1);
        onCleanup(() => this.#setMedia((count) => count - 1));
    }

    /** Add an item to the menu until it unmounts. */
    join(isDisabled: Accessor<boolean>): MenuItemJoin {
        // read the item's text for typeahead from its element
        const key = createUniqueId();
        let element: HTMLElement | undefined;
        this.list.add({
            key,
            text: () => element?.textContent?.trim() ?? "",
            isDisabled,
            element: () => element,
        });

        // read the keys of the shortcut the item shows, and the choice describing it
        const [keys, showKeys] = createSignal<string | undefined>(undefined, { ownedWrite: true });
        const [choice, showChoice] = createSignal<string | undefined>(undefined, {
            ownedWrite: true,
        });

        return {
            ref: (target) => {
                element = target;
            },
            onFocus: () => this.list.focus.enter(key),
            id: this.search === undefined ? undefined : this.list.focus.id(key),
            isShown: () => this.list.collection.has(key),
            isHighlighted: () =>
                this.list.focus.isActive(key) &&
                (this.search !== undefined || this.list.focus.isFocused()),
            keys,
            showKeys,
            choice,
            showChoice,
        };
    }

    /** Read the top menu of a chain of submenus. */
    root(): MenuState {
        return this.parent === null ? this : this.parent.root();
    }
}

/** The reference that takes a menu item's element, and the handler that follows its focus. */
export interface MenuItemJoin extends Record<"ref", (element: HTMLElement) => void> {
    /** Follow the focus onto the item. */
    readonly onFocus: () => void;
    /** The id the search's `aria-activedescendant` names, undefined in a menu without a search. */
    readonly id: string | undefined;
    /** Whether the search shows the item. */
    readonly isShown: Accessor<boolean>;
    /** Whether the menu highlights the item, by its focus or by the search. */
    readonly isHighlighted: Accessor<boolean>;
    /** The keys of the shortcut the item shows, as `aria-keyshortcuts` writes them. */
    readonly keys: Accessor<string | undefined>;
    /** Show the keys of a shortcut in the item, none when absent. */
    readonly showKeys: (keys: string | undefined) => void;
    /** The id of the choice the item shows, which describes it. */
    readonly choice: Accessor<string | undefined>;
    /** Show a choice in the item by its element's id, none when absent. */
    readonly showChoice: (id: string | undefined) => void;
}

/** The properties of a top menu's root. */
export interface MenuRootProperties<Payload = unknown> extends MenuOptions {
    /** The menu that triggers elsewhere open, which holds the open state in the root's place. */
    readonly state?: MenuState<Payload>;
    /** The trigger and content, or what it shows for the trigger it opened from. */
    readonly children?: OpenChildren<Payload>;
}

/** How a menu opens and closes. */
export interface MenuOptions extends OpenProperties {
    /** Move the focus once the menu closes, to its trigger without one, as Base UI's finalFocus. */
    readonly finalFocus?: (() => void) | undefined;
    /** The point a context menu that starts open opens at. */
    readonly defaultPoint?: Point | undefined;
}

/** The selected value of a radio group in a menu. */
export interface MenuRadioState {
    /** The selected value. */
    readonly value: Accessor<string | undefined>;
    /** Select a value. */
    readonly select: (value: string) => void;
    /** Report the value of a highlighted item. */
    readonly highlight: (value: string) => void;
    /** Report that an item is no longer highlighted. */
    readonly leave: (value: string) => void;
}

/** The properties of an element of a menu, the native element's attributes included. */
export type MenuElementProperties<Target extends HTMLElement> = Omit<
    JSX.HTMLAttributes<Target>,
    "class"
> &
    ElementProperties;

/** The properties of an item's shortcut, the native element's attributes included. */
export interface MenuShortcutProperties extends Omit<
    MenuElementProperties<HTMLSpanElement>,
    "children"
> {
    /** The keys, as a keybinding writes them, such as `mod+r`. */
    readonly keys: string;
}

/** The properties of a menu's content besides its declared ones: its anchor and gap. */
export interface MenuContentAttributes extends MenuElementProperties<HTMLDivElement> {
    /** What it is placed beside in place of its trigger: an element, or a box in the viewport. */
    readonly anchor?: Anchor | undefined;
    /** The gap from the trigger in pixels, 4 by default. */
    readonly sideOffset?: number;
}

/** The properties of a menu item besides its declared ones: its choice and element. */
export interface MenuItemAttributes extends MenuElementProperties<HTMLDivElement> {
    /** Handle the item being chosen. */
    readonly onSelect?: (event: Event) => void;
    /** Render another element with the item's attributes, such as a link. */
    readonly render?: Render;
}

/** The properties of a menu item that checks besides its declared ones: its check. */
export interface MenuCheckboxItemAttributes extends MenuItemAttributes {
    /** Whether the item is checked. */
    readonly checked: boolean;
    /** Handle the item being checked or unchecked. */
    readonly onCheckedChange?: (checked: boolean) => void;
}

/** The properties of a radio group of a menu. */
export interface MenuRadioGroupProperties extends MenuElementProperties<HTMLDivElement> {
    /** The selected value. */
    readonly value: string | undefined;
    /** Handle another value being selected. */
    readonly onValueChange?: (value: string) => void;
    /** Report the value of the highlighted item, undefined once no item of the group is. */
    readonly onHighlightChange?: (value: string | undefined) => void;
}

/** The properties of a menu's radio item besides its declared ones: its value. */
export interface MenuRadioItemAttributes extends MenuItemAttributes {
    /** The value the item stands for. */
    readonly value: string;
}

/** Read the menu of the nearest menu, refusing elements outside one. */
export function useMenu(): MenuState {
    const menu = useContext(MenuContext);
    if (menu === null) {
        throw new TypeError("menu elements need a menu around them");
    }

    return menu;
}

/** Read the search a new menu follows: the nearest one its parent menu does not follow. */
export function useMenuSearch(parent: MenuState | null): AutocompleteState | undefined {
    const search = useContext(AutocompleteContext) ?? undefined;

    return search === parent?.search ? undefined : search;
}

/** Hold the open state of a top menu, or of a submenu of the nearest menu without one passed. */
export function Menu<Payload = unknown>(properties: {
    readonly state?: MenuState<Payload>;
    readonly children?: OpenChildren<Payload>;
}): JSX.Element {
    // take the given menu, else a submenu of the nearest menu under any search of its own
    let menu = untrack(() => properties.state);
    if (menu === undefined) {
        const parent = useMenu();
        menu = new MenuState<Payload>(parent, {}, useMenuSearch(parent));
    }

    return <MenuContext value={menu}>{menu.state.render(properties.children)}</MenuContext>;
}

/** Render the menu in the top layer, which arrow keys, Home, End and typed letters move through. */
export const MenuContent = defineComponent({
    name: "menuContent",
    properties: MENU_CONTENT_PROPERTIES,
    render(
        properties: RenderProperties<MenuContentAttributes, typeof MENU_CONTENT_PROPERTIES>,
    ): JSX.Element {
        // read the menu, its placement and the text direction
        const menu = useMenu();
        const locale = useLocale();
        const { scheduler } = useEnvironment();
        const rest = omit(properties, "anchor", "side", "align", "sideOffset", "children");

        // show and hide the menu as it opens and closes
        createEffect(menu.isOpen, (isOpen) => untrack(() => menu.sync(isOpen)));

        // place a context menu at its point
        const position = (): style.Styles => {
            const point = menu.point();

            return point === undefined ? null : Position.at(point);
        };

        return (
            <Overlay>
                <PositionAnchor
                    anchor={properties.anchor}
                    onAnchor={(element) => menu.setAnchor(element)}
                />
                {renderElement(
                    "div",
                    "menu-content",
                    rest,
                    () => [
                        text.chrome,
                        surface.overlay,
                        styles.content,
                        Position.beside(properties.side, properties.align),
                        Position.offset(properties.side, properties.sideOffset),
                        menu.parent !== null && styles.submenu,
                        position(),
                    ],
                    {
                        id: menu.id,
                        popover: "auto" as const,
                        role: "menu" as const,
                        tabindex: -1,
                        get "aria-labelledby"() {
                            return menu.point() === undefined ? menu.state.labelId() : undefined;
                        },
                        get "data-side"() {
                            return properties.side;
                        },
                        get "data-align"() {
                            return properties.align;
                        },
                        get "data-media"() {
                            return menu.hasMedia() ? "" : undefined;
                        },
                        ref: (element) => {
                            TopLayer.of(element).watch(element, scheduler);
                            menu.setContent(element);
                        },
                        onToggle: (event) => menu.follow(event),
                        onKeyDown: (event) => navigate(event, menu, locale().direction),
                        onPointerMove: (event) => menu.move(event),
                        onFocusOut: (event) => menu.list.focus.focusOut(event),
                        get children() {
                            return (
                                <Show when={menu.state.isPresent()}>
                                    <MenuEntries menu={menu}>{properties.children}</MenuEntries>
                                </Show>
                            );
                        },
                    },
                )}
            </Overlay>
        );
    },
});

/** Render a present menu's entries, telling the menu once they are in the page and gone. */
function MenuEntries(properties: {
    /** The menu. */
    readonly menu: MenuState;
    /** The entries. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // tell the menu its entries joined, and that they left
    const { menu } = properties;
    onSettled(() => {
        menu.settle(true);

        return () => menu.settle(false);
    });

    return (
        <Boundary ungranted="show" fallback={OverlayFailure}>
            {properties.children}
        </Boundary>
    );
}

/** The properties of a menu's content, its anchor and placement included. */
export type MenuContentProperties = ComponentProperties<typeof MenuContent>;

/** Render an item that runs its action and closes every menu. */
export const MenuItem = defineComponent({
    name: "menuItem",
    properties: MENU_ITEM_PROPERTIES,
    render(
        properties: RenderProperties<MenuItemAttributes, typeof MENU_ITEM_PROPERTIES>,
    ): JSX.Element {
        // join the menu and report the item's state over its styles
        const menu = useMenu();
        const rest = omit(properties, "onSelect", "disabled", "variant");
        const item = menu.join(() => properties.disabled);
        const hover: Hover = new Hover({
            onHoverStart: (event) => menu.hover(event.target, () => hover.isHovered()),
        });

        return (
            <MenuItemContext value={item}>
                {renderElement(
                    "div",
                    "menu-item",
                    rest,
                    () => [
                        styles.item,
                        item.isHighlighted() && styles.open,
                        properties.variant === "destructive" && styles.destructive,
                        properties.disabled && state.inert,
                    ],
                    merge(hover.attributes(), {
                        role: "menuitem" as const,
                        tabindex: -1,
                        ref: item.ref,
                        onFocus: item.onFocus,
                        id: item.id,
                        get hidden() {
                            return !item.isShown();
                        },
                        get "aria-keyshortcuts"() {
                            return item.keys();
                        },
                        get "aria-describedby"() {
                            return item.choice();
                        },
                        "data-menu-item": "",
                        get "data-variant"() {
                            return properties.variant;
                        },
                        get "aria-disabled"() {
                            return properties.disabled ? "true" : undefined;
                        },
                        get "data-disabled"() {
                            return properties.disabled ? "" : undefined;
                        },
                        onClick: (event: MouseEvent) => choose(event, menu, properties),
                        onKeyDown: activate,
                    }),
                )}
            </MenuItemContext>
        );
    },
});

/** The properties of a menu item, its look included. */
export type MenuItemProperties = ComponentProperties<typeof MenuItem>;

/** Render an item that checks and unchecks, reporting its state through `aria-checked`. */
export const MenuCheckboxItem = defineComponent({
    name: "menuCheckboxItem",
    properties: MENU_CHECK_ITEM_PROPERTIES,
    render(
        properties: RenderProperties<MenuCheckboxItemAttributes, typeof MENU_CHECK_ITEM_PROPERTIES>,
    ): JSX.Element {
        // join the menu, reporting the check over the item's styles
        const menu = useMenu();
        const rest = omit(
            properties,
            "checked",
            "onCheckedChange",
            "onSelect",
            "disabled",
            "children",
        );
        const item = menu.join(() => properties.disabled);
        const hover: Hover = new Hover({
            onHoverStart: (event) => menu.hover(event.target, () => hover.isHovered()),
        });

        return (
            <MenuItemContext value={item}>
                {renderElement(
                    "div",
                    "menu-checkbox-item",
                    rest,
                    () => [
                        styles.item,
                        item.isHighlighted() && styles.open,
                        properties.disabled && state.inert,
                    ],
                    mergeProperties(hover.attributes(), {
                        role: "menuitemcheckbox" as const,
                        tabindex: -1,
                        get "aria-keyshortcuts"() {
                            return item.keys();
                        },
                        get "aria-describedby"() {
                            return item.choice();
                        },
                        get "aria-checked"() {
                            return properties.checked ? "true" : "false";
                        },
                        get "aria-disabled"() {
                            return properties.disabled ? "true" : undefined;
                        },
                        get "data-checked"() {
                            return properties.checked ? "" : undefined;
                        },
                        get "data-unchecked"() {
                            return properties.checked ? undefined : "";
                        },
                        get "data-disabled"() {
                            return properties.disabled ? "" : undefined;
                        },
                        "data-menu-item": "" as const,
                        ref: item.ref,
                        onFocus: item.onFocus,
                        id: item.id,
                        get hidden() {
                            return !item.isShown();
                        },
                        onClick: (event: MouseEvent) => {
                            // flip the check of an enabled item and run its action
                            if (!properties.disabled) {
                                properties.onCheckedChange?.(!properties.checked);
                            }
                            choose(event, menu, properties);
                        },
                        onKeyDown: (event: RenderEvent<KeyboardEvent>) => activate(event),
                        get children() {
                            return (
                                <>
                                    {properties.children}
                                    <span
                                        data-slot="menu-indicator"
                                        {...style.attrs(styles.indicator)}
                                    >
                                        <Show when={properties.checked}>
                                            <Icon icon="check" />
                                        </Show>
                                    </span>
                                </>
                            );
                        },
                    }),
                )}
            </MenuItemContext>
        );
    },
});

/** The properties of a menu item that checks and unchecks. */
export type MenuCheckboxItemProperties = ComponentProperties<typeof MenuCheckboxItem>;

/** Render a group of radio items that share one selected value. */
export function MenuRadioGroup(properties: MenuRadioGroupProperties): JSX.Element {
    // report the highlight, ending it only for the item that holds it
    const rest = omit(properties, "value", "onValueChange", "onHighlightChange");
    let highlight: string | undefined;
    const radio: MenuRadioState = {
        value: () => properties.value,
        select: (value) => {
            // report a change only, as selecting the checked item keeps the value
            if (value !== properties.value) {
                properties.onValueChange?.(value);
            }
        },
        highlight: (value) => {
            highlight = value;
            properties.onHighlightChange?.(value);
        },
        leave: (value) => {
            if (highlight === value) {
                highlight = undefined;
                properties.onHighlightChange?.(undefined);
            }
        },
    };

    return (
        <MenuRadioContext value={radio}>
            {renderElement("div", "menu-radio-group", rest, null, { role: "group" as const })}
        </MenuRadioContext>
    );
}

/** Render an item of a radio group, checked when its value is the group's. */
export const MenuRadioItem = defineComponent({
    name: "menuRadioItem",
    properties: MENU_CHECK_ITEM_PROPERTIES,
    render(
        properties: RenderProperties<MenuRadioItemAttributes, typeof MENU_CHECK_ITEM_PROPERTIES>,
    ): JSX.Element {
        // join the menu and its radio group, refusing an item outside a group
        const menu = useMenu();
        const radio = useContext(MenuRadioContext);
        if (radio === null) {
            throw new TypeError("a menu radio item needs a menu radio group around it");
        }
        const rest = omit(properties, "value", "onSelect", "disabled", "children");
        const isChecked = (): boolean => radio.value() === properties.value;
        const item = menu.join(() => properties.disabled);

        // preview the value while the item is highlighted, until it goes
        const value = untrack(() => properties.value);
        createEffect(item.isHighlighted, (isHighlighted) => {
            // preview it once highlighted
            if (isHighlighted) {
                radio.highlight(value);
            }
            // else stop previewing it
            else {
                radio.leave(value);
            }
        });
        onCleanup(() => radio.leave(value));
        const hover: Hover = new Hover({
            onHoverStart: (event) => menu.hover(event.target, () => hover.isHovered()),
        });

        return (
            <MenuItemContext value={item}>
                {renderElement(
                    "div",
                    "menu-radio-item",
                    rest,
                    () => [
                        styles.item,
                        item.isHighlighted() && styles.open,
                        properties.disabled && state.inert,
                    ],
                    mergeProperties(hover.attributes(), {
                        role: "menuitemradio" as const,
                        tabindex: -1,
                        get "aria-keyshortcuts"() {
                            return item.keys();
                        },
                        get "aria-describedby"() {
                            return item.choice();
                        },
                        get "aria-checked"() {
                            return isChecked() ? "true" : "false";
                        },
                        get "aria-disabled"() {
                            return properties.disabled ? "true" : undefined;
                        },
                        get "data-checked"() {
                            return isChecked() ? "" : undefined;
                        },
                        get "data-unchecked"() {
                            return isChecked() ? undefined : "";
                        },
                        get "data-disabled"() {
                            return properties.disabled ? "" : undefined;
                        },
                        "data-menu-item": "" as const,
                        ref: item.ref,
                        onFocus: item.onFocus,
                        id: item.id,
                        get hidden() {
                            return !item.isShown();
                        },
                        onClick: (event: MouseEvent) => {
                            // select the value of an enabled item and run its action
                            if (!properties.disabled) {
                                radio.select(properties.value);
                            }
                            choose(event, menu, properties);
                        },
                        onKeyDown: (event: RenderEvent<KeyboardEvent>) => activate(event),
                        get children() {
                            return (
                                <>
                                    {properties.children}
                                    <span
                                        data-slot="menu-indicator"
                                        {...style.attrs(styles.indicator)}
                                    >
                                        <Show when={isChecked()}>
                                            <Icon icon="fill/circle" size="0.5em" />
                                        </Show>
                                    </span>
                                </>
                            );
                        },
                    }),
                )}
            </MenuItemContext>
        );
    },
});

/** The properties of a radio item of a menu. */
export type MenuRadioItemProperties = ComponentProperties<typeof MenuRadioItem>;

/** Render a label over a group of items. */
export function MenuLabel(properties: MenuElementProperties<HTMLDivElement>): JSX.Element {
    const menu = useMenu();

    return renderElement("div", "menu-label", properties, styles.label, {
        get hidden() {
            return menu.isSearching();
        },
    });
}

/** Render a group of related items. */
export function MenuGroup(properties: MenuElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "menu-group", properties, null, { role: "group" });
}

/** Render a search field over a menu's items, lined up with their text. */
export function MenuSearch(properties: AutocompleteInputProperties): JSX.Element {
    return (
        <AutocompleteInput
            variant="plain"
            data-slot="menu-search"
            {...properties}
            xstyle={[styles.search, properties.xstyle]}
        />
    );
}

/** Render a line between groups of items. */
export function MenuSeparator(properties: MenuElementProperties<HTMLDivElement>): JSX.Element {
    const menu = useMenu();

    return renderElement("div", "menu-separator", properties, styles.separator, {
        role: "separator",
        get hidden() {
            return menu.isSearching();
        },
    });
}

/** Render a message while the search shows no item. */
export function MenuEmpty(properties: MenuElementProperties<HTMLDivElement>): JSX.Element {
    const menu = useMenu();
    const locale = useLocale();

    return (
        <Show when={menu.isSearching() && menu.list.collection.size() === 0}>
            {renderElement("div", "menu-empty", properties, styles.empty, {
                role: "presentation",
                get children() {
                    return properties.children ?? locale().render(t.context("label")`No results.`);
                },
            })}
        </Show>
    );
}

/** Render a row's icon or avatar before its text, in the room the menu reserves for every row. */
export function MenuMedia(properties: MenuElementProperties<HTMLSpanElement>): JSX.Element {
    // open the menu's room for media while the row shows some
    useMenu().addMedia();

    // hide it from the row's name, which its text gives
    return renderElement("span", "menu-media", properties, styles.media, { "aria-hidden": "true" });
}

/** Render the choice an item shows at its end, such as the one its submenu holds. */
export function MenuChoice(properties: MenuElementProperties<HTMLSpanElement>): JSX.Element {
    // describe the item by the choice, hiding it from the item's name
    const item = useContext(MenuItemContext);
    if (item === null) {
        throw new TypeError("a menu choice needs an item around it");
    }
    const id = createUniqueId();
    item.showChoice(id);
    onCleanup(() => item.showChoice(undefined));

    return renderElement("span", "menu-choice", properties, [styles.trailing, styles.choice], {
        id,
        "aria-hidden": "true",
        "data-menu-trailing": "",
    });
}

/** Render a control in a menu beside its label, lined up with the items. */
export function MenuField(properties: MenuElementProperties<HTMLDivElement>): JSX.Element {
    // size the control down to fit the row
    return (
        <Field
            orientation="horizontal"
            {...omit(properties, "children")}
            xstyle={[styles.field, properties.xstyle]}
        >
            <FieldSizeContext value="sm">{properties.children}</FieldSizeContext>
        </Field>
    );
}

/** Render the label of a menu's control, with its icon, at the size of an item's text. */
export function MenuFieldLabel(properties: LabelProperties): JSX.Element {
    return (
        <FieldLabel {...properties} xstyle={[text.chrome, styles.fieldLabel, properties.xstyle]} />
    );
}

/** Render the keyboard shortcut of an item at its end. */
export function MenuShortcut(properties: MenuShortcutProperties): JSX.Element {
    // name the keys on the item around it, and show them for sight alone
    const item = useContext(MenuItemContext);
    const actions = useActions();
    createEffect(
        () => actions.keyboard().aria(properties.keys),
        (keys) => {
            item?.showKeys(keys);
        },
    );

    return renderElement(
        "span",
        "menu-shortcut",
        omit(properties, "keys"),
        [text.xs, styles.trailing, styles.shortcut],
        {
            "aria-hidden": "true",
            "data-menu-trailing": "",
            get children() {
                return actions.keyboard().format(properties.keys);
            },
        },
    );
}

/** Render the item that opens a submenu on hover, Enter, Space or the arrow key toward it. */
export function MenuSubTrigger(
    properties: Omit<MenuItemProperties, "onSelect" | "variant">,
): JSX.Element {
    // read the submenu and the direction its arrow key points in
    const menu = useMenu();
    const locale = useLocale();
    const rest = omit(properties, "disabled", "children");
    const isEnabled = (): boolean => properties.disabled !== true;
    const parent = menu.parent;
    if (parent === null) {
        throw new TypeError("a menu sub trigger needs a submenu around it");
    }
    const id = menu.state.triggerId();
    const item = parent.join(() => !isEnabled());
    const opens = (key: string): boolean =>
        key === "Enter" ||
        key === " " ||
        key === (locale().direction === "rtl" ? "ArrowLeft" : "ArrowRight");

    // focus an enabled trigger under the pointer and open its submenu in place of any other
    const hover: Hover = new Hover({
        onHoverStart: (event) => {
            if (isEnabled()) {
                menu.hoverTrigger(event.target, () => hover.isHovered());
            }
        },
        onHoverEnd: (event) => menu.leaveTrigger(event),
    });

    return renderElement(
        "div",
        "menu-sub-trigger",
        rest,
        () => [
            styles.item,
            (menu.isOpen() || item.isHighlighted()) && styles.open,
            properties.disabled === true && state.inert,
        ],
        mergeProperties(hover.attributes(), {
            id: item.id ?? id,
            role: "menuitem" as const,
            get hidden() {
                return !item.isShown();
            },
            tabindex: -1,
            "aria-haspopup": "menu" as const,
            get "aria-expanded"() {
                return menu.isOpen() ? "true" : "false";
            },
            "aria-controls": menu.id,
            get "aria-disabled"() {
                return properties.disabled === true ? "true" : undefined;
            },
            get "aria-describedby"() {
                return item.choice();
            },
            "data-menu-item": "" as const,
            ref: [item.ref, (element: HTMLElement) => menu.setTrigger(element)],
            onFocus: item.onFocus,
            onClick: () => isEnabled() && menu.open("first"),
            onKeyDown: (event: KeyboardEvent & { readonly currentTarget: HTMLElement }) => {
                // open the submenu of an enabled trigger and focus its first item
                if (isEnabled() && opens(event.key)) {
                    event.preventDefault();
                    event.stopPropagation();
                    menu.open("first");
                }
            },
            // render the trigger's contents as a row of the parent menu
            get children() {
                return (
                    <MenuContext value={parent}>
                        <MenuItemContext value={item}>
                            {properties.children}
                            <span {...style.attrs(styles.chevron)}>
                                <Icon
                                    icon={
                                        locale().direction === "rtl"
                                            ? "chevron-left"
                                            : "chevron-right"
                                    }
                                />
                            </span>
                        </MenuItemContext>
                    </MenuContext>
                );
            },
        }),
    );
}

/** Move the focus within a menu, close it, or hand a horizontal arrow key to its menubar. */
function navigate(
    event: KeyboardEvent & { readonly currentTarget: HTMLDivElement },
    menu: MenuState,
    direction: Direction,
): void {
    // leave keys from a submenu to the submenu
    if (
        event.target instanceof Element &&
        event.target.closest("[role=menu]") !== event.currentTarget
    ) {
        return;
    }

    // close on Escape, on the arrow key back out of a submenu, and on Tab
    const back = direction === "rtl" ? "ArrowRight" : "ArrowLeft";
    const isControl =
        event.target instanceof Element &&
        event.target !== event.currentTarget &&
        event.target.closest("[data-menu-item]") === null;
    if (event.key === "Escape" || (event.key === back && menu.parent !== null && !isControl)) {
        event.preventDefault();
        event.stopPropagation();
        menu.close(true, new OpenChange(event.key === "Escape" ? "escape-key" : "none", event));
    } else if (event.key === "Tab") {
        menu.root().close(false, new OpenChange("focus-out", event));
    }
    // leave the other keys to a control in the menu, such as a field or a calendar
    else if (isControl) {
        return;
    }
    // hand left and right in a top menu to its menubar
    else if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && menu.parent === null) {
        menu.onCross?.(event, direction);
    }
    // enter the items from the menu itself, down at the first and up at the last
    else if (
        event.target === event.currentTarget &&
        (event.key === "ArrowDown" || event.key === "ArrowUp")
    ) {
        event.preventDefault();
        const delegate = menu.list.delegate;
        const target = event.key === "ArrowDown" ? delegate.first() : delegate.last();
        if (target !== undefined) {
            menu.list.focus.enter(target);
        }
    }
    // move with the arrow keys, Home, End and typed letters
    else {
        menu.list.focus.move(event, direction);
    }
}

/** Click an item on Enter and Space, as buttons do. */
function activate(event: RenderEvent<KeyboardEvent>): void {
    if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.currentTarget.click();
    }
}

/** Focus what a dialog would in an element: the control marked autofocus, the first, or itself. */
function focusControl(element: HTMLElement): void {
    const tabbables = tabbablesIn(element);
    const marked = tabbables.find((each) => each.autofocus);
    (marked ?? tabbables[0] ?? element).focus();
}

/** Focus an element, else what takes the focus in it first. */
function focusIn(element: HTMLElement | undefined): void {
    // go in where the element itself takes no focus, such as what a context menu opens from
    element?.focus();
    if (element !== undefined && element !== element.ownerDocument.activeElement) {
        const inside = element.querySelector<HTMLElement>("button, a[href], [tabindex]");
        (tabbablesIn(element)[0] ?? inside)?.focus();
    }
}

/** Run an item's action and close every menu unless the action prevents it. */
function choose(
    event: MouseEvent,
    menu: MenuState,
    properties: Pick<MenuItemProperties, "onSelect" | "disabled">,
): void {
    // ignore a disabled item
    if (properties.disabled === true) {
        return;
    }

    // run the action with a new select event, since a link item prevents the click's default
    const selected = new Event("select", { cancelable: true });
    properties.onSelect?.(selected);

    // close the menus and return the focus to the trigger, unless the action prevents it
    if (!selected.defaultPrevented) {
        menu.root().close(true, new OpenChange("item-press", event));
    }
}

/** The properties of a menu's action. */
export interface MenuActionProperties<Inputs extends ActionInputs = ActionInputs> {
    /** The action. */
    readonly action: Action<Inputs>;
    /** The values the item gives, the rest from where it runs. */
    readonly given?: Partial<ValuesOf<Inputs>>;
}

/** Render an action as the menu's item with its keys, left out where it cannot run. */
export function MenuAction<Inputs extends ActionInputs>(
    properties: MenuActionProperties<Inputs>,
): JSX.Element {
    // list the one action where the menu opened
    const source = usePageSource(properties);

    return (
        <Show when={source.entries()[0]}>
            {(entry) => <MenuEntryItem entry={entry()} source={source} />}
        </Show>
    );
}

/** Render the input of an action as a submenu's items, left out where it cannot run. */
export function MenuActionInput<Inputs extends ActionInputs>(
    properties: MenuActionProperties<Inputs>,
): JSX.Element {
    // list the one action where the menu opened
    const source = usePageSource(properties);

    return (
        <Show when={source.entries()[0]}>
            {(entry) => <MenuEntryInput entry={entry()} source={source} />}
        </Show>
    );
}

/** The properties of a menu's entry. */
export interface MenuEntryProperties {
    /** The entry. */
    readonly entry: MenuEntry;
    /** Where the entry lists and runs. */
    readonly source: MenuSource;
}

/** Render an entry as the menu's item: a submenu for its input, else a checkbox or an item. */
export function MenuEntryItem(properties: MenuEntryProperties): JSX.Element {
    // show the title and keys, and run it without a value
    const shortcut = () => (
        <Show when={properties.entry.shortcut}>
            {(pressed) => <MenuShortcut keys={pressed()} />}
        </Show>
    );
    const run = () => properties.source.run(properties.entry, undefined);

    // read the state of a checkbox, and whether a submenu asks for the input
    const check = () => {
        const current = properties.entry.state;

        return current.kind === "check" ? current : undefined;
    };
    const isAsked = () => {
        const { kind } = properties.entry.state;

        return kind === "pick" || kind === "enter";
    };

    return (
        <Show
            when={isAsked()}
            fallback={
                <Show
                    when={check()}
                    fallback={
                        <MenuItem
                            variant={properties.entry.isDestructive ? "destructive" : "default"}
                            onSelect={run}
                        >
                            {properties.entry.title}
                            {shortcut()}
                        </MenuItem>
                    }
                >
                    {(checked) => (
                        <MenuCheckboxItem checked={checked().isOn} onCheckedChange={run}>
                            {properties.entry.title}
                            {shortcut()}
                        </MenuCheckboxItem>
                    )}
                </Show>
            }
        >
            {/* Submenu that asks for the input, searched by its own field */}
            <Autocomplete filter={null}>
                <Menu>
                    <MenuSubTrigger>
                        {properties.entry.title}
                        {shortcut()}
                    </MenuSubTrigger>
                    <MenuContent side="right" align="start">
                        <MenuEntryInput entry={properties.entry} source={properties.source} />
                    </MenuContent>
                </Menu>
            </Autocomplete>
        </Show>
    );
}

/** Render the input of an entry: a search and its choices, a value in place, else the entry. */
export function MenuEntryInput(properties: MenuEntryProperties): JSX.Element {
    // follow the input while the menu is open, its choices by the menu's search
    const menu = useMenu();
    const locale = useLocale();
    const search = useContext(AutocompleteContext);
    const followed = properties.source.follow(
        untrack(() => properties.entry),
        () => (menu.root().isOpen() ? (search?.value() ?? "") : null),
    );
    const run = (value: JsonValue | undefined) => properties.source.run(properties.entry, value);

    // read the input a pick or an enter asks for
    const picked = () => {
        const current = properties.entry.state;

        return current.kind === "pick" ? current : undefined;
    };
    const entered = createMemo(() => {
        const current = properties.entry.state;

        return current.kind === "enter" ? ActionInput.from(current.input) : undefined;
    });

    return (
        <Switch
            fallback={
                // leave an input the menu cannot take to the action's own asking
                <MenuItem onSelect={() => run(undefined)}>{properties.entry.title}</MenuItem>
            }
        >
            <Match when={picked()}>
                {(pick) => (
                    <>
                        {/* Search where the menu has one, then the choices it finds */}
                        <Show when={search}>
                            <MenuSearch
                                aria-label={ActionInput.from(pick().input).title(locale())}
                                placeholder={ActionInput.from(pick().input).title(locale())}
                            />
                            <MenuSeparator />
                        </Show>
                        {/* Load the choices at each opening, showing the loader meanwhile */}
                        <Show when={menu.root().isOpen()}>
                            <Loading fallback={<Loader />}>
                                <MenuChoices
                                    input={followed}
                                    isRepeated={pick().isRepeated}
                                    run={run}
                                />
                                <MenuChoiceOffer input={followed} run={run} />
                                <MenuEmpty />
                            </Loading>
                        </Show>
                    </>
                )}
            </Match>
            <Match when={entered()}>
                {(input) => <MenuValue input={input()} followed={followed} run={run} />}
            </Match>
        </Switch>
    );
}

/** Render the value of an entry's input in a submenu: a day on a calendar, else a field. */
export function MenuValue(properties: {
    /** The input. */
    readonly input: ActionInput;
    /** The input as the submenu follows it. */
    readonly followed: MenuInput;
    /** Run the entry with a value. */
    readonly run: (value: JsonValue) => void;
}): JSX.Element {
    // start from the value every target shares
    const menu = useMenu();
    const locale = useLocale();
    const input = untrack(() => properties.input);
    const shared = () => {
        const [first, ...others] = properties.followed.values();

        return others.length === 0 ? first : undefined;
    };
    const written = () => {
        const value = shared();

        return typeof value === "string" || typeof value === "number" ? String(value) : "";
    };

    // show the text the person types over the shared value
    const [draft, setDraft] = createSignal<string | undefined>(undefined, { ownedWrite: true });

    // run the action with the value, then close every menu
    const take = (value: JsonValue) => {
        properties.run(value);
        menu.root().close(true, new OpenChange("item-press"));
    };

    // take a number or text on Enter, a number only once it reads as one
    const enter = (event: KeyboardEvent & { readonly currentTarget: HTMLInputElement }) => {
        const { value, valueAsNumber } = event.currentTarget;
        const isNumber = input.type.kind === "number";
        if (event.key === "Enter" && !(isNumber && Number.isNaN(valueAsNumber))) {
            event.preventDefault();
            take(isNumber ? valueAsNumber : value);
        }
    };

    return (
        <Show
            when={input.type.kind === "date"}
            fallback={
                <Input
                    aria-label={input.title(locale())}
                    type={MENU_INPUT_TYPES[input.type.kind] ?? "text"}
                    value={draft() ?? written()}
                    onInput={(event) => setDraft(event.currentTarget.value)}
                    onKeyDown={enter}
                />
            }
        >
            <Calendar
                mode="single"
                selected={PlainDate.safeParse(shared()).data}
                onSelect={take}
                autoFocus
            />
        </Show>
    );
}

/** Render a choice's icon and title in a menu item. */
function MenuChoiceLabel(properties: {
    /** The choice. */
    readonly choice: Choice;
}): JSX.Element {
    return (
        <>
            <MenuMedia>
                <ChoiceIcon choice={properties.choice} />
            </MenuMedia>
            {properties.choice.title}
        </>
    );
}

/** Render the choices of an entry's input as a submenu's items, marking those it has. */
function MenuChoices(properties: {
    /** The input as the submenu follows it. */
    readonly input: MenuInput;
    /** Whether a person picks several in a row, the menu staying open. */
    readonly isRepeated: boolean;
    /** Run the entry with a value. */
    readonly run: (value: JsonValue) => void;
}): JSX.Element {
    // read the values the targets have, one shared value keyed for the radio group
    const input = untrack(() => properties.input);
    const keys = createMemo(() => new Set(input.values().map((value) => canonicalize(value))));
    const isMarked = () => input.values().length > 0;
    const shared = () => {
        const [first, ...others] = input.values();

        return first === undefined || others.length > 0 ? undefined : canonicalize(first);
    };
    const pick = (key: string) => {
        const choice = input.choices().find((each) => canonicalize(each.value) === key);
        properties.run(present(choice, `the choice '${key}'`).value);
    };

    // show the keys a person has for each choice
    const shortcut = (choice: Choice) => (
        <Show when={input.shortcut(choice.value)}>
            {(pressed) => <MenuShortcut keys={pressed()} />}
        </Show>
    );

    return (
        <Show
            when={!properties.isRepeated}
            fallback={
                // mark each value the targets have, the menu staying open for another
                <For each={input.choices()}>
                    {(choice) => (
                        <MenuCheckboxItem
                            checked={keys().has(canonicalize(choice.value))}
                            onCheckedChange={() => properties.run(choice.value)}
                            onSelect={(event) => event.preventDefault()}
                        >
                            <MenuChoiceLabel choice={choice} />
                            {shortcut(choice)}
                        </MenuCheckboxItem>
                    )}
                </For>
            }
        >
            <Show
                when={isMarked()}
                fallback={
                    // offer the values as plain items while the targets have none
                    <For each={input.choices()}>
                        {(choice) => (
                            <MenuItem onSelect={() => properties.run(choice.value)}>
                                <MenuChoiceLabel choice={choice} />
                                {shortcut(choice)}
                            </MenuItem>
                        )}
                    </For>
                }
            >
                {/* Mark the one value the targets share, as a radio item */}
                <MenuRadioGroup value={shared()} onValueChange={pick}>
                    <For each={input.choices()}>
                        {(choice) => (
                            <MenuRadioItem value={canonicalize(choice.value)}>
                                <MenuChoiceLabel choice={choice} />
                                {shortcut(choice)}
                            </MenuRadioItem>
                        )}
                    </For>
                </MenuRadioGroup>
            </Show>
        </Show>
    );
}

/** The properties of a menu's creation of choices. */
export interface MenuChoiceCreateProperties {
    /** Create a choice titled by the text, which the menu picks once its input lists it. */
    readonly onCreate: (title: string) => Promise<void>;
    /** The menus inside, whose searches offer it. */
    readonly children: JSX.Element;
}

/** Offer creating a choice titled by the search text in the menus inside, picking it. */
export function MenuChoiceCreate(properties: MenuChoiceCreateProperties): JSX.Element {
    return (
        <MenuChoiceCreateContext value={properties.onCreate}>
            {properties.children}
        </MenuChoiceCreateContext>
    );
}

/** Render the creation of a choice the search text titles, absent while a choice has it. */
function MenuChoiceOffer(properties: {
    /** The input as the submenu follows it. */
    readonly input: MenuInput;
    /** Run the entry with a value. */
    readonly run: (value: JsonValue) => void;
}): JSX.Element {
    // offer the text typed, unless empty or a choice found has it as its title
    const menu = useMenu();
    const create = useContext(MenuChoiceCreateContext);
    const search = useContext(AutocompleteContext);
    const locale = useLocale();
    const typed = () => search?.value().trim() ?? "";
    const isOffered = () => {
        const lowered = typed().toLocaleLowerCase();
        const choices = properties.input.choices();

        return (
            lowered !== "" && !choices.some((each) => each.title.toLocaleLowerCase() === lowered)
        );
    };

    // create the choice, keeping the menu open until it lists it
    const [created, setCreated] = createSignal<string | undefined>(undefined, {
        ownedWrite: true,
    });
    const pick = async (event: Event, title: string) => {
        event.preventDefault();
        await present(create, "a menu's creation of choices")(title);
        setCreated(title.toLocaleLowerCase());
    };

    // read the created choice's value once the input lists it, as the input then takes it
    const listed = createMemo(() => {
        // find it among the input's choices by its title
        const title = created();
        const choices = properties.input.choices();

        return choices.find((each) => each.title.toLocaleLowerCase() === title)?.value;
    });

    // pick it once listed, then close every menu
    createEffect(
        () => listed(),
        (value) => {
            if (value !== undefined) {
                untrack(() => {
                    properties.run(value);
                    menu.root().close(true, new OpenChange("item-press"));
                });
            }
        },
    );

    return (
        <Show when={create !== null && isOffered()}>
            <MenuItem onSelect={(event) => void pick(event, typed())}>
                <MenuMedia>
                    <Icon icon="plus" />
                </MenuMedia>
                {locale().render(t.context("action")`Create '${argument("title")}'`, {
                    title: typed(),
                })}
            </MenuItem>
        </Show>
    );
}

/** Make the source of one action where the menu opened. */
function usePageSource<Inputs extends ActionInputs>(
    properties: MenuActionProperties<Inputs>,
): PageMenu {
    // follow the action, and take what it is given as the menu opens
    const menu = useMenu();
    const given = untrack(() => properties.given);

    return new PageMenu(
        useActions(),
        () => menu.origin(),
        () => [properties.action],
        given,
    );
}
