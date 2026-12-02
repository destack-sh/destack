import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { Label } from "../label/index.ts";
import { RadioGroup, RadioGroupIndicator, RadioGroupItem } from "./radio-group.tsx";

/** The density choices of a list. */
export const radioGroupListDensity = defineScenario({
    of: RadioGroup,
    name: "listDensity",
    description: t`The density choices of a list.`,
    render: (properties) => (
        <RadioGroup {...properties}>
            <Label>
                <RadioGroupItem value="compact" /> Compact
            </Label>
            <Label>
                <RadioGroupItem value="regular" /> Regular
            </Label>
        </RadioGroup>
    ),
    when: [
        {
            set: {
                name: "density",
                "aria-label": "Density",
                defaultValue: "regular",
            },
        },
    ],
});

/** The density choices of a list, the spacious radio set on its own. */
export const radioGroupItemDefault = defineScenario({
    of: RadioGroupItem,
    name: "default",
    description: t`The density choices of a list, the spacious radio set on its own.`,
    render: (properties) => (
        <RadioGroup name="density" aria-label="Density" defaultValue="regular">
            <Label>
                <RadioGroupItem value="regular" /> Regular
            </Label>
            <Label>
                <RadioGroupItem value="spacious" {...properties} /> Spacious
            </Label>
        </RadioGroup>
    ),
    when: [{ set: { disabled: true } }],
});

/** The density choices composed from each radio and its indicator. */
export const radioGroupListDensityComposed = defineScenario({
    of: RadioGroup,
    name: "listDensityComposed",
    description: t`The density choices composed from each radio and its indicator.`,
    render: (properties) => (
        <RadioGroup {...properties}>
            <Label>
                <RadioGroupItem value="compact">
                    <RadioGroupIndicator />
                </RadioGroupItem>{" "}
                Compact
            </Label>
            <Label>
                <RadioGroupItem value="regular">
                    <RadioGroupIndicator />
                </RadioGroupItem>{" "}
                Regular
            </Label>
        </RadioGroup>
    ),
    when: [
        {
            set: {
                name: "density",
                "aria-label": "Density",
                defaultValue: "regular",
            },
        },
    ],
});
