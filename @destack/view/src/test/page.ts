import type { Clock } from "@destack/environment";
import type {
    SimulatedTelemetry,
    Simulation,
    SimulationStep,
} from "@destack/environment/simulation";
import type { Scenario, SetStep } from "@destack/package/declare";
import { OriginPath } from "@destack/package";
import { JsonValue, schema } from "@destack/schema";
import { Driver, inject } from "@destack/test";
import { testHost } from "@destack/test/host";
import { SHOW_VARIABLE } from "@destack/test/plan";
import type { JSX } from "@solidjs/web";
import { type Browser, chromium, type Response } from "playwright";
import { SCREEN } from "../example/screen.ts";
import { LOG_PARAMETER, STAGE } from "../example/stage.ts";
import { LOG_LEVEL_VARIABLE } from "@destack/environment/line";
import { type Globals, type Observation, Step, viewInteraction } from "../scenario/index.ts";
import { openPointer } from "./pointer.ts";
import { BrowserScreen } from "./screen.ts";

/** The viewport of a scenario's page. */
const VIEWPORT = { width: 1280, height: 800 };

/** The milliseconds a page may take to load. */
const LOAD_TIME = 60_000;

/** The values a run's setup provides to its tests. */
declare module "vitest" {
    /** The values a run provides to its tests. */
    export interface ProvidedContext {
        /** The Chromium and the examples server of a run. */
        chromium: {
            /** The endpoint of the run's Chromium. */
            readonly endpoint: string;
            /** The origin of the package's examples server. */
            readonly origin: string;
        };
    }
}

/** A driver that plays UI scenarios in Chromium. */
export class BrowserViewDriver implements Driver<Step, Observation> {
    /** The interaction the driver speaks. */
    static readonly interaction = viewInteraction;
    /** The settings of the worlds: none change a view's numbers. */
    static readonly configuration = {};
    /** Reach a scenario's start by replaying its `from`'s steps on the page, its world. */
    static readonly from = "replay";
    /** The observations saved when a step fails, by file name. */
    static readonly failure = {
        "markup.html": { markup: {} },
        "screenshot.png": { screenshot: {} },
    };

    /** The clock of the world. */
    readonly clock: Clock;
    /** The world the page plays in. */
    readonly #simulation: Simulation;
    /** The screen of the page the examples render in. */
    readonly #screen: BrowserScreen;
    /** The driver's connection to the run's Chromium. */
    readonly #browser: Browser;
    /** Whether a step other than a call or a set was taken, after which calls are refused. */
    #hasActed = false;

    /** Create a driver of a page playing a scenario. */
    private constructor(screen: BrowserScreen, browser: Browser, simulation: Simulation) {
        // set the page's screen and its world
        this.clock = simulation.clock;
        this.#simulation = simulation;
        this.#screen = screen;
        this.#browser = browser;
    }

