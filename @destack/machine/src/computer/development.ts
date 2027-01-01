import type { CompilerPool } from "@destack/build";
import type { LocalBuildStore } from "@destack/build/store";
import type { ComputerOptions } from "./computer.ts";
import { CallError } from "@destack/object";
import { schema } from "@destack/schema";
import { Browser } from "./browser.ts";
import { ScenarioPool } from "./scenarios.ts";

/** Local development browser and scenario endpoints served by a desktop machine. */
export class DevelopmentEndpoints implements AsyncDisposable {
    /** The lazy headless Chromium shared across local scenario runs. */
    readonly #browser: Browser;
    /** The warm scenario servers for local checkouts. */
    readonly #scenarios: ScenarioPool;
    /** The environment used for telemetry on endpoint failures. */
    readonly #environment: ComputerOptions["environment"];

    /** Create local development endpoints over a machine's build store and compilers. */
    constructor(
        builds: LocalBuildStore,
        compilers: () => Promise<CompilerPool>,
        environment: ComputerOptions["environment"],
    ) {
        this.#browser = new Browser(environment);
        this.#scenarios = new ScenarioPool(builds, compilers, environment);
        this.#environment = environment;
    }

    /** Serve one authenticated loopback development request. */
    async fetch(request: Request, url: URL): Promise<Response> {
        // dispatch the local development action
        try {
            if (request.method === "POST" && url.pathname === "/__dev/browser") {
                return Response.json({ endpoint: await this.#browser.endpoint() });
            } else if (request.method === "GET" && url.pathname === "/__dev/scenarios") {
                return Response.json({ entries: this.#scenarios.list() });
            } else if (request.method === "POST" && url.pathname === "/__dev/scenarios/open") {
                const input = schema
                    .object({
                        directory: schema.string(),
                        scenarios: schema.array(schema.string()).exactOptional(),
                    })
                    .parse(await request.json());

                return Response.json(
                    await this.#scenarios.open({
                        directory: input.directory,
                        ...(input.scenarios === undefined ? {} : { scenarios: input.scenarios }),
                    }),
                );
            } else if (request.method === "POST" && url.pathname === "/__dev/scenarios/stop") {
                const input = schema
                    .object({ directory: schema.string().exactOptional() })
                    .parse(await request.json());

                return Response.json({ stopped: await this.#scenarios.stop(input.directory) });
            }

            return new Response(null, { status: 404 });
        } catch (error) {
            return CallError.response(error, this.#environment.telemetry);
        }
    }

    /** Close the warm scenario servers and headless browser. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#scenarios[Symbol.asyncDispose]();
        await this.#browser[Symbol.asyncDispose]();
    }
}
