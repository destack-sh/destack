import type { Clock } from "@destack/environment";
import type {
    SimulatedTelemetry,
    Simulation,
    SimulationStep,
} from "@destack/environment/simulation";
import { Reference, Scenario, type SetStep } from "@destack/scenario";
import { OriginPath } from "@destack/package";
import { JsonValue, present, schema } from "@destack/schema";
import { inject, type TestContext } from "@destack/test";
import { Driver } from "@destack/test/scenario";
import { testHost } from "@destack/test/host";
import type { JSX } from "@solidjs/web";
import {
    type Browser,
    type BrowserContext,
    type CDPSession,
    chromium,
    type Page,
    type Response,
} from "playwright";
import { TEST_GLOBAL } from "../scenario/page/screen.ts";
import {
    type ActionMode,
    LOG_PARAMETER,
    type ScreenTime,
    TIME_PARAMETER,
} from "../scenario/page/page.ts";
import { LOG_LEVEL_VARIABLE } from "@destack/environment/line";
import { OtlpExport } from "@destack/telemetry/otlp";
import { SCENARIO_ADDRESS } from "../declare/context.ts";
import { OpenPath, ViewAddress } from "../declare/address.ts";
import { View } from "../declare/view.ts";
import {
    type Globals,
    Observation,
    type ScenarioSpace,
    Step,
    viewInteraction,
} from "../scenario/index.ts";
import { openPointer } from "./pointer.ts";
import { BrowserScreen, VIEWPORT } from "./screen.ts";

/** The milliseconds a page may take to load. */
const LOAD_TIME = 60_000;

/** The microseconds between a step profile's samples, 80 to an 8 ms frame. */
const STEP_SAMPLING = 100;

/** Where a run plays its view scenarios: the package's scenario page, or a space. */
export type ScenarioHost =
    | {
          /** Play on the package's scenario page, its homes in the page. */
          readonly kind: "memory";
          /** The endpoint of the run's Chromium. */
          readonly endpoint: string;
          /** The origin of the package's scenario server. */
          readonly origin: string;
      }
    | (ScenarioSpace & {
          /** Play in a space, signed in as a person. */
          readonly kind: "space";
          /** The endpoint of the run's Chromium. */
          readonly endpoint: string;
          /** The script every page runs first, which exposes its screen. */
          readonly script: string;
          /** The cookies and storage of the person signed in. */
          readonly storage: Awaited<ReturnType<BrowserContext["storageState"]>>;
      });

/** The values a run's setup provides to its tests. */
declare module "vitest" {
    /** The values a run provides to its tests. */
    export interface ProvidedContext {
        /** Where the run plays its view scenarios. */
        host: ScenarioHost;
    }
}

/** A driver that plays view scenarios in Chromium, on a scenario page or in a space. */
export class BrowserViewDriver implements Driver<Step, Observation> {
    /** The interaction the driver speaks. */
    static readonly interaction = viewInteraction;
    /** The settings of the worlds: none change a view's numbers. */
    static readonly configuration = {};
    /** Reach a scenario's start by replaying its `from`'s steps on the page. */
    static readonly from = "replay";
    /** Render a scenario's `render` in a memory space, playing scenarios without an interaction. */
    static readonly isRendering = inject("host").kind === "memory";
    /** Play scenarios side by side, each in a browser context of its own. */
    static readonly isConcurrent = true;
    /** Leave host processes off its worlds' network. */
    static readonly isBridged = false;
    /** The observations it saves to files, by file name: on request, and all as a step fails. */
    static readonly files = {
        "markup.html": { markup: {} },
        "document.html": { document: {} },
        "screenshot.png": { screenshot: {} },
    };

    /** The clock of the run's world. */
    readonly clock: Clock;
    /** Where the page plays. */
    readonly #kind: ScenarioHost["kind"];
    /** The run's world. */
    readonly #simulation: Simulation;
    /** The screen of the page. */
    readonly #screen: BrowserScreen;
    /** The driver's connection to the run's Chromium. */
    readonly #browser: Browser;
    /** The outputs the steps and observations name, the run's space as `space`. */
    readonly #bound: ReadonlyMap<string, readonly JsonValue[]>;
    /** How run steps run actions. */
    readonly #mode: ActionMode;
    /** The scenario the page plays. */
    readonly #scenario: Scenario;
    /** The page's profiler, profiling each step when the run profiles. */
    readonly #profiler: CDPSession | undefined;
    /** Whether a step other than a call or a set was taken, after which calls are refused. */
    #hasActed = false;
    /** The steps taken so far. */
    #steps = 0;

    /** Create a driver of a page playing a scenario. */
    private constructor(
        scenario: Scenario,
        kind: ScenarioHost["kind"],
        screen: BrowserScreen,
        browser: Browser,
        simulation: Simulation,
        address: string,
        mode: ActionMode,
        profiler: CDPSession | undefined,
    ) {
        // set the scenario, its page's screen and profiler, the run's world and the space the steps name
        this.#scenario = scenario;
        this.#profiler = profiler;
        this.clock = simulation.clock;
        this.#kind = kind;
        this.#simulation = simulation;
        this.#screen = screen;
        this.#browser = browser;
        this.#mode = mode;
        this.#bound = new Map([["space", [{ address }]]]);
    }

