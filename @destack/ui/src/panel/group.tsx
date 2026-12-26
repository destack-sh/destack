import { DeclarationReference } from "@destack/package/declare";
import type * as style from "@destack/style";
import { type JSX, useSetting } from "@destack/view";
import { sidebars } from "@destack/view/setting";
import { Collapsible } from "../collapsible/index.ts";
import { useFrame } from "../frame/context.ts";
import { PanelGroup } from "./panel.tsx";
import { DECLARED } from "./sortable.tsx";

/** Render a group of a view's sidebar that the person collapses, kept in their sidebar. */
export function PanelGroupCollapsible(properties: {
    /** The name the person's sidebar stores the group under. */
    readonly name: string;
    /** The StyleX styles applied after the group's styles. */
    readonly xstyle?: style.Styles;
    /** The group's trigger, then its content. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // follow whether the person collapses the group
    const [all, store] = useSetting(sidebars);
    const key = DeclarationReference.key(DeclarationReference.of(useFrame()));
    const sidebar = () => all()[key] ?? DECLARED;
    const isOpen = () => !sidebar().collapsed.includes(properties.name);

    // store the group collapsed or open
    const open = (isOpened: boolean): void => {
        const others = sidebar().collapsed.filter((name) => name !== properties.name);
        const collapsed = isOpened ? others : [...others, properties.name];
        void store({ ...all(), [key]: { ...sidebar(), collapsed } });
    };

    return (
        <PanelGroup xstyle={properties.xstyle}>
            <Collapsible open={isOpen()} onOpenChange={open}>
                {properties.children}
            </Collapsible>
        </PanelGroup>
    );
}
