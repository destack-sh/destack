import { BrowserSimulation } from "@destack/environment/browser/simulation";
import {
    type SimulatedTelemetry,
    type Simulation,
    SimulationStep,
} from "@destack/environment/simulation";
import type { Driver } from "@destack/test/scenario";
import type { Clock } from "@destack/environment";
import { Reference, Scenario, type SetStep } from "@destack/scenario";
import type { Globals } from "../scenario/interaction.ts";
import type { JsonValue } from "@destack/schema";
import type { JSX } from "@solidjs/web";
import { Stage } from "../preview/stage.ts";
import { PREVIEW_ADDRESS } from "../declare/context.ts";
import { type Locator, Observation, Step, viewInteraction } from "../scenario/index.ts";
import { stubPopovers } from "./dom.ts";

/** The node the driver's tab runs as in its world. */
const TAB_NODE = "tab";

/** A driver that plays UI scenarios in the test DOM in process. */
export class ViewDriver implements Driver<Step | SimulationStep, Observation> {
    /** The interaction the driver speaks. */
    static readonly interaction = viewInteraction;
    /** The settings of the worlds: none change a view's numbers. */
    static readonly configuration = {};
    /** Reach a scenario's start by replaying its `from`'s steps on the page, its world. */
    static readonly from = "replay";
    /** Render a scenario's `render`, which plays scenarios without an interaction. */
    static readonly isRendering = true;
    /** Play one scenario at a time, as each mounts into the one shared document. */
    static readonly isConcurrent = false;
    /** Leave host processes off its worlds' network. */
    static readonly isBridged = false;
    /** The observations it saves to files, by file name: on request, and all as a step fails. */
    static readonly files = { "markup.html": { markup: {} } };

    /** The element holding the rendered declaration. */
    readonly container: HTMLElement;
    /** The clock of the driver's tab. */
    readonly clock: Clock;
    /** The world the tab runs in. */
    readonly #simulation: Simulation;
    /** The stage the scenario plays on. */
    readonly #stage: Stage;
    /** The unmounting of the declaration and the container, last mounted first. */
    readonly #mounted: DisposableStack;
    /** The outputs the steps and observations name, the preview's space as `space`. */
    readonly #bound = new Map([["space", [{ address: PREVIEW_ADDRESS }]]]);

    /** Create a driver over a declaration rendered into a container. */
    private constructor(
        container: HTMLElement,
        clock: Clock,
        simulation: Simulation,
        stage: Stage,
        mounted: DisposableStack,
    ) {
        // set the driver's fields
        this.container = container;
        this.clock = clock;
        this.#simulation = simulation;
        this.#stage = stage;
        this.#mounted = mounted;
    }

    /** Render a scenario's declaration in a tab of a world, replaying its start's other steps. */
    static async start(
        scenario: Scenario<unknown, Step | SimulationStep, Observation, Globals, JSX.Element>,
        simulation: Simulation,
    ): Promise<ViewDriver> {
        // mount into the document until the driver is disposed
        stubPopovers();
        const mounted = new DisposableStack();
        const container = document.createElement("div");
        document.body.append(container);
        mounted.defer(() => container.remove());

        // render the declaration with its start's properties in the world's tab, waiting on its time
        const tab = new BrowserSimulation(simulation).environment(TAB_NODE);
        const properties = scenario.from === undefined ? {} : Scenario.properties(scenario.from);
        const wait = async <Value>(result: Promise<Value>) => simulation.wait(result);
        const stage = Stage.render(container, scenario, properties, tab, wait);
        mounted.defer(() => stage.dispose());
        const driver = new ViewDriver(container, tab.clock, simulation, stage, mounted);

        // take the start's steps that are no properties
        for (const step of Scenario.start(scenario)) {
            if (!("set" in Object(step))) {
                await driver.act(step);
            }
        }

        return driver;
    }

    /** Unmount the declaration and remove its container. */
    async [Symbol.asyncDispose](): Promise<void> {
        this.#mounted.dispose();
    }

    /** Take one step: a person's on the page, or a fault in the world. */
    async act(step: SetStep | Step | SimulationStep): Promise<void> {
        // take a world's fault in the simulation, else the step on the page, failing with the world
        if (SimulationStep.is(step) && !("wait" in step)) {
            await this.#simulation.take(step);
        } else {
            const input = Step.safeParse(step);
            const bound = input.success ? Step.parse(this.#bind(input.data)) : step;
            await Promise.race([this.#stage.act(bound), this.#simulation.scheduler.failed]);
        }
    }

    /** Read the fingerprint of everything the world did so far. */
    fingerprint(): number {
        return this.#simulation.fingerprint;
    }

    /** The telemetry the world records. */
    get telemetry(): SimulatedTelemetry {
        return this.#simulation.telemetry;
    }

    /** Read one observation. */
    observe(observation: Observation): JsonValue {
        return this.#stage.screen.observe(Observation.parse(this.#bind(observation)));
    }

    /** Resolve a value's references to the outputs, a person as their handle. */
    #bind(value: unknown): unknown {
        return Reference.bind(value, this.#bound, (person) => `@${person}`);
    }

    /** Find the one element a locator matches. */
    locate(locator: Locator): HTMLElement {
        return this.#stage.screen.locate(locator);
    }
}
