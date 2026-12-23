import type { ObjectRow, ObjectType } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import {
    Boundary,
    type JSX,
    Loading,
    Show,
    untrack,
    useAppearance,
    useObjectAppearance,
} from "@destack/view";
import { ChoiceIcon, ObjectIcon } from "../choice-icon/index.ts";
import { LineText } from "../line-text/index.ts";
import { ObjectTitle } from "./object.tsx";

/** The properties of a part that shows an object by its row. */
export interface ObjectRowProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
}

/** Render an object's icon by its row, or the icon of the object titling it. */
export function ObjectRowIcon(properties: ObjectRowProperties): JSX.Element {
    // show its own until the titling one is read
    const appearance = useAppearance(untrack(() => properties.object));
    const own = () => (
        <ChoiceIcon choice={{ value: properties.row.id, ...appearance(properties.row) }} />
    );

    return (
        <Show when={properties.object.titling(properties.row)} fallback={own()}>
            {(titling) => (
                <Boundary ungranted="ask" fallback={own}>
                    <Loading fallback={own()}>
                        <TitlingIcon reference={titling()} />
                    </Loading>
                </Boundary>
            )}
        </Show>
    );
}

/** Render an object's title by its row, or the title of the object titling it. */
export function ObjectRowTitle(properties: ObjectRowProperties): JSX.Element {
    const appearance = useAppearance(untrack(() => properties.object));

    return (
        <Show
            when={properties.object.titling(properties.row)}
            fallback={<LineText text={appearance(properties.row).title} />}
        >
            {(titling) => <ObjectTitle reference={titling()} />}
        </Show>
    );
}

/** Render the icon of the object titling another. */
function TitlingIcon(properties: {
    /** The object. */
    readonly reference: ObjectReference;
}): JSX.Element {
    const appearance = useObjectAppearance(() => properties.reference);

    return <ObjectIcon reference={properties.reference} appearance={appearance()} />;
}
