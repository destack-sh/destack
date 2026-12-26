import { WorkerdEnvironment } from "@destack/environment/workerd";
import { PostgresSession } from "../../database/session.ts";
import { PostgresPool } from "../pool.ts";

/** The bindings of the scenario's Worker. */
interface ScenarioBindings {
    /** The namespace of the objects with a pool each. */
    readonly POOL: {
        readonly idFromName: (name: string) => unknown;
        readonly get: (id: unknown) => { readonly fetch: (request: Request) => Promise<Response> };
    };
    /** The database through Hyperdrive. */
    readonly DATABASE: { readonly connectionString: string };
}

/** A Durable Object with one pool over its requests. */
export class PoolObject {
    /** The bindings. */
    readonly #bindings: ScenarioBindings;
    /** The pool, opened by the first request. */
    #pool: PostgresPool | undefined;

    /** Keep the bindings for the first request. */
    constructor(_state: unknown, bindings: ScenarioBindings) {
        this.#bindings = bindings;
    }

    /** Read the backends of two transactions, within one use of the pool. */
    async fetch(request: Request): Promise<Response> {
        // open the pool, its connections marked by the request's application name
        const environment = WorkerdEnvironment.system;
        const { searchParams } = new URL(request.url);
        this.#pool ??= new PostgresPool(this.#bindings.DATABASE.connectionString, environment, {
            connections: 1,
            settings: { application_name: searchParams.get("name") ?? "" },
        });

        // read in two transactions
        const session = new PostgresSession({ pool: this.#pool }, "public", environment);
        const options = { isReadOnly: true, isolationLevel: "read committed" } as const;
        const read = () =>
            session.transaction((open) => open.values("SELECT pg_backend_pid()", []), options);

        return await this.#pool.closeAfter(async () => Response.json([await read(), await read()]));
    }
}

/** The Worker, handing each request to its one object. */
export default {
    /** Answer in the object. */
    async fetch(request: Request, bindings: ScenarioBindings): Promise<Response> {
        const id = bindings.POOL.idFromName("pool");

        return await bindings.POOL.get(id).fetch(request);
    },
};
