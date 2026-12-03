import * as style from "@destack/style";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { text } from "@destack/theme/text";
import { weight } from "@destack/theme/tokens.stylex";
import { Stack } from "../stack/index.ts";
import {
    Editable,
    EditableCancel,
    EditableInput,
    EditablePreview,
    EditableSubmit,
    EditableTrigger,
} from "./editable.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The styles of the examples. */
const styles = style.create({
    title: {
        margin: 0,
        fontWeight: weight.bold,
    },
});

/** A page's title and what it is about. */
export const editablePage = defineScenario({
    of: Editable,
    name: "page",
    description: t`A page's title, put back where nothing is left, and what it is about, in lines.`,
    layout: "padded",
    render: (properties) => (
        <Stack space="3">
            <h1 {...style.attrs(text["3xl"], styles.title)}>
                <Editable
                    required
                    defaultValue="Spring in Lisbon"
                    placeholder="Untitled"
                    {...properties}
                />
            </h1>
            <Editable
                multiline
                defaultValue={"Two weeks in April.\nThe light is best before ten."}
                placeholder="What is it about?"
            />
        </Stack>
    ),
});

/** A name with buttons that change, keep and leave it. */
export const editableButtons = defineScenario({
    of: Editable,
    name: "buttons",
    description: t`A name with buttons that change, keep and leave it, and an empty one.`,
    layout: "padded",
    render: (properties) => (
        <Stack space="4">
            <Editable activationMode="none" submitMode="enter" defaultValue="Ada Lovelace">
                <EditablePreview />
                <EditableInput aria-label="Name" />

                <EditableTrigger />
                <EditableSubmit />
                <EditableCancel />
            </Editable>
            <Editable placeholder="Add a nickname" {...properties} />
        </Stack>
    ),
});

/** The title as it is read. */
const title = { css: "h1 [data-slot=editable-preview]" };

/** The title as it is written. */
const input = { css: "h1 [data-slot=editable-input]" };

/** Change a title by the keys, leave a change, and put an empty one back. */
export const editableRename = defineScenario({
    of: Editable,
    interaction: viewInteraction,
    name: "rename",
    description: t`Change a title by the keys, leave a change, and put an empty one back.`,
    from: editablePage,
    parameters: {},
    when: [
        { focus: title },
        { press: "Enter" },
        { fill: input, value: "Autumn in Porto" },
        { press: "Enter", then: [{ text: title, is: "Autumn in Porto" }] },
        { press: "Enter" },
        { fill: input, value: "Winter" },
        { press: "Escape", then: [{ text: title, is: "Autumn in Porto" }] },
        { press: "Enter" },
        { fill: input, value: "" },
        { press: "Enter", then: [{ text: title, is: "Autumn in Porto" }] },
    ],
});
