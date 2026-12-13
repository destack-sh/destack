import type { LabelProperties } from "../label/index.ts";
import { type JSX, omit, onCleanup, untrack } from "@destack/view";
import { controlOf, OpenChange, type TriggerProperties } from "../layer/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import {
    Menu,
    MenuCheckboxItem,
    MenuContent,
    MenuGroup,
    MenuItem,
    MenuLabel,
    MenuRadioGroup,
    MenuRadioItem,
    MenuEmpty,
    MenuSeparator,
    MenuShortcut,
    MenuChoice,
    MenuMedia,
    MenuField,
    MenuFieldLabel,
    type MenuShortcutProperties,
    MenuControl,
    MenuSubTrigger,
    useMenu,
    useMenuSearch,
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
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The properties of a dropdown menu's trigger, a native button's attributes included. */
export type DropdownMenuTriggerProperties<Payload = unknown> = ElementProperties &
    Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "class" | "style" | "ref"> &
    TriggerProperties<Payload, MenuControl<Payload>> & {
        /** Whether the up and down arrows open the menu, as they do outside a grid's cells. */
        readonly isOpenedByArrows?: boolean;
    };

/** Hold the open state of a menu that a button opens. */
export function DropdownMenu<Payload = unknown>(
    properties: MenuRootProperties<Payload>,
): JSX.Element {
    const search = useMenuSearch(null);
    const control = controlOf(properties, () => new MenuControl<Payload>(null, properties, search));

    return <Menu control={control}>{properties.children}</Menu>;
}

/** Render the element that opens its menu on click, Enter, Space and the arrows. */
export function DropdownMenuTrigger<Payload = unknown>(
    properties: DropdownMenuTriggerProperties<Payload>,
): JSX.Element {
    // open its root's menu, or the one it is given from elsewhere
    const given = untrack(() => properties.control);
    const control = given ?? useMenu();
    const id = control.state.triggerId();
    let element: HTMLElement | undefined;
    const triggerOf = (event: Event & { readonly currentTarget: HTMLElement }) => ({
        element: event.currentTarget,
        payload: properties.payload,
    });
    onCleanup(() => given?.drop(element));
    const rest = omit(properties, "control", "payload", "isOpenedByArrows");

    return renderElement("button", "dropdown-menu-trigger", rest, [], {
        type: "button",
        id,
        "aria-haspopup": "menu",
        get "aria-expanded"() {
            return control.state.isFrom(element) ? "true" : "false";
        },
        "aria-controls": control.id,
        // declare the menu the trigger opens, so the platform keeps it open on the press's release
        popovertarget: control.id,
        ref: (target: HTMLElement) => {
            element = target;
            if (given === undefined) {
                control.setTrigger(target);
            }
        },
        onPointerDown: (event) => control.release.press(event, triggerOf(event)),
        onMouseDown: (event) => {
            // leave the focus to the menu a mouse opens
            if (control.isOpen()) {
                event.preventDefault();
            }
        },
        onClick: (event) => {
            // open or close the menu here, instead of the platform toggling it
            event.preventDefault();
            control.release.click(event, triggerOf(event));
        },
        onKeyDown: (event) => {
            // open on the arrow keys where they open it, focusing the first or the last item
            const isArrow = event.key === "ArrowDown" || event.key === "ArrowUp";
            if (properties.isOpenedByArrows !== false && isArrow) {
                event.preventDefault();
                const focus = event.key === "ArrowDown" ? "first" : "last";
                control.open(focus, new OpenChange("trigger-press", event, triggerOf(event)));
            }
        },
    });
}

/** Render the menu beside its trigger. */
export const DropdownMenuContent = defineComponent({
    name: "dropdownMenuContent",
    properties: MenuContent.properties,
    render(
        properties: RenderProperties<MenuContentAttributes, typeof MenuContent.properties>,
    ): JSX.Element {
        return <MenuContent data-slot="dropdown-menu-content" {...properties} />;
    },
});

/** Render a group of related items. */
export function DropdownMenuGroup(properties: MenuElementProperties<HTMLDivElement>): JSX.Element {
    return <MenuGroup data-slot="dropdown-menu-group" {...properties} />;
}

/** Render a label over a group of items. */
export function DropdownMenuLabel(
    properties: MenuElementProperties<HTMLDivElement> & { readonly inset?: boolean },
): JSX.Element {
    return <MenuLabel data-slot="dropdown-menu-label" {...properties} />;
}

