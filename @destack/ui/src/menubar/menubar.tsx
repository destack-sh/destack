import type { LabelProperties } from "../label/index.ts";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import { useOverflowEntry } from "../overflow/index.ts";
import * as style from "@destack/style";
import { color, radius, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import { createContext, type JSX, onCleanup, useContext, useLocale } from "@destack/view";
import { Hover } from "../interaction/index.ts";
import { ListState } from "../focus/index.ts";
import type { Direction } from "@destack/locale";
import { OpenChange } from "../layer/index.ts";
import {
    Menu,
    MenuCheckboxItem,
    MenuContent,
    MenuState,
    MenuGroup,
    MenuItem,
    MenuLabel,
    MenuRadioGroup,
    MenuRadioItem,
    MenuSeparator,
    MenuShortcut,
    MenuChoice,
    MenuMedia,
    MenuField,
    MenuFieldLabel,
    type MenuShortcutProperties,
    MenuSubTrigger,
    useMenu,
    type MenuContentProperties,
    type MenuElementProperties,
    type MenuItemProperties,
    type MenuRadioGroupProperties,
    type MenuRootProperties,
    type MenuItemAttributes,
    type MenuCheckboxItemAttributes,
    type MenuRadioItemAttributes,
    type MenuContentAttributes,
} from "../menu/index.ts";
import { renderElement } from "../render/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { surfaces } from "@destack/theme/surface.stylex";

/** The selector of a menubar's triggers. */
const TRIGGER = "[data-slot=menubar-trigger]";

/** The menubar of the nearest menubar, null outside one. */
const MenubarContext = createContext<MenubarState | null>(null);

/** The styles of a menubar and its triggers. */
const styles = style.create({
    menubar: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
        height: size[2],
        padding: space[1],
        borderWidth: stroke.border,
        borderColor: color.border,
        borderRadius: radius[3],
        backgroundColor: surfaces.ground,
    },
    trigger: {
        display: "flex",
        alignItems: "center",
        paddingBlock: space[1],
        paddingInline: space[2],
        borderRadius: radius[2],
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.hover },
            ":focus": color.selected,
        },
        color: {
            default: "inherit",
            ":focus": color.foreground,
        },
        fontWeight: weight.medium,
        cursor: "default",
        outlineStyle: "none",
    },
});

/** The menus of a menubar in order and the one whose trigger has the tab stop. */
export class MenubarState {
    /** The triggers in document order, by their menu's id, which left and right move between. */
    readonly list: ListState;
    /** The menu of each trigger's key. */
    readonly #menus: Map<string, MenuState>;

    /** Create a menubar without menus. */
    constructor() {
        this.list = new ListState({
            orientation: "horizontal",
            isLooping: true,
            isTypeahead: false,
        });
        this.#menus = new Map();
    }

