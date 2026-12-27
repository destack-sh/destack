import { Deadline, waitAborted } from "@destack/environment";
import { WorkerdEnvironment } from "@destack/environment/workerd";
import { Failure } from "@destack/error";
import { WorkloadPath } from "@destack/package";
import { Tarball, TarballEntry } from "@destack/package/archive";
import { schema } from "@destack/schema";
import { CallError } from "@destack/object/error";
import { Egress } from "@destack/object";
import type { RunImport } from "@destack/object/workload";
import { AlarmClock } from "@destack/db/database";
import {
    FacetHost,
    type HibernatingSocket,
    type PartitionBindings,
    PartitionName,
    type PartitionState,
} from "../instance.ts";
import { WorkerdRuntime } from "../runtime.ts";

/** The scenario's bindings: the partitions, the loader, and the echo workload's module. */
interface ScenarioBindings extends PartitionBindings {
    /** The bundled echo workload, the one module of its build. */
    readonly MODULE: string;
    /** The echo workload's module name. */
    readonly MODULE_NAME: string;
    /** The space whose object serves the build. */
    readonly SPACE: string;
    /** The secret the host stamps on requests for the workload. */
    readonly SECRET: string;
    /** The one secret the space serves its build to, any secret when empty. */
    readonly SERVED: string;
}

/** Refuse what only an installed package's run reads. */
function absent(): never {
    throw new TypeError("the scenario runs modules, which need no space");
}

/** A partition's object: the space's with its installations' facets, or a partition's. */
export class Partition {
    /** The object's name. */
    readonly #name: string;
    /** The Worker's bindings. */
    readonly #bindings: ScenarioBindings;
    /** The object's storage. */
    readonly #storage: PartitionState["storage"];
    /** The object's one alarm. */
    readonly #alarms: AlarmClock;
    /** The facets the object hosts. */
    readonly #facets: FacetHost;
    /** The runtime that runs exports. */
    readonly #runtime: WorkerdRuntime;

