import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "./hover-card.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** A person's profile while the pointer rests on a mention. */
export const hoverCardMention = defineScenario({
    of: HoverCard,
    name: "mention",
    description: t`A person's profile while the pointer rests on a mention.`,
    render: () => (
        <HoverCard>
            <HoverCardTrigger href="/people/ada">@ada</HoverCardTrigger>
            <HoverCardContent>
                <strong>Ada Lovelace</strong>
                <p>Wrote the first published program.</p>
            </HoverCardContent>
        </HoverCard>
    ),
});

/** The mention's profile card open below the mention. */
export const hoverCardContentDefault = defineScenario({
    of: HoverCardContent,
    name: "default",
    description: t`The mention's profile card open below the mention.`,
    render: (properties) => (
        <HoverCard defaultOpen>
            <HoverCardTrigger href="/people/ada">@ada</HoverCardTrigger>
            <HoverCardContent {...properties}>
                <strong>Ada Lovelace</strong>
                <p>Wrote the first published program.</p>
            </HoverCardContent>
        </HoverCard>
    ),
});

/** Open a hover card once the pointer rests on its link, and close it once the pointer leaves. */
export const hoverCardRestAndLeave = defineScenario({
    of: HoverCard,
    interaction: viewInteraction,
    name: "restAndLeave",
    description: t`Open a hover card once the pointer rests on its link past the delay, and close it after.`,
    from: hoverCardMention,
    parameters: {},
    when: [
        { pointerMove: { role: "link", name: "@ada" } },
        { wait: 900 },
        { pointerMove: { role: "link", name: "@ada" }, position: { x: 400, y: -40 } },
        { wait: 600 },
    ],
});
