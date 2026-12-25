import { relationship } from "@destack/object";
import { ObjectReference } from "@destack/sync";
import { PRINCIPALS } from "../page/action.ts";
import { type Accessor, createMemo, untrack } from "../solid/reactive.ts";
import { useLookup } from "./lookup.ts";
import { useView } from "../page/context.ts";
import { useClient, useQuery } from "./query.ts";

/** List the principals with a permission on an object, absent if hidden from the person. */
export function useSubjects(
    object: Accessor<ObjectReference | undefined>,
    permission: Accessor<string>,
): Accessor<readonly ObjectReference[] | undefined> {
    // follow the object by its key, as a new reference to the same object asks nothing new
    const key = createMemo(() => {
        const reference = object();

        return reference === undefined ? null : ObjectReference.key(reference);
    });
    const target = createMemo(() => (key() === null ? undefined : untrack(object)));

    // follow the object's relationships in its own scope, which a space's account is for the space
    //  NOTE #Incomplete: changes to the enclosing scopes' relationships show after a reload
    //  NOTE #Robustness: a scope asked before its replica has the change answers as before it
    const lookup = useLookup();
    const view = useView();
    const scope = () => target()?.scope ?? view().space;
    const client = useClient({ relationship }, { scope });
    const relationships = useQuery(() => {
        const reference = target();

        return client.relationship.findMany({
            where: reference === undefined ? { id: { in: [] } } : { object: reference },
        });
    });

    // tell the relationships apart by who has them, as each arrives in several updates
    const given = createMemo(() =>
        relationships()
            .map(({ id, revision }) => `${id} ${String(revision)}`)
            .toSorted()
            .join(),
    );

    // ask the object's scope, again as the relationships change
    return createMemo(() => {
        const reference = target();
        void given();

        return reference === undefined
            ? []
            : lookup.host().subjects(reference, permission(), PRINCIPALS);
    });
}
