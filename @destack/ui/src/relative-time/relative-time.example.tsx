import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { For, useEnvironment } from "@destack/view";
import { Stack } from "../stack/index.ts";
import { RelativeTime } from "./relative-time.tsx";

/** A minute, in milliseconds. */
const MINUTE = 60_000;

/** The minutes from now of some moments. */
const MOMENTS = [0, -4, -90, -60 * 26, -60 * 24 * 9, 60 * 3, -60 * 24 * 60];

/** Moments near now, and one far off written as a date. */
export const relativeTimeMoments = defineScenario({
    of: RelativeTime,
    name: "moments",
    description: t`Moments near now, and one far off written as a date.`,
    render: (properties) => {
        const { clock } = useEnvironment();
        const now = clock.now();

        return (
            <Stack space="2">
                <For each={MOMENTS}>
                    {(minutes) => <RelativeTime {...properties} value={now + minutes * MINUTE} />}
                </For>
            </Stack>
        );
    },
});
