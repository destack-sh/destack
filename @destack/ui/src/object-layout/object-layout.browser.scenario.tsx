import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { WIKI_CALLS, wiki } from "../test/wiki.ts";

/** A space's terms with their layouts as tabs and a picker, all terms shown. */
export const objectLayoutTabsTerms = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "terms",
    parameters: {},
    when: [{ set: { path: "/terms", query: { layout: "all" } } }, ...WIKI_CALLS],
    then: [
        { name: { role: "tab", selected: true }, is: "All terms" },
        { count: { role: "tab" }, is: 2 },
    ],
});

/** Pick another layout by its tab, which the picker follows. */
export const objectLayoutTabsPick = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "pick",
    from: objectLayoutTabsTerms,
    parameters: {},
    when: [
        {
            click: { role: "tab", name: "Proposed" },
            then: [
                { name: { role: "tab", selected: true }, is: "Proposed" },
                { value: { role: "combobox", name: "Layouts" }, is: "Proposed" },
            ],
        },
    ],
});

/** Open an address with a layout nobody saved, which shows the first one. */
export const objectLayoutTabsUnlisted = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "unlisted",
    parameters: {},
    when: [{ set: { path: "/terms", query: { layout: "removed" } } }],
    then: [{ name: { role: "tab", selected: true }, is: "All terms" }],
});

/** Save the layout shown as a new one, which shows as its own tab and is picked. */
export const objectLayoutTabsSave = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "save",
    from: objectLayoutTabsTerms,
    parameters: {},
    when: [
        { click: { role: "button", name: "Save as new layout" } },
        { fill: { role: "textbox", name: "Title" }, value: "Glossary" },
        {
            press: "Enter",
            then: [
                { name: { role: "tab", selected: true }, is: "Glossary" },
                { count: { role: "tab" }, is: 3 },
            ],
        },
    ],
});
