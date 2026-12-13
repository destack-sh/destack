import { t } from "@destack/locale";
import { defineScenario, type PropertiesOf } from "@destack/scenario";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { Switch } from "../switch/index.ts";
import { createSignal, type JSX, omit } from "@destack/view";
import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuChoice,
    DropdownMenuContent,
    DropdownMenuField,
    DropdownMenuFieldLabel,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuMedia,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuShortcut,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from "./dropdown-menu.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** A note's actions behind a button. */
export const dropdownMenuDefault = defineScenario({
    of: DropdownMenu,
    name: "default",
    description: t`A note's actions behind a button, reporting the action it runs.`,
    render: (properties) => <NoteMenu {...properties} />,
});

/** A note's actions open below their button. */
export const dropdownMenuOpen = defineScenario({
    of: DropdownMenu,
    name: "open",
    description: t`A note's actions open below their button.`,
    render: (properties) => <NoteMenu {...properties} />,
    when: [{ set: { defaultOpen: true } }],
});

/** A note's actions, duplicating it unavailable. */
export const dropdownMenuItemDisabled = defineScenario({
    of: DropdownMenuItem,
    name: "disabled",
    description: t`A note's actions, duplicating it unavailable.`,
    render: (properties) => <NoteMenu duplicate={properties} />,
    when: [{ set: { disabled: true } }],
});

/** A note's actions with options that check. */
export const dropdownMenuCheckable = defineScenario({
    of: DropdownMenu,
    name: "checkable",
    description: t`A note's actions with a box that pins it and the order its list sorts by.`,
    render: (properties) => <NoteMenu {...properties} isCheckable />,
});

/** A note's actions led by icons, its folder at the end of its submenu and its pin in place. */
export const dropdownMenuIcons = defineScenario({
    of: DropdownMenu,
    name: "icons",
    description: t`A note's actions led by icons, showing its folder and pinning it in place.`,
    render: (properties) => <IconNoteMenu {...properties} />,
    when: [{ set: { defaultOpen: true } }],
});

/** A note's actions open beside their button, laid out by the menu's side and alignment. */
export const dropdownMenuContentDefault = defineScenario({
    of: DropdownMenuContent,
    name: "default",
    description: t`A note's actions open beside their button, laid out by the menu's side and alignment.`,
    render: (properties) => <NoteMenu defaultOpen content={properties} />,
});

/** A note's menu its owner opens and closes, reporting each request to change it. */
export const dropdownMenuControlled = defineScenario({
    of: DropdownMenu,
    name: "controlled",
    description: t`A note's actions its owner opens and closes, reporting each request to change it.`,
    render: (properties) => {
        const [requested, setRequested] = createSignal("");

        return (
            <>
                <NoteMenu {...properties} onOpenChange={(open) => setRequested(String(open))} />
                <output aria-label="Requested">{requested()}</output>
            </>
        );
    },
    when: [{ set: { open: false } }],
});

/** A note's options, pinning it set on its own. */
export const dropdownMenuCheckboxItemDefault = defineScenario({
    of: DropdownMenuCheckboxItem,
    name: "default",
    description: t`A note's options, pinning it set on its own.`,
    render: (properties) => <NoteMenu defaultOpen isCheckable pinned={properties} />,
});

/** A note's options, ordering by title set on its own. */
export const dropdownMenuRadioItemDefault = defineScenario({
    of: DropdownMenuRadioItem,
    name: "default",
    description: t`A note's options, ordering by title set on its own.`,
    render: (properties) => <NoteMenu defaultOpen isCheckable title={properties} />,
});

