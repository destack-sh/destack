import { t } from "@destack/locale";
import { role } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { machineInteraction } from "./interaction.ts";
import { computers } from "./home.ts";

/** Create roles in a settled home followed by three computers. */
export const create = defineScenario({
    of: role,
    interaction: machineInteraction,
    name: "create",
    description: t`Create roles in a settled home followed by three computers.`,

    from: computers,
    parameters: { roles: 3, settle: 60_000 },
    when: [
        { wait: "{settle}" },
        {
            call: "role.create",
            as: "owner",
            input: {
                name: "role-{n}",
                description: "A role the scenario creates",
                permissions: [],
            },
            operation: "role.create",
            times: "{roles}",
        },
    ],
    // expect the owner role, the universe's operator, machine, space and signed-in roles,
    //  the role of what Notifications requests in the space, and the created ones
    then: [{ count: "role", is: "{6 + roles}" }],
});
