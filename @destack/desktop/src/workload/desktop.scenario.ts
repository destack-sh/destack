import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { desktopInteraction } from "../scenario/interaction.ts";
import { Desktop } from "./desktop.ts";

/** Start the desktop on a laptop until it opens its first window, quit it, and start it again. */
export const startQuitAndRestart = defineScenario({
    of: Desktop,
    interaction: desktopInteraction,
    name: "startQuitAndRestart",
    description: t`Start the desktop on a laptop until its first window opens, quit it, and start it again.`,
    
    parameters: {},
    when: [
        { launch: {}, operation: "desktop.start" },
        { quit: {}, operation: "desktop.quit" },
        { launch: {}, operation: "desktop.restart" },
    ],
    then: [{ count: "window", is: 2 }],
});
