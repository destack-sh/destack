import { principal } from "@destack/access";
import { StopReview } from "@destack/account/authentication";
import { AccountError } from "@destack/account/error";
import { type Correspondence, space, Suppression, suppression } from "@destack/account/object";
import type { Keyring } from "@destack/identity";
import { CallError } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { RequestId, Scope } from "@destack/sync";

/** What the endpoint reads tokens and stores suppressions with. */
export interface SuppressionOptions {
    /** The universe's store. */
    readonly store: ObjectStore;
    /** The universe's root keys, which tokens are encrypted under. */
    readonly keyring: Pick<Keyring, "decrypt">;
}

/** Stops the emails of a space to the address in a token, for a page and for mail programs. */
export class SuppressionEndpoint {
    /** What it reads tokens and stores suppressions with. */
    readonly #options: SuppressionOptions;

    /** Answer with a universe's options. */
    constructor(options: SuppressionOptions) {
        this.#options = options;
    }

    /** Read whose emails a token stops, or stop them. */
    async fetch(request: Request): Promise<Response> {
        // answer a failure as calls do, and store no answer
        const { telemetry } = this.#options.store.environment;
        const answer = await this.#answer(request).catch((error: unknown) =>
            CallError.response(error, telemetry),
        );
        answer.headers.set("cache-control", "no-store");

        return answer;
    }

    /** Answer a GET with what stands, and stop the emails on a POST (RFC 8058 3.2). */
    async #answer(request: Request): Promise<Response> {
        // refuse other methods
        if (request.method !== "GET" && request.method !== "POST") {
            return new Response(null, { status: 405, headers: { allow: "GET, POST" } });
        }

        // read the address and the space from the token
        const token = new URL(request.url).searchParams.get("token") ?? "";
        const correspondence = await Suppression.read(token, this.#options.keyring);
        const { database } = this.#options.store;
        const { space: id } = correspondence;
        const sender = await database.snapshot().read(space.table).findFirst({ where: { id } });
        if (sender === undefined) {
            throw AccountError.of("SPACE_NOT_FOUND", `space '${id}' not found`);
        }

        // stop the emails on a POST alone
        if (request.method === "POST") {
            await this.#stop(correspondence);
        }
        const isStopped = await Suppression.has(database, correspondence);

        return Response.json(StopReview.parse({ title: sender.title, isStopped }));
    }

    /** Store once that an address stopped the emails of a space. */
    async #stop(correspondence: Correspondence): Promise<void> {
        // leave a stored one as it is
        const { store } = this.#options;
        if (await Suppression.has(store.database, correspondence)) {
            return;
        }

        // store it, unless another request just did
        const { address, space: id } = correspondence;
        const stopping = store.mutate(store.as(suppression), {
            id: RequestId.create(store.environment),
            calls: [
                suppression.call("create", {
                    ...suppression.in(Scope.universe.id),
                    address,
                    space: principal.space.reference(Scope.universe.id, id),
                }),
            ],
        });
        await stopping.catch(async (error: unknown) => {
            if (!(await Suppression.has(store.database, correspondence))) {
                throw error;
            }
        });
    }
}
