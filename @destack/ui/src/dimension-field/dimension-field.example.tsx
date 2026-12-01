import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { DimensionField } from "./dimension-field.tsx";

/** A sidebar's width, in the root's font size. */
export const dimensionFieldDefault = defineScenario({
    of: DimensionField,
    name: "default",
    description: t`A sidebar's width, its number and its unit.`,
    render: (properties) => <DimensionField {...properties} />,
    when: [{ set: { defaultValue: { value: 18, unit: "rem" }, "aria-label": "Width" } }],
});
