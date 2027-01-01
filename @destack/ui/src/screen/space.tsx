import { screen } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import { type JSX, Show, untrack, useClient, useQuery } from "@destack/view";
import { useFrame } from "../frame/context.ts";
import { type ScreenRow, useSpaceScreen } from "./arrangement.ts";
import { ScreenInspector } from "./inspector.tsx";

/** Render the inspector of a screen of the space while a person edits one, else the children. */
export default function SpaceScreenInspector(properties: {
    /** The screen. */
    readonly reference: ObjectReference;
    /** The inspector of any object. */
    readonly children: JSX.Element;
}): JSX.Element {
    const client = useClient({ screen });
    const shown = useQuery(() =>
        client.screen.get({
            scope: properties.reference.scope,
            id: screen.identifier(properties.reference.id),
        }),
    );

    return (
        <Show when={shown()}>
            {(row) => <SpaceScreenContent row={row()}>{properties.children}</SpaceScreenContent>}
        </Show>
    );
}

/** Render the widgets that a person adds and sets up, else the children. */
function SpaceScreenContent(properties: {
    /** The screen. */
    readonly row: ScreenRow;
    /** The inspector of any object. */
    readonly children: JSX.Element;
}): JSX.Element {
    const { widgets } = untrack(useFrame);
    const arrangement = useSpaceScreen(() => properties.row);

    return (
        <Show when={arrangement.isEditing()} fallback={properties.children}>
            <ScreenInspector arrangement={arrangement} widgets={widgets} />
        </Show>
    );
}
