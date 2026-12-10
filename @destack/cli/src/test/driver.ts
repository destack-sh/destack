import type { Simulation } from "@destack/environment/simulation";
import type { Scenario, SetStep } from "@destack/scenario";
import { type JsonValue, present, schema } from "@destack/schema";
import type { Driver } from "@destack/test/scenario";
import {
    terminalInteraction,
    type TerminalObservation,
    type TerminalStep,
} from "../scenario/interaction.ts";
import { TestCli } from "./cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/object";
import * as scenarios from "@destack/machine/scenario";

/** A driver that plays terminal scenarios as command lines on the owner's home computer. */
export class TerminalDriver implements Driver<TerminalStep, TerminalObservation> {
    /** The interaction the driver plays. */
    static readonly interaction = terminalInteraction;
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

    /** The terminal on the owner's home computer. */
    readonly #terminal: TestCli;
    /** What the last command line printed. */
    #output = "";

    /** Take an opened terminal. */
    constructor(terminal: TestCli) {
        this.#terminal = terminal;
    }

    // TODO #Architecture: start in the given world once fixture worlds are scenarios, which images then cover
    /** Open a terminal on the owner's home computer. */
    static async start(_scenario: Scenario): Promise<TerminalDriver> {
        const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });

        return new TerminalDriver(await TestCli.open(await world.computer(HOME), world.owner));
    }

    /** The simulation the world runs on. */
    get simulation(): Simulation {
        return this.#terminal.computer.world.simulation;
    }

    /** Run a command line until it ends, refusing one that fails. */
    async act(step: SetStep | TerminalStep): Promise<void> {
        // refuse the set step, as a terminal world has no properties
        if ("set" in step) {
            throw new TypeError("a terminal world takes no properties");
        }

        // run the command line, refusing a failure with what it printed
        const input = step.input === undefined ? {} : { stdin: step.input };
        const printed = await this.#terminal.printed(step.run, input);
        if (printed.code !== 0) {
            throw new TypeError(
                `'${step.run.join(" ")}' exited ${printed.code}: '${printed.error}'`,
            );
        }
        this.#output = printed.output;
    }

    /** Read a field of what the last command printed, of each item sorted for a list. */
    observe(observation: TerminalObservation): JsonValue {
        // parse the output, then read the field of the object or of each item
        const printed = schema.json().parse(JSON.parse(this.#output));
        const field = (value: JsonValue) =>
            present(
                schema.record(schema.string(), schema.json()).parse(value)[observation.field],
                `the printed field ${observation.field}`,
            );

        return Array.isArray(printed)
            ? printed
                  .map(field)
                  .toSorted((left, right) =>
                      JSON.stringify(left).localeCompare(JSON.stringify(right)),
                  )
            : field(printed);
    }

    /** Read the fingerprint of everything the world did so far. */
    fingerprint(): number {
        return this.#terminal.computer.world.simulation.fingerprint;
    }

    /** Close the terminal's device, then its world. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#terminal.device[Symbol.asyncDispose]();
        await this.#terminal.computer.world[Symbol.asyncDispose]();
    }
}
