import { relationship } from "@destack/object";
import { ObjectReference } from "@destack/sync";
import { present } from "@destack/schema";
import { useContext } from "solid-js";
import { ActionHost, PRINCIPALS } from "../page/action.ts";
import { ViewMountContext } from "../page/context.ts";
import { type Accessor, createMemo } from "../solid/reactive.ts";
import { useClient, useQuery } from "./query.ts";

/** List the principals with a permission on an object. */
export function useSubjects(
    object: Accessor<ObjectReference>,
    permission: Accessor<string>,
): Accessor<readonly ObjectReference[]> {
    // follow the object by its key, as a new reference to the same object asks nothing new
    const target = createMemo(() => object(), {
        equals: (one, other) => ObjectReference.key(one) === ObjectReference.key(other),
    });

    // follow the object's relationships
    //  NOTE #Incomplete: changes to the enclosing scopes' relationships show after a reload
    const mount = useContext(ViewMountContext);
    const client = useClient({ relationship });
    const relationships = useQuery(() =>
        client.relationship.findMany({ where: { objectKey: ObjectReference.key(target()) } }),
    );

    // ask again as the relationships change
    return createMemo(async () => {
        // depend on the relationships
        void relationships();

        // ask the object's scope
        const reference = target();
        const own = present(
            mount().clients().get(reference.scope),
            `the client of scope '${reference.scope}'`,
        );

        return await ActionHost.lookup(own, reference, permission(), PRINCIPALS);
    });
}