/** Render a note's actions, reporting the action they run, varying an item or the options. */
function NoteMenu(
    properties: PropertiesOf<typeof DropdownMenu> & {
        /** The properties of the item that duplicates the note. */
        readonly duplicate?: PropertiesOf<typeof DropdownMenuItem>;
        /** Whether the menu has options that check. */
        readonly isCheckable?: boolean;
        /** The properties of the option that pins the note. */
        readonly pinned?: PropertiesOf<typeof DropdownMenuCheckboxItem>;
        /** The properties of the option that orders by title. */
        readonly title?: PropertiesOf<typeof DropdownMenuRadioItem>;
        /** The side and alignment of the open menu. */
        readonly content?: PropertiesOf<typeof DropdownMenuContent>;
    },
): JSX.Element {
    // report the action run, the pin and the order
    const [action, setAction] = createSignal("");
    const [isPinned, setPinned] = createSignal(false);
    const [order, setOrder] = createSignal("edited");

    return (
        <>
            <DropdownMenu
                {...omit(properties, "duplicate", "isCheckable", "pinned", "title", "content")}
            >
                <DropdownMenuTrigger
                    render={(attributes) => <Button {...attributes} variant="outline" />}
                >
                    Note
                </DropdownMenuTrigger>
                <DropdownMenuContent {...properties.content}>
                    <DropdownMenuLabel>Groceries</DropdownMenuLabel>
                    <DropdownMenuItem onSelect={() => setAction("rename")}>
                        Rename
                        <DropdownMenuShortcut keys="mod+r" />
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        onSelect={() => setAction("duplicate")}
                        {...properties.duplicate}
                    >
                        Duplicate
                    </DropdownMenuItem>
                    <DropdownMenuSub>
                        <DropdownMenuSubTrigger>Move to</DropdownMenuSubTrigger>
                        <DropdownMenuSubContent>
                            <DropdownMenuItem onSelect={() => setAction("trips")}>
                                Trips
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => setAction("work")}>
                                Work
                            </DropdownMenuItem>
                        </DropdownMenuSubContent>
                    </DropdownMenuSub>
                    {properties.isCheckable === true ? (
                        <>
                            <DropdownMenuSeparator />
                            <DropdownMenuCheckboxItem
                                checked={isPinned()}
                                onCheckedChange={setPinned}
                                {...properties.pinned}
                            >
                                Pinned
                            </DropdownMenuCheckboxItem>
                            <DropdownMenuRadioGroup value={order()} onValueChange={setOrder}>
                                <DropdownMenuRadioItem value="edited">
                                    Last edited
                                </DropdownMenuRadioItem>
                                <DropdownMenuRadioItem value="title" {...properties.title}>
                                    Title
                                </DropdownMenuRadioItem>
                            </DropdownMenuRadioGroup>
                        </>
                    ) : undefined}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onSelect={() => setAction("delete")}>
                        Delete
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            <output aria-label="Action">{action()}</output>
        </>
    );
}

/** Move through an open dropdown menu with the keys. */
export const dropdownMenuMoveThroughItems = defineScenario({
    of: DropdownMenu,
    interaction: viewInteraction,
    name: "moveThroughItems",
    description: t`Open a dropdown menu by pointer onto the menu, then move into and through its items.`,
    from: dropdownMenuItemDisabled,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Note" },
            then: [
                { focused: {}, is: "Note" },
                { state: "expanded", of: { role: "button", name: "Note" }, is: true },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Rename" },
                { state: "expanded", of: { role: "button", name: "Note" }, is: true },
                {
                    attribute: "data-popover-open",
                    of: { css: "[data-slot=dropdown-menu-content]" },
                    is: "dropdown-menu-trigger",
                },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Move to" },
                { state: "expanded", of: { role: "button", name: "Note" }, is: true },
                {
                    attribute: "data-popover-open",
                    of: { css: "[data-slot=dropdown-menu-content]" },
                    is: "dropdown-menu-trigger",
                },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Delete" },
                { state: "expanded", of: { role: "button", name: "Note" }, is: true },
                {
                    attribute: "data-popover-open",
                    of: { css: "[data-slot=dropdown-menu-content]" },
                    is: "dropdown-menu-trigger",
                },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Rename" },
                { state: "expanded", of: { role: "button", name: "Note" }, is: true },
                {
                    attribute: "data-popover-open",
                    of: { css: "[data-slot=dropdown-menu-content]" },
                    is: "dropdown-menu-trigger",
                },
            ],
        },
        {
            press: "ArrowUp",
            then: [
                { focused: {}, is: "Delete" },
                { state: "expanded", of: { role: "button", name: "Note" }, is: true },
                {
                    attribute: "data-popover-open",
                    of: { css: "[data-slot=dropdown-menu-content]" },
                    is: "dropdown-menu-trigger",
                },
            ],
        },
        {
            press: "End",
            then: [
                { focused: {}, is: "Delete" },
                { state: "expanded", of: { role: "button", name: "Note" }, is: true },
                {
                    attribute: "data-popover-open",
                    of: { css: "[data-slot=dropdown-menu-content]" },
                    is: "dropdown-menu-trigger",
                },
            ],
        },
        {
            press: "Home",
            then: [
                { focused: {}, is: "Rename" },
                { state: "expanded", of: { role: "button", name: "Note" }, is: true },
                {
                    attribute: "data-popover-open",
                    of: { css: "[data-slot=dropdown-menu-content]" },
                    is: "dropdown-menu-trigger",
                },
            ],
        },
        {
            press: "d",
            then: [
                { focused: {}, is: "Delete" },
                { state: "expanded", of: { role: "button", name: "Note" }, is: true },
                {
                    attribute: "data-popover-open",
                    of: { css: "[data-slot=dropdown-menu-content]" },
                    is: "dropdown-menu-trigger",
                },
            ],
        },
        {
            press: "m",
            then: [
                { focused: {}, is: "Move to" },
                { state: "expanded", of: { role: "button", name: "Note" }, is: true },
                {
                    attribute: "data-popover-open",
                    of: { css: "[data-slot=dropdown-menu-content]" },
                    is: "dropdown-menu-trigger",
                },
            ],
        },
    ],
});

