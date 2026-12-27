import { CallError } from "@destack/object";
import { BuildError } from "../error/index.ts";

/** A universe's npm registry, which serves the universe's Destack packages to Bun. */
export class WorkspaceRegistry {
    /** Read the universe's npm address, such as `https://destack.app/.npm/universe-…/`. */
    readonly url: () => Promise<string>;
    /** Send a request to the universe. */
    readonly #fetch: (request: Request) => Promise<Response>;

    /** Reach a universe's npm address through a fetch, reading the address on first use. */
    constructor(url: () => Promise<string>, fetch: (request: Request) => Promise<Response>) {
        // keep the address's reader and the fetch
        this.url = url;
        this.#fetch = fetch;
    }

    /** Report whether the universe serves a package, by asking for its npm listing. */
    async serves(name: string): Promise<boolean> {
        // ask for the listing as npm clients do, the scope's slash escaped
        const address = new URL(name.replace("/", "%2f"), await this.url());
        const response = await this.#fetch(new Request(address.href));

        // answer a listing or its absence, refusing any other status with the universe's reason
        if (response.ok || response.status === 404) {
            await response.body?.cancel();

            return response.ok;
        } else {
            const body: unknown = await response.json().catch(() => undefined);
            const message =
                CallError.fromJson(body)?.message ??
                `the universe's registry answered status ${response.status}`;
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `dependency '${name}' is invalid: ${message}`,
            );
        }
    }
}
