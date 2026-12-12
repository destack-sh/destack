import { Failure } from "@destack/error";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Stack } from "../stack/index.ts";
import { BoundaryFailure } from "./boundary.tsx";

/** A region the space refuses beside one that draws. */
export const boundaryRefused = defineScenario({
    of: BoundaryFailure,
    name: "refused",
    description: t`A region the space refuses beside one that draws.`,
    render: () => (
        <Stack space="2">
            <BoundaryFailure failure={Failure.http("FORBIDDEN", "refused")} retry={() => {}} />
            <span>Inbox</span>
        </Stack>
    ),
});
