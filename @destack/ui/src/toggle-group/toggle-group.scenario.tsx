import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { toggleGroupUnaligned } from "./toggle-group.example.tsx";
import { ToggleGroup } from "./toggle-group.tsx";

/** Move through a toggle group with the arrow keys. */
export const toggleGroupMoveWithArrowKeys = defineScenario({
    of: ToggleGroup,
    interaction: viewInteraction,
    name: "moveWithArrowKeys",
    description: t`Move the focus between a toggle group's items with arrow keys, Home and End, wrapping.`,
    from: toggleGroupUnaligned,
    parameters: {},
    when: [
        {
            focus: { role: "radio", name: "Left" },
            then: [
                { focused: {}, is: "Left" },
                { name: { css: "[tabindex='0']" }, is: "Left" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Center" },
                { name: { css: "[tabindex='0']" }, is: "Center" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Justify" },
                { name: { css: "[tabindex='0']" }, is: "Justify" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Left" },
                { name: { css: "[tabindex='0']" }, is: "Left" },
            ],
        },
        {
            press: "ArrowLeft",
            then: [
                { focused: {}, is: "Justify" },
                { name: { css: "[tabindex='0']" }, is: "Justify" },
            ],
        },
        {
            press: "End",
            then: [
                { focused: {}, is: "Justify" },
                { name: { css: "[tabindex='0']" }, is: "Justify" },
            ],
        },
        {
            press: "Home",
            then: [
                { focused: {}, is: "Left" },
                { name: { css: "[tabindex='0']" }, is: "Left" },
            ],
        },
    ],
});
