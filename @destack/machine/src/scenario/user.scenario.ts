import { t } from "@destack/locale";
import { user } from "@destack/account/object";
import { defineScenario } from "@destack/package/declare";
import { machineInteraction } from "./interaction.ts";

/** Join a member on their first device. */
export const join = defineScenario({
    of: user,
    interaction: machineInteraction,
    name: "join",
    description: t`Join a member on their first device.`,
    given: { examples: [] },
    parameters: {},
    when: [
        { action: "publish", fixture: "apps" },
        { action: "install", fixture: "apps" },
        {
            operation: "user.join",
            times: 1,
            step: { action: "join", members: 1, devices: 1 },
        },
    ],
});

/** Sign the owner in three times. */
export const signIn = defineScenario({
    of: user,
    interaction: machineInteraction,
    name: "signIn",
    description: t`Sign the owner in three times.`,
    given: { examples: [] },
    parameters: { signIns: 3 },
    when: [
        {
            operation: "user.signIn",
            times: "{signIns}",
            step: { action: "sign-in", email: "owner@example.test" },
        },
    ],
});
