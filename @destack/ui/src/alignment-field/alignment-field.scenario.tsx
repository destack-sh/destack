import { defineScenario } from "@destack/scenario";
import { AlignmentField } from "./alignment-field.tsx";

/** A grid that places a box's children at its top start. */
export const alignmentFieldDefault = defineScenario({
    of: AlignmentField,
    name: "default",
    render: (properties) => (
        <AlignmentField
            {...properties}
            aria-label="Alignment"
            defaultValue={{ x: "start", y: "start" }}
        />
    ),
});

/** A grid with none of its places chosen, as for children spaced apart. */
export const alignmentFieldNone = defineScenario({
    of: AlignmentField,
    name: "none",
    render: (properties) => <AlignmentField {...properties} aria-label="Alignment" />,
});

/** A grid that takes no choice now, its center chosen. */
export const alignmentFieldDisabled = defineScenario({
    of: AlignmentField,
    name: "disabled",
    render: (properties) => (
        <AlignmentField
            {...properties}
            aria-label="Alignment"
            defaultValue={{ x: "center", y: "center" }}
        />
    ),
    when: [{ set: { disabled: true } }],
});
