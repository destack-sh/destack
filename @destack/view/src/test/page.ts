import { join } from "node:path";
import type { Simulation, SimulationStep } from "@destack/environment/simulation";
import { Reference, Scenario, type SetStep } from "@destack/scenario";
import { ScopePath } from "@destack/object";
import { OriginPath } from "@destack/package";
import { ViewDescription, ViewPath } from "@destack/package/manifest";
import { JsonValue, present, schema } from "@destack/schema";
import { inject, type TestContext } from "@destack/test";
import { Driver, STEP_LIMIT } from "@destack/test/scenario";
import { Deadline } from "@destack/environment";
import { testHost } from "@destack/test/host";
import { Failure } from "@destack/error";
import { PageDebugger } from "./debugger.ts";
import { Heap } from "./heap.ts";
import type { JSX } from "@solidjs/web";
import {
    type Browser,
    type BrowserContext,
    type CDPSession,
    chromium,
    type Page,
    type Response,
    type Route,
} from "playwright";
import { TEST_GLOBAL } from "../scenario/page/screen.ts";
import { ScenarioAddress } from "../scenario/page/address.ts";
import { MachineRequest, MachineResponse } from "../scenario/page/machine.ts";
import {
    type ActionMode,
    IDLE_PARAMETER,
    type ScreenTime,
    TIME_PARAMETER,
} from "../scenario/page/page.ts";
import { MemorySpace } from "../scenario/page/memory.ts";
import { LOG_PARAMETER } from "../declare/context.ts";
import { LOG_LEVEL_VARIABLE } from "@destack/environment/line";
import { TelemetryScope } from "@destack/telemetry";
import { OtlpExport } from "@destack/telemetry/otlp";
import { SCENARIO_ADDRESS } from "../declare/context.ts";
import { ViewAddress } from "../declare/address.ts";
import { View } from "../declare/view.ts";
import {
    DeviceScreen,
    type Globals,
    Observation,
    type Pointer,
    type ScenarioSpace,
    Step,
    viewInteraction,
} from "../scenario/index.ts";
import { type BrowserPointer, openPointer } from "./pointer.ts";
import { BrowserScreen } from "./screen.ts";

/** The milliseconds a page may take to load. */
const LOAD_TIME = 60_000;

/** The trace categories of a step: style, layout, paint and V8 samples, as DevTools records. */
const STEP_TRACING = [
    "devtools.timeline",
    "disabled-by-default-devtools.timeline",
    "disabled-by-default-devtools.timeline.frame",
    "v8.execute",
    "disabled-by-default-v8.cpu_profiler",
    "blink.user_timing",
    "latencyInfo",
];

/** The microseconds between a start profile's samples: V8's default, for a start of seconds. */
const START_SAMPLING = 1000;

/** A point off the page, where a pointer hovers nothing. */
const OFF_PAGE = { x: -1, y: -1 };

/** The recording files captured across a scenario run on request. */
const RECORDINGS = [
    "video.webm",
    "video.mp4",
    "video.gif",
    "trace.zip",
    "strip.png",
    "report.html",
] as const;

/** A recording file name supported by the browser view driver. */
type RecordingName = (typeof RECORDINGS)[number];

