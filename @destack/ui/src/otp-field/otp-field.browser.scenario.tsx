import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { otpFieldSignInCode } from "./otp-field.example.tsx";
import { OtpField } from "./otp-field.tsx";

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
            then: [
                { focused: {}, is: "Sign-in code" },
                { texts: { css: "[data-slot=otp-field-slot]" }, is: ["1", "2", "", "", "", ""] },
            ],
        },
    ],
});
