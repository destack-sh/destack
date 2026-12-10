import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { createSignal, Show } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { Field, FieldLabel } from "../field/index.ts";
import { OtpField, OtpFieldGroup, OtpFieldSlot } from "./otp-field.tsx";

/** A five-digit code clicked on its active slot while typing, keeping the focus. */
export const otpFieldClickWhileTyping = defineScenario({
    of: OtpField,
    interaction: viewInteraction,
    name: "clickWhileTyping",
    description: t`A five-digit code clicked on its active slot while typing, keeping the focus.`,
    render: () => {
        const [code, setCode] = createSignal<string>();

        return (
            <Field>
                <FieldLabel>Code</FieldLabel>
                <OtpField maxLength={5} onComplete={setCode}>
                    <OtpFieldGroup>
                        <OtpFieldSlot index={0} />
                        <OtpFieldSlot index={1} />
                        <OtpFieldSlot index={2} />
                        <OtpFieldSlot index={3} />
                        <OtpFieldSlot index={4} />
                    </OtpFieldGroup>
                </OtpField>
                <Show when={code()}>{(entered) => <p role="status">Checking {entered()}</p>}</Show>
            </Field>
        );
    },
    when: [
        { focus: { role: "textbox", name: "Code" } },
        { press: "1" },
        { press: "2" },
        { click: { role: "textbox", name: "Code" } },
        { press: "3" },
        { press: "4" },
        { press: "5" },
    ],
    then: [{ count: { text: "Checking 12345" }, is: 1 }],
});