/** One captured step frame used for composite strip and report artifacts. */
interface StepFrame {
    /** Zero-based step index (0 is initial start state). */
    readonly step: number;
    /** Human-readable label describing the step. */
    readonly label: string;
    /** Step duration in milliseconds. */
    readonly durationMs: number;
    /** Raw PNG screenshot bytes captured after the step settled. */
    readonly screenshot: Uint8Array;
}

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
    static get isRendering(): boolean {
        return inject("host").kind === "memory";
    }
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
    /** The run-level recordings captured across all steps and saved on driver close. */
    static readonly recordings = RECORDINGS;

    /** Warm the scenario server's build once before checked scenarios run. */
    static async prepare(): Promise<void> {
        // warm the memory scenario server, skipping a pre-started space
        const host = inject("host");
        if (host.kind === "memory") {
            const page = new URL(OriginPath.scenario, host.origin);
            const response = await testHost().network.fetch(new Request(page));
            const answer = await response.text();
            if (!response.ok) {
                throw new Error(
                    `scenario server at '${page.href}' is invalid: answered '${answer}'`,
                );
            }
        }
    }

    /** Whether the driver profiles its own steps, which run in the browser. */
    readonly isProfiling = true;
    /** Where the page plays. */
    readonly #kind: ScenarioHost["kind"];
    /** The simulation the run's world runs on. */
    readonly simulation: Simulation;
    /** The screen of the page. */
    readonly #screen: BrowserScreen;
    /** The tab the page plays in, given back once the scenario ends. */
    readonly #tab: ScenarioTab;
    /** Fail the scenario once its page loads again. */
    readonly #reloaded: () => void;
    /** The outputs the steps and observations name, the run's space as `space`. */
    readonly #bound: ReadonlyMap<string, readonly JsonValue[]>;
    /** How run steps run actions. */
    readonly #mode: ActionMode;
    /** The scenario the page plays. */
    readonly #scenario: Scenario;
    /** The page's profiler, profiling each step when the run profiles. */
    readonly #profiler: CDPSession | undefined;
    /** The heaps of the page and its workers, opened by the first profiled step. */
    #heaps: readonly Heap[] | undefined;
    /** Whether a step other than a call or a set was taken, after which calls are refused. */
    #hasActed = false;
    /** The steps taken so far. */
    #steps = 0;
    /** Captured step frames for strip.png and report.html artifacts. */
    readonly #frames: StepFrame[] = [];
    /** Whether step frames should be captured for composite recordings. */
    readonly #isCapturingFrames: boolean;

    /** Create a driver of a page playing a scenario. */
    private constructor(
        scenario: Scenario,
        kind: ScenarioHost["kind"],
        screen: BrowserScreen,
        tab: ScenarioTab,
        simulation: Simulation,
        address: string,
        mode: ActionMode,
        profiler: CDPSession | undefined,
    ) {
        // set the scenario, its page's screen and profiler, the run's world and the space of the steps
        this.#scenario = scenario;
        this.#profiler = profiler;
        this.#kind = kind;
        this.simulation = simulation;
        this.#screen = screen;
        this.#tab = tab;
        this.#reloaded = () => screen.fail("it loaded again while the scenario played");
        this.#mode = mode;
        this.#bound = new Map([["space", [{ address }]]]);
        this.#isCapturingFrames =
            tab.recordings.includes("strip.png") || tab.recordings.includes("report.html");
    }

    /** Read compiled scenario plans from a pooled tab on the scenario origin. */
    static plans(host: Extract<ScenarioHost, { readonly kind: "memory" }>): Promise<unknown> {
        return ScenarioTab.plans(host);
    }

    /** Open a page that plays the running scenario, where the run's setup says. */
    static async start(
        scenario: Scenario<unknown, Step | SimulationStep, Observation, Globals, JSX.Element>,
        simulation: Simulation,
        testContext: TestContext | undefined,
        explicitHost?: ScenarioHost,
        explicitTier?: "unit" | "scenario" | "bench",
    ): Promise<BrowserViewDriver> {
        // show the scenario on a tab of the package's scenario page, else open its view in the space
        const { clock } = testHost();
        const opened = clock.now();
        const host = explicitHost ?? inject("host");
        const recordings = BrowserViewDriver.#recordings();
        const tab =
            host.kind === "memory"
                ? await ScenarioTab.show(
                      scenario,
                      simulation,
                      host,
                      testContext,
                      recordings,
                      explicitTier,
                  )
                : await ScenarioTab.space(scenario, host, testContext, recordings);
        const load = present(tab.load, "the tab's load");
        const telemetry = TelemetryScope.of(import.meta.destack.package, simulation.telemetry);
        const screen = new BrowserScreen(
            tab.page,
            tab.time,
            tab.pointer,
            tab.errors,
            load,
            telemetry,
        );
        Driver.report(scenario, "page", opened);

        // bind the steps to the memory space, else to the run's space
        const address = host.kind === "memory" ? SCENARIO_ADDRESS : host.space;
        const mode = scenario.globals?.action ?? "control";
        const { profiler } = tab;
        const driver = new BrowserViewDriver(
            scenario,
            host.kind,
            screen,
            tab,
            simulation,
            address,
            mode,
            profiler,
        );

        // reach the start, closing a page that fails before a later scenario gets it
        try {
            await driver.#start(
                Scenario.start(scenario),
                host.kind === "memory" && tab.time === "paused",
            );
        } catch (error) {
            await tab.page.context().close();
            throw error;
        }

        // capture the initial frame when building a strip or HTML report
        if (driver.#isCapturingFrames) {
            await driver.#captureFrame(0, "start", clock.now() - opened);
        }

        return driver;
    }

    /** Settle the page before and after pausing its clock if asked, and take the start's steps. */
    async #start(
        steps: Iterable<SetStep | Step | SimulationStep>,
        isPaused: boolean,
    ): Promise<void> {
        // wait for the page to settle before pausing its clock
        await this.#limit(this.#screen.settle(), "page");
        if (isPaused) {
            await this.#tab.page.clock.pauseAt(this.simulation.clock.now() + LOAD_TIME);
            await this.#limit(this.#screen.settle(), "page");
        }
        await this.#screen.requireClean();
        this.#tab.page.on("load", this.#reloaded);

        // take the start's steps with real input, except properties and opening calls
        for (const step of steps) {
            if (!("set" in Object(step))) {
                await this.#limit(this.#act(step), `start step '${JSON.stringify(step)}'`);
            }
        }
    }

    /** Give the tab back for the next scenario, saving its heaps when the run profiles. */
    async [Symbol.asyncDispose](): Promise<void> {
        // save the heap of the page and of each worker
        if (this.#profiler !== undefined) {
            this.#heaps ??= await Heap.open(this.#tab.page, this.#profiler);
            for (const heap of this.#heaps) {
                const text = await heap.snapshot();
                await Driver.save(this.#scenario, `${heap.name}.heapsnapshot`, text);
            }
        }

        // give the tab back
        this.#tab.page.off("load", this.#reloaded);
        await this.#tab.release(this.#scenario, this.#frames);
    }

    /** Wait for some of the start within a step's limit, stopping the page past it. */
    async #limit(work: Promise<void>, name: string): Promise<void> {
        const deadline = Deadline.after(STEP_LIMIT, testHost().clock);
        const message = `${name} did not finish within ${String(STEP_LIMIT)} ms`;
        try {
            await deadline.race(work, message);
        } catch (error) {
            // tell what the page waited on past the limit, else fail with the work
            throw deadline.signal.aborted
                ? new Error(`${message}\n${await this.halt()}`, { cause: error })
                : error;
        }
    }

    /** Stop a step past its limit. */
    async halt(): Promise<string> {
        // sample the page's stacks and unsettled tasks, and save the halted step's trace when the run profiles
        const stacks = await this.#tab.debugger.stacks();
        const pending = await Deadline.after(STEP_LIMIT, testHost().clock)
            .race(this.#screen.call("synthetic", "pending"), "the page did not answer")
            .catch((error: unknown) => `(${Failure.of(error).message})`);
        if (this.#profiler !== undefined) {
            await this.#trace();
        }

        // close the tab's context, leaving the shared browser connection open for sibling tabs
        await this.#tab.page.context().close();

        return `the page ran:\n${stacks}\nthe page waited on tasks started at:\n${JSON.stringify(pending, null, 1)}`;
    }

    /** Take one step with real input, saving its trace and allocations when the run profiles. */
    async act(step: SetStep | Step | SimulationStep): Promise<void> {
        // take the step without a trace outside a profiling run
        const startedAt = testHost().clock.now();
        if (this.#profiler === undefined) {
            this.#steps += 1;
            await this.#act(step);
        }
        // else trace the step, then save its trace by its place among the steps
        else {
            this.#steps += 1;
            this.#heaps ??= await Heap.open(this.#tab.page, this.#profiler);
            const heaps = this.#heaps;
            await Promise.all(heaps.map((heap) => heap.start()));
            await this.#tab.browser.startTracing(this.#tab.page, { categories: STEP_TRACING });
            await this.#act(step);
            await this.#trace();

            // save what each heap allocated in the step
            for (const heap of heaps) {
                const name = `step-${String(this.#steps)}.${heap.name}.heapprofile`;
                await Driver.save(this.#scenario, name, await heap.stop());
            }
        }

        // capture the settled frame when building a strip or HTML report
        if (this.#isCapturingFrames) {
            await this.#captureFrame(
                this.#steps,
                stepLabel(step),
                testHost().clock.now() - startedAt,
            );
        }
    }

    /** Capture the current viewport PNG for composite strip and report artifacts. */
    async #captureFrame(step: number, label: string, durationMs: number): Promise<void> {
        const bytes = await this.#tab.page.screenshot({ type: "png" });
        this.#frames.push({
            step,
            label,
            durationMs,
            screenshot: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        });
    }

    /** Stop the step's trace and save it, which DevTools' performance panel opens. */
    async #trace(): Promise<void> {
        const trace = await this.#tab.browser.stopTracing();
        const name = `step-${String(this.#steps)}.trace.json`;
        await Driver.save(this.#scenario, name, new TextDecoder().decode(trace));
    }

    /** Take one step with real input. */
    async #act(step: SetStep | Step | SimulationStep): Promise<void> {
        // take a call the view made as it opened as done
        if ("call" in step && !this.#hasActed && this.#kind === "memory") {
            return;
        }

        // act in a memory space
        this.#hasActed ||= !("set" in step) && !("call" in step);
        if (
            this.#kind === "memory" &&
            ("call" in step ||
                "goBack" in step ||
                "isolate" in step ||
                "rejoin" in step ||
                "partition" in step ||
                "heal" in step ||
                "signOut" in step)
        ) {
            await this.#screen.call("synthetic", "act", step);
            await this.#screen.settle();
            await this.#screen.requireClean();
        }
        // refuse a call in a space after other steps, as the view makes its calls as it opens
        else if ("call" in step) {
            throw new TypeError(
                `a page makes '${String(step.call)}' only as its view opens, before other steps`,
            );
        }
        // change the properties in a memory space
        else if ("set" in step && this.#kind === "memory") {
            await this.#screen.call("synthetic", "set", step.set);
            await this.#screen.settle();
            await this.#screen.requireClean();
        }
        // let the page's time pass, by the world's clock in a memory space and in real time in a space
        else if ("wait" in step) {
            await (this.#screen.time === "paused"
                ? this.#screen.page.clock.runFor(step.wait)
                : this.#screen.page.waitForTimeout(step.wait));
            await this.#screen.settle();
            await this.#screen.requireClean();
        }
        // jump the page's paused time ahead, waking each due timer once
        else if ("jump" in step && this.#screen.time === "paused") {
            await this.#screen.page.clock.fastForward(step.jump);
            await this.#screen.settle();
            await this.#screen.requireClean();
        }
        // run an action in a memory space as a call, or as the input its synthetic screen lists
        else if ("run" in step && this.#kind === "memory") {
            const bound = Step.parse(this.#bind(step));
            if (this.#mode === "call") {
                await this.#screen.call("synthetic", "run", bound);
                await this.#screen.settle();
                await this.#screen.requireClean();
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

    /** Flush a memory page's metrics, records and ended spans into the run's telemetry. */
    async flush(): Promise<void> {
        if (this.#kind === "memory") {
            const { telemetry } = this.simulation;
            for (const [process, taken] of await this.#screen.take()) {
                telemetry.ingestSpans(new OtlpExport("traces", taken.traces).spans());
                telemetry.ingestRecords(new OtlpExport("logs", taken.logs).records());
                telemetry.receive(process, new OtlpExport("metrics", taken.metrics).metrics());
            }
        }
    }

    /** Read one observation from the page. */
    async observe(observation: Observation): Promise<JsonValue> {
        return await this.#screen.observe(Observation.parse(this.#bind(observation)));
    }

    /** Resolve a value's references to the outputs, a person as their handle. */
    #bind(value: unknown): unknown {
        return Reference.bind(value, this.#bound, (person) => `@${person}`);
    }

    /** Read the fingerprint of the run's world. */
    fingerprint(): number {
        return this.simulation.fingerprint;
    }

    /** List the run-level recording names asked for via `--observe`. */
    static #recordings(): RecordingName[] {
        const observed = new Set(Driver.observed());

        return RECORDINGS.filter((name) => observed.has(name));
    }
}

/** A tab of the run's Chromium, showing scenario after scenario on the scenario page. */
class ScenarioTab {
    // NOTE #Performance: a worker keeps its tabs open until it exits, so each tab loads the page once
    /** The tabs on the scenario page no scenario shows, by the pointer they open with. */
    static readonly #idle = new Map<Pointer, ScenarioTab[]>();
    // NOTE #Performance: reuse one Playwright WebSocket connection per Chromium server endpoint
    /** Shared browser connections by WebSocket endpoint. */
    static readonly #browsers = new Map<string, Promise<Browser>>();

    /** The connection to the run's Chromium. */
    readonly browser: Browser;
    /** The page. */
    readonly page: Page;
    /** How the page's time passes. */
    readonly time: ScreenTime;
    /** The pointer the steps point with. */
    readonly pointer: BrowserPointer;
    /** The page's profiler, which profiles its starts and steps when the run profiles. */
    readonly profiler: CDPSession | undefined;
    /** The page's debugger. */
    readonly debugger: PageDebugger;
    /** What the pointer is. */
    readonly kind: Pointer;
    /** The errors the page threw or logged since its scenario was shown. */
    readonly errors: string[];
    /** The server's answer to the page's load. */
    load: Response | undefined;
    /** The name of the scenario it shows, which prefixes its log. */
    name: string;
    /** Whether it goes back to the idle tabs once its scenario ends. */
    readonly isReused: boolean;
    /** The run-level recordings active on this tab. */
    readonly recordings: readonly RecordingName[];
    /** The temporary directory Playwright writes raw video into, if recording video. */
    readonly videoDirectory: string | undefined;

    /** Set up a tab over an open page. */
    private constructor(
        fields: Pick<
            ScenarioTab,
            | "browser"
            | "page"
            | "time"
            | "pointer"
            | "profiler"
            | "debugger"
            | "kind"
            | "errors"
            | "name"
            | "isReused"
            | "recordings"
            | "videoDirectory"
        >,
    ) {
        // set the page, its connection, time, pointer and errors, and the scenario it shows
        this.browser = fields.browser;
        this.page = fields.page;
        this.time = fields.time;
        this.pointer = fields.pointer;
        this.profiler = fields.profiler;
        this.debugger = fields.debugger;
        this.kind = fields.kind;
        this.errors = fields.errors;
        this.name = fields.name;
        this.isReused = fields.isReused;
        this.recordings = fields.recordings;
        this.videoDirectory = fields.videoDirectory;
    }

    /** Show a scenario on an idle tab, else on a new one, its time paused at the world's. */
    static async show(
        scenario: Scenario<unknown, Step | SimulationStep, Observation, Globals, JSX.Element>,
        simulation: Simulation,
        host: Extract<ScenarioHost, { readonly kind: "memory" }>,
        testContext: TestContext | undefined,
        recordings: readonly RecordingName[],
        explicitTier?: "unit" | "scenario" | "bench",
    ): Promise<ScenarioTab> {
        // take an idle tab, else open one, rendering at the world's time unless a bench plays in real time
        const device = DeviceScreen.of(scenario.globals ?? {});
        const time: ScreenTime = (explicitTier ?? inject("tier")) === "bench" ? "real" : "paused";
        const isReused = recordings.length === 0;
        const tab =
            (isReused ? ScenarioTab.#idle.get(device.pointer)?.pop() : undefined) ??
            (await ScenarioTab.#open(scenario.name, device, time, host, isReused, recordings));
        tab.name = scenario.name;
        await tab.#resize(device);

        // trace where the page is once its test fails, from before it loads, as its load may hang
        BrowserScreen.trace(tab.page, tab.debugger, scenario.name, testContext);

        // profile the page's start when the run profiles
        const { profiler } = tab;
        const network: JsonValue[] = [];
        const onSent = (event: {
            readonly requestId: string;
            readonly request: { readonly url: string };
            readonly timestamp: number;
        }) => network.push({ id: event.requestId, url: event.request.url, sent: event.timestamp });
        const onFinished = (event: {
            readonly requestId: string;
            readonly timestamp: number;
            readonly encodedDataLength: number;
        }) =>
            network.push({
                id: event.requestId,
                finished: event.timestamp,
                bytes: event.encodedDataLength,
            });
        await profiler?.send("Profiler.setSamplingInterval", { interval: START_SAMPLING });
        await profiler?.send("Profiler.start");
        profiler?.on("Network.requestWillBeSent", onSent);
        profiler?.on("Network.loadingFinished", onFinished);

        // run the page's time from the world's while the scenario draws
        const now = simulation.clock.now();
        if (time === "paused" && tab.load === undefined) {
            await tab.page.clock.install({ time: now });
        } else if (time === "paused") {
            await tab.page.clock.setSystemTime(now);
            await tab.page.clock.resume();
        }

        // load the page with the scenario, else show it in place of the last, as an editor does
        const address: ScenarioAddress = {
            name: scenario.name,
            globals: scenario.globals ?? {},
            properties: {},
            matrix: null,
            start: "driver",
        };
        const scope = TelemetryScope.of(import.meta.destack.package, testHost().telemetry);
        const attributes = {
            "destack.scenario.name": scenario.name,
            "destack.test.tab.load": tab.load === undefined ? "page" : "replace",
        };
        await scope.span("destack.test.tab.show", attributes, async () => {
            await tab.#watch(async () => {
                if (tab.load === undefined) {
                    tab.load = await tab.#goto(host, address);
                } else {
                    await tab.#replace(address);
                }
            });
        });

        // save the page's start profile
        if (profiler !== undefined) {
            const { profile } = await profiler.send("Profiler.stop");
            profiler.off("Network.requestWillBeSent", onSent);
            profiler.off("Network.loadingFinished", onFinished);
            await Driver.save(scenario, "start.network.json", network);
            const path = await Driver.save(
                scenario,
                "start.cpuprofile",
                schema.json().parse(profile),
            );
            Driver.report(scenario, `profile ${path}`, testHost().clock.now());
        }

        return tab;
    }

    /** Open the scenario's view in a new tab signed in to the space, its time real. */
    static async space(
        scenario: Scenario<unknown, Step | SimulationStep, Observation, Globals, JSX.Element>,
        host: Extract<ScenarioHost, { readonly kind: "space" }>,
        testContext: TestContext | undefined,
        recordings: readonly RecordingName[],
    ): Promise<ScenarioTab> {
        // refuse a scenario of anything but a view, which alone has a page in a space
        if (!(scenario.of instanceof View)) {
            throw new TypeError(`'${scenario.name}' is invalid in a space: not of a view`);
        }

        // open the view at the universe, which sends the page on to its installation's origin
        const device = DeviceScreen.of(scenario.globals ?? {});
        const tab = await ScenarioTab.#open(scenario.name, device, "real", host, false, recordings);
        await tab.#resize(device);
        BrowserScreen.trace(tab.page, tab.debugger, scenario.name, testContext);
        const path = ViewPath.join(ViewDescription.root(scenario.of.name, scenario.of), "/");
        const address = ViewAddress.of({
            space: host.space,
            installation: host.installation,
            path,
        });
        const loaded = await tab.page.goto(`${host.universe}/${address}`);
        await BrowserScreen.ready(tab.page);
        tab.load = present(loaded, "the server's answer to the view's page");

        return tab;
    }

    /** Open a tab with clipboard access, signed in for a space. */
    static async #open(
        name: string,
        device: DeviceScreen,
        time: ScreenTime,
        host: ScenarioHost,
        isReused: boolean,
        recordings: readonly RecordingName[],
    ): Promise<ScenarioTab> {
        // open a page in a context of its own, as each context's clock is its own
        const hasVideo = recordings.some((recording) => recording.startsWith("video."));
        const videoDirectory = hasVideo
            ? await testHost().files.makeTemporaryDirectory("destack-video-")
            : undefined;
        const context = await ScenarioTab.#context(device, host, videoDirectory);
        if (recordings.includes("trace.zip")) {
            await context.tracing.start({ screenshots: true, snapshots: true });
        }
        const browser = present(context.browser(), "the context's browser");
        const page = await context.newPage();

        // answer scope paths at the page's memory machine
        if (host.kind === "memory") {
            await page.route(
                (url) => ScopePath.parse(url.pathname) !== undefined,
                async (route) => ScenarioTab.#home(page, route),
            );
        }

        // collect its errors under the scenario it shows, and point at it
        let tab: ScenarioTab | undefined;
        const errors = await BrowserScreen.collect(page, () => tab?.name ?? name);
        const pointer = await openPointer(device.pointer, context, page);

        // debug the page, and profile it when the run profiles
        const session = await context.newCDPSession(page);
        const pageDebugger = await PageDebugger.open(session);
        const profiler = Driver.isProfiling() ? session : undefined;
        await profiler?.send("Profiler.enable");
        await profiler?.send("Network.enable");
        tab = new ScenarioTab({
            browser,
            page,
            time,
            pointer,
            profiler,
            debugger: pageDebugger,
            kind: device.pointer,
            errors,
            name,
            isReused,
            recordings,
            videoDirectory,
        });

        return tab;
    }

    /** Answer a request at the main frame's memory machine. */
    static async #home(page: Page, route: Route): Promise<void> {
        // hand the request to the machine
        const request = route.request();
        const body = request.postDataBuffer();
        const sent: MachineRequest = {
            method: request.method(),
            url: request.url(),
            headers: await request.allHeaders(),
            body: body === null ? null : new Uint8Array(body).toBase64(),
        };
        const answered = await page.mainFrame().evaluate(
            async ([global, given]): Promise<unknown> => {
                // find the screen's fetch
                const targets: unknown = Reflect.get(globalThis, global);
                const exposed: unknown = Reflect.get(Object(targets), "synthetic");
                const fetch: unknown = Reflect.get(Object(exposed), "fetch");
                if (typeof fetch !== "function") {
                    throw new TypeError("the page has no machine to answer its scope paths");
                }

                // answer the request there
                const answer: unknown = await Reflect.apply(fetch, exposed, [given]);

                return answer;
            },
            [TEST_GLOBAL, sent] as const,
        );

        // send its answer to the browser
        const response = MachineResponse.parse(answered);
        await route.fulfill({
            status: response.status,
            headers: response.headers,
            body: Buffer.from(Uint8Array.fromBase64(response.body)),
        });
    }

    /** Connect to a Chromium server endpoint once per worker, evicting on disconnect. */
    static #connect(endpoint: string): Promise<Browser> {
        // reuse an active connection for this endpoint
        let connecting = ScenarioTab.#browsers.get(endpoint);
        if (connecting === undefined) {
            connecting = chromium
                .connect(endpoint)
                .then((browser) => {
                    browser.on("disconnected", () => {
                        if (ScenarioTab.#browsers.get(endpoint) === connecting) {
                            ScenarioTab.#browsers.delete(endpoint);
                        }
                    });

                    return browser;
                })
                .catch((error: unknown) => {
                    ScenarioTab.#browsers.delete(endpoint);
                    throw error;
                });
            ScenarioTab.#browsers.set(endpoint, connecting);
        }

        return connecting;
    }

    /** Open a context with clipboard access, signed in for a space. */
    static async #context(
        { width, height, pointer }: DeviceScreen,
        host: ScenarioHost,
        videoDirectory: string | undefined,
    ): Promise<BrowserContext> {
        // connect, then open the context with the pointer and the person's storage
        const browser = await ScenarioTab.#connect(host.endpoint);
        const context = await browser.newContext({
            viewport: { width, height },
            locale: MemorySpace.locale,
            timezoneId: MemorySpace.timeZone,
            hasTouch: pointer === "touch",
            permissions: ["clipboard-read", "clipboard-write"],
            ...(videoDirectory === undefined
                ? {}
                : { recordVideo: { dir: videoDirectory, size: { width, height } } }),
            ...(host.kind === "space" ? { storageState: host.storage } : {}),
        });
        if (host.kind === "space") {
            await context.addInitScript({ content: host.script });
        }

        return context;
    }

    /** Show the page at a device's size, with the edges its screen takes. */
    async #resize({ width, height, insets }: DeviceScreen): Promise<void> {
        await this.page.setViewportSize({ width, height });
        await this.debugger.session.send("Emulation.setSafeAreaInsetsOverride", { insets });
    }

    /** Load the scenario page showing a scenario, once its screen is exposed. */
    async #goto(
        host: Extract<ScenarioHost, { readonly kind: "memory" }>,
        address: ScenarioAddress,
    ): Promise<Response> {
        // ask for the scenario and how the page's time passes in its address
        const url = ScenarioAddress.url(address, new URL(OriginPath.scenario, host.origin));
        url.searchParams.set(TIME_PARAMETER, this.time);

        // ask for the world's log level where it sets one
        const level = testHost().process.variables[LOG_LEVEL_VARIABLE];
        if (level !== undefined) {
            url.searchParams.set(LOG_PARAMETER, level);
        }

        // load it, once its screen is exposed
        const loaded = await this.page.goto(url.href, { timeout: LOAD_TIME });
        await BrowserScreen.ready(this.page);

        return present(loaded, "the server's answer to the scenario page");
    }

    /** Show a scenario in place of the last one, once it draws. */
    async #replace(address: ScenarioAddress): Promise<void> {
        // show it, failing a page that does not draw within a step's limit
        await Deadline.after(STEP_LIMIT, testHost().clock).race(
            this.#ask("show", [address]),
            `the scenario page did not show '${address.name}' within ${String(STEP_LIMIT)} ms`,
        );
    }

    /** Close the scenario and fail on its page's errors. */
    async #clear(): Promise<void> {
        // close it within the step limit
        await Deadline.after(STEP_LIMIT, testHost().clock).race(
            this.#ask("clear", []),
            `the scenario page did not close '${this.name}' within ${String(STEP_LIMIT)} ms`,
        );

        // close a failed tab
        if (this.errors.length > 0) {
            await this.page
                .context()
                .close()
                .catch(() => undefined);

            throw new TypeError(`the page threw '${this.errors.join("', '")}' as it closed`);
        }
    }

    /** Call a method of the page's ScenarioPage, which answers once it is done. */
    async #ask(method: "clear" | "show", values: readonly ScenarioAddress[]): Promise<void> {
        await this.page.evaluate(
            async ({ global, name, given }) => {
                // find the exposed page's method, refusing a page without one
                const parts: unknown = Reflect.get(globalThis, global);
                const page: unknown =
                    typeof parts === "object" && parts !== null
                        ? Reflect.get(parts, "page")
                        : undefined;
                const asked: unknown =
                    typeof page === "object" && page !== null ? Reflect.get(page, name) : undefined;
                if (typeof asked !== "function") {
                    throw new TypeError(`the scenario page exposes no '${name}'`);
                }

                // call it
                const read: unknown = JSON.parse(given);
                await Reflect.apply(asked, page, Array.isArray(read) ? read : []);
            },
            { global: TEST_GLOBAL, name: method, given: JSON.stringify(values) },
        );
    }

    /** Run work on the page, failing at once on the page's first error or failed script. */
    async #watch(work: () => Promise<void>): Promise<void> {
        // fail on an error the page throws, or a script it fails to load
        const { promise: failed, reject: refuse } = Promise.withResolvers<never>();
        const onError = (error: Error) => {
            // report the stack at its source positions
            const thrown = error.stack ?? `${error.name}: ${error.message}`;
            void this.debugger.source(thrown).then(
                (stack) =>
                    refuse(
                        new TypeError(`scenario page threw while loading: '${stack}'`, {
                            cause: error,
                        }),
                    ),
                (failure: unknown) =>
                    refuse(
                        new AggregateError(
                            [error, failure],
                            `scenario page threw while loading, and its stack did not map: '${thrown}'`,
                        ),
                    ),
            );
        };
        const onResponse = (response: Response) => {
            if (response.request().resourceType() === "script" && response.status() >= 400) {
                const status = String(response.status());
                refuse(new TypeError(`scenario script '${response.url()}' answered ${status}`));
            }
        };
        this.page.on("pageerror", onError);
        this.page.on("response", onResponse);

        // do the work, whichever comes first
        try {
            await Promise.race([work(), failed]);
        } finally {
            this.page.off("pageerror", onError);
            this.page.off("response", onResponse);
        }
    }

    /** Open or reuse a pooled tab on the scenario origin and read its compiled scenario plans. */
    static async plans(host: Extract<ScenarioHost, { readonly kind: "memory" }>): Promise<unknown> {
        // reuse an idle laptop's tab if already loaded on this origin, else open and load one
        const device = DeviceScreen.of({});
        const existing = ScenarioTab.#idle.get(device.pointer)?.pop();
        const tab =
            existing !== undefined && existing.page.url().startsWith(host.origin)
                ? existing
                : await ScenarioTab.#open("scenarios", device, "paused", host, true, []);
        try {
            if (tab.load === undefined) {
                const url = new URL(OriginPath.scenario, host.origin);
                url.searchParams.set(TIME_PARAMETER, "paused");
                url.searchParams.set(IDLE_PARAMETER, "1");
                const loaded = await tab.page.goto(url.href, { timeout: LOAD_TIME });
                await tab.page.waitForFunction((global) => {
                    const parts: unknown = Reflect.get(globalThis, global);

                    return (
                        typeof parts === "object" &&
                        parts !== null &&
                        Reflect.get(parts, "page") !== undefined
                    );
                }, TEST_GLOBAL);
                tab.load = present(loaded, "the server's answer to the scenario page");
            }

            return await tab.page.evaluate(async (global) => {
                // read the exposed page's scenario listing function
                const parts: unknown = Reflect.get(globalThis, global);
                const pageObject: unknown =
                    typeof parts === "object" && parts !== null
                        ? Reflect.get(parts, "page")
                        : undefined;
                const scenariosFunction: unknown =
                    typeof pageObject === "object" && pageObject !== null
                        ? Reflect.get(pageObject, "scenarios")
                        : undefined;
                if (typeof scenariosFunction !== "function") {
                    return [];
                }
                const listed: unknown = await Reflect.apply(scenariosFunction, pageObject, []);

                return listed;
            }, TEST_GLOBAL);
        } finally {
            // return the loaded tab to the idle pool so the first scenario replaces in place
            if (!tab.page.isClosed()) {
                const idle = ScenarioTab.#idle.get("mouse") ?? [];
                idle.push(tab);
                ScenarioTab.#idle.set("mouse", idle);
            }
        }
    }

    /** Close all idle tabs (or those matching an origin) so rebuilt bundles reload cleanly. */
    static async clear(origin?: string): Promise<void> {
        // drain matching idle tabs and close their browser contexts
        const closing: Promise<void>[] = [];
        for (const [kind, tabs] of ScenarioTab.#idle) {
            const kept: ScenarioTab[] = [];
            for (const tab of tabs) {
                const matches = origin === undefined || tab.page.url().startsWith(origin);
                if (matches) {
                    closing.push(
                        tab.page
                            .context()
                            .close()
                            .catch(() => undefined),
                    );
                } else {
                    kept.push(tab);
                }
            }
            if (kept.length > 0) {
                ScenarioTab.#idle.set(kind, kept);
            } else {
                ScenarioTab.#idle.delete(kind);
            }
        }
        await Promise.all(closing);
    }

    /** Close the scenario and release its tab. */
    async release(scenario: Scenario, frames: readonly StepFrame[] = []): Promise<void> {
        // save any active recordings, always closing the browser afterward
        if (this.recordings.length > 0) {
            try {
                await this.#saveRecordings(scenario, frames);
            } finally {
                await this.page
                    .context()
                    .close()
                    .catch(() => undefined);
            }
        }
        // reuse a clean tab
        else if (this.isReused && this.errors.length === 0 && !this.page.isClosed()) {
            await this.pointer.move(OFF_PAGE);
            await this.#clear();

            // queue it as idle
            const idle = ScenarioTab.#idle.get(this.kind) ?? [];
            idle.push(this);
            ScenarioTab.#idle.set(this.kind, idle);
        }
        // else close its context
        else {
            await this.page
                .context()
                .close()
                .catch(() => undefined);
        }
    }

    /** Save active trace, video, strip and HTML report recordings for the completed scenario. */
    async #saveRecordings(scenario: Scenario, frames: readonly StepFrame[]): Promise<void> {
        // stop and save Playwright trace before closing the context
        const context = this.page.context();
        if (this.recordings.includes("trace.zip")) {
            const tracePath = await Driver.artifactPath(scenario, "trace.zip");
            await context.tracing.stop({ path: tracePath });
            Driver.report(scenario, `trace ${tracePath}`, testHost().clock.now());
        }

        // build contact sheet strip.png from captured step frames
        if (this.recordings.includes("strip.png") && frames.length > 0) {
            const stripPath = await Driver.artifactPath(scenario, "strip.png");
            await writeStrip(frames, stripPath);
            Driver.report(scenario, `strip ${stripPath}`, testHost().clock.now());
        }

        // flush the video by closing page and context, then save and transcode active formats
        let embeddedVideo: { readonly mime: string; readonly bytes: Uint8Array } | undefined;
        if (this.videoDirectory !== undefined) {
            const video = this.page.video();
            try {
                // close page and context so Playwright flushes the WebM file
                if (!this.page.isClosed()) {
                    await this.page.close();
                }
                await context.close();
                if (video === null) {
                    throw new Error("playwright video recording is missing on closed page");
                }

                // save the raw WebM, either directly as an artifact or as a transcode input
                const webmPath = this.recordings.includes("video.webm")
                    ? await Driver.artifactPath(scenario, "video.webm")
                    : join(this.videoDirectory, "recording.webm");
                await video.saveAs(webmPath);
                if (this.recordings.includes("video.webm")) {
                    Driver.report(scenario, `video ${webmPath}`, testHost().clock.now());
                }

                // transcode to MP4 and GIF when asked
                if (this.recordings.includes("video.mp4")) {
                    const mp4Path = await Driver.artifactPath(scenario, "video.mp4");
                    await transcodeVideo(webmPath, mp4Path, "mp4");
                    Driver.report(scenario, `video ${mp4Path}`, testHost().clock.now());
                    if (this.recordings.includes("report.html")) {
                        embeddedVideo = {
                            mime: "video/mp4",
                            bytes: await testHost().files.readFile(mp4Path),
                        };
                    }
                }
                if (this.recordings.includes("video.gif")) {
                    const gifPath = await Driver.artifactPath(scenario, "video.gif");
                    await transcodeVideo(webmPath, gifPath, "gif");
                    Driver.report(scenario, `video ${gifPath}`, testHost().clock.now());
                }
                if (
                    embeddedVideo === undefined &&
                    this.recordings.includes("report.html") &&
                    this.recordings.includes("video.webm")
                ) {
                    embeddedVideo = {
                        mime: "video/webm",
                        bytes: await testHost().files.readFile(webmPath),
                    };
                }
            } finally {
                await testHost().files.remove(this.videoDirectory, {
                    recursive: true,
                    force: true,
                });
            }
        }

        // write self-contained HTML timeline report from captured frames and optional video
        if (this.recordings.includes("report.html") && frames.length > 0) {
            const reportPath = await Driver.artifactPath(scenario, "report.html");
            await testHost().files.writeTextFile(
                reportPath,
                renderReport(scenario.name, frames, embeddedVideo),
            );
            Driver.report(scenario, `report ${reportPath}`, testHost().clock.now());
        }
    }
}

