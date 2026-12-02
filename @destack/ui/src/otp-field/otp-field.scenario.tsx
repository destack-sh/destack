import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { otpFieldSignInCode } from "./otp-field.example.tsx";
import { OtpField } from "./otp-field.tsx";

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
