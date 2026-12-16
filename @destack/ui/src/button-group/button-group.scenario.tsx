import { defineScenario } from "@destack/scenario";
import { Icon } from "@destack/ui/icon";
import { Button } from "../button/index.ts";
import { ButtonGroup, ButtonGroupSeparator } from "./button-group.tsx";

/** A note's split save button: save, and a menu button for the other ways to save. */
export const buttonGroupSplitSave = defineScenario({
    of: ButtonGroup,
    name: "splitSave",
    render: (properties) => (
        <ButtonGroup {...properties}>
            <Button>Save</Button>
            <ButtonGroupSeparator />
            <Button isIconOnly aria-label="More ways to save">
                <Icon icon="chevron-down" />
            </Button>
        </ButtonGroup>
    ),
    when: [
        {
            set: {
                "aria-label": "Save",
            },
        },
    ],
});

/** The split save button stacked. */
export const buttonGroupSplitSaveVertical = defineScenario({
    of: ButtonGroup,
    name: "splitSaveVertical",
    render: (properties) => (
        <ButtonGroup {...properties}>
            <Button>Save</Button>
            <ButtonGroupSeparator />
            <Button isIconOnly aria-label="More ways to save">
                <Icon icon="chevron-down" />
            </Button>
        </ButtonGroup>
    ),
    when: [
        {
            set: {
                orientation: "vertical",
                "aria-label": "Save",
            },
        },
    ],
});