/** Format a concise human-readable label for a scenario step. */
function stepLabel(step: SetStep | Step | SimulationStep): string {
    const [key] = Object.keys(step);
    const serialized = JSON.stringify(step);

    return serialized.length <= 72 ? serialized : `${key ?? "step"} (truncated)`;
}

/** Stitch captured PNG step frames into a single contact-sheet strip.png using ffmpeg. */
async function writeStrip(frames: readonly StepFrame[], outputPath: string): Promise<void> {
    const { files, process } = testHost();
    const directory = await files.makeTemporaryDirectory("destack-strip-");
    try {
        // write numbered PNG frames into the temporary directory
        await Promise.all(
            frames.map((frame, index) =>
                files.writeFile(
                    join(directory, `${String(index).padStart(4, "0")}.png`),
                    frame.screenshot,
                ),
            ),
        );

        // lay out frames horizontally up to 4 columns, wrapping into a compact grid beyond 4
        const columns = Math.min(4, frames.length);
        const rows = Math.ceil(frames.length / columns);
        const filter = `scale=640:-1,tile=${String(columns)}x${String(rows)}:padding=8:margin=8:color=0x16181d`;
        const child = process.spawn(
            [
                "ffmpeg",
                "-y",
                "-framerate",
                "1",
                "-i",
                join(directory, "%04d.png"),
                "-vf",
                filter,
                "-frames:v",
                "1",
                outputPath,
            ],
            { stdout: "ignore", stderr: "pipe" },
        );
        const [code, stderr] = await Promise.all([
            child.exited,
            child.stderr === undefined ? "" : new Response(child.stderr).text(),
        ]);
        if (code !== 0) {
            const detail = stderr.trim();
            throw new Error(
                `ffmpeg failed creating strip '${outputPath}' with code '${String(code)}': ${detail}`,
            );
        }
    } finally {
        await files.remove(directory, { recursive: true, force: true });
    }
}

