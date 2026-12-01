import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import type { PlainDate } from "@destack/schema";
import { createSignal } from "@destack/view";
import { Field, FieldDescription, FieldLabel } from "../field/index.ts";
import { DateField } from "./date-field.tsx";

/** A date field that types a person's birthday, labelled and described by its field. */
export const dateFieldBirthday = defineScenario({
    of: DateField,
    name: "birthday",
    description: t`A date field that types a person's birthday, labelled and described by its field.`,
    render: (properties) => {
        const [birthday, setBirthday] = createSignal<PlainDate>();

        return (
            <Field>
                <FieldLabel>Birthday</FieldLabel>
                <DateField {...properties} value={birthday()} onValueChange={setBirthday} />
                <FieldDescription>Shown to the people you share notes with.</FieldDescription>
            </Field>
        );
    },
});

/** A date field with the day a note was archived. */
export const dateFieldArchived = defineScenario({
    of: DateField,
    name: "archived",
    description: t`A date field with the day a note was archived.`,
    render: (properties) => (
        <DateField aria-label="Archived" defaultValue={"2026-10-07"} {...properties} />
    ),
});

/** The archive date marked invalid. */
export const dateFieldArchivedInvalid = defineScenario({
    of: DateField,
    name: "archivedInvalid",
    description: t`The archive date marked invalid.`,
    render: (properties) => (
        <DateField
            aria-label="Archived"
            aria-invalid="true"
            defaultValue={"2026-10-07"}
            {...properties}
        />
    ),
});
