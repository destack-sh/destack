import { defineScenario } from "@destack/scenario";
import { useEnvironment } from "@destack/view";
import { Stack } from "../stack/index.ts";
import { Accessory } from "./accessory.tsx";

/** A minute in milliseconds. */
const MINUTE = 60_000;

/** The details at the end of a found task's row: a tag, plain text and times. */
export const accessoryRow = defineScenario({
    of: Accessory,
    name: "row",
    render: () => {
        // read the time from the page's clock
        const { clock } = useEnvironment();
        const now = clock.now();

        return (
            <Stack space="2">
                <Accessory accessory={{ text: "Urgent", color: "red" }} />
                <Accessory accessory={{ text: "Task" }} />
                <Accessory accessory={{ time: now - 3 * MINUTE }} />
                <Accessory accessory={{ time: now - 40 * 24 * 60 * MINUTE }} />
            </Stack>
        );
    },
});
