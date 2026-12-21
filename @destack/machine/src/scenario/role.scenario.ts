import { role } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { machineInteraction } from "./interaction.ts";
import { computers } from "./home.ts";

/** Create roles in a settled home followed by three computers. */
export const create = defineScenario({
    of: role,
    interaction: machineInteraction,
    name: "create",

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
    // expect the owner and share roles, the universe's operator, machine, space and signed-in roles,
    //  the role of what Notifications requests in the space, and the created ones
    then: [{ count: "role", is: "{9 + roles}" }],
});