    /** Open a page that plays the running scenario, where the run's setup says. */
    static async start(
        scenario: Scenario<unknown, Step | SimulationStep, Observation, Globals, JSX.Element>,
        simulation: Simulation,
        testContext: TestContext | undefined,
    ): Promise<BrowserViewDriver> {
        // open a page in the run's Chromium with clipboard access, signed in for a space
        const { clock } = testHost();
        const opened = clock.now();
        const host = inject("host");
        const browser = await chromium.connect(host.endpoint);
        const kind = scenario.globals?.pointer ?? "mouse";
        const context = await browser.newContext({
            viewport: VIEWPORT,
            hasTouch: kind === "touch",
            permissions: ["clipboard-read", "clipboard-write"],
            ...(host.kind === "space" ? { storageState: host.storage } : {}),
        });
        if (host.kind === "space") {
            await context.addInitScript({ content: host.script });
        }
        const page = await context.newPage();
        const errors = await BrowserScreen.collect(page, scenario.name);
        await BrowserScreen.trace(page, scenario.name, testContext);
        const pointer = await openPointer(kind, context, page);

        // open the scenario on the scenario page, or its view in the space
        const screen =
            host.kind === "memory"
                ? await BrowserViewDriver.#memory(scenario, simulation, host, page, pointer, errors)
                : await BrowserViewDriver.#space(scenario, host, page, pointer, errors);
        Driver.report(scenario, "page", opened);

        // let the page settle, refusing one that loads again while the scenario plays
        await screen.settle();
        screen.requireClean();
        page.on("load", () => screen.fail("it loaded again while the scenario played"));

        // bind the steps to the memory space, else to the run's space
        const address = host.kind === "memory" ? SCENARIO_ADDRESS : host.space;
        const mode = scenario.globals?.action ?? "control";
        const profiler = Driver.isProfiling()
            ? await page.context().newCDPSession(page)
            : undefined;
        await profiler?.send("Profiler.enable");
        await profiler?.send("Profiler.setSamplingInterval", { interval: STEP_SAMPLING });
        const driver = new BrowserViewDriver(
            scenario,
            host.kind,
            screen,
            browser,
            simulation,
            address,
            mode,
            profiler,
        );

        // take the start's steps with real input, as the scenario's own, but for the properties
        //  and calls the view took as it opened
        for (const step of Scenario.start(scenario)) {
            if (!("set" in Object(step)) && !("call" in Object(step))) {
                await driver.act(step);
            }
        }

        return driver;
    }

