import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { ActionPalette } from "./action-palette.tsx";
import { actionPaletteBumper } from "./action-palette.scenario.tsx";

/** Run an action by its key, as a browser presses it. */
export const actionPaletteRunByKey = defineScenario({
    of: ActionPalette,
    interaction: viewInteraction,
    name: "runByKey",
    description: t`Run an action by its key, as a browser presses it.`,
    from: actionPaletteBumper,
    globals: { action: "key" },
    parameters: {},
    when: [{ run: "bump", then: [{ text: { css: "output" }, is: "Bumped 1" }] }],
});

/** Run an action through the palette, as a browser opens it and types. */
export const actionPaletteRunInPalette = defineScenario({
    of: ActionPalette,
    interaction: viewInteraction,
    name: "runInPalette",
    description: t`Run an action through the palette, as a browser opens it and types.`,
    from: actionPaletteBumper,
    globals: { action: "palette" },
    parameters: {},
    when: [{ run: "bump", then: [{ text: { css: "output" }, is: "Bumped 1" }] }],
});
