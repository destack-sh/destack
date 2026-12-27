import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { WIKI_CALLS, wiki } from "../test/wiki.ts";

/** A space without terms, offering to make one. */
export const objectLayoutStatusNone = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "none",
    parameters: {},
    when: [{ set: { path: "/terms", query: { layout: "all" } } }],
    then: [
        { count: { text: "No terms yet" }, is: 1 },
        { count: { role: "button", name: "Make a term" }, is: 1 },
    ],
});

/** A view with a condition in a space without terms, offering to make one, not another view. */
export const objectLayoutStatusNoneProposals = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "noneProposals",
    parameters: {},
    when: [{ set: { path: "/terms", query: { layout: "proposed" } } }],
    then: [
        { count: { text: "No terms yet" }, is: 1 },
        { count: { role: "button", name: "Make a term" }, is: 1 },
        { count: { role: "button", name: "All terms" }, is: 0 },
    ],
});

/** A view whose condition takes none of the terms, offering all terms. */
export const objectLayoutStatusNoProposals = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "noProposals",
    parameters: {},
    when: [{ set: { path: "/terms", query: { layout: "proposed" } } }, ...WIKI_CALLS],
    then: [
        { count: { text: "Nothing in Proposed" }, is: 1 },
        { count: { role: "button", name: "All terms" }, is: 1 },
    ],
});

/** Show all terms from a view that takes none of the terms. */
export const objectLayoutStatusShowAll = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "showAll",
    from: objectLayoutStatusNoProposals,
    parameters: {},
    when: [{ click: { role: "button", name: "All terms" } }],
    then: [
        { count: { text: "Incident · accepted" }, is: 1 },
        { count: { text: "Nothing in Proposed" }, is: 0 },
    ],
});

/** A filter that matches none of the terms, offering to clear it. */
export const objectLayoutStatusFilterToNone = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "filterToNone",
    from: objectLayoutStatusShowAll,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Filter to none" },
            then: [{ count: { text: "No terms match this filter" }, is: 1 }],
        },
        { click: { role: "button", name: "Clear filter" } },
    ],
    then: [{ count: { text: "Incident · accepted" }, is: 1 }],
});
