import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { Button } from "../button/index.ts";
import { Stack } from "../stack/index.ts";
import { Spinner } from "./spinner.tsx";

/** A button that saves while it announces its progress. */
export const spinnerSavingButton = defineScenario({
    of: Spinner,
    name: "savingButton",
    description: t`A button that saves while it announces its progress.`,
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
export const spinnerLoadingPage = defineScenario({
    of: Spinner,
    name: "loadingPage",
    description: t`A page that loads, with the spinner over a line saying what it waits for.`,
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
