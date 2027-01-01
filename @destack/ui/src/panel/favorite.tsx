import { t } from "@destack/locale";
import { AsyncBoundary } from "../boundary/index.ts";
import { favorite, screen } from "@destack/object";
import { For, type JSX, Show, useClient, useQuery } from "@destack/view";
import { useFrame } from "../frame/context.ts";
import { PanelGroupCollapsible } from "./group.tsx";
import { PanelMenuObject } from "./object.tsx";
import { PanelMenu } from "./panel.tsx";

/** Render the person's favorites among an app's objects, once there are any. */
export function PanelFavorites(): JSX.Element {
    // follow the favorites of the view's package, screens among them
    const view = useFrame();
    const client = useClient({ favorite, screen });
    const starred = useQuery(() => client.favorite.findMany({ orderBy: { position: "asc" } }));
    const screens = useQuery(() =>
        client.screen.findMany({ where: { packageId: view.package.id } }),
    );
    const favorites = () =>
        starred().filter(
            ({ object }) =>
                object.packageId === view.package.id ||
                screens().some(({ id }) => id === object.id),
        );

    return (
        <AsyncBoundary fallback={null}>
            <Show when={favorites().length > 0}>
                <PanelGroupCollapsible name="favorites" title={t.context("title")`Favorites`}>
                    <PanelMenu>
                        <For each={favorites()}>
                            {(row) => <PanelMenuObject reference={row.object} />}
                        </For>
                    </PanelMenu>
                </PanelGroupCollapsible>
            </Show>
        </AsyncBoundary>
    );
}
