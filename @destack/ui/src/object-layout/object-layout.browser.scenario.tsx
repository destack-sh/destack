import { defineScenario } from "@destack/scenario";
import {
    EnvironmentContext,
    type JSX,
    Outlet,
    PageEntryContext,
    useEnvironment,
    useLink,
    usePageEntry,
} from "@destack/view";
import { ShellRoot } from "@destack/view/frame";
import { viewInteraction } from "@destack/view/scenario";
import { Plan, PLANE } from "../canvas/canvas.scenario.tsx";
import { errands } from "../test/errand.ts";
import { letterRoutes, WIKI_CALLS, wiki } from "../test/wiki.ts";

/** A space's terms with their layouts in a picker, all terms shown. */
export const objectLayoutPickerTerms = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "terms",
    parameters: {},
    when: [{ set: { path: "/terms", query: { layout: "all" } } }, ...WIKI_CALLS],
    then: [{ value: { role: "combobox", name: "Layouts" }, is: "All terms" }],
});

/** Pick another layout. */
export const objectLayoutPickerPick = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "pick",
    from: objectLayoutPickerTerms,
    parameters: {},
    when: [
        { click: { role: "combobox", name: "Layouts" } },
        {
            click: { role: "option", name: "Proposed" },
            then: [{ value: { role: "combobox", name: "Layouts" }, is: "Proposed" }],
        },
    ],
});

/** Open an address with a layout nobody saved, which shows the first one. */
export const objectLayoutPickerUnlisted = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "unlisted",
    parameters: {},
    when: [{ set: { path: "/terms", query: { layout: "removed" } } }],
    then: [{ value: { role: "combobox", name: "Layouts" }, is: "All terms" }],
});

/** Save the layout shown as a new one, which is then picked. */
export const objectLayoutPickerSave = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "save",
    from: objectLayoutPickerTerms,
    parameters: {},
    when: [
        { click: { role: "button", name: "Save as new layout" } },
        { fill: { role: "textbox", name: "Title" }, value: "Glossary" },
        {
            press: "Enter",
            then: [{ value: { role: "combobox", name: "Layouts" }, is: "Glossary" }],
        },
    ],
});

/** The identifier of the unread letter. */
const POSTERS = "letter-01996ab0-0000-7000-8000-000000000401";

/** The letters the wiki received, the newest first. */
const LETTERS = [
    {
        id: POSTERS,
        author: "$mira.reference",
        title: "Posters for the launch",
        excerpt: "Here is the new version, with the date twice as large.",
        topic: "Launch",
        receivedAt: Date.UTC(2026, 8, 30, 12, 10),
    },
    {
        author: "$emil.reference",
        title: "Demo film",
        excerpt: "",
        state: "read",
        receivedAt: Date.UTC(2026, 8, 29, 9, 30),
    },
    {
        author: "$mira.reference",
        title: "A long question about the number of copies we print for the opening",
        excerpt: "Two hundred or three hundred?",
        state: "read",
        receivedAt: Date.UTC(2026, 8, 12, 14, 5),
    },
    {
        author: "$emil.reference",
        title: "Contract",
        excerpt: "Signed, thank you.",
        state: "read",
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

/** Open the unread letter, which reads it once, and mark it unread again while it is open. */
export const objectLayoutListRead = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "read",
    from: objectLayoutListLetters,
    parameters: {},
    when: [
        {
            click: { text: "Posters for the launch" },
            then: [{ count: { role: "heading", name: "Posters for the launch" }, is: 1 }],
        },
        {
            click: { role: "link", name: "Letters" },
            then: [{ count: { role: "img", name: "Unread" }, is: 0 }],
        },
        { click: { text: "Posters for the launch" } },
        { press: "u" },
        {
            click: { role: "link", name: "Letters" },
            then: [{ count: { role: "img", name: "Unread" }, is: 1 }],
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
    then: [
        {
            style: "flex-basis",
            of: { css: "[role=row]:last-child [data-slot=object-list-item-subtitle]" },
            is: "100%",
        },
    ],
});

/** The avatar of the first letter. */
const LEAD = {
    css: "[role=row]:has([data-slot=object-list-item-unread]) [data-slot=object-list-item-lead]",
} as const;

/** Select the first letter by the keyboard. */
const SELECTION = [
    { press: "j", then: [{ style: "opacity", of: LEAD, is: "1" }] },
    {
        press: "x",
        then: [
            { count: { text: "1 selected" }, is: 1 },
            { style: "opacity", of: LEAD, is: "0" },
            { count: { role: "img", name: "Unread" }, is: 1 },
        ],
    },
] as const;

/** Select an unread letter, whose checkbox stands in place of the avatar. */
export const objectLayoutListSelect = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "select",
    from: objectLayoutListLetters,
    parameters: {},
    when: SELECTION,
});