/** Escape HTML special characters in text nodes and attributes. */
function escapeHtml(value: string): string {
    return value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
}

/** Render a self-contained HTML timeline report for a scenario run. */
function renderReport(
    name: string,
    frames: readonly StepFrame[],
    video: { readonly mime: string; readonly bytes: Uint8Array } | undefined,
): string {
    // encode each step card with its inline PNG data URL and timing
    const cards = frames
        .map((frame) => {
            const dataUrl = `data:image/png;base64,${Buffer.from(frame.screenshot).toString("base64")}`;

            return `<article class="card"><header><span class="step">#${String(frame.step)}</span><code>${escapeHtml(frame.label)}</code><span class="time">${String(frame.durationMs)} ms</span></header><img src="${dataUrl}" alt="step ${String(frame.step)}" /></article>`;
        })
        .join("\n");
    const videoSection =
        video === undefined
            ? ""
            : `<section class="video"><video controls autoplay loop muted playsinline src="data:${video.mime};base64,${Buffer.from(video.bytes).toString("base64")}"></video></section>`;
    const totalMs = frames.reduce((sum, frame) => sum + frame.durationMs, 0);

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(name)} — scenario report</title>
<style>
  :root { color-scheme: dark; font-family: ui-sans-serif, system-ui, sans-serif; }
  body { margin: 0; padding: 24px; background: #0f1115; color: #e6e8ec; }
  h1 { margin: 0 0 6px; font-size: 18px; font-weight: 600; }
  .meta { margin: 0 0 20px; color: #9aa3b2; font-size: 13px; }
  .video { margin-bottom: 24px; }
  .video video { max-width: 100%; border-radius: 8px; border: 1px solid #262b36; background: #000; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(420px, 1fr)); gap: 16px; }
  .card { background: #161922; border: 1px solid #262b36; border-radius: 8px; overflow: hidden; }
  .card header { display: flex; gap: 8px; align-items: center; padding: 10px 12px; border-bottom: 1px solid #262b36; font-size: 12px; }
  .step { background: #262b36; color: #c7d0df; padding: 2px 6px; border-radius: 4px; font-weight: 600; }
  .card code { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #dbe2ee; }
  .time { color: #9aa3b2; font-variant-numeric: tabular-nums; }
  .card img { display: block; width: 100%; height: auto; }
</style>
</head>
<body>
  <h1>${escapeHtml(name)}</h1>
  <p class="meta">${String(frames.length)} steps · ${String(totalMs)} ms</p>
  ${videoSection}
  <main class="grid">${cards}</main>
</body>
</html>\n`;
}

/** Transcode a recorded WebM video into MP4 or GIF using ffmpeg. */
async function transcodeVideo(
    inputPath: string,
    outputPath: string,
    format: "mp4" | "gif",
): Promise<void> {
    // build ffmpeg command for crisp playback
    const command =
        format === "mp4"
            ? [
                  "ffmpeg",
                  "-y",
                  "-i",
                  inputPath,
                  "-c:v",
                  "libx264",
                  "-pix_fmt",
                  "yuv420p",
                  "-movflags",
                  "+faststart",
                  outputPath,
              ]
            : [
                  "ffmpeg",
                  "-y",
                  "-i",
                  inputPath,
                  "-vf",
                  "fps=15,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse",
                  outputPath,
              ];

    // run ffmpeg through the host environment, failing loudly if missing or if transcoding fails
    const child = testHost().process.spawn(command, {
        stdout: "ignore",
        stderr: "pipe",
    });
    const [code, stderr] = await Promise.all([
        child.exited,
        child.stderr === undefined ? "" : new Response(child.stderr).text(),
    ]);
    if (code !== 0) {
        const detail = stderr.trim();
        throw new Error(
            `ffmpeg failed converting '${inputPath}' to '${format}' with code '${String(code)}': ${detail}`,
        );
    }
}
