import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { accordionItemDefault } from "./accordion.example.tsx";
import { Accordion } from "./accordion.tsx";

/** Move between an accordion's triggers with the arrow keys, Home and End. */
export const accordionMoveBetweenTriggers = defineScenario({
    of: Accordion,
    interaction: viewInteraction,
    name: "moveBetweenTriggers",
    description: t`Move the focus between an accordion's triggers with the arrow keys, Home and End, skipping a disabled one and wrapping.`,
    from: accordionItemDefault,
    parameters: {},
    when: [
        {
            focus: { css: "details:first-child > [data-slot=accordion-trigger]" },
            then: [{ focused: {}, is: "Who can see my notes?" }],
        },
        { press: "ArrowDown", then: [{ focused: {}, is: "Can I work offline?" }] },
        { press: "End", then: [{ focused: {}, is: "Can I work offline?" }] },
        { press: "Home", then: [{ focused: {}, is: "Who can see my notes?" }] },
    ],
});
