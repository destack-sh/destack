import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { Button } from "../button/index.ts";
import { Stack } from "./stack.tsx";
import "./stack.css";

/** A note's title, body and action stacked with one space between each. */
export const stackNote = defineScenario({
    of: Stack,
    name: "note",
    description: t`A note's title, body and action stacked with one space between each.`,
    render: (properties) => (
        <Stack {...properties} render={(attributes) => <article {...attributes} />}>
            <h2>Launch plan</h2>
            <p>Ship to the waitlist on Thursday, then open signups on Friday.</p>
            <Button variant="outline">Open note</Button>
        </Stack>
    ),
    when: [
        {
            set: {
                space: "3",
            },
        },
    ],
});