/** Close a dropdown menu on Escape. */
export const dropdownMenuCloseOnEscape = defineScenario({
    of: DropdownMenu,
    interaction: viewInteraction,
    name: "closeOnEscape",
    description: t`Close a dropdown menu on Escape and return the focus to its trigger.`,
    from: dropdownMenuItemDisabled,
    parameters: {},
    when: [
        {
            focus: { role: "button", name: "Note" },
            then: [
                { focused: {}, is: "Note" },
                { state: "expanded", of: { role: "button", name: "Note" }, is: false },
                {
                    attribute: "data-popover-open",
                    of: { css: "[data-slot=dropdown-menu-content]" },
                    is: null,
                },
            ],
        },
        {
            press: "ArrowUp",
            then: [
                { focused: {}, is: "Delete" },
                { state: "expanded", of: { role: "button", name: "Note" }, is: true },
                {
                    attribute: "data-popover-open",
                    of: { css: "[data-slot=dropdown-menu-content]" },
                    is: "dropdown-menu-trigger",
                },
            ],
        },
        {
            press: "Escape",
            then: [
                { focused: {}, is: "Note" },
                { state: "expanded", of: { role: "button", name: "Note" }, is: false },
                {
                    attribute: "data-popover-open",
                    of: { css: "[data-slot=dropdown-menu-content]" },
                    is: null,
                },
            ],
        },
    ],
});

/** Choose a dropdown menu's item with Enter. */
export const dropdownMenuChooseWithEnter = defineScenario({
    of: DropdownMenu,
    interaction: viewInteraction,
    name: "chooseWithEnter",
    description: t`Choose an item with Enter, running its action and closing the menu.`,
    from: dropdownMenuItemDisabled,
    parameters: {},
    when: [
        {
            focus: { role: "button", name: "Note" },
            then: [{ focused: {}, is: "Note" }],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Rename" },
                { state: "expanded", of: { role: "button", name: "Note" }, is: true },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "Enter",
            then: [
                { focused: {}, is: "Note" },
                { state: "expanded", of: { role: "button", name: "Note" }, is: false },
                { text: { role: "status" }, is: "rename" },
            ],
        },
    ],
});

