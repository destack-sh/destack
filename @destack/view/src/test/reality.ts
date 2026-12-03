import type { Clock } from "@destack/environment";
import type {
    SimulatedTelemetry,
    Simulation,
    SimulationStep,
} from "@destack/environment/simulation";
import type { Scenario, SetStep } from "@destack/package/declare";
import type { JsonValue } from "@destack/schema";
import { Driver, inject } from "@destack/test";
import { testHost } from "@destack/test/host";
import { SHOW_VARIABLE } from "@destack/test/plan";
import type { JSX } from "@solidjs/web";
import { type Browser, type BrowserContext, chromium } from "playwright";
import { OpenPath, ViewAddress } from "../declare/address.ts";
import { View } from "../declare/view.ts";
import { SCREEN } from "../example/screen.ts";
import {
    type Globals,
    type Observation,
    type Reality,
    Step,
    viewInteraction,
    World,
} from "../scenario/index.ts";
import { openPointer } from "./pointer.ts";
import { BrowserScreen, VIEWPORT } from "./screen.ts";

/** The values a run's setup provides to its tests. */
declare module "vitest" {
    /** The values a run provides to its tests. */
    export interface ProvidedContext {
        /** The Chromium, the universe and the signed-in person of a run in reality. */
        reality: Reality & {
            /** The endpoint of the run's Chromium. */
            readonly endpoint: string;
            /** The script every page runs first, which exposes its screen. */
            readonly script: string;
            /** The cookies and storage of the person signed in. */
            readonly storage: Awaited<ReturnType<BrowserContext["storageState"]>>;
        };
    }
}

/** A driver that plays view scenarios in a real universe, signed in as a person. */
export class RealityViewDriver implements Driver<Step, Observation> {
    /** The interaction the driver speaks. */
    static readonly interaction = viewInteraction;
    /** The settings of the worlds: none change a view's numbers. */
    static readonly configuration = {};
    /** Reach a scenario's start by replaying its `from`'s steps on the page. */
    static readonly from = "replay";
    /** The observations saved when a step fails, by file name. */
    static readonly failure = {
        "markup.html": { markup: {} },
        "screenshot.png": { screenshot: {} },
    };

    /** The clock of the run's world, which the universe does not follow. */
    readonly clock: Clock;
    /** The run's world, which only counts here. */
    readonly #simulation: Simulation;
    /** The screen of the page the view opens in. */
    readonly #screen: BrowserScreen;
    /** The driver's connection to the run's Chromium. */
    readonly #browser: Browser;

    /** Create a driver of a page in the universe. */
    private constructor(screen: BrowserScreen, browser: Browser, simulation: Simulation) {
        // set the page's screen and the run's world
        this.clock = simulation.clock;
        this.#simulation = simulation;
        this.#screen = screen;
        this.#browser = browser;
    }

    /** Open the scenario's view in the person's space, signed in, its time real. */
    static async start(
        scenario: Scenario<unknown, Step | SimulationStep, Observation, Globals, JSX.Element>,
        simulation: Simulation,
    ): Promise<RealityViewDriver> {
        // refuse a scenario of anything but a view, which alone has a page in a universe
        const { clock } = testHost();
        const opened = clock.now();
        if (!(scenario.of instanceof View)) {
            throw new TypeError(`'${scenario.name}' is invalid in reality: not of a view`);
        }

        // open a page signed in as the run's person, which exposes its screen first
        const reality = inject("reality");
        const browser = await chromium.connect(reality.endpoint);
        const kind = scenario.globals?.pointer ?? "mouse";
        const context = await browser.newContext({
            viewport: VIEWPORT,
            hasTouch: kind === "touch",
            storageState: reality.storage,
        });
        await context.addInitScript({ content: reality.script });
        const page = await context.newPage();
        const errors = BrowserScreen.collect(page, scenario.name);
        const pointer = await openPointer(kind, context, page);

        // open the view at the universe, which sends the page on to its installation's origin
        const view = scenario.of.categories.includes("main") ? {} : { view: scenario.of.name };
        const address = ViewAddress.of({
            space: reality.space,
            installation: reality.installation,
            ...view,
            path: "/",
        });
        await page.goto(`${reality.universe}${OpenPath.of(address)}`);
        await page.waitForFunction((exposed) => exposed in globalThis, SCREEN);
        Driver.report(scenario, "page", opened);

        // let the page settle, refusing one that loads again while the scenario plays
        const screen = new BrowserScreen(
            page,
            "real",
            pointer,
            errors,
            new World({ address: reality.space }),
        );
        await screen.settle();
        screen.requireClean();
        page.on("load", () => screen.fail("it loaded again while the scenario played"));

        return new RealityViewDriver(screen, browser, simulation);
    }

    /** Close the page and its connection to the run's Chromium, keeping a shown page open. */
    async [Symbol.asyncDispose](): Promise<void> {
        if (testHost().process.variables[SHOW_VARIABLE] !== "1") {
            await this.#browser.close();
        }
    }

    /** Take one step with real input, or let real time pass. */
    async act(step: SetStep | Step | SimulationStep): Promise<void> {
        // let real time pass, then let the page settle
        if ("wait" in step) {
            await this.#screen.page.waitForTimeout(step.wait);
            await this.#screen.settle();
            this.#screen.requireClean();

            return;
        }

        // send a person's input, refusing calls, properties and faults, which a universe takes from no test
        const input = Step.safeParse(step);
        if (!input.success) {
            throw new TypeError(`reality takes no '${Object.keys(step).join(", ")}' step`);
        }
        await this.#screen.act(input.data);
    }

    /** Read one observation from the page. */
    async observe(observation: Observation): Promise<JsonValue> {
        return await this.#screen.observe(observation);
    }

    /** Read the fingerprint of the run's world. */
    fingerprint(): number {
        return this.#simulation.fingerprint;
    }

    /** The telemetry of the run's world. */
    get telemetry(): SimulatedTelemetry {
        return this.#simulation.telemetry;
    }
}
