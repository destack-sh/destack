import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { menubarEditorMenus } from "./menubar.example.tsx";
import { Menubar } from "./menubar.tsx";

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
