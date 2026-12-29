import * as style from "@destack/style";
import type { LabelProperties } from "../label/index.ts";
import { type JSX, omit, onCleanup, untrack, useEnvironment } from "@destack/view";
import { MenuActionList } from "../action/action-menu.tsx";
import { focusableAround } from "../focus/index.ts";
import { LongPress } from "../interaction/index.ts";
import { stateOf, OpenChange, type TriggerProperties } from "../layer/index.ts";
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
    MenuState,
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
} from "../menu/index.ts";
import { contentOr, mergeProperties, renderElement } from "../render/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The styles of the area a context menu opens over. */
const styles = style.create({
    trigger: {
        // leave a long press to the menu on iOS
        WebkitTouchCallout: "none",
    },
    // take the control's size, which the menu stands below
    control: {
        display: "flex",
        flexShrink: 0,
        WebkitTouchCallout: "none",
    },
});

/** Hold the open state of a menu that a right click or the context menu key opens. */
export function ContextMenu<Payload = unknown>(
    properties: MenuRootProperties<Payload>,
): JSX.Element {
    const search = useMenuSearch(null);
    const state = stateOf(properties, () => new MenuState<Payload>(null, properties, search));

    return <Menu state={state}>{properties.children}</Menu>;
}

/** Render the area whose context menu event opens the menu at the pointer. */
export function ContextMenuTrigger<Payload = unknown>(
    properties: TriggerProperties<Payload, MenuState<Payload>> &
        Omit<MenuElementProperties<HTMLDivElement>, "ref" | "onContextMenu" | "onPointerDown">,
): JSX.Element {
    // open its root's menu, or the one it is given from elsewhere
    const given = untrack(() => properties.state);
    const state = given ?? useMenu();
    const rest = omit(properties, "state", "payload");
    let element: HTMLElement | undefined;
    onCleanup(() => given?.drop(element));
    const change = (event: Event, area: HTMLElement) =>
        new OpenChange("trigger-press", event, {
            element: focusableAround(event.target, area),
            payload: properties.payload,
        });

    // open under a finger that stays, and choose the item it slides to
    const press = new LongPress(
        {
            pointerType: "touch",
            onLongPress: ({ pressed, target }) => {
                const point = { x: pressed.clientX, y: pressed.clientY };
                state.open("first", change(pressed, target), point);
                state.release.await(pressed);
            },
        },
        useEnvironment().clock,
    );

    return renderElement(
        "div",
        "context-menu-trigger",
        rest,
        styles.trigger,
        mergeProperties(press.attributes(), {
            "data-context-menu": "",
            ref: (target: HTMLDivElement) => {
                element = target;
                if (given === undefined) {
                    state.setTrigger(target);
                }
            },
            onContextMenu: (event: MouseEvent & { readonly currentTarget: HTMLElement }) => {
                // leave a press an inner trigger opened its menu for
                if (event.defaultPrevented) {
                    return;
                }

                // open at the pointer, wait for one still down, and focus the first item
                event.preventDefault();
                const point = { x: event.clientX, y: event.clientY };
                state.open("first", change(event, event.currentTarget), point);
                if (event.buttons !== 0) {
                    state.release.await(event);
                }
            },
        }),
    );
}

/** Render the area of one control, whose long press or context menu opens the menu below it. */
export function ContextMenuControl(properties: {
    /** The control. */
    readonly children: JSX.Element;
}): JSX.Element {
    // open below the control, focusing the first item
    const menu = useMenu();
    const open = (event: Event, area: HTMLElement) => {
        const element = focusableAround(event.target, area);
        menu.open("first", new OpenChange("trigger-press", event, { element, payload: undefined }));
    };

    // open under a finger or a mouse that stays, and choose the item it slides to
    const press = new LongPress(
        {
            onLongPress: ({ pressed, target }) => {
                open(pressed, target);
                menu.release.await(pressed);
            },
        },
        useEnvironment().clock,
    );

    return renderElement(
        "div",
        "context-menu-control",
        properties,
        styles.control,
        mergeProperties(press.attributes(), {
            "data-context-menu": "",
            ref: (target: HTMLDivElement) => menu.setTrigger(target),
            onContextMenu: (event: MouseEvent & { readonly currentTarget: HTMLElement }) => {
                // leave the menu a long press opened
                event.preventDefault();
                if (menu.isOpen()) {
                    return;
                }

                // open below, waiting for a pointer still down
                open(event, event.currentTarget);
                if (event.buttons !== 0) {
                    menu.release.await(event);
                }
            },
        }),
    );
}

/** Render the menu where it opened, the actions on what it is on by default. */
export function ContextMenuContent(properties: Omit<MenuContentProperties, "side">): JSX.Element {
    return (
        <MenuContent data-slot="context-menu-content" {...properties}>
            {contentOr(properties, () => (
                <MenuActionList />
            ))}
        </MenuContent>
    );
}

