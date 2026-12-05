import { t } from "@destack/locale";
import { invitation } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { machineInteraction } from "./interaction.ts";
import { home } from "./home.ts";

/** Invite a person to own a new space. */
export const create = defineScenario({
    of: invitation,
    interaction: machineInteraction,
    name: "create",
    description: t`Invite a person to own a new space.`,

    from: home,
    parameters: {},
    when: [
        { create: "team" },
        { join: { members: 1, devices: 0 } },
        { invite: "member0", space: "team", operation: "invitation.create", times: 1 },
    ],
});

/** Accept an invitation to own a new space. */
export const accept = defineScenario({
    of: invitation,
    interaction: machineInteraction,
    name: "accept",
    description: t`Accept an invitation to own a new space.`,

    from: home,
    parameters: {},
    when: [
        { create: "team" },
        { join: { members: 1, devices: 0 } },
        { invite: "member0", space: "team" },
        { accept: "member0", operation: "invitation.accept", times: 1 },
    ],
});
