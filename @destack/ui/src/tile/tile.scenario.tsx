import { defineScenario } from "@destack/scenario";
import { Icon } from "../icon/index.ts";
import { Tile, TileGroup, TileMedia, TileTitle } from "./tile.tsx";

/** A space's apps as tiles in their hues, one with a long title and one with a logo. */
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
            <Tile href="#google">
                <TileMedia color="blue" icon={{ icon: "logo/google" }}>
                    <Icon icon="logo/google" />
                </TileMedia>
                <TileTitle>Google</TileTitle>
            </Tile>
            <Tile href="#icalendar">
                <TileMedia color="red" icon={{ icon: "file" }}>
                    <Icon icon="file" />
                </TileMedia>
                <TileTitle>iCalendar</TileTitle>
            </Tile>
        </TileGroup>
    ),
    when: [],
});