    /** Close the page and its connection to the run's Chromium. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#browser.close();
    }

    /** Take one step with real input, saving its CPU profile when the run profiles. */
    async act(step: SetStep | Step | SimulationStep): Promise<void> {
        // take the step without a profile outside a profiling run
        const profiler = this.#profiler;
        if (profiler === undefined) {
            await this.#act(step);
        }
        // else profile the step, then save its profile by its place among the steps
        else {
            this.#steps += 1;
            await profiler.send("Profiler.start");
            await this.#act(step);
            const { profile } = await profiler.send("Profiler.stop");
            const name = `step-${String(this.#steps)}.cpuprofile`;
            await Driver.save(this.#scenario, name, schema.json().parse(profile));
        }

        // take the spans the step ended on the page
        await this.#ingest();
    }

    /** Take one step with real input. */
    async #act(step: SetStep | Step | SimulationStep): Promise<void> {
        // take a call the view made as it opened as done
        if ("call" in step && !this.#hasActed && this.#kind === "memory") {
            return;
        }

        // refuse a call after other steps, as the view makes its calls as it opens
        this.#hasActed ||= !("set" in step) && !("call" in step);
        if ("call" in step) {
            throw new TypeError(
                `a page makes '${String(step.call)}' only as its view opens, before other steps`,
            );
        }
        // change the properties in a memory space
        else if ("set" in step && this.#kind === "memory") {
            await this.#screen.call("synthetic", "set", step.set);
            await this.#screen.settle();
            this.#screen.requireClean();
        }
        // let the page's time pass, by the world's clock in a memory space and in real time in a space
        else if ("wait" in step) {
            await (this.#screen.time === "paused"
                ? this.#screen.page.clock.runFor(step.wait)
                : this.#screen.page.waitForTimeout(step.wait));
            await this.#screen.settle();
            this.#screen.requireClean();
        }
        // run an action in a memory space as a call, or as the input its synthetic screen lists
        else if ("run" in step && this.#kind === "memory") {
            const bound = Step.parse(this.#bind(step));
            if (this.#mode === "call") {
                await this.#screen.call("synthetic", "run", bound);
                await this.#screen.settle();
                this.#screen.requireClean();
            } else {
                const steps = schema
                    .array(Step)
                    .parse(await this.#screen.call("synthetic", "steps", bound));
                for (const each of steps) {
                    await this.#screen.act(each);
                }
            }
        }
        // send a person's input, refusing faults and anything else a page takes no step of
        else {
            const input = Step.safeParse(step);
            if (!input.success) {
                throw new TypeError(
                    `a page in ${this.#kind} takes no '${Object.keys(step).join(", ")}' step`,
                );
            }
            await this.#screen.act(Step.parse(this.#bind(input.data)));
        }
    }

    /** Take the spans a page in real time ended into the run's telemetry. */
    async #ingest(): Promise<void> {
        if (this.#screen.time === "real" && this.#kind === "memory") {
            const taken = await this.#screen.call("spans", "take");
            this.#simulation.telemetry.ingest(new OtlpExport("traces", taken).spans());
        }
    }

    /** Read one observation from the page. */
    async observe(observation: Observation): Promise<JsonValue> {
        await this.#ingest();

        return await this.#screen.observe(Observation.parse(this.#bind(observation)));
    }

    /** Resolve a value's references to the outputs, a person as their handle. */
    #bind(value: unknown): unknown {
        return Reference.bind(value, this.#bound, (person) => `@${person}`);
    }

    /** Read the fingerprint of the run's world. */
    fingerprint(): number {
        return this.#simulation.fingerprint;
    }

    /** The telemetry of the run's world. */
    get telemetry(): SimulatedTelemetry {
        return this.#simulation.telemetry;
    }

    /** Render the scenario on the package's scenario page, its time paused at the world's. */
    static async #memory(
        scenario: Scenario<unknown, Step | SimulationStep, Observation, Globals, JSX.Element>,
        simulation: Simulation,
        host: Extract<ScenarioHost, { readonly kind: "memory" }>,
        page: Page,
        pointer: Awaited<ReturnType<typeof openPointer>>,
        errors: string[],
    ): Promise<BrowserScreen> {
        // profile the page's start when the run profiles
        const profiler = Driver.isProfiling()
            ? await page.context().newCDPSession(page)
            : undefined;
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

        // render the scenario at the world's time, a bench's in real time
        const time: ScreenTime = inject("tier") === "bench" ? "real" : "paused";
        const level = testHost().process.variables[LOG_LEVEL_VARIABLE];
        const query = new URLSearchParams({
            name: scenario.name,
            start: "host",
            ...(scenario.globals === undefined
                ? {}
                : { globals: JSON.stringify(scenario.globals) }),
            ...(level === undefined ? {} : { [LOG_PARAMETER]: level }),
            [TIME_PARAMETER]: time,
        });

        // set a paused page's clock to the world's time
        const now = simulation.clock.now();
        if (time === "paused") {
            await page.clock.install({ time: now });
        }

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

        // wait for the synthetic screen, failing at once on an error while it loads
        const load = async () => {
            const loaded = await page.goto(
                `${host.origin}${OriginPath.scenario}?${query.toString()}`,
            );
            await page.waitForFunction((global) => {
                const parts: unknown = Reflect.get(globalThis, global);

                return typeof parts === "object" && parts !== null && "screen" in parts;
            }, TEST_GLOBAL);

            return present(loaded, "the server's answer to the scenario page");
        };
        let loaded: Response;
        try {
            loaded = await Promise.race([load(), failed]);
        } finally {
            page.off("pageerror", onError);
            page.off("response", onResponse);
        }

        // stop the page's time until the scenario pauses, a real clock running on
        if (time === "paused") {
            await page.clock.pauseAt(now + LOAD_TIME);
        }

        // save the page's start profile
        if (profiler !== undefined) {
            const { profile } = await profiler.send("Profiler.stop");
            await Driver.save(scenario, "start.network.json", network);
            const path = await Driver.save(
                scenario,
                "start.cpuprofile",
                schema.json().parse(profile),
            );
            Driver.report(scenario, `profile ${path}`, testHost().clock.now());
        }

        return new BrowserScreen(page, time, pointer, errors, loaded);
    }

    /** Open the scenario's view in the space at its universe, its time real. */
    static async #space(
        scenario: Scenario<unknown, Step | SimulationStep, Observation, Globals, JSX.Element>,
        host: Extract<ScenarioHost, { readonly kind: "space" }>,
        page: Page,
        pointer: Awaited<ReturnType<typeof openPointer>>,
        errors: string[],
    ): Promise<BrowserScreen> {
        // refuse a scenario of anything but a view, which alone has a page in a space
        if (!(scenario.of instanceof View)) {
            throw new TypeError(`'${scenario.name}' is invalid in a space: not of a view`);
        }

        // open the view at the universe, which sends the page on to its installation's origin
        const view = scenario.of.categories.includes("main") ? {} : { view: scenario.of.name };
        const address = ViewAddress.of({
            space: host.space,
            installation: host.installation,
            ...view,
            path: "/",
        });
        const loaded = await page.goto(`${host.universe}${OpenPath.of(address)}`);
        await page.waitForFunction((global) => {
            const parts: unknown = Reflect.get(globalThis, global);

            return typeof parts === "object" && parts !== null && "screen" in parts;
        }, TEST_GLOBAL);

        return new BrowserScreen(
            page,
            "real",
            pointer,
            errors,
            present(loaded, "the server's answer to the view's page"),
        );
    }
}
