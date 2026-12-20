import { AccessError, Caller, Grant, principal } from "@destack/access";
import { agent, installation } from "@destack/installation/object";
import { ObjectPolicy } from "@destack/object";
import { Identifier, present } from "@destack/schema";
import { MachineError } from "../error/error.ts";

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

                // create it, which checks its installation
                const created = await next(call);
                const runner = created.installation.id;
                const installed = principal.installation.reference(call.scope, runner);

                // refuse until the owner lets the installation run agents, undoing the creation
                const { snapshot } = call.authorization;
                const parties = { delegator: call.caller.subject, delegate: installed };
                const consent = await Grant.find(snapshot, parties, call.now, "agent");
                if (consent === undefined) {
                    const row = await snapshot.read(installation.table).findFirst({
                        where: { id: runner },
                    });
                    const { name } = present(row, `installation '${runner}'`);
                    throw MachineError.of(
                        "AGENT_GRANT_DENIED",
                        `agent creation is forbidden: '${name}' needs its person's consent to run agents`,
                        { data: { installation: name } },
                    );
                }

                // bind it to its installation over the space
                await Grant.bind(
                    await ObjectPolicy.scopeObject(call),
                    Identifier.create("grant", call.environment),
                    {
                        installation: installed,
                        agent: principal.agent.reference(call.scope, created.id),
                    },
                    call.authorization,
                );

                return created;
            },
        },
    });
}
