import { defineScenario } from "@destack/scenario";
import { Cluster } from "../cluster/index.ts";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "../empty/index.ts";
import { RailItem } from "../rail/index.ts";
import { Emblem } from "./index.ts";

/** Places in a rail in their apps' colors, one of them busy. */
export const emblemRail = defineScenario({
    of: Emblem,
    name: "rail",
    render: () => (
        <Cluster>
            <RailItem aria-label="Tasks" color="green">
                <Emblem icon="square-check" />
            </RailItem>
            <RailItem aria-label="Calendar" color="red">
                <Emblem icon="calendar" isBusy />
            </RailItem>
        </Cluster>
    ),
});

/** An empty page, its picture in a color of its own. */
export const emblemBare = defineScenario({
    of: Emblem,
    name: "bare",
    render: () => (
        <Empty status="complete">
            <EmptyHeader>
                <EmptyMedia>
                    <Emblem icon="telescope" look="bare" color="cyan" />
                </EmptyMedia>
                <EmptyTitle>No traces</EmptyTitle>
            </EmptyHeader>
        </Empty>
    ),
});
