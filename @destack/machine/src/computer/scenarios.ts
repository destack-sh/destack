import { join } from "node:path";
import type { CompilerPool } from "@destack/build";
import type { LocalBuildStore } from "@destack/build/store";
import { type Environment, FileSystemError } from "@destack/environment";
import { schema } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import { CallError } from "@destack/object";
import type { ScenarioOrigin } from "@destack/view/scenario/origin";
import { Browser } from "./browser.ts";
import machinePackage from "../package.ts";

/** How long a quiet save waits before triggering a background scenario rebuild. */
const REBUILD_DEBOUNCE_MILLISECONDS = 150;

/** The files of a package that change its build, within its directory. */
const WATCHED = ["src", "locale", "package.json", "destack.json"] as const;

/** How long an unused warm scenario server stays open before eviction: 30 minutes. */
const IDLE_MILLISECONDS = 30 * 60_000;

/** The JSON shape describing one served scenario preview on the local machine. */
export const ScenarioPreview = schema.object({
    /** The real path of the package directory. */
    directory: schema.string(),
    /** The package's local installation name. */
    installation: schema.string(),
    /** The HTTP origin serving the scenario page and fixture apps. */
    origin: schema.string(),
    /** The interactive scenario preview URL. */
    previewUrl: schema.string(),
    /** The fixture app scenario preview URLs. */
    apps: schema.array(schema.string()),
    /** Epoch milliseconds when this scenario server opened. */
    startedAt: schema.number(),
});

/** The JSON shape describing one served scenario preview on the local machine. */
export type ScenarioPreview = schema.Infer<typeof ScenarioPreview>;

/** Options for opening or refreshing a package's warm scenario server. */
export interface OpenScenarioOptions {
    /** The package directory to serve scenarios for. */
    readonly directory: string;
    /** Optional relative scenario files to build; all scenarios when absent. */
    readonly scenarios?: readonly string[];
}

/** One warm scenario server, its source watcher, and its pending rebuild state. */
interface ScenarioEntry {
    /** The real path of the package directory. */
    readonly directory: string;
    /** The stable key of the scenario file filter list. */
    readonly key: string;
    /** The running scenario HTTP origin. */
    readonly served: ScenarioOrigin;
    /** Epoch milliseconds when this entry opened. */
    readonly startedAt: number;
    /** The directories of the packages watched so far. */
    readonly watched: Set<string>;
    /** Cancels the background file-watcher loops for this entry. */
    readonly abort: AbortController;
    /** Whether files changed since the last completed build. */
    isDirty: boolean;
    /** An in-flight rebuild promise, coalesced across triggers. */
    rebuilding: Promise<void> | undefined;
    /** Pending debounce timer before a background rebuild starts. */
    debounce: number | undefined;
    /** Pending idle eviction timer. */
    idle: number | undefined;
}

/** The warm scenario servers of a computer and the browser that runs them. */
export class ScenarioPool implements AsyncDisposable {
    /** The headless browser that scenario runs share, opened on first use. */
    readonly #browser: Browser;
    /** The machine's build store. */
    readonly #store: LocalBuildStore;
    /** The machine's warm compiler pool, opened on first use. */
    readonly #compilers: () => Promise<CompilerPool>;
    /** The machine's environment for files, HTTP server, process, and clock. */
    readonly #environment: Environment<"files" | "server" | "process">;
    /** Active warm scenario entries, by real package directory. */
    readonly #entries = new Map<string, ScenarioEntry>();
    /** In-flight opens by real package directory, coalescing concurrent callers. */
    readonly #opening = new Map<string, Promise<ScenarioEntry>>();

    /** Manage warm scenario servers over the machine's build store and compilers. */
    constructor(
        store: LocalBuildStore,
        compilers: () => Promise<CompilerPool>,
        environment: Environment<"files" | "server" | "process">,
    ) {
        // open the browser and the previews on first use
        this.#browser = new Browser(environment);
        this.#store = store;
        this.#compilers = compilers;
        this.#environment = environment;
    }

