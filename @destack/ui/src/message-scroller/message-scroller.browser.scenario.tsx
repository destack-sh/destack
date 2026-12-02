import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { messageScrollerAssistant, messageScrollerOutline } from "./message-scroller.example.tsx";
import { MessageScroller } from "./message-scroller.tsx";

/** The element that scrolls. */
const viewport = { css: "[data-slot=message-scroller-viewport]" };

/** The button that jumps to the latest message. */
const latest = { css: "[data-slot=message-scroller-button][data-direction=end]" };

/** Read the ends the conversation scrolls toward. */
const scrollable = { attribute: "data-scrollable", of: viewport } as const;

/** Ask, read the answer grow below the question, go up while it is written, and come back. */
export const messageScrollerFollowStreamingAnswer = defineScenario({
    of: MessageScroller,
    interaction: viewInteraction,
    name: "followStreamingAnswer",
    description: t`Ask, read the answer grow below the question, go up while it is written, and come back.`,
    from: messageScrollerAssistant,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Send" },
            then: [
                { visible: { text: "What should we see on Saturday?" }, is: true },
                { ...scrollable, is: "start" },
            ],
        },
        // hold the question in view while the answer has room below it
        {
            wait: 1500,
            then: [
                { visible: { text: "What should we see on Saturday?" }, is: true },
                { ...scrollable, is: "start" },
            ],
        },
        // go up, and stay there
        { wait: 2500 },
        { pointerMove: viewport },
        {
            wheel: { deltaY: -200 },
            then: [
                { ...scrollable, is: "start end" },
                { attribute: "data-active", of: latest, is: "true" },
            ],
        },
        { wait: 1000, then: [{ ...scrollable, is: "start end" }] },
        // come back, and follow to the end
        { wheel: { deltaY: 9000 } },
        {
            wait: 1500,
            then: [
                { ...scrollable, is: "start" },
                { attribute: "data-active", of: latest, is: "false" },
            ],
        },
    ],
});

/** Jump to a question from outside, show earlier messages in place, and step by the keys. */
export const messageScrollerNavigate = defineScenario({
    of: MessageScroller,
    interaction: viewInteraction,
    name: "navigate",
    description: t`Jump to a question from outside, go to the start, show earlier messages in place, and step.`,
    from: messageScrollerOutline,
    parameters: {},
    when: [
        { click: { role: "button", name: "Question 5" } },
        {
            wait: 1200,
            then: [
                { text: { css: "[data-slot=current]" }, is: "line-8" },
                { ...scrollable, is: "start end" },
            ],
        },
        { click: { role: "button", name: "First" } },
        { wait: 1200, then: [{ ...scrollable, is: "end" }] },
        // show what came before, the first message still in view
        {
            click: { role: "button", name: "Show earlier messages" },
            then: [
                { visible: { css: "[data-message-id=line-0]" }, is: true },
                { ...scrollable, is: "start end" },
            ],
        },
        { focus: { css: "[data-message-id=line-4]" } },
        {
            press: "ArrowDown",
            then: [
                {
                    attribute: "data-message-id",
                    of: { css: "[data-message-id][tabindex='0']" },
                    is: "line-5",
                },
            ],
        },
        { press: "End", then: [{ ...scrollable, is: "start" }] },
    ],
});
