import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { HoverCard } from "./hover-card.tsx";
import { hoverCardMention } from "./hover-card.example.tsx";

/** The profile the mention's card shows. */
const profile = { text: "Ada Lovelace" };

/** Open a hover card once the pointer rests on its link, and close it once the pointer leaves. */
export const hoverCardRestAndLeave = defineScenario({
    of: HoverCard,
    interaction: viewInteraction,
    name: "restAndLeave",
    description: t`Open a hover card once the pointer rests on its link past the delay, and close it after.`,
    from: hoverCardMention,
    parameters: {},
    when: [
        { pointerMove: { role: "link", name: "@ada" }, then: [{ visible: profile, is: false }] },
        { wait: 900, then: [{ visible: profile, is: true }] },
        { pointerMove: { role: "link", name: "@ada" }, position: { x: 400, y: -40 } },
        { wait: 600, then: [{ visible: profile, is: false }] },
    ],
});
