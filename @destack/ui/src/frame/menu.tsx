import { createEffect, type JSX, untrack } from "@destack/view";
import type { FrameMenu } from "@destack/view/frame";
import { MenuEntryList } from "../action/action-menu.tsx";
import { AutocompleteContext, AutocompleteState } from "../autocomplete/index.ts";
import { Menu, MenuContent, MenuState } from "../menu/index.ts";

/** Render the menu a framed app opened, over the window at its box, closing it once it goes. */
export function FrameActionMenu(properties: {
    /** The app's open menu. */
    readonly menu: FrameMenu;
}): JSX.Element {
    // start open at the box's corner
    const menu = untrack(() => properties.menu);
    const search = new AutocompleteState({});
    const point = { x: menu.anchor.x, y: menu.anchor.y };
    const state = new MenuState(null, { defaultOpen: true, defaultPoint: point }, search);

    // answer the app once the person closes it
    createEffect(
        () => state.isOpen(),
        (isOpen) => {
            if (!isOpen) {
                menu.close();
            }
        },
    );

    return (
        <AutocompleteContext value={search}>
            <Menu state={state}>
                <MenuContent data-slot="action-menu">
                    <MenuEntryList source={menu} />
                </MenuContent>
            </Menu>
        </AutocompleteContext>
    );
}
