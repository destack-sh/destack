import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { peekTracker } from "./peek.example.tsx";
import { Peek } from "./peek.tsx";

/** The panel of the open issue. */
const panel = { role: "complementary" } as const;

/** Follow the picked issue in the panel. */
export const peekFollowPick = defineScenario({
    of: Peek,
    interaction: viewInteraction,
    name: "followPick",
    description: t`Show the next issue a person picks in the same panel.`,
    from: peekTracker,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Draft the pricing page" },
            then: [
                { count: panel, is: 1 },
                { count: { role: "heading", name: "Draft the pricing page" }, is: 1 },
                { count: { text: "Grace" }, is: 1 },
            ],
        },
    ],
});

/** Close the panel with its button, the list taking the room back. */
export const peekCloseWithButton = defineScenario({
    of: Peek,
    interaction: viewInteraction,
    name: "closeWithButton",
    description: t`Close the panel with its button, the list filling the frame again.`,
    from: peekTracker,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Close" },
            then: [
                { count: panel, is: 0 },
                { count: { role: "separator" }, is: 0 },
            ],
        },
    ],
});

/** Close the panel with Escape from inside it. */
export const peekCloseWithEscape = defineScenario({
    of: Peek,
    interaction: viewInteraction,
    name: "closeWithEscape",
    description: t`Close the panel with Escape from inside it.`,
    from: peekTracker,
    parameters: {},
    when: [
        { focus: { role: "button", name: "Close" } },
        { press: "Escape", then: [{ count: panel, is: 0 }] },
    ],
});

/** Resize the panel with the keys on its splitter. */
export const peekResize = defineScenario({
    of: Peek,
    interaction: viewInteraction,
    name: "resize",
    description: t`Widen the panel to its limit with Home on its splitter.`,
    from: peekTracker,
    parameters: {},
    when: [
        { focus: { role: "separator", name: "Resize the peek" } },
        {
            press: "Home",
            then: [{ attribute: "aria-valuenow", of: { role: "separator" }, is: "40" }],
        },
    ],
});
