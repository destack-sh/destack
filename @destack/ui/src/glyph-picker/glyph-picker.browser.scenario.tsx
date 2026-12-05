import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { glyphPickerProject } from "./glyph-picker.scenario.tsx";
import { GlyphPicker } from "./glyph-picker.tsx";

/** The tile that opens the picker. */
const trigger = { role: "button", name: "Change icon" };

/** The icon drawn in the tile. */
const drawn = { css: "svg", within: trigger };

/** The icons drawn in the grid: the 23 a search for a star finds. */
const icons = { css: "[role=gridcell] svg" };

/** Change a project's color, then its icon, which closes the picker, then open the emoji. */
export const glyphPickerPick = defineScenario({
    of: GlyphPicker,
    interaction: viewInteraction,
    name: "pick",
    description: t`Change a project's color to blue, find and pick a star, then open the picker on the emoji.`,
    from: glyphPickerProject,
    parameters: {},
    when: [
        { click: { role: "button", name: "Color" } },
        {
            click: { role: "option", name: "blue" },
            then: [{ count: { role: "option", name: "blue", selected: true }, is: 1 }],
        },
        { press: "Escape" },
        {
            fill: { role: "combobox", name: "Search icons" },
            value: "star",
            then: [
                { count: { role: "gridcell", name: "star" }, is: 1 },
                { count: icons, is: 23 },
            ],
        },
        {
            click: { role: "gridcell", name: "star" },
            then: [
                { count: { role: "grid", name: "Icons" }, is: 0 },
                { count: drawn, is: 1 },
            ],
        },
        {
            click: trigger,
            then: [
                { count: { role: "grid", name: "Icons" }, is: 1 },
                { focused: {}, is: "Search icons" },
            ],
        },
        {
            click: { role: "tab", name: "Emoji" },
            then: [{ count: { role: "grid", name: "Emoji" }, is: 1 }],
        },
    ],
});
