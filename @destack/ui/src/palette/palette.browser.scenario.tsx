import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { commandPaletteLaunch } from "./palette.example.tsx";
import { CommandPalette } from "./palette.tsx";

/** The palette's dialog. */
const dialog = { role: "dialog", name: "Command palette" } as const;

/** The palette's search. */
const search = {
    css: "[data-slot=command-dialog] > [data-slot=command] [data-slot=command-input]",
} as const;

/** The chips of the pages opened over the root. */
const chips = { css: "[data-slot=command-page-chip]" } as const;

/** The actions panel. */
const panel = { css: "[data-slot=palette-actions]" } as const;

/** Search, drill into a page and back, open and close an entry's actions, then run one. */
export const commandPaletteNavigate = defineScenario({
    of: CommandPalette,
    interaction: viewInteraction,
    name: "navigate",
    description: t`Search, drill into a page and back, open an entry's actions and close them, then run an entry.`,
    from: commandPaletteLaunch,
    parameters: {},
    when: [
        { click: { role: "button", name: "Open palette" }, then: [{ visible: dialog, is: true }] },
        { fill: search, value: "assign", then: [{ count: chips, is: 0 }] },
        {
            press: "Tab",
            target: search,
            then: [
                { count: chips, is: 1 },
                { visible: { role: "option", name: "Ada Lovelace" }, is: true },
            ],
        },
        { press: "Backspace", target: search, then: [{ count: chips, is: 0 }] },
        { fill: search, value: "record" },
        { press: "ControlOrMeta+k", target: search, then: [{ count: panel, is: 1 }] },
        {
            press: "Escape",
            then: [
                { count: panel, is: 0 },
                { visible: dialog, is: true },
            ],
        },
        {
            press: "Enter",
            target: search,
            then: [
                { visible: dialog, is: false },
                { visible: { text: "Opened Record the demo" }, is: true },
            ],
        },
    ],
});

/** Run an entry's second action by the command key and Enter. */
export const commandPaletteRunSecondAction = defineScenario({
    of: CommandPalette,
    interaction: viewInteraction,
    name: "runSecondAction",
    description: t`Run an entry's second action by the command key and Enter.`,
    from: commandPaletteLaunch,
    parameters: {},
    when: [
        { click: { role: "button", name: "Open palette" } },
        { fill: search, value: "record" },
        {
            press: "ControlOrMeta+Enter",
            target: search,
            then: [
                { visible: dialog, is: false },
                { visible: { text: "Copied LAU-14" }, is: true },
            ],
        },
    ],
});