/** The actions over the end of a row. */
const ROW_ACTIONS = { css: "[data-slot=object-list-item-actions]" } as const;

/** Show the actions of the letter that the keyboard is on, over the end of its row. */
export const objectLayoutListActions = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "actions",
    from: objectLayoutListLetters,
    parameters: {},
    when: [
        {
            press: "j",
            then: [{ style: "visibility", of: ROW_ACTIONS, is: "visible" }],
        },
    ],
});

/** Copy two letters from the list to a canvas, as cards that link to them. */
export const objectLayoutListCopy = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "copy",
    layout: "fullscreen",
    parameters: {},
    render: () => <LettersBelowCanvas />,
    when: [
        ...LETTER_CALLS,
        { click: { role: "link", name: "Letters" } },
        { press: "j" },
        { press: "x" },
        { press: "j" },
        { press: "x", then: [{ count: { text: "2 selected" }, is: 1 }] },
        { press: "ControlOrMeta+c" },
        { click: PLANE },
        {
            press: "ControlOrMeta+v",
            then: [{ count: { css: "[data-slot=canvas-viewport] [data-shape]" }, is: 2 }],
        },
    ],
});

/** Select an unread letter on a phone. */
export const objectLayoutListSelectPhone = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "selectPhone",
    from: objectLayoutListLettersPhone,
    globals: { device: "phone" },
    parameters: {},
    when: SELECTION,
});

/** Render the letters below an empty canvas, in a shell at the page's origin. */
function LettersBelowCanvas(): JSX.Element {
    // frame the page in a shell at its own origin
    const link = useLink(wiki);
    const entry = usePageEntry();
    const environment = useEnvironment();
    const host = {
        kind: "frame",
        origin: new URL(environment.navigation.currentEntry.url).origin,
        category: "main",
        panel: null,
    } as const;

    // navigate the page itself, as no other page moves it
    return (
        <ShellRoot host={host}>
            <EnvironmentContext value={environment}>
                <PageEntryContext value={entry}>
                    <div
                        style={{
                            display: "grid",
                            "grid-template-rows": "1fr 1fr",
                            height: "100vh",
                        }}
                    >
                        <Plan shapes={[]} />
                        <div>
                            <a {...link({ route: letterRoutes.list, parameters: {} })}>Letters</a>
                            <Outlet view={wiki} />
                        </div>
                    </div>
                </PageEntryContext>
            </EnvironmentContext>
        </ShellRoot>
    );
}

/** The titles of a table's rows. */
const TITLES = { css: "tbody tr > :first-child" } as const;

/** A space's errands as a table, in the order a person gives them. */
export const objectLayoutTableErrands = defineScenario({
    of: errands,
    interaction: viewInteraction,
    name: "tableErrands",
    parameters: {},
    when: [
        { set: { path: "/", query: { layout: "table" } } },
        ...["Order the cake", "Buy candles", "Book the room", "Call Mira"].map(
            (title) => ({ call: "errand.create", as: "owner", input: { title } }) as const,
        ),
    ],
    then: [{ texts: TITLES, is: ["Order the cake", "Buy candles", "Book the room", "Call Mira"] }],
});

/** Order the errands of a table by drags. */
export const objectLayoutTableOrder = defineScenario({
    of: errands,
    interaction: viewInteraction,
    name: "tableOrder",
    from: objectLayoutTableErrands,
    parameters: {},
    when: [
        // move the last row over the second
        { pointerMove: { css: "tbody tr", nth: 3 }, position: { x: 400, y: 20 } },
        { pointerDown: {} },
        {
            pointerMove: { css: "tbody tr", nth: 1 },
            position: { x: 400, y: 4 },
            then: [{ count: { css: "tbody tr[data-drop=before]" }, is: 1 }],
        },
        {
            pointerUp: {},
            then: [
                {
                    texts: TITLES,
                    is: ["Order the cake", "Call Mira", "Buy candles", "Book the room"],
                },
            ],
        },
        // move the first row to the end
        { pointerMove: { css: "tbody tr", nth: 0 }, position: { x: 400, y: 20 } },
        { pointerDown: {} },
        { pointerMove: { css: "tbody tr", nth: 3 }, position: { x: 400, y: 36 } },
        {
            pointerUp: {},
            then: [
                {
                    texts: TITLES,
                    is: ["Call Mira", "Buy candles", "Book the room", "Order the cake"],
                },
            ],
        },
    ],
});
