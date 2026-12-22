import { relationship } from "@destack/object";
import { ObjectReference } from "@destack/sync";
import { PRINCIPALS } from "../page/action.ts";
import { type Accessor, createMemo, untrack } from "../solid/reactive.ts";
import { useLookup } from "./lookup.ts";
import { useClient, useQuery } from "./query.ts";

/** List the principals with a permission on an object, none without one. */
export function useSubjects(
    object: Accessor<ObjectReference | undefined>,
    permission: Accessor<string>,
): Accessor<readonly ObjectReference[]> {
    // follow the object by its key, as a new reference to the same object asks nothing new
    const key = createMemo(() => {
        const reference = object();

        return reference === undefined ? null : ObjectReference.key(reference);
    });
    const target = createMemo(() => (key() === null ? undefined : untrack(object)));

    // follow the object's relationships
    //  NOTE #Incomplete: changes to the enclosing scopes' relationships show after a reload
    const lookup = useLookup();
    const client = useClient({ relationship });
    const relationships = useQuery(() => {
        const asked = key();

        return client.relationship.findMany({
            where: { objectKey: { in: asked === null ? [] : [asked] } },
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
        const asked = target();
        void given();

        return asked === undefined ? [] : lookup.host().subjects(asked, permission(), PRINCIPALS);
    });
}
