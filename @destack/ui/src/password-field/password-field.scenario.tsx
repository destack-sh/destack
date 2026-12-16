import { defineScenario } from "@destack/scenario";
import { Field, FieldError, FieldLabel } from "../field/index.ts";
import { PasswordField } from "./password-field.tsx";

/** A password a person gives. */
export const passwordFieldSignIn = defineScenario({
    of: PasswordField,
    name: "signIn",
    render: (properties) => (
        <Field>
            <FieldLabel>Password</FieldLabel>
            <PasswordField defaultValue="correct horse" {...properties} />
        </Field>
    ),
});

/** A secret that is refused. */
export const passwordFieldInvalid = defineScenario({
    of: PasswordField,
    name: "invalid",
    render: (properties) => (
        <Field data-invalid="true">
            <FieldLabel>Token</FieldLabel>
            <PasswordField
                autocomplete="off"
                aria-invalid="true"
                defaultValue="token"
                {...properties}
            />
            <FieldError>The token expired.</FieldError>
        </Field>
    ),
});
