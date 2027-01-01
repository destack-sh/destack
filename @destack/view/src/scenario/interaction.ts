import { defineInteraction, Interaction } from "@destack/scenario";
import { simulationInteraction } from "@destack/environment/simulation/step";
import { MEMBERSHIPS } from "@destack/account/object";
import { objectInteraction } from "@destack/object";
import { schema } from "@destack/schema";
import { Density, Device, Orientation, Pointer } from "./device.ts";
import { Observation } from "./observation.ts";
import { Step } from "./step.ts";

/** The person's membership in the organization of the space, which reads the space. */
export const ScenarioMembership = schema.enum(MEMBERSHIPS).extract(["owner", "admin", "member"]);
/** The person's membership in the organization of the space, which reads the space. */
export type ScenarioMembership = schema.Infer<typeof ScenarioMembership>;

/** How a host shows UI scenarios: their theme, locale, direction and device. */
const DisplayGlobals = schema.object({
    /**
     * The theme settings by name, such as `appearance: "dark"`.
     */
    theme: schema.record(schema.string().min(1), schema.json()).exactOptional(),
    /** The language and region, such as `ar-EG`, over the person's own. */
    locale: schema.string().min(1).exactOptional(),
    /** The text direction, the locale's own when absent. */
    direction: schema.enum(["ltr", "rtl"]).exactOptional(),
    /** The device around it: its window's size, what points at it and its screen's edges. */
    device: Device.exactOptional(),
    /** The way the person holds the device, upright for phones and tablets when absent. */
    orientation: Orientation.exactOptional(),
    /** The width of the window and the container in CSS pixels, the device's when absent. */
    width: schema.number().int().positive().exactOptional(),
    /** The pixels a screenshot of it has, one for each CSS pixel when absent. */
    density: Density.exactOptional(),
    /** What points at the scenario, as at its device when absent. */
    pointer: Pointer.exactOptional(),
    /** How run steps run actions, by their control when absent. */
    action: schema.enum(["key", "control", "palette", "call"]).exactOptional(),
    /**
     * The person's membership in the organization of the space, their own space when absent.
     *
     * The memory space does not limit Home to its grant.
     */
    membership: ScenarioMembership.exactOptional(),
});
/** The input interaction: a person's steps on a page, as a host shows it. */
const inputInteraction = defineInteraction<Step, Observation, schema.Infer<typeof DisplayGlobals>>({
    name: "input",
    step: Step,
    observation: Observation,
    globals: DisplayGlobals,
});

/** The UI interaction: a person's input on a page, object calls and the simulation's steps. */
export const viewInteraction = Interaction.union("ui", [
    inputInteraction,
    objectInteraction,
    simulationInteraction,
]);

/** The globals of UI scenarios: how a host shows them, and the world they play in. */
export const Globals = viewInteraction.globals;
/** The globals of UI scenarios: how a host shows them, and the world they play in. */
export type Globals = schema.Infer<typeof Globals>;
