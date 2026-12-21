import { anyone } from "@destack/access";
import { Hue } from "@destack/style";
import { agent } from "../object/agent.ts";

/** Implement agents. */
export function implementAgent(): typeof agent {
    return agent.implement({
        methods: {
            create: {
                handle: (call, next) => {
                    // default to a robot in the hue of its id
                    const icon = call.input.icon ?? { icon: "bot" };
                    const color = call.input.color ?? Hue.of(call.id);

                    return next(call.with({ input: { ...call.input, icon, color } }));
                },
                // show its presentation to anyone
                relate: () => ({
                    relationships: [{ relation: "public", subject: anyone.reference("*", "*") }],
                }),
            },
        },
    });
}
