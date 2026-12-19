import type { Choice } from "@destack/object";
import type { ObjectReference, ObjectTypeReference } from "@destack/sync";
import { useContext } from "solid-js";
import { ActionHost } from "../page/action.ts";
import { ViewMountContext } from "../page/context.ts";
import { useLocale } from "../page/locale.ts";
import { type Accessor, createMemo } from "../solid/reactive.ts";

/** List the people and installations with a permission on an object, each titled. */
export function useSubjects(
    object: Accessor<ObjectReference>,
    permission: Accessor<string>,
    kinds: readonly ObjectTypeReference[],
): Accessor<readonly Choice[]> {
    // ask the object's space, again as the object, permission or clients change
    const mount = useContext(ViewMountContext);
    const locale = useLocale();

    return createMemo(async () => {
        const { clients, open } = mount();

        return await ActionHost.subjects(
            { clients: clients(), open },
            object(),
            permission(),
            kinds,
            locale(),
        );
    });
}
