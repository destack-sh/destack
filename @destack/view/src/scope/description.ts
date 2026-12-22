import type { ObjectType } from "@destack/object";
import type { ObjectStoreDescription } from "@destack/object/client";
import type { ObjectTypeReference } from "@destack/sync";
import { useMount } from "../page/context.ts";
import { type Accessor, createMemo } from "solid-js";
import { openTypes } from "./replica.ts";

/** Follow what the machine serves: every app's packages, builds and object types. */
export function useObjectStoreDescription(): Accessor<ObjectStoreDescription> {
    // describe the machine on the first read
    const mount = useMount();

    return createMemo(async () => await mount().describe(), { lazy: true });
}

/** Read an object type by reference, as the replica of a scope declares it. */
export function useObjectType(
    reference: Accessor<ObjectTypeReference>,
    scope: Accessor<string>,
): Accessor<ObjectType> {
    const mounted = useMount();

    // box the type, which a memo would call as a function
    const declared = createMemo(async () => {
        // declare it at the scope's replica
        const type = reference();
        const mount = mounted();
        const replica = await openTypes(mount, scope(), [type], mount.signal);

        return { type: replica.$type(type) };
    });

    return () => declared().type;
}
