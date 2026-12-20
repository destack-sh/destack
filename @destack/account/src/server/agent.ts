import { anyone } from "@destack/access";
import { agent } from "../object/agent.ts";

/** Implement agents. */
export function implementAgent(): typeof agent {
    return agent.implement({
        methods: {
            // show its presentation to anyone
            create: {
                relate: () => ({
                    relationships: [{ relation: "public", subject: anyone.reference("*", "*") }],
                }),
            },
        },
    });
}
