import { DeclarationReference } from "@destack/package/declare";
import type { Message } from "@destack/locale";
import { type Accessor, type JSX, Show, useLocale, useSetting, useView } from "@destack/view";
import { sidebars } from "@destack/view/setting";
import { useFrame } from "../frame/context.ts";
import { PanelGroup, PanelGroupLabel, PanelMenuFold, PanelMenuHeading } from "./panel.tsx";
import { DECLARED } from "./sortable.tsx";

/** Follow whether a person folds a group of a view's sidebar, and store it folded or open. */
export function useFold(
    name: Accessor<string>,
): readonly [isOpen: Accessor<boolean>, open: (isOpen: boolean) => void] {
    // follow the person's sidebar
    const view = useView();
    const [all, store] = useSetting(sidebars);
    const key = DeclarationReference.key(DeclarationReference.of(useFrame()));
    const sidebar = () => all()[key] ?? DECLARED;
    const isOpen = () => !sidebar().collapsed.includes(name());

    // store it folded or open
    const open = (isOpened: boolean): void => {
        // fold or open the group beside the others
        const others = sidebar().collapsed.filter((each) => each !== name());
        const collapsed = isOpened ? others : [...others, name()];

        // store the sidebar for this installation
        const next = { ...all(), [key]: { ...sidebar(), collapsed } };
        void store(next, { installation: view().installation.id });
    };

    return [isOpen, open];
}

/** Render a group of a view's sidebar that the person folds. */
export function PanelGroupCollapsible(properties: {
    /** The name the person's sidebar stores the group under. */
    readonly name: string;
    /** The heading. */
    readonly title: Message;
    /** What stands below the heading while it is open. */
    readonly children: JSX.Element;
}): JSX.Element {
    // follow whether the person folds it
    const locale = useLocale();
    const [isOpen, open] = useFold(() => properties.name);
    const title = () => locale().render(properties.title);

    return (
        <PanelGroup>
            <PanelMenuHeading>
                <PanelGroupLabel>{title()}</PanelGroupLabel>
                <PanelMenuFold label={title()} isOpen={isOpen()} onOpenChange={open} />
            </PanelMenuHeading>
            <Show when={isOpen()}>{properties.children}</Show>
        </PanelGroup>
    );
}
