import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { ToggleGroup, ToggleGroupItem } from "./toggle-group.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The alignment of a paragraph as a single toggle group. */
export const toggleGroupParagraphAlignment = defineScenario({
    of: ToggleGroup,
    name: "paragraphAlignment",
    description: t`The alignment of a paragraph as a single toggle group.`,
    render: (properties) => (
        <ToggleGroup {...properties}>
            <ToggleGroupItem value="left">Left</ToggleGroupItem>
            <ToggleGroupItem value="center">Center</ToggleGroupItem>
            <ToggleGroupItem value="right">Right</ToggleGroupItem>
        </ToggleGroup>
    ),
    when: [
        {
            set: {
                defaultValue: "left",
                variant: "outline",
                "aria-label": "Alignment",
            },
        },
    ],
});

/** The alignment of a paragraph with none chosen yet and right alignment unavailable. */
export const toggleGroupUnaligned = defineScenario({
    of: ToggleGroup,
    name: "unaligned",
    description: t`The alignment of a paragraph with none chosen yet and right alignment unavailable.`,
    render: (properties) => (
        <ToggleGroup {...properties}>
            <ToggleGroupItem value="left">Left</ToggleGroupItem>
            <ToggleGroupItem value="center">Center</ToggleGroupItem>
            <ToggleGroupItem value="right" disabled>
                Right
            </ToggleGroupItem>
            <ToggleGroupItem value="justify">Justify</ToggleGroupItem>
        </ToggleGroup>
    ),
    when: [
        {
            set: {
                "aria-label": "Alignment",
            },
        },
    ],
});

/** A size picker as a segmented track, its chosen segment raised. */
export const toggleGroupSegmented = defineScenario({
    of: ToggleGroup,
    name: "segmented",
    description: t`A size picker as a segmented track, its chosen segment raised.`,
    render: (properties) => (
        <ToggleGroup {...properties}>
            <ToggleGroupItem value="sm">Small</ToggleGroupItem>
            <ToggleGroupItem value="default">Default</ToggleGroupItem>
            <ToggleGroupItem value="lg">Large</ToggleGroupItem>
        </ToggleGroup>
    ),
    when: [
        {
            set: {
                defaultValue: "default",
                variant: "segmented",
                "aria-label": "Size",
            },
        },
    ],
});

/** Move through a toggle group with the arrow keys. */
export const toggleGroupMoveWithArrowKeys = defineScenario({
    of: ToggleGroup,
    interaction: viewInteraction,
    name: "moveWithArrowKeys",
    description: t`Move the focus between a toggle group's items with arrow keys, Home and End, wrapping.`,
    from: toggleGroupUnaligned,
    parameters: {},
    when: [
        {
            focus: { role: "radio", name: "Left" },
            then: [
                { focused: {}, is: "Left" },
                { name: { css: "[tabindex='0']" }, is: "Left" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Center" },
                { name: { css: "[tabindex='0']" }, is: "Center" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Justify" },
                { name: { css: "[tabindex='0']" }, is: "Justify" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Left" },
                { name: { css: "[tabindex='0']" }, is: "Left" },
            ],
        },
        {
            press: "ArrowLeft",
            then: [
                { focused: {}, is: "Justify" },
                { name: { css: "[tabindex='0']" }, is: "Justify" },
            ],
        },
        {
            press: "End",
            then: [
                { focused: {}, is: "Justify" },
                { name: { css: "[tabindex='0']" }, is: "Justify" },
            ],
        },
        {
            press: "Home",
            then: [
                { focused: {}, is: "Left" },
                { name: { css: "[tabindex='0']" }, is: "Left" },
            ],
        },
    ],
});
