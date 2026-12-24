import { defineScenario } from "@destack/scenario";
import {
    Combobox,
    ComboboxChips,
    ComboboxContent,
    ComboboxCreate,
    ComboboxEmpty,
    ComboboxInput,
    ComboboxTrigger,
    ComboboxItem,
    ComboboxItems,
    ComboboxLoading,
} from "./combobox.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** A combobox that picks the notebook a note moves to. */
export const comboboxMoveNote = defineScenario({
    of: Combobox,
    name: "moveNote",
    render: () => (
        <Combobox>
            <ComboboxInput aria-label="Notebook" placeholder="Move to notebook">
                <ComboboxTrigger />
            </ComboboxInput>
            <ComboboxContent>
                <ComboboxEmpty status="complete">No notebook found</ComboboxEmpty>
                <ComboboxItem value="Trips">Trips</ComboboxItem>
                <ComboboxItem value="Work">Work</ComboboxItem>
                <ComboboxItem value="Recipes">Recipes</ComboboxItem>
            </ComboboxContent>
        </Combobox>
    ),
});

/** The notebook combobox with its list of options open. */
export const comboboxOpen = defineScenario({
    of: Combobox,
    name: "open",
    render: (properties) => (
        <Combobox {...properties}>
            <ComboboxInput aria-label="Notebook" placeholder="Move to notebook">
                <ComboboxTrigger />
            </ComboboxInput>
            <ComboboxContent>
                <ComboboxEmpty status="complete">No notebook found</ComboboxEmpty>
                <ComboboxItem value="Trips">Trips</ComboboxItem>
                <ComboboxItem value="Work">Work</ComboboxItem>
                <ComboboxItem value="Recipes">Recipes</ComboboxItem>
            </ComboboxContent>
        </Combobox>
    ),
    when: [
        {
            set: {
                defaultOpen: true,
            },
        },
    ],
});

/** A combobox that tags a note, several tags at once and new ones from the typed text. */
export const comboboxTagNote = defineScenario({
    of: Combobox,
    name: "tagNote",
    render: () => (
        <Combobox multiple defaultValue={["travel"]}>
            <ComboboxChips />
            <ComboboxInput aria-label="Tags" placeholder="Add a tag">
                <ComboboxTrigger />
            </ComboboxInput>
            <ComboboxContent>
                <ComboboxItem value="travel">travel</ComboboxItem>
                <ComboboxItem value="food">food</ComboboxItem>
                <ComboboxItem value="family">family</ComboboxItem>
                <ComboboxCreate />
            </ComboboxContent>
        </Combobox>
    ),
});

/** A combobox that searches people while their matches load. */
export const comboboxLoading = defineScenario({
    of: Combobox,
    name: "loading",
    render: (properties) => (
        <Combobox {...properties}>
            <ComboboxInput aria-label="Person" placeholder="Find a person">
                <ComboboxTrigger />
            </ComboboxInput>
            <ComboboxContent>
                <ComboboxLoading>Searching…</ComboboxLoading>
            </ComboboxContent>
        </Combobox>
    ),
    when: [
        {
            set: {
                filter: null,
                defaultOpen: true,
            },
        },
    ],
});

/** The notebook combobox marked invalid. */
export const comboboxInvalid = defineScenario({
    of: Combobox,
    name: "invalid",
    render: () => (
        <Combobox>
            <ComboboxInput aria-label="Notebook" placeholder="Move to notebook" aria-invalid="true">
                <ComboboxTrigger />
            </ComboboxInput>
            <ComboboxContent>
                <ComboboxItem value="Trips">Trips</ComboboxItem>
                <ComboboxItem value="Work">Work</ComboboxItem>
            </ComboboxContent>
        </Combobox>
    ),
});

/** The notebook combobox unavailable. */
export const comboboxDisabled = defineScenario({
    of: Combobox,
    name: "disabled",
    render: () => (
        <Combobox>
            <ComboboxInput aria-label="Notebook" placeholder="Move to notebook" disabled>
                <ComboboxTrigger disabled />
            </ComboboxInput>
            <ComboboxContent>
                <ComboboxItem value="Trips">Trips</ComboboxItem>
            </ComboboxContent>
        </Combobox>
    ),
});

/** The notebooks a note moves to, the archive set on its own. */
export const comboboxItemDefault = defineScenario({
    of: ComboboxItem,
    name: "default",
    render: (properties) => (
        <Combobox defaultOpen>
            <ComboboxInput aria-label="Notebook" placeholder="Move to notebook">
                <ComboboxTrigger />
            </ComboboxInput>
            <ComboboxContent>
                <ComboboxItem value="Trips">Trips</ComboboxItem>
                <ComboboxItem value="Archive" {...properties}>
                    Archive
                </ComboboxItem>
            </ComboboxContent>
        </Combobox>
    ),
    when: [{ set: { disabled: true } }],
});

