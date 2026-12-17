import { defineScenario } from "@destack/scenario";
import { Cluster } from "../cluster/index.ts";
import { StatusMark } from "./status.tsx";

/** A status's marks side by side: work under way, a share done, a warning and a failure. */
export const statusMarks = defineScenario({
    of: StatusMark,
    name: "marks",
    render: () => (
        <Cluster>
            <StatusMark icon={undefined} tone={undefined} progress="indeterminate" />
            <StatusMark icon={undefined} tone={undefined} progress={0.75} />
            <StatusMark icon="cloud-off" tone="warning" progress={undefined} />
            <StatusMark icon="triangle-exclamation-point" tone="danger" progress={undefined} />
        </Cluster>
    ),
});
