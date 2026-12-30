import type { ObjectRow, ObjectType } from "@destack/object";
import { type Accessor, useAction, useEnvironment } from "@destack/view";

/** Report whether people set a field of an object, or edit its text. */
export function isSettable(object: ObjectType, field: string, row: ObjectRow): boolean {
    return object.text.includes(field) || object.isSettable(field, [row]);
}

/** A field of an object. */
interface ObjectField {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The field's name. */
    readonly field: string;
}

/** Follow whether a person may write a field of an object, never without one. */
export function useWritable(read: () => ObjectField | undefined): Accessor<boolean> {
    // require the permission of the action that writes it
    const { clock } = useEnvironment();
    const writing = useAction(() => {
        // find the action of the field shown now
        const target = read();
        const action = target?.object.updater([target.field]);
        if (target === undefined || action === undefined) {
            return undefined;
        }
        const id = target.object.reference(target.row.scope, target.row.id);

        return { action, given: { id }, isFollowed: false };
    });

    // refuse while the object's phase refuses changes
    return () => {
        // read the field shown now
        const target = read();

        return (
            target !== undefined &&
            isSettable(target.object, target.field, target.row) &&
            writing.isPermitted() !== false &&
            !target.object.lifecycle.isLocked(target.row, clock.now())
        );
    };
}
