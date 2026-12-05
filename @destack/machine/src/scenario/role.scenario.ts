import { t } from "@destack/locale";
import { role } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { machineInteraction } from "./interaction.ts";
import { home } from "./home.ts";

/** Create roles in a settled home followed by three computers. */
export const create = defineScenario({
    of: role,
    interaction: machineInteraction,
    name: "create",
    description: t`Create roles in a settled home followed by three computers.`,

    from: home,
    parameters: { roles: 3, settle: 60_000 },
    when: [
        { open: "laptop" },
        { open: "desktop" },
        { open: "tablet" },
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
    // expect the owner role and the universe's operator, machine, space and signed-in roles,
    //  plus the created ones, as Home's grant asks no permissions and so declares no role
    then: [{ count: "role", is: "{5 + roles}" }],
});
