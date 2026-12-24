import { isSameList, nth } from "@destack/schema";
import type { ObjectType } from "@destack/object";
import type { ObjectStoreDescription, TypeLayout } from "@destack/object/client";
import { ObjectTypeReference } from "@destack/sync";
import { useMount } from "../page/context.ts";
import { type Accessor, createMemo } from "solid-js";
import { openTypes } from "./replica.ts";

/** Follow what the machine serves: every app's packages, builds and object types. */
export function useObjectStoreDescription(): Accessor<ObjectStoreDescription> {
    // describe the machine on the first read
    const mount = useMount();

    return createMemo(async () => await mount().describe(), { lazy: true });
}

/** Follow the layouts of the space's apps, with their types. */
export function useLayouts(): Accessor<readonly TypeLayout[]> {
    const description = useObjectStoreDescription();

    return createMemo(async () => {
        const served = description();
        const found = await Promise.all(served.packages.map((each) => served.layouts(each)));

        return found.flat();
    });
}

/** Read an object type by reference, as the replica of a scope declares it. */
export function useObjectType(
    reference: Accessor<ObjectTypeReference>,
    scope: Accessor<string>,
): Accessor<ObjectType> {
    const types = useObjectTypes(() => [reference()], scope);

    return () => nth(types(), 0);
}

/** Read object types by reference, in order, as the replica of a scope declares them. */
export function useObjectTypes(
    references: Accessor<readonly ObjectTypeReference[]>,
    scope: Accessor<string>,
): Accessor<readonly ObjectType[]> {
    // read the types and the scope apart, so other objects of the same types read nothing again
    const mounted = useMount();
    const wanted = createMemo(references, {
        equals: (one, other) =>
            isSameList(
                one.map((each) => ObjectTypeReference.key(each)),
                other.map((each) => ObjectTypeReference.key(each)),
            ),
    });
    const scoped = createMemo(scope);

    return createMemo(async () => {
        // declare them at the scope's replica
        const types = wanted();
        const mount = mounted();
        const replica = await openTypes(mount, scoped(), types, mount.signal);

        return types.map((type) => replica.$type(type));
    });
}
