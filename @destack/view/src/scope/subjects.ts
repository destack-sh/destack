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
    // follow the object's own relationships, which a grant or revoke changes
    //  NOTE #Incomplete: changes to the enclosing scopes' relationships show after a reload
    const mount = useContext(ViewMountContext);
    const client = useClient({ relationship });
    const relationships = useQuery(() =>
        client.relationship.findMany({ where: { objectKey: ObjectReference.key(object()) } }),
    );

    // ask the object's scope, again as the object, permission, clients or relationships change
    return createMemo(async () => {
        // depend on the relationships
        void relationships();

        // ask the object's scope
        const target = object();
        const own = present(
            mount().clients().get(target.scope),
            `the client of scope '${target.scope}'`,
        );

        return await ActionHost.lookup(own, target, permission(), PRINCIPALS);
    });
}
