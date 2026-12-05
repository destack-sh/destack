import * as style from "@destack/style";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { createSignal } from "@destack/view";
import {
    ListBox,
    ListBoxEmpty,
    ListBoxItem,
    ListBoxGroup,
    ListBoxSeparator,
    ListBoxGroupLabel,
} from "./list-box.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The width of a list of choices. */
const styles = style.create({
    list: {
        width: "14rem",
        marginInline: "auto",
    },
});

/** The notebook a note files into, one chosen at a time, with an archived one unavailable. */
export const listBoxNotebook = defineScenario({
    of: ListBox,
    name: "notebook",
    layout: "padded",
    description: t`The notebook a note files into, one chosen at a time, with an archived one unavailable.`,
    render: (properties) => {
        const [notebook, setNotebook] = createSignal<string>();

        return (
            <>
                <ListBox
                    {...properties}
                    xstyle={styles.list}
                    aria-label="Notebook"
                    selection={{ defaultValue: "work", onValueChange: setNotebook }}
                >
                    <ListBoxGroup>
                        <ListBoxGroupLabel>Active</ListBoxGroupLabel>
                        <ListBoxItem value="trips">Trips</ListBoxItem>
                        <ListBoxItem value="work">Work</ListBoxItem>
                        <ListBoxItem value="recipes">Recipes</ListBoxItem>
                    </ListBoxGroup>
                    <ListBoxSeparator />
                    <ListBoxGroup>
                        <ListBoxGroupLabel>Archived</ListBoxGroupLabel>
                        <ListBoxItem value="taxes" disabled>
                            Taxes
                        </ListBoxItem>
                    </ListBoxGroup>
                </ListBox>
                <output>{notebook()}</output>
            </>
        );
    },
});

/** A note's tags, several chosen at a time. */
export const listBoxTags = defineScenario({
    of: ListBox,
    name: "tags",
    layout: "padded",
    description: t`A note's tags, several chosen at a time.`,
    render: (properties) => (
        <ListBox
            {...properties}
            xstyle={styles.list}
            aria-label="Tags"
            selection={{ multiple: true, defaultValue: ["travel", "food"] }}
        >
            <ListBoxItem value="travel">travel</ListBoxItem>
            <ListBoxItem value="food">food</ListBoxItem>
            <ListBoxItem value="family">family</ListBoxItem>
        </ListBox>
    ),
});

/** Six labels in a grid of three columns, which every arrow key moves through. */
export const listBoxLabelGrid = defineScenario({
    of: ListBox,
    name: "labelGrid",
    description: t`Six labels in a grid of three columns, which every arrow key moves through.`,
    render: (properties) => (
        <ListBox
            {...properties}
            aria-label="Label"
            columns={3}
            selectionBehavior="replace"
            selection={{ defaultValue: "urgent" }}
        >
            <ListBoxItem value="urgent">Urgent</ListBoxItem>
            <ListBoxItem value="later">Later</ListBoxItem>
            <ListBoxItem value="idea">Idea</ListBoxItem>
            <ListBoxItem value="waiting">Waiting</ListBoxItem>
            <ListBoxItem value="done">Done</ListBoxItem>
            <ListBoxItem value="someday">Someday</ListBoxItem>
        </ListBox>
    ),
    when: [{ set: { layout: "grid" } }],
});

/** A list box without options, showing its empty note. */
export const listBoxEmpty = defineScenario({
    of: ListBox,
    name: "empty",
    description: t`A list box without options, showing its empty note.`,
    render: (properties) => (
        <ListBox {...properties}>
            <ListBoxEmpty>No notebooks</ListBoxEmpty>
        </ListBox>
    ),
    when: [
        {
            set: {
                "aria-label": "Notebook",
            },
        },
    ],
});

/** A note's notebooks, the archived one set on its own. */
export const listBoxItemDefault = defineScenario({
    of: ListBoxItem,
    name: "default",
    description: t`A note's notebooks, the archived one set on its own.`,
    render: (properties) => (
        <ListBox aria-label="Notebook" selection={{ defaultValue: "trips" }}>
            <ListBoxItem value="trips">Trips</ListBoxItem>
            <ListBoxItem value="archive" {...properties}>
                Archive
            </ListBoxItem>
        </ListBox>
    ),
    when: [{ set: { disabled: true } }],
});

/** Move through a list box with the keys and choose with Space. */
export const listBoxMoveAndChoose = defineScenario({
    of: ListBox,
    interaction: viewInteraction,
    name: "moveAndChoose",
    description: t`Move the focus with the arrow keys past an unavailable option, stopping at the end, choose with Space, and jump with Home and a typed letter.`,
    from: listBoxNotebook,
    parameters: {},
    when: [
        {
            focus: { role: "option", name: "Work" },
            then: [
                { focused: {}, is: "Work" },
                { name: { role: "option", selected: true }, is: "Work" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Recipes" },
                { name: { role: "option", selected: true }, is: "Work" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Recipes" },
                { name: { role: "option", selected: true }, is: "Work" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: " ",
            then: [
                { focused: {}, is: "Recipes" },
                { name: { role: "option", selected: true }, is: "Recipes" },
                { text: { role: "status" }, is: "recipes" },
            ],
        },
        {
            press: "Home",
            then: [
                { focused: {}, is: "Trips" },
                { name: { role: "option", selected: true }, is: "Recipes" },
                { text: { role: "status" }, is: "recipes" },
            ],
        },
        {
            press: "r",
            then: [
                { focused: {}, is: "Recipes" },
                { name: { role: "option", selected: true }, is: "Recipes" },
                { text: { role: "status" }, is: "recipes" },
            ],
        },
    ],
});

/** Move through a list box's grid by rows and columns, the focus selecting. */
export const listBoxMoveThroughGrid = defineScenario({
    of: ListBox,
    interaction: viewInteraction,
    name: "moveThroughGrid",
    description: t`Move the focus along a row and down a column of a grid layout, to the row's end and the grid's start, each option it lands on selected.`,
    from: listBoxLabelGrid,
    parameters: {},
    when: [
        {
            focus: { role: "option", name: "Urgent" },
            then: [
                { focused: {}, is: "Urgent" },
                { name: { role: "option", selected: true }, is: "Urgent" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Later" },
                { name: { role: "option", selected: true }, is: "Later" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Done" },
                { name: { role: "option", selected: true }, is: "Done" },
            ],
        },
        {
            press: "End",
            then: [
                { focused: {}, is: "Someday" },
                { name: { role: "option", selected: true }, is: "Someday" },
            ],
        },
        {
            press: "Control+Home",
            then: [
                { focused: {}, is: "Urgent" },
                { name: { role: "option", selected: true }, is: "Urgent" },
            ],
        },
    ],
});
