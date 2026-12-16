import { Failure } from "@destack/error";
import { defineScenario } from "@destack/scenario";
import { Stack } from "../stack/index.ts";
import { BoundaryFailure } from "./boundary.tsx";

/** A region the space refuses beside one that draws. */
export const boundaryRefusal = defineScenario({
    of: BoundaryFailure,
    name: "refusal",
    render: () => (
        <Stack space="2">
            <BoundaryFailure failure={Failure.http("FORBIDDEN", "refused")} retry={() => {}} />
            <span>Inbox</span>
        </Stack>
    ),
});
