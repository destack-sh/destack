import { COLOR_ICON_SKIES } from "@destack/icon";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Cluster } from "../cluster/index.ts";
import { Icon } from "../icon/index.ts";
import { Tile, TileMedia, TileSky, TileTitle } from "./tile.tsx";

/** A space's apps as tiles, one with a title longer than its tile. */
export const tileApps = defineScenario({
    of: Tile,
    name: "apps",
    description: t`A space's apps as tiles, one with a title longer than its tile.`,
    render: () => (
        <Cluster space="2" align="start">
            <Tile href="#tasks">
                <TileMedia>
                    <Icon icon="list-checks" />
                </TileMedia>
                <TileTitle>Tasks</TileTitle>
            </Tile>
            <Tile href="#notes">
                <TileMedia>
                    <Icon icon="file-text" />
                </TileMedia>
                <TileTitle>Meeting notes and minutes</TileTitle>
            </Tile>
        </Cluster>
    ),
    when: [],
});

/** A space's apps as tiles with their colour icons, each on its own sky. */
export const tileSkies = defineScenario({
    of: Tile,
    name: "skies",
    description: t`A space's apps as tiles with their colour icons, each on its own sky.`,
    render: () => (
        <Cluster space="2" align="start">
            <Tile href="#tasks">
                <TileSky sky={COLOR_ICON_SKIES["color/tasks"]}>
                    <Icon icon="color/tasks" />
                </TileSky>
                <TileTitle>Tasks</TileTitle>
            </Tile>
            <Tile href="#finance">
                <TileSky sky={COLOR_ICON_SKIES["color/finance"]}>
                    <Icon icon="color/finance" />
                </TileSky>
                <TileTitle>Finance</TileTitle>
            </Tile>
            <Tile href="#settings">
                <TileSky sky={COLOR_ICON_SKIES["color/settings"]}>
                    <Icon icon="color/settings" />
                </TileSky>
                <TileTitle>Settings</TileTitle>
            </Tile>
        </Cluster>
    ),
    when: [],
});
