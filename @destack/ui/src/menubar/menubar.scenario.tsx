import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import {
    Menubar,
    MenubarCheckboxItem,
    MenubarContent,
    MenubarItem,
    MenubarMenu,
    MenubarRadioGroup,
    MenubarRadioItem,
    MenubarSeparator,
    MenubarShortcut,
    MenubarTrigger,
} from "./menubar.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** An editor's File and Edit menus. */
export const menubarEditorMenus = defineScenario({
    of: Menubar,
    name: "editorMenus",
    description: t`An editor's File and Edit menus.`,
    render: (properties) => (
        <Menubar {...properties}>
            <MenubarMenu>
                <MenubarTrigger>File</MenubarTrigger>
                <MenubarContent>
                    <MenubarItem>
                        New note
                        <MenubarShortcut keys="mod+n" />
                    </MenubarItem>
                    <MenubarSeparator />
                    <MenubarItem>Export</MenubarItem>
                </MenubarContent>
            </MenubarMenu>
            <MenubarMenu>
                <MenubarTrigger>Edit</MenubarTrigger>
                <MenubarContent>
                    <MenubarItem>
                        Undo
                        <MenubarShortcut keys="mod+z" />
                    </MenubarItem>
                </MenubarContent>
            </MenubarMenu>
        </Menubar>
    ),
    when: [
        {
            set: {
                "aria-label": "Editor",
            },
        },
    ],
});

/** The editor's File menu open below its trigger. */
export const menubarEditorMenusOpen = defineScenario({
    of: Menubar,
    name: "editorMenusOpen",
    description: t`The editor's File menu open below its trigger.`,
    render: (properties) => (
        <Menubar {...properties}>
            <MenubarMenu defaultOpen>
                <MenubarTrigger>File</MenubarTrigger>
                <MenubarContent>
                    <MenubarItem>
                        New note
                        <MenubarShortcut keys="mod+n" />
                    </MenubarItem>
                    <MenubarSeparator />
                    <MenubarItem>Export</MenubarItem>
                    <MenubarItem disabled>Print</MenubarItem>
                </MenubarContent>
            </MenubarMenu>
            <MenubarMenu>
                <MenubarTrigger>Edit</MenubarTrigger>
                <MenubarContent>
                    <MenubarItem>Undo</MenubarItem>
                </MenubarContent>
            </MenubarMenu>
        </Menubar>
    ),
    when: [
        {
            set: {
                "aria-label": "Editor",
            },
        },
    ],
});

/** The editor's File menu open, laid out by its side and alignment. */
export const menubarContentDefault = defineScenario({
    of: MenubarContent,
    name: "default",
    description: t`The editor's File menu open, laid out by its side and alignment.`,
    render: (properties) => (
        <Menubar aria-label="Editor">
            <MenubarMenu defaultOpen>
                <MenubarTrigger>File</MenubarTrigger>
                <MenubarContent {...properties}>
                    <MenubarItem>New note</MenubarItem>
                    <MenubarItem>Export</MenubarItem>
                </MenubarContent>
            </MenubarMenu>
        </Menubar>
    ),
});

/** The editor's File menu, exporting set on its own. */
export const menubarItemDefault = defineScenario({
    of: MenubarItem,
    name: "default",
    description: t`The editor's File menu, exporting set on its own.`,
    render: (properties) => (
        <Menubar aria-label="Editor">
            <MenubarMenu defaultOpen>
                <MenubarTrigger>File</MenubarTrigger>
                <MenubarContent>
                    <MenubarItem>New note</MenubarItem>
                    <MenubarItem {...properties}>Export</MenubarItem>
                </MenubarContent>
            </MenubarMenu>
        </Menubar>
    ),
});

/** The editor's View menu, the ruler set on its own. */
export const menubarCheckboxItemDefault = defineScenario({
    of: MenubarCheckboxItem,
    name: "default",
    description: t`The editor's View menu, the ruler set on its own.`,
    render: (properties) => (
        <Menubar aria-label="Editor">
            <MenubarMenu defaultOpen>
                <MenubarTrigger>View</MenubarTrigger>
                <MenubarContent>
                    <MenubarCheckboxItem checked {...properties}>
                        Ruler
                    </MenubarCheckboxItem>
                </MenubarContent>
            </MenubarMenu>
        </Menubar>
    ),
});

/** The editor's zoom levels, the largest set on its own. */
export const menubarRadioItemDefault = defineScenario({
    of: MenubarRadioItem,
    name: "default",
    description: t`The editor's zoom levels, the largest set on its own.`,
    render: (properties) => (
        <Menubar aria-label="Editor">
            <MenubarMenu defaultOpen>
                <MenubarTrigger>View</MenubarTrigger>
                <MenubarContent>
                    <MenubarRadioGroup value="100">
                        <MenubarRadioItem value="100">100%</MenubarRadioItem>
                        <MenubarRadioItem value="200" {...properties}>
                            200%
                        </MenubarRadioItem>
                    </MenubarRadioGroup>
                </MenubarContent>
            </MenubarMenu>
        </Menubar>
    ),
});

/** Move along a menubar and across its open menus. */
export const menubarMoveAcrossMenus = defineScenario({
    of: Menubar,
    interaction: viewInteraction,
    name: "moveAcrossMenus",
    description: t`Move between a menubar's triggers and cross from one open menu to the next.`,
    from: menubarEditorMenus,
    parameters: {},
    when: [
        {
            focus: { role: "menuitem", name: "File" },
            then: [
                { focused: {}, is: "File" },
                { name: { css: "[data-slot=menubar-trigger][tabindex='0']" }, is: "File" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Edit" },
                { name: { css: "[data-slot=menubar-trigger][tabindex='0']" }, is: "Edit" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "File" },
                { name: { css: "[data-slot=menubar-trigger][tabindex='0']" }, is: "File" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "New note" },
                { name: { css: "[data-slot=menubar-trigger][tabindex='0']" }, is: "File" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Undo" },
                { name: { css: "[data-slot=menubar-trigger][tabindex='0']" }, is: "Edit" },
            ],
        },
        {
            press: "Escape",
            then: [
                { focused: {}, is: "Edit" },
                { name: { css: "[data-slot=menubar-trigger][tabindex='0']" }, is: "Edit" },
            ],
        },
    ],
});
