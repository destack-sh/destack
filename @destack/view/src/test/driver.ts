import { type Simulation, SimulationStep } from "@destack/environment/simulation";
import type { Driver } from "@destack/test/scenario";
import { Reference, Scenario, type SetStep } from "@destack/scenario";
import type { Globals } from "../scenario/interaction.ts";
import { type JsonValue, present } from "@destack/schema";
import type { JSX } from "@solidjs/web";
import { SyntheticScreen } from "../scenario/page/page.ts";
import { SCENARIO_ADDRESS } from "../declare/context.ts";
import {
    LAYOUT_OBSERVATIONS,
    type Locator,
    Observation,
    Step,
    viewInteraction,
} from "../scenario/index.ts";
import { testTab } from "./browser.ts";
import { stubPopovers } from "./dom.ts";
import { TEST_DECLARED } from "./declared.tsx";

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
    /** The simulation the tab's world runs on. */
    readonly simulation: Simulation;
    /** The synthetic screen the scenario plays on. */
    readonly #synthetic: SyntheticScreen;
    /** The unmounting of the declaration and the container, last mounted first. */
    readonly #mounted: DisposableStack;
    /** The outputs the steps and observations name, the memory space as `space`. */
    readonly #bound = new Map([["space", [{ address: SCENARIO_ADDRESS }]]]);

    /** Create a driver over a declaration rendered into a container. */
    private constructor(
        container: HTMLElement,
        simulation: Simulation,
        synthetic: SyntheticScreen,
        mounted: DisposableStack,
    ) {
        // set the driver's fields
        this.container = container;
        this.simulation = simulation;
        this.#synthetic = synthetic;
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
        const tab = testTab(simulation);
        const properties = scenario.from === undefined ? {} : Scenario.properties(scenario.from);
        const wait = async <Value>(result: Promise<Value>) => simulation.wait(result);
        const synthetic = SyntheticScreen.render(container, scenario, properties, tab, wait, {
            declared: TEST_DECLARED,
        });
        mounted.defer(() => synthetic.dispose());
        const driver = new ViewDriver(container, simulation, synthetic, mounted);

        // take the start's steps that are no properties
        for (const step of Scenario.start(scenario)) {
            if (!("set" in Object(step))) {
                await driver.act(step);
            }
        }

        // refuse a declaration that renders nothing once idle
        await synthetic.screen.settle();
        const frame = present(
            container.querySelector("[data-slot=scenario]"),
            "the frame of the scenario",
        );
        if (frame.childElementCount === 0 && frame.textContent.trim() === "") {
            throw new TypeError(
                `scenario '${scenario.name}' is invalid: it renders nothing once idle`,
            );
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
            await this.simulation.take(step);
        } else {
            const input = Step.safeParse(step);
            const bound = input.success ? Step.parse(this.#bind(input.data)) : step;
            await Promise.race([this.#synthetic.act(bound), this.simulation.scheduler.failed]);
        }
    }

    /** Read the fingerprint of everything the world did so far. */
    fingerprint(): number {
        return this.simulation.fingerprint;
    }

    /** Read one observation. */
    observe(observation: Observation): JsonValue {
        // refuse layout reads
        const layout = LAYOUT_OBSERVATIONS.find((key) => key in observation);
        if (layout !== undefined) {
            throw new TypeError(
                `observation '${layout}' is invalid: only .browser.scenario.tsx files lay out the page`,
            );
        }

        return this.#synthetic.screen.observe(Observation.parse(this.#bind(observation)));
    }

    /** Resolve a value's references to the outputs, a person as their handle. */
    #bind(value: unknown): unknown {
        return Reference.bind(value, this.#bound, (person) => `@${person}`);
    }

    /** Find the one element a locator matches. */
    locate(locator: Locator): HTMLElement {
        return this.#synthetic.screen.locate(locator);
    }
}
