import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { dropdownMenuControlled, dropdownMenuItemDisabled } from "./dropdown-menu.example.tsx";
import { DropdownMenu } from "./dropdown-menu.tsx";

/** Move through an open dropdown menu with the keys. */
export const dropdownMenuMoveThroughItems = defineScenario({
    of: DropdownMenu,
    interaction: viewInteraction,
    name: "moveThroughItems",
    description: t`Open a dropdown menu from its trigger onto its first item and move through it.`,
    from: dropdownMenuItemDisabled,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Note" },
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
            click: { role: "button", name: "Note" },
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
            click: { role: "button", name: "Note" },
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
