import { defineScenario } from "@destack/scenario";
import { Cluster } from "../cluster/index.ts";
import { Icon } from "../icon/index.ts";
import { Tile, TileMedia, TileTitle } from "./tile.tsx";

/** A space's apps as tiles in their hues, one with a title longer than its tile. */
export const tileApps = defineScenario({
    of: Tile,
    name: "apps",
    render: () => (
        <Cluster space="2" align="start">
            <Tile href="#tasks">
                <TileMedia color="blue">
                    <Icon icon="app/tasks" />
                </TileMedia>
                <TileTitle>Tasks</TileTitle>
            </Tile>
            <Tile href="#notes">
                <TileMedia color="orange">
                    <Icon icon="app/pages" />
                </TileMedia>
                <TileTitle>Meeting notes and minutes</TileTitle>
            </Tile>
        </Cluster>
    ),
    when: [],
});