/** Render a group of related items. */
export function ContextMenuGroup(properties: MenuElementProperties<HTMLDivElement>): JSX.Element {
    return <MenuGroup data-slot="context-menu-group" {...properties} />;
}

/** Render a label over a group of items. */
export function ContextMenuLabel(
    properties: MenuElementProperties<HTMLDivElement> & { readonly inset?: boolean },
): JSX.Element {
    return <MenuLabel data-slot="context-menu-label" {...properties} />;
}

/** Render an item that runs its action and closes the menu. */
export const ContextMenuItem = defineComponent({
    name: "contextMenuItem",
    properties: MenuItem.properties,
    render(
        properties: RenderProperties<MenuItemAttributes, typeof MenuItem.properties>,
    ): JSX.Element {
        return <MenuItem data-slot="context-menu-item" {...properties} />;
    },
});

/** The properties of a context menu's item, its native attributes included. */
export type ContextMenuItemProperties = ComponentProperties<typeof ContextMenuItem>;

/** Render an item that checks and unchecks. */
export const ContextMenuCheckboxItem = defineComponent({
    name: "contextMenuCheckboxItem",
    properties: MenuCheckboxItem.properties,
    render(
        properties: RenderProperties<
            MenuCheckboxItemAttributes,
            typeof MenuCheckboxItem.properties
        >,
    ): JSX.Element {
        return <MenuCheckboxItem data-slot="context-menu-checkbox-item" {...properties} />;
    },
});

/** The properties of a context menu's item that checks, its native attributes included. */
export type ContextMenuCheckboxItemProperties = ComponentProperties<typeof ContextMenuCheckboxItem>;

/** Render a group of radio items that share one selected value. */
export function ContextMenuRadioGroup(properties: MenuRadioGroupProperties): JSX.Element {
    return <MenuRadioGroup data-slot="context-menu-radio-group" {...properties} />;
}

/** Render an item of a radio group. */
export const ContextMenuRadioItem = defineComponent({
    name: "contextMenuRadioItem",
    properties: MenuRadioItem.properties,
    render(
        properties: RenderProperties<MenuRadioItemAttributes, typeof MenuRadioItem.properties>,
    ): JSX.Element {
        return <MenuRadioItem data-slot="context-menu-radio-item" {...properties} />;
    },
});

/** The properties of a context menu's radio item, its native attributes included. */
export type ContextMenuRadioItemProperties = ComponentProperties<typeof ContextMenuRadioItem>;

/** Render a line between groups of items. */
export function ContextMenuSeparator(
    properties: MenuElementProperties<HTMLDivElement>,
): JSX.Element {
    return <MenuSeparator data-slot="context-menu-separator" {...properties} />;
}

/** Render a message while the search shows no item. */
export function ContextMenuEmpty(properties: MenuElementProperties<HTMLDivElement>): JSX.Element {
    return <MenuEmpty data-slot="context-menu-empty" {...properties} />;
}

/** Render a row's icon or avatar before its text, in the room the menu reserves for every row. */
export function ContextMenuMedia(properties: MenuElementProperties<HTMLSpanElement>): JSX.Element {
    return <MenuMedia data-slot="context-menu-media" {...properties} />;
}

/** Render the choice an item shows at its end, such as the one its submenu holds. */
export function ContextMenuChoice(properties: MenuElementProperties<HTMLSpanElement>): JSX.Element {
    return <MenuChoice data-slot="context-menu-choice" {...properties} />;
}

/** Render a control in the menu beside its label, lined up with the items. */
export function ContextMenuField(properties: MenuElementProperties<HTMLDivElement>): JSX.Element {
    return <MenuField data-slot="context-menu-field" {...properties} />;
}

/** Render the label of a control in the menu, with its icon. */
export function ContextMenuFieldLabel(properties: LabelProperties): JSX.Element {
    return <MenuFieldLabel data-slot="context-menu-field-label" {...properties} />;
}

/** Render the keyboard shortcut of an item. */
export function ContextMenuShortcut(properties: MenuShortcutProperties): JSX.Element {
    return <MenuShortcut data-slot="context-menu-shortcut" {...properties} />;
}

/** Hold the open state of a submenu. */
export function ContextMenuSub(properties: { readonly children?: JSX.Element }): JSX.Element {
    return <Menu>{properties.children}</Menu>;
}

/** Render the item that opens its submenu. */
export function ContextMenuSubTrigger(
    properties: Omit<MenuItemProperties, "onSelect" | "variant">,
): JSX.Element {
    return <MenuSubTrigger data-slot="context-menu-sub-trigger" {...properties} />;
}

/** Render a submenu beside its trigger. */
export function ContextMenuSubContent(
    properties: Omit<MenuContentProperties, "side">,
): JSX.Element {
    return (
        <MenuContent
            data-slot="context-menu-sub-content"
            side="right"
            align="start"
            {...properties}
        />
    );
}
