import { Failure } from "@destack/error";
import { HandlerAnswer, HandlerServer } from "@destack/object";
import { present } from "@destack/schema";
import type { ObjectHandler, Package } from "@destack/object";

import type { WorkloadContext, WorkloadImplementation } from "@destack/object/workload";
import installationPackage, { HANDLER_PATH } from "../package.ts";

/** The name of the workload a build derives to run its package's handlers. */
export const HANDLER_WORKLOAD = "handler";

/** Start running packages' handlers, reaching the store through the host. */
export function serveHandlers(
    handlers: readonly ObjectHandler[],
    packages: readonly Package[],
): (context: WorkloadContext) => WorkloadImplementation {
    return (context) => {
        // call the space's stack as the installation
        const server = present(
            context.server,
            "the server context of the installation with handlers",
        );
        const stack = server.at(installationPackage.name);

        // answer the store's requests, sending theirs in each mutation's session
        const running = new HandlerServer({
            handlers,
            packages,
            server,
            session: async (asked) => {
                const answer = await stack.fetch(
                    new Request(`${stack.url}${HANDLER_PATH}`, {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify(asked),
                    }),
                );
                if (!answer.ok) {
                    throw Failure.error(await Failure.read(answer));
                }

                return HandlerAnswer.parse(await answer.json());
            },
        });

        return { packages: [], handler: running };
    };
}
