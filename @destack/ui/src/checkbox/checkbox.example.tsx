import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { Label } from "../label/index.ts";
import { Checkbox } from "./checkbox.tsx";
import { CheckboxGroup } from "./group.tsx";

/** A checkbox that accepts the terms. */
export const checkboxDefault = defineScenario({
    of: Checkbox,
    name: "default",
    description: t`The box that accepts the terms.`,
    render: (properties) => (
        <Label>
            <Checkbox {...properties} /> Accept the terms
        </Label>
    ),
    when: [
        {
            set: {
                name: "terms",
                required: true,
            },
        },
    ],
});

/** The terms checkbox checked. */
export const checkboxChecked = defineScenario({
    of: Checkbox,
    name: "checked",
    description: t`The terms checkbox checked.`,
    render: (properties) => (
        <Label>
            <Checkbox {...properties} /> Accept the terms
        </Label>
    ),
    when: [
        {
            set: {
                name: "terms",
                required: true,
                checked: true,
            },
        },
    ],
});

/** The terms checkbox marked invalid, as a form shows it before the terms are accepted. */
export const checkboxInvalid = defineScenario({
    of: Checkbox,
    name: "invalid",
    description: t`The terms checkbox marked invalid, as a form shows it before the terms are accepted.`,
    render: (properties) => (
        <Label>
            <Checkbox {...properties} /> Accept the terms
        </Label>
    ),
    when: [
        {
            set: {
                name: "terms",
                required: true,
                "aria-invalid": "true",
            },
        },
    ],
});

/** Channels a person is told by, with a box for them all and one that stays. */
export const checkboxGroupDefault = defineScenario({
    of: CheckboxGroup,
    name: "default",
    description: t`Channels a person is told by, with a box for them all and one that stays.`,
    render: (properties) => (
        <CheckboxGroup
            aria-label="Tell me by"
            name="channel"
            defaultValue={["mail", "app"]}
            {...properties}
        >
            <Label>
                <Checkbox parent /> Everything
            </Label>
            <Label>
                <Checkbox value="app" disabled /> In the app
            </Label>
            <Label>
                <Checkbox value="mail" /> Mail
            </Label>
            <Label>
                <Checkbox value="push" /> Push
            </Label>
        </CheckboxGroup>
    ),
});
