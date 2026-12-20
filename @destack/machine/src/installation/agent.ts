import { AccessError, Caller, Grant, principal } from "@destack/access";
import { agent } from "@destack/installation/object";
import { ObjectPolicy } from "@destack/object";
import { Identifier } from "@destack/schema";

/** Implement agents: their owner creates them in person, binding each to its installation. */
export function implementAgents() {
    return agent.implement({
        methods: {
            create: async (call, next) => {
                // refuse an app creating an agent, which only its owner consents to
                if (!principal.user.is(call.caller.subject) || Caller.isDelegated(call.caller)) {
                    throw AccessError.of(
                        "DELEGATOR_DENIED",
                        "agent creation is forbidden: only its owner creates it in person",
                    );
                }

                // create it, then bind it to its installation over the space
                const created = await next(call);
                await Grant.bind(
                    await ObjectPolicy.scopeObject(call),
                    Identifier.create("grant", call.environment),
                    {
                        installation: principal.installation.reference(
                            call.scope,
                            created.installation.id,
                        ),
                        agent: principal.agent.reference(call.scope, created.id),
                    },
                    call.authorization,
                );

                return created;
            },
        },
    });
}
