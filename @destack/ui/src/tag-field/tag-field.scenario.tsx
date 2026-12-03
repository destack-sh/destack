import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { createSignal } from "@destack/view";
import { Field, FieldDescription, FieldError, FieldLabel } from "../field/index.ts";
import {
    type TagRefusal,
    TagField,
    TagFieldClear,
    TagFieldInput,
    TagFieldList,
} from "./tag-field.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** What a field says of a tag it does not take. */
const REFUSALS: Readonly<Record<TagRefusal, string>> = {
    duplicate: "is there already",
    max: "is one too many",
    invalid: "is not a mail address",
};

/** A note's tags. */
export const tagFieldNote = defineScenario({
    of: TagField,
    name: "note",
    description: t`A note's tags: type, paste, change in place and remove.`,
    layout: "padded",
    render: (properties) => (
        <TagField {...properties}>
            <TagFieldList />
            <TagFieldInput aria-label="Add a tag" placeholder="Add a tag" />
            <TagFieldClear />
        </TagField>
    ),
    when: [{ set: { defaultValue: ["travel", "lisbon", "spring"] } }],
});

/** The people of an invitation, whose addresses are checked. */
export const tagFieldInvite = defineScenario({
    of: TagField,
    name: "invite",
    description: t`The people of an invitation, whose addresses are checked, three at most.`,
    layout: "padded",
    render: (properties) => {
        const [problem, setProblem] = createSignal("");

        return (
            <Field data-invalid={problem() === "" ? undefined : ""}>
                <FieldLabel>Invite</FieldLabel>
                <TagField
                    defaultValue={["ada@example.com"]}
                    max={3}
                    delimiter={/[,;\s]/u}
                    sanitizeValue={(tag) => tag.trim().toLowerCase()}
                    validate={(tag) => tag.includes("@")}
                    onValueInvalid={(tag, refusal) => setProblem(`${tag} ${REFUSALS[refusal]}`)}
                    onInputValueChange={() => setProblem("")}
                    {...properties}
                >
                    <TagFieldList />
                    <TagFieldInput inputmode="email" placeholder="name@example.com" />
                </TagField>
                <FieldDescription>Up to three people.</FieldDescription>
                <FieldError>{problem()}</FieldError>
            </Field>
        );
    },
});

/** The tags. */
const tags = { css: "[data-slot=tag-field-item]" };

/** The text of the next tag. */
const input = { css: "[data-slot=tag-field-input]" };

/** Add a tag by Enter, go to it by Backspace, and remove it by another. */
export const tagFieldType = defineScenario({
    of: TagField,
    interaction: viewInteraction,
    name: "type",
    description: t`Add a tag by Enter, go to it by Backspace, and remove it by another.`,
    from: tagFieldNote,
    parameters: {},
    when: [
        { click: input },
        { fill: input, value: "food" },
        {
            press: "Enter",
            then: [
                { texts: tags, is: ["travel", "lisbon", "spring", "food"] },
                { value: input, is: "" },
            ],
        },
        { press: "Backspace" },
        {
            press: "Backspace",
            then: [
                { texts: tags, is: ["travel", "lisbon", "spring"] },
                { text: { role: "status" }, is: "Removed food" },
            ],
        },
    ],
});
