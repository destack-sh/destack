import { t } from "@destack/locale";
import { BoundaryFailure } from "../boundary/index.ts";
import { favorite } from "@destack/object";
import { Boundary, For, type JSX, Show, useClient, useQuery } from "@destack/view";
import { useFrame } from "../frame/context.ts";
import { PanelGroupCollapsible } from "./group.tsx";
import { PanelMenuObject } from "./object.tsx";
import { PanelMenu } from "./panel.tsx";

/** Render the person's favorites among an app's objects, once there are any. */
export function PanelFavorites(): JSX.Element {
    // follow the favorites of the view's package
    const view = useFrame();
    const client = useClient({ favorite });
    const starred = useQuery(() => client.favorite.findMany({ orderBy: { position: "asc" } }));
    const favorites = () => starred().filter((row) => row.object.packageId === view.package.id);

    return (
        <Boundary ungranted="ask" fallback={BoundaryFailure}>
            <Show when={favorites().length > 0}>
                <PanelGroupCollapsible name="favorites" title={t.context("title")`Favorites`}>
                    <PanelMenu>
                        <For each={favorites()}>
                            {(row) => <PanelMenuObject reference={row.object} />}
                        </For>
                    </PanelMenu>
                </PanelGroupCollapsible>
            </Show>
        </Boundary>
    );
}