    /** Serve a request of the computer's owner for the browser or a scenario preview. */
    async fetch(request: Request, url: URL): Promise<Response> {
        // open the browser, or list, open and stop previews
        try {
            if (request.method === "POST" && url.pathname === "/__dev/browser") {
                return Response.json({ endpoint: await this.#browser.endpoint() });
            } else if (request.method === "GET" && url.pathname === "/__dev/scenarios") {
                return Response.json({ entries: this.list() });
            } else if (request.method === "POST" && url.pathname === "/__dev/scenarios/open") {
                const input = schema
                    .object({
                        directory: schema.string(),
                        scenarios: schema.array(schema.string()).exactOptional(),
                    })
                    .parse(await request.json());

                return Response.json(
                    await this.open({
                        directory: input.directory,
                        ...(input.scenarios === undefined ? {} : { scenarios: input.scenarios }),
                    }),
                );
            } else if (request.method === "POST" && url.pathname === "/__dev/scenarios/stop") {
                const input = schema
                    .object({ directory: schema.string().exactOptional() })
                    .parse(await request.json());

                return Response.json({ stopped: await this.stop(input.directory) });
            }

            return new Response(null, { status: 404 });
        } catch (error) {
            return CallError.response(error, this.#environment.telemetry);
        }
    }

    /** Open or reuse a package's scenario preview. */
    async open(options: OpenScenarioOptions): Promise<ScenarioPreview> {
        // resolve the real directory and compute the scenario filter key
        const directory = await this.#environment.files.realPath(options.directory);
        const key = scenarioFilterKey(options.scenarios);

        // reuse an existing entry when its filter matches, else replace it
        let entry = this.#entries.get(directory);
        if (entry !== undefined && entry.key !== key) {
            await this.#disposeEntry(entry);
            entry = undefined;
        }
        if (entry === undefined) {
            entry = await this.#openEntry(directory, key, options.scenarios);
        }

        // refresh idle eviction and return the public description
        this.#scheduleIdle(entry);

        return this.#describe(entry);
    }

    /** List all currently active scenario previews. */
    list(): readonly ScenarioPreview[] {
        return [...this.#entries.values()].map((entry) => this.#describe(entry));
    }

    /** Stop one package's warm scenario server, or all of them when directory is absent. */
    async stop(directory?: string): Promise<readonly string[]> {
        // stop a single directory when named
        if (directory !== undefined) {
            const real =
                (await this.#environment.files.realPath(directory).catch(FileSystemError.absent)) ??
                directory;
            const entry = this.#entries.get(real);
            if (entry === undefined) {
                return [];
            }
            await this.#disposeEntry(entry);

            return [real];
        }

        // stop every warm scenario server
        const entries = [...this.#entries.values()];
        await Promise.all(entries.map((entry) => this.#disposeEntry(entry)));

        return entries.map((entry) => entry.directory);
    }

    /** Close the scenario servers and the browser. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.stop();
        await this.#browser[Symbol.asyncDispose]();
    }

    /** Open and register a fresh scenario entry, coalescing concurrent opens. */
    async #openEntry(
        directory: string,
        key: string,
        scenarios: readonly string[] | undefined,
    ): Promise<ScenarioEntry> {
        // coalesce concurrent opens for the same directory
        const inflight = this.#opening.get(directory);
        if (inflight !== undefined) {
            return await inflight;
        }
        const opening = this.#startEntry(directory, key, scenarios).finally(() => {
            this.#opening.delete(directory);
        });
        this.#opening.set(directory, opening);

        return await opening;
    }

    /** Start a ScenarioOrigin and attach source file watchers for background rebuilds. */
    async #startEntry(
        directory: string,
        key: string,
        scenarios: readonly string[] | undefined,
    ): Promise<ScenarioEntry> {
        // load ScenarioOrigin lazily so production machines without test deps still boot
        const { ScenarioOrigin } = await import("@destack/view/scenario/origin");
        const served = await ScenarioOrigin.open({
            root: directory,
            store: this.#store,
            compilers: await this.#compilers(),
            environment: this.#environment,
            isWarm: true,
            ...(scenarios === undefined ? {} : { scenarios }),
            onProgress: () => {
                // watch the packages a build adds
                const entry = this.#entries.get(directory);
                if (entry !== undefined) {
                    this.#watch(entry);
                }
            },
        });

        // register the entry and watch its source files for background rebuilds
        const entry: ScenarioEntry = {
            directory,
            key,
            served,
            startedAt: this.#environment.clock.now(),
            watched: new Set(),
            abort: new AbortController(),
            isDirty: false,
            rebuilding: undefined,
            debounce: undefined,
            idle: undefined,
        };
        this.#watch(entry);
        this.#entries.set(directory, entry);

        return entry;
    }

    /** Watch the sources of each package the latest build compiled, to rebuild on save. */
    #watch(entry: ScenarioEntry): void {
        // take the packages no earlier build compiled
        const directories = entry.served
            .directories()
            .filter((directory) => !entry.watched.has(directory));
        directories.forEach((directory) => entry.watched.add(directory));

        // spawn a watcher loop for each source target, ending cleanly on entry abort
        const targets = directories.flatMap((directory) =>
            WATCHED.map((name) => join(directory, name)),
        );
        for (const target of targets) {
            this.#watchTarget(entry, target).catch((error: unknown) => {
                if (!entry.abort.signal.aborted) {
                    this.#capture("scenarios.watch.failed", error);
                }
            });
        }
    }

    /** Stream file change events for one target path until the entry aborts. */
    async #watchTarget(entry: ScenarioEntry, target: string): Promise<void> {
        // skip optional files such as destack.json when absent
        if (!(await this.#environment.files.exists(target))) {
            return;
        }
        const events = await this.#environment.files.watch(target, {
            recursive: true,
            signal: entry.abort.signal,
        });
        for await (const event of events) {
            if (event.path.length > 0) {
                this.#markDirty(entry);
            }
        }
    }

    /** Mark an entry dirty and schedule a debounced background rebuild. */
    #markDirty(entry: ScenarioEntry): void {
        // reset the debounce timer so rapid saves coalesce into one rebuild
        entry.isDirty = true;
        if (entry.debounce !== undefined) {
            this.#environment.clock.clearTimeout(entry.debounce);
        }
        entry.debounce = this.#environment.clock.setTimeout(() => {
            entry.debounce = undefined;
            this.#rebuild(entry).catch((error: unknown) => {
                this.#capture("scenarios.rebuild.failed", error);
            });
        }, REBUILD_DEBOUNCE_MILLISECONDS);
    }

    /** Rebuild an entry's scenario server once, looping if edits arrive mid-build. */
    async #rebuild(entry: ScenarioEntry): Promise<void> {
        // coalesce concurrent rebuild calls
        if (entry.rebuilding !== undefined) {
            return await entry.rebuilding;
        }
        const run = (async () => {
            while (entry.isDirty && this.#entries.get(entry.directory) === entry) {
                entry.isDirty = false;
                await entry.served.rebuild();
            }
        })().finally(() => {
            entry.rebuilding = undefined;
        });
        entry.rebuilding = run;

        return await run;
    }

    /** Reset the idle eviction timer for an entry. */
    #scheduleIdle(entry: ScenarioEntry): void {
        // replace any prior idle timer with a fresh window
        if (entry.idle !== undefined) {
            this.#environment.clock.clearTimeout(entry.idle);
        }
        entry.idle = this.#environment.clock.setTimeout(() => {
            this.#disposeEntry(entry).catch((error: unknown) => {
                this.#capture("scenarios.dispose.failed", error);
            });
        }, IDLE_MILLISECONDS);
    }

    /** Close watchers, timers, and the HTTP listener for one entry. */
    async #disposeEntry(entry: ScenarioEntry): Promise<void> {
        // remove from active entries, cancel timers and watchers, and stop the listener
        if (this.#entries.get(entry.directory) === entry) {
            this.#entries.delete(entry.directory);
        }
        if (entry.debounce !== undefined) {
            this.#environment.clock.clearTimeout(entry.debounce);
            entry.debounce = undefined;
        }
        if (entry.idle !== undefined) {
            this.#environment.clock.clearTimeout(entry.idle);
            entry.idle = undefined;
        }
        entry.abort.abort();
        await entry.served[Symbol.asyncDispose]();
    }

    /** Build the public JSON description of an active scenario entry. */
    #describe(entry: ScenarioEntry): ScenarioPreview {
        return {
            directory: entry.directory,
            installation: entry.served.installation,
            origin: entry.served.origin,
            previewUrl: entry.served.previewUrl,
            apps: [...entry.served.apps()],
            startedAt: entry.startedAt,
        };
    }

    /** Capture an unexpected background watcher or rebuild failure in telemetry. */
    #capture(event: string, error: unknown): void {
        TelemetryScope.of(machinePackage, this.#environment.telemetry).captureException(error, {
            isEscaped: true,
            tags: { event },
        });
    }
}

/** Build a stable key for a scenario file filter list. */
function scenarioFilterKey(scenarios: readonly string[] | undefined): string {
    return scenarios === undefined || scenarios.length === 0
        ? "*"
        : [...scenarios].toSorted().join("\0");
}
