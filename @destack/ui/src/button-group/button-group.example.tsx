import caretDownIcon from "@destack/icon/phosphor/caret-down";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { Icon } from "@destack/ui/icon";
import { Button } from "../button/index.ts";
import { ButtonGroup, ButtonGroupSeparator } from "./button-group.tsx";

/** A note's split save button: save, and a menu button for the other ways to save. */
export const buttonGroupSplitSave = defineScenario({
    of: ButtonGroup,
    name: "splitSave",
    description: t`A note's split save button: save, and a menu button for the other ways to save.`,
    render: (properties) => (
        <ButtonGroup {...properties}>
            <Button>Save</Button>
            <ButtonGroupSeparator />
            <Button isIconOnly aria-label="More ways to save">
                <Icon icon={caretDownIcon} />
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
    description: t`The split save button stacked.`,
    render: (properties) => (
        <ButtonGroup {...properties}>
            <Button>Save</Button>
            <ButtonGroupSeparator />
            <Button isIconOnly aria-label="More ways to save">
                <Icon icon={caretDownIcon} />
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
