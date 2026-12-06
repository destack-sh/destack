import type { ObjectType } from "@destack/object";
import { type JSX, untrack, useText } from "@destack/view";
import { Editable } from "../editable/index.ts";

/** The properties of an object's text. */
export interface ObjectTextProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object's scope. */
    readonly scope: string;
    /** The object's identifier. */
    readonly id: string;
    /** The text field it shows and writes. */
    readonly field: string;
    /** What shows while the text is empty, such as Add a description…. */
    readonly placeholder: string;
}

/** Render an object's text field in place, following it live and writing it once committed. */
export function ObjectText(properties: ObjectTextProperties): JSX.Element {
    // follow the one object's text, which a new object renders anew
    const { object, id, field } = untrack(() => ({
        object: properties.object,
        id: properties.id,
        field: properties.field,
    }));
    const text = useText(object, id, field, { scope: () => properties.scope });

    return (
        <Editable
            multiline
            placeholder={properties.placeholder}
            value={text.text()}
            onValueCommitted={(value) => void text.replace(value)}
        />
    );
}