/** Enter and leave a submenu with the arrow keys. */
export const dropdownMenuEnterAndLeaveSubmenu = defineScenario({
    of: DropdownMenu,
    interaction: viewInteraction,
    name: "enterAndLeaveSubmenu",
    description: t`Open a submenu with the arrow key toward it and leave it with the arrow key back.`,
    from: dropdownMenuItemDisabled,
    parameters: {},
    when: [
        {
            focus: { role: "button", name: "Note" },
            then: [{ focused: {}, is: "Note" }],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Rename" },
                {
                    state: "expanded",
                    of: { css: "[data-slot=dropdown-menu-sub-trigger]" },
                    is: false,
                },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Move to" },
                {
                    state: "expanded",
                    of: { css: "[data-slot=dropdown-menu-sub-trigger]" },
                    is: false,
                },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Trips" },
                {
                    state: "expanded",
                    of: { css: "[data-slot=dropdown-menu-sub-trigger]" },
                    is: true,
                },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowLeft",
            then: [
                { focused: {}, is: "Move to" },
                {
                    state: "expanded",
                    of: { css: "[data-slot=dropdown-menu-sub-trigger]" },
                    is: false,
                },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Trips" },
                {
                    state: "expanded",
                    of: { css: "[data-slot=dropdown-menu-sub-trigger]" },
                    is: true,
                },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: " ",
            then: [
                { focused: {}, is: "Note" },
                {
                    state: "expanded",
                    of: { css: "[data-slot=dropdown-menu-sub-trigger]" },
                    is: false,
                },
                { text: { role: "status" }, is: "trips" },
            ],
        },
    ],
});

/** Leave an unavailable item without running it. */
export const dropdownMenuLeaveUnavailableOptions = defineScenario({
    of: DropdownMenu,
    interaction: viewInteraction,
    name: "leaveUnavailableOptions",
    description: t`Leave an unavailable item without running it, keeping the menu open.`,
    from: dropdownMenuItemDisabled,
    parameters: {},
    when: [
        { click: { role: "button", name: "Note" } },
        { click: { role: "menuitem", name: "Duplicate" } },
    ],
    then: [
        { state: "expanded", of: { role: "button", name: "Note" }, is: true },
        { text: { role: "status", name: "Action" }, is: "" },
    ],
});

/** Open a menu by its owner onto its first item. */
export const dropdownMenuOpenByOwner = defineScenario({
    of: DropdownMenu,
    interaction: viewInteraction,
    name: "openByOwner",
    description: t`Open a controlled dropdown menu by its open property onto its first item.`,
    from: dropdownMenuControlled,
    parameters: {},
    when: [{ set: { open: true } }],
    then: [
        {
            attribute: "data-popover-open",
            of: { css: "[data-slot=dropdown-menu-content]" },
            is: "dropdown-menu-trigger",
        },
        { focused: {}, is: "Rename" },
    ],
});

/** Keep a controlled menu open until its owner closes it. */
export const dropdownMenuStayOpenUntilOwnerCloses = defineScenario({
    of: DropdownMenu,
    interaction: viewInteraction,
    name: "stayOpenUntilOwnerCloses",
    description: t`Ask to close a controlled dropdown menu on Escape, with the focus inside until its owner closes it.`,
    from: dropdownMenuControlled,
    parameters: {},
    when: [
        {
            set: { open: true },
            then: [
                {
                    attribute: "data-popover-open",
                    of: { css: "[data-slot=dropdown-menu-content]" },
                    is: "dropdown-menu-trigger",
                },
                { text: { role: "status", name: "Requested" }, is: "" },
                { focused: {}, is: "Rename" },
            ],
        },
        {
            press: "Escape",
            then: [
                {
                    attribute: "data-popover-open",
                    of: { css: "[data-slot=dropdown-menu-content]" },
                    is: "dropdown-menu-trigger",
                },
                { text: { role: "status", name: "Requested" }, is: "false" },
                { focused: {}, is: "Rename" },
            ],
        },
        {
            set: { open: false },
            then: [
                {
                    attribute: "data-popover-open",
                    of: { css: "[data-slot=dropdown-menu-content]" },
                    is: null,
                },
                { text: { role: "status", name: "Requested" }, is: "false" },
                { focused: {}, is: "Note" },
            ],
        },
    ],
});

/** Show a note's actions led by icons, its folder beside its submenu and a switch that pins it. */
function IconNoteMenu(properties: PropertiesOf<typeof DropdownMenu>): JSX.Element {
    // follow the note's folder and pin
    const [folder, setFolder] = createSignal("Trips");
    const [isPinned, setPinned] = createSignal(false);

    return (
        <DropdownMenu {...properties}>
            <DropdownMenuTrigger
                render={(attributes) => <Button {...attributes} variant="outline" />}
            >
                Note
            </DropdownMenuTrigger>
            <DropdownMenuContent>
                {/* Pin in place */}
                <DropdownMenuField>
                    <DropdownMenuFieldLabel>
                        <DropdownMenuMedia>
                            <Icon icon="pin" />
                        </DropdownMenuMedia>
                        Pinned
                    </DropdownMenuFieldLabel>
                    <Switch checked={isPinned()} onCheckedChange={setPinned} />
                </DropdownMenuField>
                <DropdownMenuSeparator />

                {/* Actions, each led by its icon */}
                <DropdownMenuItem>
                    <DropdownMenuMedia>
                        <Icon icon="pencil" />
                    </DropdownMenuMedia>
                    Rename
                    <DropdownMenuShortcut keys="mod+r" />
                </DropdownMenuItem>
                <DropdownMenuItem>
                    <DropdownMenuMedia>
                        <Icon icon="copy" />
                    </DropdownMenuMedia>
                    Duplicate
                </DropdownMenuItem>
                <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                        <DropdownMenuMedia>
                            <Icon icon="folder" />
                        </DropdownMenuMedia>
                        Move to
                        <DropdownMenuChoice>{folder()}</DropdownMenuChoice>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                        <DropdownMenuRadioGroup value={folder()} onValueChange={setFolder}>
                            <DropdownMenuRadioItem value="Trips">Trips</DropdownMenuRadioItem>
                            <DropdownMenuRadioItem value="Work">Work</DropdownMenuRadioItem>
                        </DropdownMenuRadioGroup>
                    </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuSeparator />

                {/* Delete, apart */}
                <DropdownMenuItem variant="destructive">
                    <DropdownMenuMedia>
                        <Icon icon="trash" />
                    </DropdownMenuMedia>
                    Delete
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
