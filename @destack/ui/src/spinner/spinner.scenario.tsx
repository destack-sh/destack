import { defineScenario } from "@destack/scenario";
import { Button } from "../button/index.ts";
import { Stack } from "../stack/index.ts";
import { Spinner } from "./spinner.tsx";

/** A button that saves while it announces its progress. */
export const spinnerButton = defineScenario({
    of: Spinner,
    name: "button",
    render: (properties) => (
        <Button disabled>
            <Spinner {...properties} />
            Save
        </Button>
    ),
    when: [
        {
            set: {
                "aria-label": "Saving",
            },
        },
    ],
});

/** A page that loads, with the spinner over a line saying what it waits for. */
export const spinnerPage = defineScenario({
    of: Spinner,
    name: "page",
    render: (properties) => (
        <Stack space="2">
            <Spinner {...properties} />
            <p>Loading your notes</p>
        </Stack>
    ),
    when: [
        {
            set: {
                "aria-label": "Loading notes",
            },
        },
    ],
});
