import fileText from "@destack/icon/phosphor/file-text";
import listChecks from "@destack/icon/phosphor/list-checks";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Cluster } from "../cluster/index.ts";
import { Icon } from "../icon/index.ts";
import { Tile, TileMedia, TileTitle } from "./tile.tsx";

/** A space's apps as tiles, one with a title longer than its tile. */
export const tileApps = defineScenario({
    of: Tile,
    name: "apps",
    description: t`A space's apps as tiles, one with a title longer than its tile.`,
    render: () => (
        <Cluster space="2" align="start">
            <Tile href="#tasks">
                <TileMedia>
                    <Icon icon={listChecks} />
                </TileMedia>
                <TileTitle>Tasks</TileTitle>
            </Tile>
            <Tile href="#notes">
                <TileMedia>
                    <Icon icon={fileText} />
                </TileMedia>
                <TileTitle>Meeting notes and minutes</TileTitle>
            </Tile>
        </Cluster>
    ),
    when: [],
});
