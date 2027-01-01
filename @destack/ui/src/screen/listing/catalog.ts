import type { LayoutArrangement, ObjectType } from "@destack/object";
import { Submission } from "@destack/object/client";
import { type Accessor, createSignal, LayoutCatalog } from "@destack/view";
import type { ListingSource } from "./widget.ts";

/** Follow a type's layouts as a widget arranges them, with what a person folds on the page. */
export function useListingCatalog(
    type: ObjectType,
    source: Accessor<ListingSource | undefined>,
): LayoutCatalog {
    // start from the arrangement of the widget again once it changes
    const key = () => LayoutCatalog.key(type, source()?.layout ?? type.layout.name);
    const [shown, show] = createSignal<LayoutArrangement | undefined>(() => source()?.arrangement);
    const arrangements = () => {
        const arrangement = shown();

        return arrangement === undefined ? {} : { [key()]: arrangement };
    };

    return new LayoutCatalog(type, [
        arrangements,
        (next) => {
            show(next[key()]);

            return new Submission(Promise.resolve(), Promise.resolve());
        },
    ]);
}
