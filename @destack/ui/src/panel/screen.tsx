import { t } from "@destack/locale";
import { screen } from "@destack/object";
import { AsyncBoundary } from "../boundary/index.ts";
import { useFrame } from "../frame/context.ts";
import { For, type JSX, Show, useClient, useLocale, useQuery } from "@destack/view";
import { useFold } from "./group.tsx";
import { PanelMenuObject } from "./object.tsx";
import {
    PanelGroup,
    PanelGroupLabel,
    PanelMenu,
    PanelMenuAction,
    PanelMenuFold,
    PanelMenuHeading,
} from "./panel.tsx";

/** Render the screens that the space has in an app, and the button that creates one. */
export function PanelScreens(properties: {
    /** The rows before the screens, such as the row of the app's screen. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // follow the screens of the view's package
    const view = useFrame();
    const locale = useLocale();
    const client = useClient({ screen });
    const screens = useQuery(() =>
        client.screen.findMany({
            where: { packageId: view.package.id },
            orderBy: { position: "asc" },
        }),
    );

    // follow whether the person folds the screens
    const [isOpen, open] = useFold(() => "screens");
    const title = () => locale().render(t.context("title")`Screens`);

    return (
        <PanelGroup>
            <PanelMenuHeading>
                <PanelGroupLabel>{title()}</PanelGroupLabel>
                <PanelMenuFold label={title()} isOpen={isOpen()} onOpenChange={open} />
                <Show when={screen.creation()}>
                    {(action) => (
                        <PanelMenuAction
                            action={action()}
                            icon="plus"
                            given={{ packageId: view.package.id }}
                        />
                    )}
                </Show>
            </PanelMenuHeading>
            <Show when={isOpen()}>
                <PanelMenu>
                    {properties.children}
                    <AsyncBoundary fallback={null}>
                        <For each={screens()} keyed={({ id }) => id}>
                            {(row) => (
                                <PanelMenuObject
                                    reference={screen.reference(row().scope, row().id)}
                                />
                            )}
                        </For>
                    </AsyncBoundary>
                </PanelMenu>
            </Show>
        </PanelGroup>
    );
}
