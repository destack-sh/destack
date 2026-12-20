import type { ObjectReference } from "@destack/sync";
import { present } from "@destack/schema";
import { useContext } from "solid-js";
import { ActionHost, PRINCIPALS } from "../page/action.ts";
import { ViewMountContext } from "../page/context.ts";
import { type Accessor, createMemo } from "../solid/reactive.ts";

/** List the principals with a permission on an object. */
export function useSubjects(
    object: Accessor<ObjectReference>,
    permission: Accessor<string>,
): Accessor<readonly ObjectReference[]> {
    // ask the object's scope, again as the object, permission or clients change
    const mount = useContext(ViewMountContext);

    return createMemo(async () => {
        const target = object();
        const client = present(
            mount().clients().get(target.scope),
            `the client of scope '${target.scope}'`,
        );

        return await ActionHost.lookup(client, target, permission(), PRINCIPALS);
    });
}
