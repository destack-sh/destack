import { defineScenario } from "@destack/scenario";
import { DimensionField } from "./dimension-field.tsx";

/** A sidebar's width, in the root's font size. */
export const dimensionFieldDefault = defineScenario({
    of: DimensionField,
    name: "default",
    render: (properties) => <DimensionField {...properties} />,
    when: [{ set: { defaultValue: { value: 18, unit: "rem" }, "aria-label": "Width" } }],
});
