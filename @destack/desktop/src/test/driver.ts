import { TestComputer } from "@destack/machine/computer/test";
import type { Clock } from "@destack/environment";
import type { SimulatedTelemetry } from "@destack/environment/simulation";
import type { Scenario, SetStep } from "@destack/scenario";
import { type JsonValue, schema } from "@destack/schema";
import type { Driver } from "@destack/test/scenario";
import { Profile } from "@destack/update/release";
import { Link } from "../link/index.ts";
import { DESKTOP_OBJECTS } from "../object/index.ts";
import type { DesktopObservation, DesktopStep } from "../scenario/interaction.ts";
import { desktopInteraction } from "../scenario/interaction.ts";
import { Desktop } from "../workload/desktop.ts";
import { openShell } from "./shell.ts";

/** A command the desktop sends its shell, as far as the driver reads it. */
const Command = schema.looseObject({ action: schema.string() });

/** The command the desktop sends to open each kind of page: a window, or one in the browser. */
const OPENS = { window: "window.open", browser: "browser.open" } as const;

/** The kinds of page the desktop opens. */
const KINDS = ["window", "browser"] as const;

/** The outcome of a start whose desktop opened a window or the browser. */
const OPENED = "opened";

/** The outcome of a start whose desktop ended before it opened a window or the browser. */
const ENDED = "ended";

/** A running desktop: its shell's recording and the loop that runs it. */
interface Running {
    /** The shell's recording and controls. */
    readonly shell: ReturnType<typeof openShell>;
    /** The desktop's run until its shell closes. */
    readonly running: Promise<void>;
}

/** A driver that plays desktop scenarios on a person's laptop beside the owner's home. */
export class DesktopDriver implements Driver<DesktopStep, DesktopObservation> {
    /** The interaction the driver plays. */
    static readonly interaction = desktopInteraction;
    /** The settings its worlds run with: SQLite in WAL, synchronous NORMAL, as in production. */
    static readonly configuration = { durability: "normal" };
    /** Reach a scenario's start by restoring its `from`'s world image. */
    static readonly from = "image";
    /** Leave examples to a rendering driver. */
    static readonly isRendering = false;
    /** Play one scenario at a time. */
    static readonly isConcurrent = false;
    /** Leave host processes off its worlds' network. */
    static readonly isBridged = false;
    /** The observations it saves to files, by file name: on request, and all as a step fails. */
    static readonly files = {};

    /** The laptop the desktop runs on. */
    readonly #laptop: TestComputer;
    /** The desktop running now, none before a start or after a quit. */
    #running: Running | undefined;
    /** The pages the desktop opened in the runs that ended, by kind. */
    readonly #opened = { window: 0, browser: 0 };

    /** Take a laptop beside the owner's home. */
    constructor(laptop: TestComputer) {
        this.#laptop = laptop;
    }

    /** The world's clock. */
    get clock(): Clock {
        return this.#laptop.clock;
    }

    /** The telemetry the world records. */
    get telemetry(): SimulatedTelemetry {
        return this.#laptop.world.simulation.telemetry;
    }

    // TODO #Architecture: start in the given world once fixture worlds are scenarios, which images then cover
    /** Open the owner's home in the cloud and a laptop with the desktop's objects. */
    static async start(_scenario: Scenario): Promise<DesktopDriver> {
        // run the home in the cloud, and the laptop through the relay
        const { home } = await TestComputer.home();
        const relay = home.relay();
        const laptop = await TestComputer.open({
            world: home.world,
            relay: { kind: "url", url: relay.url },
            localObjects: DESKTOP_OBJECTS,
        });

        return new DesktopDriver(laptop);
    }

    /** Start the desktop until it opens a window or the browser, or quit it until it ends. */
    async act(step: SetStep | DesktopStep): Promise<void> {
        const { simulation } = this.#laptop.world;
        // refuse the set step, as a desktop world has no properties
        if ("set" in step) {
            throw new TypeError("a desktop world takes no properties");
        }
        // launch the desktop and wait for its first window or browser page
        else if ("launch" in step) {
            const shell = openShell();
            const desktop = await Desktop.open(
                this.#laptop.device,
                shell.shell,
                Link.of(new Profile("local")),
                this.#laptop.environment,
            );
            const opened = shell.next((command) => KINDS.some((kind) => isOpen(command, kind)));
            const running = (async () => {
                await desktop.run(undefined);
                await desktop[Symbol.asyncDispose]();
            })();
            this.#running = { shell, running };
            const first = await simulation.wait(
                Promise.race([opened.then(() => OPENED), running.then(() => ENDED)]),
            );
            if (first === ENDED) {
                throw new TypeError("the desktop ended before it opened a window or the browser");
            }
        }
        // quit the running desktop by closing its shell's pipe
        else {
            const running = this.#running;
            if (running === undefined) {
                throw new TypeError("the desktop quits without having started");
            }

            // count the pages the run opened, by kind, then close its pipe and wait for its end
            for (const kind of KINDS) {
                const opened = running.shell.sent.filter((command) => isOpen(command, kind));
                this.#opened[kind] += opened.length;
            }
            running.shell.close();
            await simulation.wait(running.running);
            this.#running = undefined;
        }
    }

    /** Count the pages of a kind the desktop opened, the running one's included. */
    observe(observation: DesktopObservation): JsonValue {
        const kind = observation.count;
        const running = this.#running?.shell.sent.filter((command) => isOpen(command, kind));

        return this.#opened[kind] + (running?.length ?? 0);
    }

    /** Read the fingerprint of everything the world did so far. */
    fingerprint(): number {
        return this.#laptop.world.simulation.fingerprint;
    }

    /** Close a desktop still running, as the world ends with the test. */
    async [Symbol.asyncDispose](): Promise<void> {
        this.#running?.shell.close();
        await this.#running?.running;
    }
}

/** Report whether a command the desktop sent opens a page of a kind. */
function isOpen(command: unknown, kind: DesktopObservation["count"]): boolean {
    const parsed = Command.safeParse(command);

    return parsed.success && parsed.data.action === OPENS[kind];
}
