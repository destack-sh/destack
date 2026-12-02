import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import * as style from "@destack/style";
import { createSignal } from "@destack/view";
import {
    ListBox,
    ListBoxEmpty,
    ListBoxItem,
    ListBoxSection,
    ListBoxSeparator,
} from "./list-box.tsx";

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
                    <ListBoxSection heading="Active">
                        <ListBoxItem value="trips">Trips</ListBoxItem>
                        <ListBoxItem value="work">Work</ListBoxItem>
                        <ListBoxItem value="recipes">Recipes</ListBoxItem>
                    </ListBoxSection>
                    <ListBoxSeparator />
                    <ListBoxSection heading="Archived">
                        <ListBoxItem value="taxes" disabled>
                            Taxes
                        </ListBoxItem>
                    </ListBoxSection>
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
