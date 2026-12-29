import { present } from "@destack/schema";
import { type DiagnosticSubject, OBSERVE } from "solid-js";
import { attribution, type ChangeRecord } from "solid-js/attribution";

/** The characters of a node's code a report shows, enough to find it in the source. */
export const SOURCE_LENGTH = 400;

/** The components or slots around a node a report shows, the nearest ones. */
export const PLACE_DEPTH = 4;

/** The latest runs a recording tells apart, many times the runs of one flush. */
const RUNS = 2000;

/** The latest re-runs or abandoned flights a recording times per node, past any rate diagnostic. */
const NODE_RUNS = 1000;

/** A profiler of Solid's reactive scopes: the runs of each scope and the changes under them. */
export class ScopeProfiler {
    /** Each scope that re-ran, by its id. */
    readonly #scopes = new Map<number, ScopeProfile>();
    /** The scope of each live node. */
    readonly #nodes = new WeakMap<object, ScopeProfile>();
    /** The compute functions of the latest runs, by their sequence number. */
    readonly #runs = new Map<number, { readonly toString: () => string } | undefined>();
    /** The real times of each node's latest abandoned flights, by node. */
    readonly #abandons = new WeakMap<object, number[]>();
    /** The ends of the attribution hold and its subscriptions. */
    readonly #ends: (() => void)[];

    /** Record every scope's re-runs and abandoned flights until disposed, where Solid observes. */
    constructor() {
        // refuse a build whose Solid records nothing
        const { records } = present(OBSERVE, "the records of a build that observes Solid");

        // record what each write wrote, its timing varying by machine
        const hold = attribution.enable({
            values: "full",
            log: false,
            hotTime: false,
            waterfalls: false,
            // record each held change without judging its time
            holds: { infoMs: Number.POSITIVE_INFINITY, warnMs: Number.POSITIVE_INFINITY },
            longHolds: false,
            wastedRecompute: false,
        });

        // record each scope's runs, causes and read changes
        const reruns = records.subscribe("rerun", (event, node) => {
            // find the node's scope, else start one
            const scope: ScopeProfile = this.#nodes.get(node) ?? {
                name: event.nodeName,
                node,
                times: [],
                causes: [],
                churn: new Map(),
            };
            this.#scopes.set(event.nodeId, scope);
            this.#nodes.set(node, scope);
            record(scope.times);
            scope.causes = event.causes;
            for (const name of [
                ...event.depsAdded.map((each) => `+${each}`),
                ...event.depsRemoved.map((each) => `-${each}`),
            ]) {
                scope.churn.set(name, (scope.churn.get(name) ?? 0) + 1);
            }

            // keep its compute function by run, forgetting the oldest
            const compute: unknown = Reflect.get(node, "_fn");
            this.#runs.set(event.run, typeof compute === "function" ? compute : undefined);
            if (this.#runs.size > RUNS) {
                this.#runs.delete(this.#runs.keys().next().value ?? event.run);
            }
        });

        // record the real time of each abandoned flight
        const flights = records.subscribe("flight", (event, node) => {
            if (event.outcome === "abandoned") {
                let times = this.#abandons.get(node);
                if (times === undefined) {
                    times = [];
                    this.#abandons.set(node, times);
                }
                record(times);
            }
        });

