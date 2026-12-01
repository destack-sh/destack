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
    
    parameters: {},
    when: [
        { publish: "apps" },
        { install: "apps" },
        { join: { members: 1, devices: 1 }, operation: "user.join", times: 1 },
    ],
});

/** Sign the owner in three times. */
export const signIn = defineScenario({
    of: user,
    interaction: machineInteraction,
    name: "signIn",
    description: t`Sign the owner in three times.`,
    
    parameters: { signIns: 3 },
    when: [
        { signIn: "owner@example.test", operation: "user.signIn", times: "{signIns}" },
    ],
});
