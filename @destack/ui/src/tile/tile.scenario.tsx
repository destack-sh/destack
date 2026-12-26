import { defineScenario } from "@destack/scenario";
import { Icon } from "../icon/index.ts";
import { Tile, TileGroup, TileMedia, TileTitle } from "./tile.tsx";

/** A space's apps as tiles in their hues, one with a title longer than its tile. */
export const tileApps = defineScenario({
    of: Tile,
    name: "apps",
    render: () => (
        <TileGroup>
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
        </TileGroup>
    ),
    when: [],
});
