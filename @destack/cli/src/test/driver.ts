import type { Scenario, SetStep } from "@destack/scenario";
import type { Clock } from "@destack/environment";
import type { SimulatedTelemetry } from "@destack/environment/simulation";
import { type JsonValue, present, schema } from "@destack/schema";
import type { Driver } from "@destack/test/scenario";
import {
    terminalInteraction,
    type TerminalObservation,
    type TerminalStep,
} from "../scenario/interaction.ts";
import { TerminalFixture } from "./terminal.ts";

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
    readonly #terminal: TerminalFixture;
    /** What the last command line printed. */
    #output = "";

    /** Take an opened terminal. */
    constructor(terminal: TerminalFixture) {
        this.#terminal = terminal;
    }

    /** The world's clock. */
    get clock(): Clock {
        return this.#terminal.computer.clock;
    }

    /** The telemetry the world records. */
    get telemetry(): SimulatedTelemetry {
        return this.#terminal.computer.world.simulation.telemetry;
    }

    // TODO #Architecture: start in the given world once fixture worlds are scenarios, which images then cover
    /** Open a terminal on the owner's home computer. */
    static async start(_scenario: Scenario): Promise<TerminalDriver> {
        return new TerminalDriver(await TerminalFixture.open());
    }

    /** Run a command line until it ends, refusing one that fails. */
    async act(step: SetStep | TerminalStep): Promise<void> {
        // refuse the set step, as a terminal world has no properties
        if ("set" in step) {
            throw new TypeError("a terminal world takes no properties");
        }

        // run the command line, refusing a failure with what it printed
        const input = step.input === undefined ? {} : { stdin: step.input };
        const printed = await this.#terminal.printed(step.execute, input);
        if (printed.code !== 0) {
            throw new TypeError(
                `'${step.execute.join(" ")}' exited ${printed.code}: '${printed.error}'`,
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

    /** Close the terminal's computer. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#terminal[Symbol.asyncDispose]();
    }
}