/** Render an item that runs its action and closes the menu. */
export const DropdownMenuItem = defineComponent({
    name: "dropdownMenuItem",
    properties: MenuItem.properties,
    render(
        properties: RenderProperties<MenuItemAttributes, typeof MenuItem.properties>,
    ): JSX.Element {
        return <MenuItem data-slot="dropdown-menu-item" {...properties} />;
    },
});

/** Render an item that checks and unchecks. */
export const DropdownMenuCheckboxItem = defineComponent({
    name: "dropdownMenuCheckboxItem",
    properties: MenuCheckboxItem.properties,
    render(
        properties: RenderProperties<
            MenuCheckboxItemAttributes,
            typeof MenuCheckboxItem.properties
        >,
    ): JSX.Element {
        return <MenuCheckboxItem data-slot="dropdown-menu-checkbox-item" {...properties} />;
    },
});

/** The properties of a dropdown menu's item that checks, its native attributes included. */
export type DropdownMenuCheckboxItemProperties = ComponentProperties<
    typeof DropdownMenuCheckboxItem
>;

/** Render a group of radio items that share one selected value. */
export function DropdownMenuRadioGroup(properties: MenuRadioGroupProperties): JSX.Element {
    return <MenuRadioGroup data-slot="dropdown-menu-radio-group" {...properties} />;
}

/** Render an item of a radio group. */
export const DropdownMenuRadioItem = defineComponent({
    name: "dropdownMenuRadioItem",
    properties: MenuRadioItem.properties,
    render(
        properties: RenderProperties<MenuRadioItemAttributes, typeof MenuRadioItem.properties>,
    ): JSX.Element {
        return <MenuRadioItem data-slot="dropdown-menu-radio-item" {...properties} />;
    },
});

/** The properties of a dropdown menu's radio item, its native attributes included. */
export type DropdownMenuRadioItemProperties = ComponentProperties<typeof DropdownMenuRadioItem>;

/** Render a line between groups of items. */
export function DropdownMenuSeparator(
    properties: MenuElementProperties<HTMLDivElement>,
): JSX.Element {
    return <MenuSeparator data-slot="dropdown-menu-separator" {...properties} />;
}

/** Render a message while the search shows no item. */
export function DropdownMenuEmpty(properties: MenuElementProperties<HTMLDivElement>): JSX.Element {
    return <MenuEmpty data-slot="dropdown-menu-empty" {...properties} />;
}

/** Render a row's icon or avatar before its text, in the room the menu reserves for every row. */
export function DropdownMenuMedia(properties: MenuElementProperties<HTMLSpanElement>): JSX.Element {
    return <MenuMedia data-slot="dropdown-menu-media" {...properties} />;
}

/** Render the choice an item shows at its end, such as the one its submenu holds. */
export function DropdownMenuChoice(
    properties: MenuElementProperties<HTMLSpanElement>,
): JSX.Element {
    return <MenuChoice data-slot="dropdown-menu-choice" {...properties} />;
}

/** Render a control in the menu beside its label, lined up with the items. */
export function DropdownMenuField(properties: MenuElementProperties<HTMLDivElement>): JSX.Element {
    return <MenuField data-slot="dropdown-menu-field" {...properties} />;
}

/** Render the label of a control in the menu, with its icon. */
export function DropdownMenuFieldLabel(properties: LabelProperties): JSX.Element {
    return <MenuFieldLabel data-slot="dropdown-menu-field-label" {...properties} />;
}

/** Render the keyboard shortcut of an item. */
export function DropdownMenuShortcut(properties: MenuShortcutProperties): JSX.Element {
    return <MenuShortcut data-slot="dropdown-menu-shortcut" {...properties} />;
}

/** Hold the open state of a submenu. */
export function DropdownMenuSub(properties: { readonly children?: JSX.Element }): JSX.Element {
    return <Menu>{properties.children}</Menu>;
}

/** Render the item that opens its submenu. */
export function DropdownMenuSubTrigger(
    properties: Omit<MenuItemProperties, "onSelect" | "variant">,
): JSX.Element {
    return <MenuSubTrigger data-slot="dropdown-menu-sub-trigger" {...properties} />;
}

/** Render a submenu beside its trigger. */
export function DropdownMenuSubContent(
    properties: Omit<MenuContentProperties, "side">,
): JSX.Element {
    return (
        <MenuContent
            data-slot="dropdown-menu-sub-content"
            side="right"
            align="start"
            {...properties}
        />
    );
}
