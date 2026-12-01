import { defineInteraction, Interaction } from "@destack/package/declare";
import { simulationInteraction } from "@destack/environment/simulation/step";
import { objectInteraction } from "@destack/object";
import { schema } from "@destack/schema";
import { Observation } from "./observation.ts";
import { Step } from "./step.ts";

/** The globals a host renders UI scenarios with. */
export const Globals = schema.object({
    /** The theme settings by name, such as `appearance: "dark"`. */
    theme: schema.record(schema.string().min(1), schema.json()).exactOptional(),
    /** The language and region, such as `ar-EG`, the source language when absent. */
    locale: schema.string().min(1).exactOptional(),
    /** The text direction, the locale's own when absent. */
    direction: schema.enum(["ltr", "rtl"]).exactOptional(),
    /** The container width in CSS pixels, the host's own when absent. */
    width: schema.number().int().positive().exactOptional(),
    /** What points at the scenario, a mouse when absent. */
    pointer: schema.enum(["mouse", "pen", "touch"]).exactOptional(),
});
/** The globals a host renders UI scenarios with. */
export type Globals = schema.Infer<typeof Globals>;

/** The input interaction: a person's steps on a page. */
const inputInteraction = defineInteraction<Step, Observation, Globals>({
    name: "input",
    step: Step,
    observation: Observation,
    globals: Globals,
});

/** The UI interaction: a person's input on a page, object calls and the simulation's steps. */
export const viewInteraction = Interaction.union("ui", [
    inputInteraction,
    objectInteraction,
    simulationInteraction,
]);
