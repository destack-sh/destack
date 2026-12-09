import { t } from "@destack/locale";
import { user } from "@destack/account/object";
import { defineScenario } from "@destack/scenario";
import { machineInteraction } from "./interaction.ts";
import { home } from "./home.ts";

/** Join a member on their first device. */
export const join = defineScenario({
    of: user,
    interaction: machineInteraction,
    name: "join",
    description: t`Join a member on their first device.`,

    from: home,
    parameters: {},
    when: [
        { publish: "apps" },
        { install: "apps", release: "apps" },
        { join: { members: 1, devices: 1 }, operation: "user.join", times: 1 },
    ],
});

/** Sign the owner in three times. */
export const signIn = defineScenario({
    of: user,
    interaction: machineInteraction,
    name: "signIn",
    description: t`Sign the owner in three times.`,

    from: home,
    parameters: { signIns: 3 },
    when: [{ signIn: "owner@example.test", operation: "user.signIn", times: "{signIns}" }],
});
