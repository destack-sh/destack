import { Reference } from "@destack/package/declare";
import type { JsonValue } from "@destack/schema";
import { Observation } from "./observation.ts";
import { Step } from "./step.ts";

/** The world a view's scenarios play in: the outputs its steps name, such as `$space.address`. */
export class World {
    /** The outputs the world binds, by name. */
    readonly #outputs: ReadonlyMap<string, readonly JsonValue[]>;

    /** Create the world of a space, bound as `space`. */
    constructor(space: { readonly address: string }) {
        this.#outputs = new Map([["space", [{ address: space.address }]]]);
    }

    /** Bind a person's step to the world's outputs. */
    step(step: Step): Step {
        return Step.parse(this.#bind(step));
    }

    /** Bind an observation to the world's outputs. */
    observation(observation: Observation): Observation {
        return Observation.parse(this.#bind(observation));
    }

    /** Bind a value's references, keeping a handle such as `@ada`, which a page shows as text. */
    #bind(value: unknown): unknown {
        return Reference.bind(value, this.#outputs, (person) => `@${person}`);
    }
}
