import { defineScenario } from "@destack/scenario";
import { For, useEnvironment } from "@destack/view";
import { Stack } from "../stack/index.ts";
import { Timestamp } from "./timestamp.tsx";

/** A minute, in milliseconds. */
const MINUTE = 60_000;

/** The minutes from now of some moments. */
const MOMENTS = [0, -90, -60 * 26, -60 * 24 * 9, 60 * 24 * 2, -60 * 24 * 400];

/** Moments today, this week, this year and in another year. */
export const timestampMoments = defineScenario({
    of: Timestamp,
    name: "moments",
    render: (properties) => {
        const { clock } = useEnvironment();
        const now = clock.now();

        return (
            <Stack space="2">
                <For each={MOMENTS}>
                    {(minutes) => <Timestamp {...properties} value={now + minutes * MINUTE} />}
                </For>
            </Stack>
        );
    },
});
