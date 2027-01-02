import { type ObjectRow, type ObjectType, toggleFavorite } from "@destack/object";
import * as style from "@destack/style";
import type { ObjectReference } from "@destack/sync";
import { state } from "@destack/theme/state";
import { icon, space, swatch } from "@destack/theme/tokens.stylex";
import { createSignal, type JSX, onFlush, Show, usePageWindow } from "@destack/view";
import { copyLink, useShell } from "@destack/view/frame";
import { ActionButton, ActionMenuButton, ObjectActions } from "../action/index.ts";
import { HeaderActions } from "../header/index.ts";
import { ObjectEdited } from "../object-header/index.ts";
import { ObjectShareButton } from "../object-share/index.ts";
import { Separator } from "../separator/index.ts";
import { FramePresence } from "./frame.tsx";

/** The styles of an object's actions. */
const styles = style.create({
    // place a separator after the type's actions
    separator: {
        display: { default: "none", ":is([data-slot=action-button] + *)": "block" },
        alignSelf: "center",
        blockSize: icon.base,
        marginInline: space[1],
    },
    // show a favorite by its star alone
    star: { color: { default: null, ":is([aria-pressed=true])": swatch.yellowMark } },
});

/** The properties of the actions of an object's page. */
export interface FrameObjectActionsProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object, with its last edit. */
    readonly row: ObjectRow & {
        readonly updatedAt: number;
        readonly updatedBy: ObjectReference | null;
    };
    /** The type's own actions, such as starting a campaign. */
    readonly children?: JSX.Element;
}

/** Render the actions of an object's page, the type's own beside those of every object. */
export function FrameObjectActions(properties: FrameObjectActionsProperties): JSX.Element {
    // hide the link and the star on phones
    const pageWindow = usePageWindow();
    const shell = useShell();
    const [element, setElement] = createSignal<Element | null>(null, { ownedWrite: true });

    return (
        <HeaderActions>
            <ObjectEdited row={properties.row} />

            {/* Main actions */}
            {properties.children}
            <ObjectActions row={properties.row} element={element()} />
            <Separator orientation="vertical" xstyle={styles.separator} />

            {/* Shared actions */}
            <FramePresence />
            <ObjectShareButton object={properties.object} row={properties.row} />
            <Show when={pageWindow.size() !== "compact"}>
                <Show when={shell !== null}>
                    <ActionButton action={copyLink} variant="ghost" size="sm" isIconOnly />
                </Show>
                <ActionButton
                    action={toggleFavorite}
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    xstyle={[state.hover, styles.star]}
                />
            </Show>
            <ActionMenuButton ref={(button: Element) => onFlush(() => void setElement(button))} />
        </HeaderActions>
    );
}
