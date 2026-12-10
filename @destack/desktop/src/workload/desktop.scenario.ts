import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { desktopInteraction } from "../scenario/interaction.ts";
import { Desktop } from "./desktop.ts";

/** Start the desktop until it opens the browser to sign in, quit it, and start it again. */
export const startQuitAndRestart = defineScenario({
    of: Desktop,
    interaction: desktopInteraction,
    name: "startQuitAndRestart",
    description: t`Start the desktop on a signed-out laptop until it opens the browser to sign in, quit it, and start it again.`,

    parameters: {},
    when: [
        { launch: {}, operation: "desktop.start" },
        { quit: {}, operation: "desktop.quit" },
        { launch: {}, operation: "desktop.restart" },
    ],
    then: [{ count: "browser", is: 2 }],
});
