import { defineScenario } from "@destack/scenario";
import { Label } from "../label/index.ts";
import { RadioGroup, RadioGroupIndicator, RadioGroupItem } from "./radio-group.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The density choices of a list. */
export const radioGroupListDensity = defineScenario({
    of: RadioGroup,
    name: "listDensity",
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

/** Check radios with the arrow keys. */
export const radioGroupCheckWithArrowKeys = defineScenario({
    of: RadioGroup,
    interaction: viewInteraction,
    name: "checkWithArrowKeys",
    from: radioGroupListDensity,
    parameters: {},
    when: [
        {
            focus: { role: "radio", name: "Regular" },
            then: [
                { focused: {}, is: "Regular" },
                { name: { role: "radio", checked: true }, is: "Regular" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Compact" },
                { name: { role: "radio", checked: true }, is: "Compact" },
            ],
        },
        {
            press: "ArrowUp",
            then: [
                { focused: {}, is: "Regular" },
                { name: { role: "radio", checked: true }, is: "Regular" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Compact" },
                { name: { role: "radio", checked: true }, is: "Compact" },
            ],
        },
    ],
});