    /** Take the object's name, state and bindings. */
    constructor(
        state: PartitionState & { readonly id: { readonly name?: string } },
        bindings: ScenarioBindings,
    ) {
        // keep the object's name and bindings, and host its facets on its alarm
        this.#name = state.id.name ?? "";
        this.#bindings = bindings;
        this.#storage = state.storage;
        this.#alarms = new AlarmClock(state.storage, state.storage);
        this.#facets = new FacetHost(state, bindings, WorkerdEnvironment.system, this.#alarms);
        const { PARTITION, LOADER } = bindings;
        this.#runtime = new WorkerdRuntime({
            instances: PARTITION,
            facet: (installation) => this.#facets.facet(installation),
            loader: LOADER,
            space: bindings.SPACE,
            egress: Egress.path,
            workloadTelemetry: { delay: 5000 },
            url: absent,
            universe: absent,
            identity: absent,
            random: WorkerdEnvironment.system.random,
            telemetry: WorkerdEnvironment.system.telemetry,
            host: absent,
        });
    }

    /** Read the one module as an entry of an archive. */
    async *#modules(): AsyncGenerator<TarballEntry> {
        const { MODULE_NAME, MODULE } = this.#bindings;
        yield TarballEntry.of(MODULE_NAME, new TextEncoder().encode(MODULE));
    }

    /** Serve a facet, the space's build and its calls out. */
    async fetch(request: Request): Promise<Response> {
        // hand a request below an installation to its facet, the workloads' own calls among them
        const url = new URL(request.url);
        const { installation } = PartitionName.read(this.#name);
        const routed = this.#facets.route(request);
        if (routed !== undefined) {
            return routed;
        }
        // serve a partition's one facet
        else if (installation !== undefined) {
            return this.#facets.facet(installation).fetch(request);
        }
        // serve the space's build to the secrets it knows, as a space restarted since a start knows none of before
        else if (url.pathname === WorkloadPath.build) {
            const { SERVED } = this.#bindings;
            const isKnown =
                SERVED === "" || request.headers.get("authorization") === `Bearer ${SERVED}`;

            return isKnown
                ? new Response(Tarball.stream(this.#modules()))
                : Response.json({ message: "the instance secret is invalid" }, { status: 401 });
        }
        // call an import for a run, and refuse a call of no such run
        else if (url.pathname === WorkloadPath.import) {
            return await this.#runtime
                .call(request)
                .catch((error: unknown) =>
                    CallError.response(error, WorkerdEnvironment.system.telemetry),
                );
        }
        // run an export of the module in the body
        else if (url.pathname === "/run") {
            return Response.json(await this.#run(url, await request.text()));
        }
        // store a record in the object
        else if (url.pathname === "/store") {
            await this.#storage.put(url.searchParams.get("key") ?? "", await request.json());

            return new Response(null, { status: 204 });
        }
        // accept the space's calls out
        else if (url.pathname.startsWith(Egress.path)) {
            return Response.json({ calls: [] });
        }
        // refuse any other path
        else {
            return new Response(null, { status: 404 });
        }
    }

    /** Run an export of a module, telling its outcome and what settled before it. */
    async #run(url: URL, module: string): Promise<unknown> {
        // greet by name, or write until the run ends and a little longer
        const { clock, telemetry } = WorkerdEnvironment.system;
        const settled: string[] = [];
        const name = url.searchParams.get("name") ?? "";
        const calls: Readonly<Record<string, RunImport>> = {
            greet: async (input) => `Hello ${schema.string().parse(input["name"])}`,
            write: async (_input, signal) => {
                // settle a little after the run ends
                await waitAborted(signal);
                await clock.sleep(10);
                settled.push("write");

                return null;
            },
        };

        // run it within the deadline the scenario gives
        const { context } = telemetry;
        const deadline = Deadline.after(Number(url.searchParams.get("within")), clock);
        const imports = name === "compute" ? {} : calls;
        const input = name === "converse" ? [["Ada", "Ben"]] : [];
        const outcome = await context.with(Deadline.set(context.active(), deadline), () =>
            this.#runtime
                .runModule(
                    { modules: new Map([["run.js", module]]), main: "run.js", path: "run.js" },
                    name,
                    input,
                    imports,
                )
                .then(
                    (result) => ({ result }),
                    (error: unknown) => ({ failure: Failure.of(error).message }),
                ),
        );

        return { ...outcome, settled };
    }

    /** Hand an accepted WebSocket's message to its installation's workload. */
    webSocketMessage(socket: HibernatingSocket, message: ArrayBuffer | string): Promise<void> {
        return this.#facets.socket(socket).webSocketMessage(socket, message);
    }

    /** Hand an accepted WebSocket's close to its installation's workload. */
    webSocketClose(socket: HibernatingSocket, code: number, reason: string): Promise<void> {
        return this.#facets.socket(socket).webSocketClose(socket, code, reason);
    }

    /** Fire the due facets' alarms through the object's schedule. */
    alarm(): Promise<void> {
        return this.#alarms.fire(WorkerdEnvironment.system.clock.now(), async (parties) => {
            for (const party of parties) {
                await this.#facets.facet(party).alarm();
            }
        });
    }
}

/** The scenario Worker. */
export default {
    /** Forward a request below its first path segment to the object it names. */
    fetch(request: Request, bindings: ScenarioBindings): Promise<Response> {
        // read the object's name and the path below it
        const url = new URL(request.url);
        const [, name = "", ...below] = url.pathname.split("/");
        url.pathname = `/${below.join("/")}`;

        // forward the request as the host, with the secret of the partition or of the installation below the space,
        //  unless the request brings its own
        const forwarded = new Request(url.href, request);
        const [hosted] = below;
        const secret =
            name === bindings.SPACE ? `${bindings.SECRET}:${hosted ?? ""}` : bindings.SECRET;
        if (!forwarded.headers.has("authorization")) {
            forwarded.headers.set("authorization", `Bearer ${secret}`);
        }
        const namespace = bindings.PARTITION;

        return namespace.get(namespace.idFromName(name)).fetch(forwarded);
    },
};
