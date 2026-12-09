import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { createSignal, Show } from "@destack/view";
import { Field, FieldLabel } from "../field/index.ts";
import { OtpField, OtpFieldGroup, OtpFieldSeparator, OtpFieldSlot } from "./otp-field.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The six-digit code a sign-in sends, confirmed once all digits are in. */
export const otpFieldSignInCode = defineScenario({
    of: OtpField,
    name: "signInCode",
    description: t`The six-digit code a sign-in sends, confirmed once all digits are in.`,
    render: () => {
        const [code, setCode] = createSignal<string>();

        return (
            <Field>
                <FieldLabel>Sign-in code</FieldLabel>
                <OtpField maxLength={6} onComplete={setCode}>
                    <OtpFieldGroup>
                        <OtpFieldSlot index={0} />
                        <OtpFieldSlot index={1} />
                        <OtpFieldSlot index={2} />
                    </OtpFieldGroup>
                    <OtpFieldSeparator />
                    <OtpFieldGroup>
                        <OtpFieldSlot index={3} />
                        <OtpFieldSlot index={4} />
                        <OtpFieldSlot index={5} />
                    </OtpFieldGroup>
                </OtpField>
                <Show when={code()}>{(entered) => <p role="status">Checking {entered()}</p>}</Show>
            </Field>
        );
    },
});

/** The six-digit sign-in code marked invalid. */
export const otpFieldSignInCodeInvalid = defineScenario({
    of: OtpField,
    name: "signInCodeInvalid",
    description: t`The six-digit sign-in code marked invalid.`,
    render: (properties) => (
        <Field>
            <FieldLabel>Sign-in code</FieldLabel>
            <OtpField {...properties} maxLength={6}>
                <OtpFieldGroup>
                    <OtpFieldSlot index={0} />
                    <OtpFieldSlot index={1} />
                    <OtpFieldSlot index={2} />
                </OtpFieldGroup>
                <OtpFieldSeparator />
                <OtpFieldGroup>
                    <OtpFieldSlot index={3} />
                    <OtpFieldSlot index={4} />
                    <OtpFieldSlot index={5} />
                </OtpFieldGroup>
            </OtpField>
        </Field>
    ),
    when: [
        {
            set: {
                "aria-invalid": "true",
            },
        },
    ],
});

/** The six-digit sign-in code unavailable. */
export const otpFieldSignInCodeDisabled = defineScenario({
    of: OtpField,
    name: "signInCodeDisabled",
    description: t`The six-digit sign-in code unavailable.`,
    render: (properties) => (
        <Field>
            <FieldLabel>Sign-in code</FieldLabel>
            <OtpField {...properties} maxLength={6}>
                <OtpFieldGroup>
                    <OtpFieldSlot index={0} />
                    <OtpFieldSlot index={1} />
                    <OtpFieldSlot index={2} />
                </OtpFieldGroup>
                <OtpFieldSeparator />
                <OtpFieldGroup>
                    <OtpFieldSlot index={3} />
                    <OtpFieldSlot index={4} />
                    <OtpFieldSlot index={5} />
                </OtpFieldGroup>
            </OtpField>
        </Field>
    ),
    when: [
        {
            set: {
                disabled: true,
            },
        },
    ],
});

/** Fill a code's slots as the person types and confirm it once complete. */
export const otpFieldFillSlots = defineScenario({
    of: OtpField,
    interaction: viewInteraction,
    name: "fillSlots",
    description: t`Show each typed digit in its slot and report the code once every slot has one.`,
    from: otpFieldSignInCode,
    parameters: {},
    when: [
        {
            focus: { label: "Sign-in code" },
            then: [
                { texts: { css: "[data-slot=otp-field-slot]" }, is: ["", "", "", "", "", ""] },
                { texts: { role: "status" }, is: [] },
            ],
        },
        {
            fill: { label: "Sign-in code" },
            value: "12",
            then: [
                { texts: { css: "[data-slot=otp-field-slot]" }, is: ["1", "2", "", "", "", ""] },
                { texts: { role: "status" }, is: [] },
            ],
        },
        {
            fill: { label: "Sign-in code" },
            value: "123456",
            then: [
                {
                    texts: { css: "[data-slot=otp-field-slot]" },
                    is: ["1", "2", "3", "4", "5", "6"],
                },
                { texts: { role: "status" }, is: ["Checking 123456"] },
            ],
        },
    ],
});

/** Type a code after a click between the slots. */
export const otpFieldClickBetween = defineScenario({
    of: OtpField,
    interaction: viewInteraction,
    name: "clickBetween",
    description: t`Take the typed digits from the first slot after a click between the slots.`,
    from: otpFieldSignInCode,
    parameters: {},
    when: [
        { click: { css: "[data-slot=otp-field-separator]" } },
        { press: "1" },
        {
            press: "2",
        },
    ],
});
