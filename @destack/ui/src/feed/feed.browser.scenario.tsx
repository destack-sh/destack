import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { feedConversation } from "./feed.example.tsx";
import { Feed } from "./feed.tsx";

/** The conversation. */
const feed = { css: "[data-slot=feed]" };

/** Read a conversation from its end, load older messages above and follow a new one. */
export const feedReadConversation = defineScenario({
    of: Feed,
    interaction: viewInteraction,
    name: "readConversation",
    description: t`Open a conversation at its newest message, load older ones without losing the place, and follow a new message only from the end.`,
    from: feedConversation,
    parameters: {},
    when: [
        { wait: 50, then: [{ visible: { role: "article", name: "Message 1029" }, is: true }] },
        { pointerMove: feed },
        {
            wheel: { deltaY: -3000 },
            then: [
                { visible: { role: "article", name: "Message 1000" }, is: true },
                { attribute: "aria-busy", of: feed, is: "true" },
            ],
        },
        {
            wait: 700,
            then: [
                { attribute: "aria-busy", of: feed, is: "false" },
                { visible: { role: "article", name: "Message 1000" }, is: true },
                { count: { role: "article", name: "Message 999" }, is: 1 },
            ],
        },
        {
            click: { role: "button", name: "Send a message" },
            then: [{ visible: { role: "article", name: "Message 1000" }, is: true }],
        },
        { pointerMove: feed },
        {
            wheel: { deltaY: 9000 },
            then: [{ visible: { role: "article", name: "Message 1030" }, is: true }],
        },
        {
            click: { role: "button", name: "Send a message" },
            then: [{ visible: { role: "article", name: "Message 1031" }, is: true }],
        },
    ],
});