    /** Add a menu until it unmounts, letting its open menu cross to its neighbours. */
    register(menu: MenuState): void {
        this.#menus.set(menu.id, menu);
        menu.onCross = (event, direction) => this.cross(menu, event, direction);
        onCleanup(() => this.#menus.delete(menu.id));
    }

    /** Report whether any menu of the bar is open. */
    isOpen(): boolean {
        return [...this.#menus.values()].some((menu) => menu.isOpen());
    }

    /** Close every menu of the bar. */
    closeAll(): void {
        for (const menu of this.#menus.values()) {
            menu.close(false);
        }
    }

    /** Close an open menu and open its neighbour in the arrow key's direction, wrapping around. */
    cross(menu: MenuState, event: KeyboardEvent, direction: Direction): void {
        // pick the neighbour, mirrored in right-to-left text
        const isForward = (event.key === "ArrowRight") === (direction === "ltr");
        const key = isForward
            ? this.list.delegate.after(menu.id)
            : this.list.delegate.before(menu.id);
        const next = key === undefined ? undefined : this.#menus.get(key);
        if (next === undefined) {
            return;
        }

        // move the open menu and the tab stop with it
        event.preventDefault();
        menu.close(false);
        this.list.focus.focus(next.id);
        next.open("first");
    }
}

/** Find the menubar around an element, refusing elements outside one. */
export function useMenubar(): MenubarState {
    const menubar = useContext(MenubarContext);
    if (menubar === null) {
        throw new TypeError("menubar elements need a menubar around them");
    }

    return menubar;
}

/** Render a bar of menus whose triggers left and right arrow keys move between. */
export function Menubar(properties: MenuElementProperties<HTMLDivElement>): JSX.Element {
    // share one bar with its menus and read the text direction
    const menubar = new MenubarState();
    const locale = useLocale();

    return (
        <MenubarContext value={menubar}>
            {renderElement("div", "menubar", properties, styles.menubar, {
                role: "menubar",
                onKeyDown: (event) => {
                    // move between the triggers, leaving keys from inside a menu to the menu
                    if (event.target instanceof Element && event.target.matches(TRIGGER)) {
                        menubar.list.focus.move(event, locale().direction);
                    }
                },
                onFocusOut: (event) => menubar.list.focus.focusOut(event),
            })}
        </MenubarContext>
    );
}

/** Hold the open state of one menu of a menubar. */
export function MenubarMenu(properties: Omit<MenuRootProperties, "state">): JSX.Element {
    // join the bar with a top menu of its own
    const bar = useMenubar();
    const menu = new MenuState(null, properties);
    bar.register(menu);

    return <Menu state={menu}>{properties.children}</Menu>;
}

/** Render the trigger of a menubar menu. */
export function MenubarTrigger(
    properties: Omit<
        MenuElementProperties<HTMLButtonElement>,
        | "ref"
        | "onClick"
        | "onPointerDown"
        | "onMouseDown"
        | "onKeyDown"
        | "onFocus"
        | "onPointerEnter"
    >,
): JSX.Element {
    // read the bar and the menu the trigger opens
    const bar = useMenubar();
    const menu = useMenu();
    let element: HTMLElement | undefined;
    const entry = useOverflowEntry({ kind: "item", element: () => element });
    bar.list.add({
        key: menu.id,
        text: () => menu.id,
        isDisabled: () => entry?.isHidden() === true,
        element: () => element,
    });

    // follow the pointer to this menu while another one is open
    const id = menu.state.triggerId();
    const hover = new Hover({
        onHoverStart: (event) => {
            if (bar.isOpen() && !menu.isOpen()) {
                bar.closeAll();
                event.target.focus();
                menu.open("none", new OpenChange("trigger-hover"));
            }
        },
    }).attributes();

    return renderElement(
        "button",
        "menubar-trigger",
        properties,
        () => [text.chrome, styles.trigger, menu.isOpen() && state.selected],
        {
            type: "button",
            id,
            role: "menuitem",
            "aria-haspopup": "menu",
            get "aria-expanded"() {
                return menu.isOpen() ? "true" : "false";
            },
            "aria-controls": menu.id,
            get tabindex() {
                return bar.list.focus.isActive(menu.id) ? 0 : -1;
            },
            ref: (trigger) => {
                element = trigger;
                menu.setTrigger(trigger);
            },
            onPointerDown: (event) => menu.release.press(event),
            onMouseDown: (event) => {
                // leave the focus to the menu a mouse opens
                if (menu.isOpen()) {
                    event.preventDefault();
                }
            },
            onClick: (event) => menu.release.click(event),
            onKeyDown: (event) => {
                // open on the down arrow key, focusing the first item
                if (event.key === "ArrowDown") {
                    event.preventDefault();
                    menu.open("first", new OpenChange("trigger-press", event));
                }
            },
            onFocus: () => bar.list.focus.enter(menu.id),
            get "data-hovered"() {
                return hover["data-hovered"];
            },
            onPointerEnter: hover.onPointerEnter,
            onPointerLeave: hover.onPointerLeave,
        },
    );
}

/** Render a menubar menu below its trigger. */
export const MenubarContent = defineComponent({
    name: "menubarContent",
    properties: MenuContent.properties,
    render(
        properties: RenderProperties<MenuContentAttributes, typeof MenuContent.properties>,
    ): JSX.Element {
        return <MenuContent data-slot="menubar-content" {...properties} />;
    },
});

/** The properties of a menubar's menu, its native attributes included. */
export type MenubarContentProperties = ComponentProperties<typeof MenubarContent>;

/** Render a group of related items. */
export function MenubarGroup(properties: MenuElementProperties<HTMLDivElement>): JSX.Element {
    return <MenuGroup data-slot="menubar-group" {...properties} />;
}

/** Render a label over a group of items. */
export function MenubarLabel(
    properties: MenuElementProperties<HTMLDivElement> & { readonly inset?: boolean },
): JSX.Element {
    return <MenuLabel data-slot="menubar-label" {...properties} />;
}

/** Render an item that runs its action and closes the menu. */
export const MenubarItem = defineComponent({
    name: "menubarItem",
    properties: MenuItem.properties,
    render(
        properties: RenderProperties<MenuItemAttributes, typeof MenuItem.properties>,
    ): JSX.Element {
        return <MenuItem data-slot="menubar-item" {...properties} />;
    },
});

/** The properties of a menubar's item, its native attributes included. */
export type MenubarItemProperties = ComponentProperties<typeof MenubarItem>;

/** Render an item that checks and unchecks. */
export const MenubarCheckboxItem = defineComponent({
    name: "menubarCheckboxItem",
    properties: MenuCheckboxItem.properties,
    render(
        properties: RenderProperties<
            MenuCheckboxItemAttributes,
            typeof MenuCheckboxItem.properties
        >,
    ): JSX.Element {
        return <MenuCheckboxItem data-slot="menubar-checkbox-item" {...properties} />;
    },
});

/** The properties of a menubar's item that checks, its native attributes included. */
export type MenubarCheckboxItemProperties = ComponentProperties<typeof MenubarCheckboxItem>;

/** Render a group of radio items that share one selected value. */
export function MenubarRadioGroup(properties: MenuRadioGroupProperties): JSX.Element {
    return <MenuRadioGroup data-slot="menubar-radio-group" {...properties} />;
}

/** Render an item of a radio group. */
export const MenubarRadioItem = defineComponent({
    name: "menubarRadioItem",
    properties: MenuRadioItem.properties,
    render(
        properties: RenderProperties<MenuRadioItemAttributes, typeof MenuRadioItem.properties>,
    ): JSX.Element {
        return <MenuRadioItem data-slot="menubar-radio-item" {...properties} />;
    },
});

/** The properties of a menubar's radio item, its native attributes included. */
export type MenubarRadioItemProperties = ComponentProperties<typeof MenubarRadioItem>;

/** Render a line between groups of items. */
export function MenubarSeparator(properties: MenuElementProperties<HTMLDivElement>): JSX.Element {
    return <MenuSeparator data-slot="menubar-separator" {...properties} />;
}

/** Render a row's icon or avatar before its text, in the room the menu reserves for every row. */
export function MenubarMedia(properties: MenuElementProperties<HTMLSpanElement>): JSX.Element {
    return <MenuMedia data-slot="menubar-media" {...properties} />;
}

/** Render the choice an item shows at its end, such as the one its submenu holds. */
export function MenubarChoice(properties: MenuElementProperties<HTMLSpanElement>): JSX.Element {
    return <MenuChoice data-slot="menubar-choice" {...properties} />;
}

/** Render a control in the menu beside its label, lined up with the items. */
export function MenubarField(properties: MenuElementProperties<HTMLDivElement>): JSX.Element {
    return <MenuField data-slot="menubar-field" {...properties} />;
}

/** Render the label of a control in the menu, with its icon. */
export function MenubarFieldLabel(properties: LabelProperties): JSX.Element {
    return <MenuFieldLabel data-slot="menubar-field-label" {...properties} />;
}

/** Render the keyboard shortcut of an item. */
export function MenubarShortcut(properties: MenuShortcutProperties): JSX.Element {
    return <MenuShortcut data-slot="menubar-shortcut" {...properties} />;
}

/** Hold the open state of a submenu. */
export function MenubarSub(properties: { readonly children?: JSX.Element }): JSX.Element {
    return <Menu>{properties.children}</Menu>;
}

/** Render the item that opens its submenu. */
export function MenubarSubTrigger(
    properties: Omit<MenuItemProperties, "onSelect" | "variant">,
): JSX.Element {
    return <MenuSubTrigger data-slot="menubar-sub-trigger" {...properties} />;
}

/** Render a submenu beside its trigger. */
export function MenubarSubContent(properties: Omit<MenuContentProperties, "side">): JSX.Element {
    return (
        <MenuContent data-slot="menubar-sub-content" side="right" align="start" {...properties} />
    );
}
