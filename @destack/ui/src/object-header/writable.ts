import type { ObjectRow, ObjectType } from "@destack/object";
import { type Accessor, untrack, useAction, useEnvironment } from "@destack/view";

/** Report whether people set a field of an object, or edit its text. */
export function isSettable(object: ObjectType, field: string, row: ObjectRow): boolean {
    return object.text.includes(field) || object.isSettable(field, [row]);
}

/** Follow whether a person may write a field of an object, never without a field. */
export function useWritable(
    properties: { readonly object: ObjectType; readonly row: ObjectRow },
    field: string | undefined,
): Accessor<boolean> {
    // ask for the permission of the action that writes it
    const object = untrack(() => properties.object);
    const writer = field === undefined ? undefined : object.updater([field]);
    const { clock } = useEnvironment();
    const writing = useAction(() => {
        const id = object.reference(properties.row.scope, properties.row.id);

        return writer === undefined
            ? undefined
            : { action: writer, given: { id }, isFollowed: false };
    });

    // refuse while the object's phase refuses changes
    return () =>
        field !== undefined &&
        isSettable(object, field, properties.row) &&
        writing.isPermitted() !== false &&
        !object.lifecycle.isLocked(properties.row, clock.now());
}
