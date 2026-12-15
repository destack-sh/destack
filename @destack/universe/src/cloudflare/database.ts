import { PostgresPool } from "@destack/db/postgres";
import { WorkerdEnvironment } from "@destack/environment/workerd";

/** The status answering a caller without the deploy's token. */
const UNAUTHORIZED_STATUS = 401;

/** The status answering the deploy once done, No Content (RFC 9110 15.3.5). */
const NO_CONTENT_STATUS = 204;

/** The bindings of the Worker a deploy runs once to create the universe's database. */
export interface DatabaseBindings {
    /** The server's maintenance database through Hyperdrive. */
    readonly MAINTENANCE: { readonly connectionString: string };
    /** The name of the universe's database on the server. */
    readonly DESTACK_DATABASE: string;
    /** The bearer token the deploy calls the Worker with. */
    readonly DESTACK_TOKEN: string;
}

/** Create the universe's database byte-collated where missing, or drop it, for the deploy alone. */
export default {
    /** Create the database for a POST, or drop it for a DELETE, bearing the deploy's token. */
    async fetch(request: Request, bindings: DatabaseBindings): Promise<Response> {
        // refuse any caller but the deploy, comparing digests so the comparison's time tells nothing
        const environment = WorkerdEnvironment.system;
        const digest = async (text: string) =>
            new Uint8Array(
                await environment.crypto.digest("SHA-256", new TextEncoder().encode(text)),
            ).toHex();
        const authorization = request.headers.get("authorization");
        const expected = await digest(`Bearer ${bindings.DESTACK_TOKEN}`);
        if (authorization === null || (await digest(authorization)) !== expected) {
            return new Response(null, { status: UNAUTHORIZED_STATUS });
        }

        // create or drop it through the maintenance database
        const maintenance = new PostgresPool(bindings.MAINTENANCE.connectionString, environment, {
            connections: 1,
        });
        try {
            await (request.method === "DELETE"
                ? maintenance.drop(bindings.DESTACK_DATABASE, environment)
                : maintenance.create(bindings.DESTACK_DATABASE, environment));
        } finally {
            await maintenance.end();
        }

        return new Response(null, { status: NO_CONTENT_STATUS });
    },
};
