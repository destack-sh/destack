import { defineScenario } from "@destack/scenario";
import { Button } from "../button/index.ts";
import { ObjectSummary, ObjectSummaryActions, ObjectSummaryLine } from "./object-summary.tsx";

/** Show a meeting's lines above its actions. */
export const objectSummaryLines = defineScenario({
    of: ObjectSummary,
    name: "lines",
    render: () => (
        <ObjectSummary>
            <ObjectSummaryLine icon="clock">Thursday, 14:00 to 15:00</ObjectSummaryLine>
            <ObjectSummaryLine icon="map-pin">Room 2</ObjectSummaryLine>
            <ObjectSummaryActions>
                <Button size="sm">Accept</Button>
            </ObjectSummaryActions>
        </ObjectSummary>
    ),
});
