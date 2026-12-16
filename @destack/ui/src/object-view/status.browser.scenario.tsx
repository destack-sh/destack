import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { WIKI_CALLS, wiki } from "../../tests/fixture/wiki.ts";

/** A space without terms, offering to make one. */
export const objectViewStatusNone = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "none",
    parameters: {},
    when: [{ set: { path: "/terms", query: { view: "all" } } }],
    then: [
        { count: { text: "No terms" }, is: 1 },
        { count: { role: "button", name: "Make a term" }, is: 1 },
    ],
});

/** A view with a condition in a space without terms, offering to make one, not another view. */
export const objectViewStatusNoneProposals = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "noneProposals",
    parameters: {},
    when: [{ set: { path: "/terms", query: { view: "proposed" } } }],
    then: [
        { count: { text: "No terms" }, is: 1 },
        { count: { role: "button", name: "Make a term" }, is: 1 },
        { count: { role: "button", name: "All terms" }, is: 0 },
    ],
});

/** A view whose condition takes none of the terms, offering all terms. */
export const objectViewStatusNoProposals = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "noProposals",
    parameters: {},
    when: [{ set: { path: "/terms", query: { view: "proposed" } } }, ...WIKI_CALLS],
    then: [
        { count: { text: "Nothing in Proposed" }, is: 1 },
        { count: { role: "button", name: "All terms" }, is: 1 },
    ],
});

/** Show all terms from a view that takes none of the terms. */
export const objectViewStatusShowAll = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "showAll",
    from: objectViewStatusNoProposals,
    parameters: {},
    when: [{ click: { role: "button", name: "All terms" } }],
    then: [
        { count: { text: "Incident · accepted" }, is: 1 },
        { count: { text: "Nothing in Proposed" }, is: 0 },
    ],
});

/** A filter that matches none of the terms, offering to clear it. */
export const objectViewStatusFilterToNone = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "filterToNone",
    from: objectViewStatusShowAll,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Filter to none" },
            then: [{ count: { text: "No matches" }, is: 1 }],
        },
        { click: { role: "button", name: "Clear filter" } },
    ],
    then: [{ count: { text: "Incident · accepted" }, is: 1 }],
});
