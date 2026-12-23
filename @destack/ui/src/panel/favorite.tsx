import { t } from "@destack/locale";
import { favorite } from "@destack/object";
import {
    Boundary,
    For,
    type JSX,
    Loading,
    Show,
    useClient,
    useLocale,
    useQuery,
} from "@destack/view";
import type { View } from "@destack/view/declare";
import { BoundaryFailure } from "../boundary/index.ts";
import { CollapsibleContent } from "../collapsible/index.ts";
import { PanelGroupCollapsible } from "./group.tsx";
import { PanelMenuObject } from "./object.tsx";
import { PanelGroupTrigger, PanelMenu } from "./panel.tsx";

/** Render the person's favorites among an app's objects, once there are any. */
export function PanelFavorites(properties: {
    /** The view whose routes the favorites link to. */
    readonly view: View;
}): JSX.Element {
    // follow the favorites of the view's package
    const { view } = properties;
    const locale = useLocale();
    const client = useClient({ favorite });
    const starred = useQuery(() => client.favorite.findMany({ orderBy: { position: "asc" } }));
    const favorites = () => starred().filter((row) => row.object.packageId === view.package.id);

    return (
        <Boundary ungranted="ask" fallback={BoundaryFailure}>
            <Loading fallback={null}>
                <Show when={favorites().length > 0}>
                    <PanelGroupCollapsible view={view} name="favorites">
                        <PanelGroupTrigger>
                            {locale().render(t.context("title")`Favorites`)}
                        </PanelGroupTrigger>
                        <CollapsibleContent>
                            <PanelMenu>
                                <For each={favorites()}>
                                    {(row) => (
                                        <PanelMenuObject view={view} reference={row.object} />
                                    )}
                                </For>
                            </PanelMenu>
                        </CollapsibleContent>
                    </PanelGroupCollapsible>
                </Show>
            </Loading>
        </Boundary>
    );
}
