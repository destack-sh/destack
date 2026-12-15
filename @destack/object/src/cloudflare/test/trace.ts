import type { DurableObjectNamespace } from "@destack/db/cloudflare";
import { WorkerdEnvironment } from "@destack/environment/workerd";
import { CallError } from "../../error/call.ts";
import { DurableObjectWorkload, type DurableObjectState } from "../durable.ts";

/** An object whose workload start is broken, as a database in an older format makes it. */
export class BrokenObject extends DurableObjectWorkload {
    /** Start a workload that throws before the object takes any event. */
    constructor(state: DurableObjectState) {
        super(
            state,
            () => Promise.reject(new Error("workload start is broken")),
            WorkerdEnvironment.system,
        );
    }
}

/** A front Worker handing each request to one object, as the universe's does. */
export default {
    /** Answer a request in the object within the request's span. */
    async fetch(
        request: Request,
        bindings: { readonly OBJECT: DurableObjectNamespace },
    ): Promise<Response> {
        // find the one object
        const object = bindings.OBJECT.get(bindings.OBJECT.idFromName("one"));

        // answer in it, a thrown failure as a refusal with its trace
        const { handler, telemetry } = WorkerdEnvironment.system;

        return await handler.answer(request, undefined, (traced) =>
            object
                .fetch(handler.forward(traced))
                .catch((error: unknown) => CallError.response(error, telemetry)),
        );
    },
};
