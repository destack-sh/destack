import type { Environment } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import type { ScenarioBrowser } from "@destack/view/scenario/origin";
import { MachineError } from "../error/index.ts";
import machinePackage from "../package.ts";

/** How long an unused headless Chromium server stays warm before closing: 10 minutes. */
const IDLE_MILLISECONDS = 10 * 60_000;

/** A lazy, idle-evicted headless Chromium server shared by local scenario runs. */
export class Browser implements AsyncDisposable {
    /** The environment providing the clock for idle eviction. */
    readonly #environment: Environment;
    /** The running Chromium server, absent before first use or after idle close. */
    #server: ScenarioBrowser | undefined;
    /** An in-flight launch, coalesced across concurrent callers. */
    #starting: Promise<ScenarioBrowser> | undefined;
    /** The timer closing the server after inactivity. */
    #idle: number | undefined;
    /** Whether this browser has been disposed. */
    #isClosed = false;

    /** Create a lazy browser managed on the given environment's clock. */
    constructor(environment: Environment) {
        this.#environment = environment;
    }

    /** Return the WebSocket endpoint of a warm headless Chromium, launching lazily if needed. */
    async endpoint(): Promise<string> {
        // refuse calls after shutdown
        if (this.#isClosed) {
            throw MachineError.of(
                "MACHINE_UNAVAILABLE",
                "the local browser is unavailable: machine is closing",
            );
        }

        // reuse the running server or launch one once across concurrent callers
        const server = this.#server ?? (await this.#launch());
        this.#scheduleIdle();

        return server.wsEndpoint();
    }

    /** Close the running Chromium server if open. */
    async close(): Promise<void> {
        // cancel idle eviction and close the active server
        this.#clearIdle();
        const server = this.#server;
        this.#server = undefined;
        const starting = this.#starting;
        this.#starting = undefined;
        if (server !== undefined) {
            await server.close();
        } else if (starting !== undefined) {
            const launched = await starting.catch(() => undefined);
            await launched?.close();
        }
    }

    /** Dispose the browser on machine shutdown. */
    async [Symbol.asyncDispose](): Promise<void> {
        this.#isClosed = true;
        await this.close();
    }

    /** Launch a headless Chromium server via Playwright, coalescing concurrent launches. */
    #launch(): Promise<ScenarioBrowser> {
        this.#starting ??= this.#start().finally(() => {
            this.#starting = undefined;
        });

        return this.#starting;
    }

    /** Dynamically import the browser launcher and start the headless Chromium server. */
    async #start(): Promise<ScenarioBrowser> {
        // load the scenario launcher lazily so machines without dev dependencies still boot
        let server: ScenarioBrowser;
        try {
            const { launchBrowser } = await import("@destack/view/scenario/origin");
            server = await launchBrowser();
        } catch (cause) {
            throw MachineError.of(
                "MACHINE_UNAVAILABLE",
                "the local browser is unavailable: playwright is not installed",
                { cause },
            );
        }

        // close immediately if shutdown raced the launch, else track server exit
        if (this.#isClosed) {
            await server.close();
            throw MachineError.of(
                "MACHINE_UNAVAILABLE",
                "the local browser is unavailable: machine is closing",
            );
        }
        server.on("close", () => {
            if (this.#server === server) {
                this.#server = undefined;
                this.#clearIdle();
            }
        });
        this.#server = server;

        return server;
    }

    /** Reset the idle eviction timer so an unused browser closes after inactivity. */
    #scheduleIdle(): void {
        // replace any prior idle timer with a fresh window
        this.#clearIdle();
        this.#idle = this.#environment.clock.setTimeout(() => {
            this.close().catch((error: unknown) => {
                TelemetryScope.of(machinePackage, this.#environment.telemetry).captureException(
                    error,
                    { isEscaped: true, tags: { event: "browser.close.failed" } },
                );
            });
        }, IDLE_MILLISECONDS);
    }

    /** Cancel any pending idle timer. */
    #clearIdle(): void {
        if (this.#idle !== undefined) {
            this.#environment.clock.clearTimeout(this.#idle);
            this.#idle = undefined;
        }
    }
}
