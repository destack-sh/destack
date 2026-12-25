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

/** The letters the wiki received, the newest first. */
const LETTERS = [
    {
        author: "$mira.reference",
        title: "Posters for the launch",
        excerpt: "Here is the new version, with the date twice as large.",
        topic: "Launch",
        isRead: false,
        receivedAt: Date.UTC(2026, 8, 30, 12, 10),
    },
    {
        author: "$emil.reference",
        title: "Demo film",
        excerpt: "",
        receivedAt: Date.UTC(2026, 8, 29, 9, 30),
    },
    {
        author: "$mira.reference",
        title: "A long question about the number of copies we print for the opening",
        excerpt: "Two hundred or three hundred?",
        receivedAt: Date.UTC(2026, 8, 12, 14, 5),
    },
    {
        author: "$emil.reference",
        title: "Contract",
        excerpt: "Signed, thank you.",
        receivedAt: Date.UTC(2025, 10, 3, 8, 0),
    },
] as const;

/** The calls that write the letters and who wrote them. */
const LETTER_CALLS = [
    { call: "person.create", as: "owner", input: { name: "Mira Sander" }, bind: "mira" },
    { call: "person.create", as: "owner", input: { name: "Emil Brandt" }, bind: "emil" },
    ...LETTERS.map((input) => ({ call: "letter.create", as: "owner", input }) as const),
] as const;

/** Letters by who wrote them, the unread one marked, their times in one column. */
export const objectLayoutListLetters = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "letters",
    parameters: {},
    when: [
        ...LETTER_CALLS,
        {
            set: { path: "/letters" },
            then: [
                {
                    texts: { css: "[data-slot=object-list-item-byline]" },
                    is: ["Mira Sander", "Emil Brandt", "Mira Sander", "Emil Brandt"],
                },
                {
                    texts: { css: "[data-slot=object-list-item-subtitle]" },
                    is: LETTERS.map((each) => each.excerpt).filter((excerpt) => excerpt !== ""),
                },
                {
                    texts: { css: "[data-slot=object-list-item-last]" },
                    is: ["Wed", "Tue", "12 Sept", "3 Nov 2025"],
                },
                { count: { css: "[role=row] [data-slot=avatar]" }, is: 4 },
                { count: { role: "img", name: "Unread" }, is: 1 },
            ],
        },
    ],
});

/** Letters on a phone, on three lines, two without an excerpt. */
export const objectLayoutListLettersPhone = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "lettersPhone",
    from: objectLayoutListLetters,
    globals: { device: "phone" },
    parameters: {},
});
