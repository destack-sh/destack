import type { ObjectType } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import { present } from "@destack/schema";
import { useMount } from "../page/context.ts";
import { type Accessor, createMemo } from "../solid/reactive.ts";

/** Report whether the person holds a permission on an object, over its replica's access rows. */
export function useCheck(
    object: ObjectType,
    reference: Accessor<ObjectReference>,
    permission: string,
): Accessor<boolean> {
    // ask the object's scope, again as the object or clients change
    const mount = useMount();

    return createMemo(async () => {
        const target = reference();
        const client = present(
            mount().clients().get(target.scope),
            `the client of scope '${target.scope}'`,
        );

        return await client.$check(object, target.id, permission);
    });
}
