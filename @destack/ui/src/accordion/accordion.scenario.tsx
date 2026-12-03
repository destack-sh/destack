import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "./accordion.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** A help page's questions, one answer open at a time. */
export const accordionHelpQuestions = defineScenario({
    of: Accordion,
    name: "helpQuestions",
    description: t`A help page's questions, one answer open at a time.`,
    render: (properties) => (
        <Accordion {...properties}>
            <AccordionItem value="sharing">
                <AccordionTrigger>Who can see my notes?</AccordionTrigger>
                <AccordionContent>Only the people you share a notebook with.</AccordionContent>
            </AccordionItem>
            <AccordionItem value="offline">
                <AccordionTrigger>Can I work offline?</AccordionTrigger>
                <AccordionContent>Yes, changes sync when you are back online.</AccordionContent>
            </AccordionItem>
        </Accordion>
    ),
    when: [
        {
            set: {
                defaultValue: "sharing",
            },
        },
    ],
});

/** A help page's questions with every answer open. */
export const accordionHelpQuestionsExpanded = defineScenario({
    of: Accordion,
    name: "helpQuestionsExpanded",
    description: t`A help page's questions with every answer open.`,
    render: (properties) => (
        <Accordion
            multiple
            defaultValue={["sharing", "offline"]}
            orientation={properties.orientation}
            disabled={properties.disabled}
        >
            <AccordionItem value="sharing">
                <AccordionTrigger>Who can see my notes?</AccordionTrigger>
                <AccordionContent>Only the people you share a notebook with.</AccordionContent>
            </AccordionItem>
            <AccordionItem value="offline">
                <AccordionTrigger>Can I work offline?</AccordionTrigger>
                <AccordionContent>Yes, changes sync when you are back online.</AccordionContent>
            </AccordionItem>
        </Accordion>
    ),
});

/** A help page's questions, the billing question set on its own. */
export const accordionItemDefault = defineScenario({
    of: AccordionItem,
    name: "default",
    description: t`A help page's questions, the billing question set on its own.`,
    render: (properties) => (
        <Accordion>
            <AccordionItem value="sharing">
                <AccordionTrigger>Who can see my notes?</AccordionTrigger>
                <AccordionContent>Only the people you share a notebook with.</AccordionContent>
            </AccordionItem>
            <AccordionItem value="billing" {...properties}>
                <AccordionTrigger>How do I pay?</AccordionTrigger>
                <AccordionContent>Your workspace owner handles billing.</AccordionContent>
            </AccordionItem>
            <AccordionItem value="offline">
                <AccordionTrigger>Can I work offline?</AccordionTrigger>
                <AccordionContent>Yes, changes sync when you are back online.</AccordionContent>
            </AccordionItem>
        </Accordion>
    ),
    when: [{ set: { disabled: true } }],
});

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
