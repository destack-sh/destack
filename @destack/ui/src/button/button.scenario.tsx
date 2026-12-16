import { defineScenario, type PropertiesOf } from "@destack/scenario";
import { Icon } from "@destack/ui/icon";
import type { JSX } from "@destack/view";
import { Button } from "./button.tsx";

/** A save button as its defaults show it. */
export const buttonDefault = defineScenario({
    of: Button,
    name: "default",
    render: renderSave,
});

/** A note's delete button: its icon beside its words, destructive. */
export const buttonDelete = defineScenario({
    of: Button,
    name: "delete",
    render: renderDelete,
    when: [{ set: { variant: "destructive" } }],
});

/** Render a note's save button. */
function renderSave(properties: PropertiesOf<typeof Button>): JSX.Element {
    return <Button {...properties}>Save</Button>;
}

/** Render a note's delete button, its icon beside its words. */
function renderDelete(properties: PropertiesOf<typeof Button>): JSX.Element {
    return (
        <Button {...properties}>
            <Icon icon="trash" />
            Delete
        </Button>
    );
}

/** A note's delete button showing only its icon. */
export const buttonIconOnly = defineScenario({
    of: Button,
    name: "iconOnly",
    render: (properties) => (
        <Button aria-label="Delete note" {...properties}>
            <Icon icon="trash" />
        </Button>
    ),
    when: [{ set: { isIconOnly: true } }],
});
