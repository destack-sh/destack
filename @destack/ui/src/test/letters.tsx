import type { ObjectReference } from "@destack/sync";
import {
    type JSX,
    LayoutCatalog,
    LayoutQuery,
    useClient,
    useLink,
    useLocation,
} from "@destack/view";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { ObjectLayoutDisplay, ObjectLayoutList } from "../object-layout/display.tsx";
import { ObjectLayoutContent } from "../object-layout/status.tsx";
import { letter, type Letter } from "./letter.ts";
import { letterRoutes, wiki } from "./wiki.ts";

/** Refuse a way to open a letter that its list does not use. */
function refuse(): never {
    throw new TypeError("a letter opens by its row");
}

/** Address the page of a letter. */
function target(reference: ObjectReference) {
    return { route: letterRoutes.object, parameters: { letter: reference } };
}

/** Render the space's letters by who wrote them. */
export default function Letters(): JSX.Element {
    // follow the letters by their layout
    const client = useClient({ letter });
    const link = useLink(wiki);
    const [, navigate] = useLocation(wiki);
    const query = new LayoutQuery<Letter>(client.letter, {
        catalog: new LayoutCatalog(letter),
        within: {},
    });

    return (
        <ObjectNavigationContext
            value={{
                link: (reference) => link(target(reference)),
                open: (reference) => navigate(target(reference)),
                enter: refuse,
                show: refuse,
            }}
        >
            <ObjectLayoutContent query={query}>
                <ObjectLayoutDisplay query={query}>
                    <ObjectLayoutList />
                </ObjectLayoutDisplay>
            </ObjectLayoutContent>
        </ObjectNavigationContext>
    );
}