/** Type into a combobox and choose an option with Enter. */
export const comboboxTypeAndChooseOption = defineScenario({
    of: Combobox,
    interaction: viewInteraction,
    name: "typeAndChooseOption",
    from: comboboxMoveNote,
    parameters: {},
    when: [
        {
            fill: { role: "combobox", name: "Notebook" },
            value: "wo",
            then: [
                { state: "expanded", of: { role: "combobox", name: "Notebook" }, is: true },
                { visible: { css: "[role=listbox]" }, is: true },
                { texts: { role: "option", selected: true }, is: ["Work"] },
                { value: { role: "combobox", name: "Notebook" }, is: "wo" },
            ],
        },
        {
            press: "Enter",
            then: [
                { state: "expanded", of: { role: "combobox", name: "Notebook" }, is: false },
                { visible: { css: "[role=listbox]" }, is: false },
                { texts: { role: "option", selected: true }, is: [] },
                { value: { role: "combobox", name: "Notebook" }, is: "Work" },
            ],
        },
    ],
});

/** Close a combobox's list with Escape and clear it with a second Escape. */
export const comboboxCloseAndClearOnEscape = defineScenario({
    of: Combobox,
    interaction: viewInteraction,
    name: "closeAndClearOnEscape",
    from: comboboxMoveNote,
    parameters: {},
    when: [
        {
            fill: { role: "combobox", name: "Notebook" },
            value: "tr",
            then: [
                { state: "expanded", of: { role: "combobox", name: "Notebook" }, is: true },
                { value: { role: "combobox", name: "Notebook" }, is: "tr" },
            ],
        },
        {
            press: "Escape",
            then: [
                { state: "expanded", of: { role: "combobox", name: "Notebook" }, is: false },
                { value: { role: "combobox", name: "Notebook" }, is: "tr" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { state: "expanded", of: { role: "combobox", name: "Notebook" }, is: true },
                { value: { role: "combobox", name: "Notebook" }, is: "tr" },
            ],
        },
        {
            press: "Escape",
            then: [
                { state: "expanded", of: { role: "combobox", name: "Notebook" }, is: false },
                { value: { role: "combobox", name: "Notebook" }, is: "tr" },
            ],
        },
        {
            press: "Escape",
            then: [
                { state: "expanded", of: { role: "combobox", name: "Notebook" }, is: false },
                { value: { role: "combobox", name: "Notebook" }, is: "" },
            ],
        },
    ],
});

/** Choose several tags with the list open, and drop the last with Backspace. */
export const comboboxChooseSeveralAndDropLast = defineScenario({
    of: Combobox,
    interaction: viewInteraction,
    name: "chooseSeveralAndDropLast",
    from: comboboxTagNote,
    parameters: {},
    when: [
        {
            fill: { role: "combobox", name: "Tags" },
            value: "fo",
            then: [
                { texts: { css: "[data-slot=combobox-chip]" }, is: ["travel"] },
                { state: "expanded", of: { role: "combobox", name: "Tags" }, is: true },
            ],
        },
        {
            press: "Enter",
            then: [
                { texts: { css: "[data-slot=combobox-chip]" }, is: ["travel", "food"] },
                { state: "expanded", of: { role: "combobox", name: "Tags" }, is: true },
            ],
        },
        {
            press: "Backspace",
            then: [
                { texts: { css: "[data-slot=combobox-chip]" }, is: ["travel"] },
                { state: "expanded", of: { role: "combobox", name: "Tags" }, is: true },
            ],
        },
    ],
});

/** Create a tag from text no option has. */
export const comboboxCreateFromText = defineScenario({
    of: Combobox,
    interaction: viewInteraction,
    name: "createFromText",
    from: comboboxTagNote,
    parameters: {},
    when: [
        {
            fill: { role: "combobox", name: "Tags" },
            value: "summer",
            then: [
                { texts: { role: "option" }, is: ["Create 'summer'"] },
                { texts: { css: "[data-slot=combobox-chip]" }, is: ["travel"] },
            ],
        },
        {
            press: "Enter",
            then: [
                { texts: { role: "option" }, is: ["travel", "food", "family"] },
                { texts: { css: "[data-slot=combobox-chip]" }, is: ["travel", "summer"] },
            ],
        },
    ],
});

/** Find a time zone among all of them, the list mounting only the zones that match. */
export const comboboxFindTimeZone = defineScenario({
    of: Combobox,
    interaction: viewInteraction,
    name: "findTimeZone",
    parameters: {},
    render: () => (
        <Combobox defaultValue="Europe/Zurich">
            <ComboboxInput aria-label="Time zone">
                <ComboboxTrigger />
            </ComboboxInput>
            <ComboboxContent>
                <ComboboxEmpty status="complete">No time zone found.</ComboboxEmpty>
                <ComboboxItems
                    items={Intl.supportedValuesOf("timeZone")}
                    itemValue={(zone) => zone}
                >
                    {(zone) => <ComboboxItem value={zone}>{zone}</ComboboxItem>}
                </ComboboxItems>
            </ComboboxContent>
        </Combobox>
    ),
    when: [
        {
            fill: { role: "combobox", name: "Time zone" },
            value: "Abidjan",
            then: [{ texts: { role: "option" }, is: ["Africa/Abidjan"] }],
        },
        {
            click: { role: "option", name: "Africa/Abidjan" },
            then: [{ value: { role: "combobox", name: "Time zone" }, is: "Africa/Abidjan" }],
        },
    ],
});
