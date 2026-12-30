import { defineScenario } from "@destack/scenario";
import { Icon } from "../icon/index.ts";
import { Emblem } from "../emblem/index.ts";
import { Tile, TileGroup, TileMedia, TileTitle } from "./tile.tsx";

/** A space's apps as tiles in their hues, one with a long title and one with a logo. */
export const tileApps = defineScenario({
    of: Tile,
    name: "apps",
    render: () => (
        <TileGroup>
            <Tile href="#tasks">
                <TileMedia color="green">
                    <Emblem icon="square-check" />
                </TileMedia>
                <TileTitle>Tasks</TileTitle>
            </Tile>
            <Tile href="#notes">
                <TileMedia color="yellow">
                    <Emblem icon="files" />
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
                    <Emblem icon="file" />
                </TileMedia>
                <TileTitle>iCalendar</TileTitle>
            </Tile>
        </TileGroup>
    ),
    when: [],
});
