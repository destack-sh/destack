import type { MachineBindings } from "../machine.ts";
import { MachineWorker } from "../worker.ts";

/** The machine's handler, which the isolate's requests share. */
const machine = new MachineWorker();

/** An object of the machine, which no request of the scenario reaches. */
export class Partition {
    /** Answer nothing. */
    async fetch(): Promise<Response> {
        return new Response(null, { status: 404 });
    }
}

/** Serve requests as the machine's Worker. */
export default {
    /** Answer a request, or end it while the machine still works on it. */
    async fetch(request: Request, bindings: MachineBindings): Promise<Response> {
        // serve a request
        if (!new URL(request.url).searchParams.has("abort")) {
            return await machine.fetch(request, bindings);
        }

        // start a request whose reads of the releases stay open
        const reading = Promise.withResolvers<void>();
        let isEnded = false;
        const releases: MachineBindings["RELEASES"] = {
            fetch: async (path) => {
                reading.resolve();

                return isEnded ? await bindings.RELEASES.fetch(path) : await new Promise(() => {});
            },
        };
        machine.fetch(request, { ...bindings, RELEASES: releases }).catch(() => {});

        // end it amid them
        await reading.promise;
        isEnded = true;

        return new Response("aborted");
    },
};