    /** Open a page that plays the running scenario, its clock the world's. */
    static async start(
        scenario: Scenario<unknown, Step | SimulationStep, Observation, Globals, JSX.Element>,
        simulation: Simulation,
    ): Promise<BrowserViewDriver> {
        // open a page in the run's Chromium
        const { clock, process } = testHost();
        const opened = clock.now();
        const { endpoint, origin } = inject("chromium");
        const browser = await chromium.connect(endpoint);
        const kind = scenario.globals?.pointer ?? "mouse";
        const context = await browser.newContext({
            viewport: VIEWPORT,
            hasTouch: kind === "touch",
        });
        const page = await context.newPage();

        // collect the errors the page throws or logs from its start, printing its log at the run's level
        const errors: string[] = [];
        const level = process.variables[LOG_LEVEL_VARIABLE];
        page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
        page.on("console", (message) => {
            // name where a logged error comes from, such as the address of a resource that failed
            if (message.type() === "error") {
                const { url } = message.location();
                errors.push(
                    url === undefined || url === ""
                        ? message.text()
                        : `${message.text()} at ${url}`,
                );
            } else if (level !== undefined) {
                process.stderr.writeSync(`${scenario.name}: ${message.text()}\n`);
            }
        });

        // point with the scenario's pointer, and profile the page's start when the run profiles
        const pointer = await openPointer(kind, context, page);
        const profiler = Driver.isProfiling() ? await context.newCDPSession(page) : undefined;
        await profiler?.send("Profiler.enable");
        await profiler?.send("Profiler.start");
        const network: JsonValue[] = [];
        await profiler?.send("Network.enable");
        profiler?.on("Network.requestWillBeSent", (event) =>
            network.push({ id: event.requestId, url: event.request.url, sent: event.timestamp }),
        );
        profiler?.on("Network.loadingFinished", (event) =>
            network.push({
                id: event.requestId,
                finished: event.timestamp,
                bytes: event.encodedDataLength,
            }),
        );

        // render the scenario it plays, which may be the start of the running test's
        const query = new URLSearchParams({
            name: scenario.name,
            ...(level === undefined ? {} : { [LOG_PARAMETER]: level }),
        });
        const now = simulation.clock.now();
        await page.clock.install({ time: now });

        // fail at the page's first error or failed script while it loads, naming it
        const { promise: failed, reject: refuse } = Promise.withResolvers<never>();
        const onError = (error: Error) => {
            refuse(
                new TypeError(`scenario page threw while loading: ${error.message}`, {
                    cause: error,
                }),
            );
        };
        const onResponse = (response: Response) => {
            if (response.request().resourceType() === "script" && response.status() >= 400) {
                const status = String(response.status());
                refuse(new TypeError(`scenario script '${response.url()}' answered ${status}`));
            }
        };
        page.on("pageerror", onError);
        page.on("response", onResponse);

        // wait for the stage, failing at once on an error while it loads
        const load = async () => {
            await page.goto(`${origin}${OriginPath.example}?${query.toString()}`);
            await page.waitForFunction((exposed) => exposed in globalThis, SCREEN);
        };
        try {
            await Promise.race([load(), failed]);
        } finally {
            page.off("pageerror", onError);
            page.off("response", onResponse);
        }

        // report how long the page took to open and to load its stage
        const loaded = clock.now();
        Driver.report(scenario, "page", opened);

        // stop the page's time until the scenario pauses
        await page.clock.pauseAt(now + LOAD_TIME);

        // refuse a page that loads again during the scenario
        const screen = new BrowserScreen(page, "paused", pointer, errors);
        const driver = new BrowserViewDriver(screen, browser, simulation);
        await screen.settle();
        screen.requireClean();
        Driver.report(scenario, "settle", loaded);

        // save the page's start profile
        if (profiler !== undefined) {
            const { profile } = await profiler.send("Profiler.stop");
            await Driver.save(scenario, "start.network.json", network);
            const path = await Driver.save(
                scenario,
                "start.cpuprofile",
                schema.json().parse(profile),
            );
            Driver.report(scenario, `profile ${path}`, loaded);
        }
        page.on("load", () => screen.fail("it loaded again while the scenario played"));

        return driver;
    }

    /** Close the page and its connection to the run's Chromium, keeping a shown page open. */
    async [Symbol.asyncDispose](): Promise<void> {
        if (testHost().process.variables[SHOW_VARIABLE] !== "1") {
            await this.#browser.close();
        }
    }

    /** Take one step with real input. */
    async act(step: SetStep | Step | SimulationStep): Promise<void> {
        // take a call the view made as it opened as done
        if ("call" in step && !this.#hasActed) {
            return;
        }

        // refuse a call after other steps, as the view makes its calls as it opens
        this.#hasActed ||= !("set" in step) && !("call" in step);
        if ("call" in step) {
            throw new TypeError(
                `a page makes '${String(step.call)}' only as its view opens, before other steps`,
            );
        }
        // change the properties, or let the page's time pass, then let it settle
        else if ("set" in step || "wait" in step) {
            await ("set" in step
                ? this.#screen.call(STAGE, "set", step.set)
                : this.#screen.page.clock.runFor(step.wait));
            await this.#screen.settle();
            this.#screen.requireClean();
        }
        // send a person's input, refusing the simulation's faults, which a page has none of
        else {
            const input = Step.safeParse(step);
            if (!input.success) {
                throw new TypeError(`a page takes no '${Object.keys(step).join(", ")}' step`);
            }
            await this.#screen.act(input.data);
        }
    }

    /** Read one observation from the page. */
    async observe(observation: Observation): Promise<JsonValue> {
        return await this.#screen.observe(observation);
    }

    /** Read the fingerprint of the world. */
    fingerprint(): number {
        return this.#simulation.fingerprint;
    }

    /** The telemetry of the world. */
    get telemetry(): SimulatedTelemetry {
        return this.#simulation.telemetry;
    }
}