        // end the hold and the subscriptions on disposal
        this.#ends = [hold, reruns, flights];
    }

    /** Read the nearest components of a node's owner path. */
    static place(path: readonly string[] = []): string[] {
        return path.filter((name) => name.startsWith("<")).slice(-PLACE_DEPTH);
    }

    /** End the attribution hold and the subscriptions. */
    [Symbol.dispose](): void {
        this.#ends.splice(0).forEach((end) => end());
    }

    /** Read the real times of a node's latest re-runs. */
    times(node: object): readonly number[] {
        return this.#nodes.get(node)?.times ?? [];
    }

    /** Read the real times of a node's latest abandoned flights. */
    abandons(node: object): readonly number[] {
        return this.#abandons.get(node) ?? [];
    }

    /** List the scopes with more runs than a limit in the latest window, the busiest first. */
    hot(limit: number, window = Number.POSITIVE_INFINITY): string[] {
        const since = now() - window;

        return [...this.#scopes.values()]
            .map((scope) => ({ scope, runs: scope.times.filter((time) => time >= since).length }))
            .filter(({ runs }) => runs > limit)
            .toSorted((one, other) => other.runs - one.runs)
            .map(({ scope, runs }) => {
                // list its readers, its reads, and how often its runs started or stopped a read
                const readers = [...new Set(linked(scope.node, "_subs", "_sub", "_nextSub"))];
                const reads = linked(scope.node, "_deps", "_dep", "_nextDep");
                const churn = [...scope.churn].map(([read, count]) => `${read} ${String(count)}×`);
                const place = ScopeProfiler.place(OBSERVE?.ownerPath(scope.node));
                const phrases = [
                    `${String(runs)} runs of ${scope.name}`,
                    ...(place.length === 0 ? [] : [`in ${place.join(" › ")}`]),
                    ...(readers.length === 0 ? [] : [`read by ${readers.join(", ")}`]),
                    ...(reads.length === 0 ? [] : [`reading ${reads.join(", ")}`]),
                    ...(churn.length === 0 ? [] : [`with ${churn.join(", ")}`]),
                ];

                return `${phrases.join(", ")} via ${this.writes(scope.node).join(", ")}`;
            });
    }

    /** List the writes under a node's latest run, each with its reads and its writer. */
    writes(node: object | undefined): string[] {
        const causes = node === undefined ? [] : (this.#nodes.get(node)?.causes ?? []);

        return causes.flatMap(pathsOf).map((path) => {
            // list the values read down to the write, and what it wrote
            const { name, origin, prev, value } = path.at(-1) ?? path[0];
            const reads = path.slice(0, -1).map((read) => `${read.name} ← `);
            const wrote = value === undefined ? "" : ` from ${prev ?? "nothing"} to ${value}`;
            const write = `${reads.join("")}${name}${wrote}`;

            // show the effect that wrote it, else the kind of writer
            const compute = origin?.run === undefined ? undefined : this.#runs.get(origin.run);
            if (compute !== undefined) {
                return `${write} by ${compute.toString().slice(0, SOURCE_LENGTH)}`;
            } else if (origin !== undefined) {
                const writer = [origin.kind, origin.name, origin.target];

                return `${write} by ${writer.filter((each) => each !== undefined).join(" ")}`;
            }

            return write;
        });
    }
}

/** The runs of one scope and the changes under them. */
interface ScopeProfile {
    /** The scope's name. */
    readonly name: string;
    /** Solid's live node of the scope. */
    readonly node: DiagnosticSubject;
    /** The real times of its latest re-runs. */
    readonly times: number[];
    /** The changes under its latest re-run. */
    causes: readonly ChangeRecord[];
    /** The number of runs that started (+) or stopped (-) each read. */
    readonly churn: Map<string, number>;
}

/** Read the paths from a change down to the writes that started it, the change first. */
function pathsOf(change: ChangeRecord): [ChangeRecord, ...ChangeRecord[]][] {
    const causes = change.causes ?? [];

    return causes.length === 0
        ? [[change]]
        : causes.flatMap(pathsOf).map((path) => [change, ...path]);
}

/** Walk one of a node's link lists, reading the name of the node at each link. */
function linked(node: object, head: string, field: string, next: string): string[] {
    // NOTE #Robustness: reads Solid's private development fields, which a Solid update may rename
    const names: string[] = [];
    let link: unknown = Reflect.get(node, head);
    while (typeof link === "object" && link !== null) {
        const other: unknown = Reflect.get(link, field);
        const name: unknown =
            typeof other === "object" && other !== null ? Reflect.get(other, "_name") : undefined;
        names.push(typeof name === "string" ? name : "unnamed");
        link = Reflect.get(link, next);
    }

    return names;
}

/** Append the real time now to a node's latest times in place, forgetting the oldest. */
function record(times: number[]): void {
    times.push(now());
    if (times.length > NODE_RUNS) {
        times.shift();
    }
}

/** Read the real time in milliseconds, which the browser stamps events with past a faked clock. */
function now(): number {
    return new Event("time").timeStamp;
}
