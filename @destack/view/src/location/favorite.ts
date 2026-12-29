import { favorite, presentableTrait, toggleFavorite } from "@destack/object";
import { ObjectReference, ObjectTypeReference } from "@destack/sync";
import { onCleanup } from "solid-js";
import type { View } from "../declare/view.ts";
import { useActions } from "../page/action.ts";
import { useClient, useQuery } from "../scope/query.ts";

/** Star the one object the person is on, or take its star away, through the page's actions. */
export function useFavoriteToggle(view: View): void {
    // skip a view that opens no favorites
    if (!view.objects.some((type) => type.same(favorite))) {
        return;
    }

    // follow the person's stars, matched by the whole reference of what each stars
    const actions = useActions();
    const client = useClient({ favorite });
    const stars = useQuery(() => client.favorite.findMany({}));

    // star only the objects of the view's types a sidebar titles
    const starrable = new Set(
        view.objects
            .filter((type) => type.has(presentableTrait) && type.presentation.title !== "parent")
            .map((type) => ObjectTypeReference.key(type.typeReference)),
    );

    // find the star of the object an element acts on
    const starOf = (element: Element | null) => {
        const object = actions.object(element);
        const key = object === undefined ? undefined : ObjectReference.key(object);

        return stars().find((row) => ObjectReference.key(row.object) === key);
    };

    // star an object without one, else take its star away
    onCleanup(
        actions.handle(toggleFavorite, {
            isEnabled: (element) => {
                const object = actions.object(element);

                return object !== undefined && starrable.has(ObjectTypeReference.key(object));
            },
            isOn: (element) => starOf(element) !== undefined,
            run: async ({ element, values: { object } }) => {
                const starred = starOf(element);
                // star it
                if (starred === undefined) {
                    await client.favorite.create({ object });
                }
                // take its star away
                else {
                    await client.favorite.delete({ id: starred.id });
                }
            },
        }),
    );
}
