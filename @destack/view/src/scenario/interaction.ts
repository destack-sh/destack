import { defineInteraction, Interaction } from "@destack/scenario";
import { simulationInteraction } from "@destack/environment/simulation/step";
import { objectInteraction } from "@destack/object";
import { schema } from "@destack/schema";
import { Observation, ScreenObservation } from "./observation.ts";
import { Step } from "./step.ts";

/** How a host shows UI scenarios: their theme, locale, direction, width and pointer. */
const DisplayGlobals = schema.object({
    /**
     * The theme settings by name, such as `appearance: "dark"`.
     */
    theme: schema.record(schema.string().min(1), schema.json()).exactOptional(),
    /** The language and region, such as `ar-EG`, over the person's own. */
    locale: schema.string().min(1).exactOptional(),
    /** The text direction, the locale's own when absent. */
    direction: schema.enum(["ltr", "rtl"]).exactOptional(),
    /** The container width in CSS pixels, the host's own when absent. */
    width: schema.number().int().positive().exactOptional(),
    /** What points at the scenario, a mouse when absent. */
    pointer: schema.enum(["mouse", "pen", "touch"]).exactOptional(),
    /** How run steps run actions, by their control when absent. */
    action: schema.enum(["key", "control", "palette", "call"]).exactOptional(),
});
/** The input interaction: a person's steps on a page, as a host shows it. */
const inputInteraction = defineInteraction<Step, Observation, schema.Infer<typeof DisplayGlobals>>({
    name: "input",
    step: Step,
    observation: Observation,
    globals: DisplayGlobals,
    runtime: "any",
});

/** The input interaction on a laid-out page: a person's steps, and where elements sit. */
const layoutInputInteraction = defineInteraction<
    Step,
    ScreenObservation,
    schema.Infer<typeof DisplayGlobals>
>({
    name: "input",
    step: Step,
    observation: ScreenObservation,
    globals: DisplayGlobals,
    runtime: "browser",
});

/** The UI interaction: a person's input on a page, object calls and the simulation's steps. */
export const viewInteraction = Interaction.union("ui", [
    inputInteraction,
    objectInteraction,
    simulationInteraction,
]);

/** The UI interaction on a laid-out page, reading where elements sit, run in a browser alone. */
export const layoutInteraction = Interaction.union("ui", [
    layoutInputInteraction,
    objectInteraction,
    simulationInteraction,
]);

/** The globals of UI scenarios: how a host shows them, and the world they play in. */
export const Globals = viewInteraction.globals;
/** The globals of UI scenarios: how a host shows them, and the world they play in. */
export type Globals = schema.Infer<typeof Globals>;
