import { type JSX, LayoutCatalog, LayoutQuery, useClient } from "@destack/view";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { ObjectLayoutDisplay, ObjectLayoutList } from "../object-layout/display.tsx";
import { ObjectLayoutContent } from "../object-layout/status.tsx";
import { letter, type Letter } from "./letter.ts";

/** Refuse opening an object, as the wiki has no page of one. */
function refuse(): never {
    throw new TypeError("the wiki opens no objects");
}

/** Render the space's letters by who wrote them. */
export default function Letters(): JSX.Element {
    // follow the letters by their layout
    const client = useClient({ letter });
    const query = new LayoutQuery<Letter>(client.letter, {
        catalog: new LayoutCatalog(letter),
        within: {},
    });

    return (
        <ObjectNavigationContext
            value={{ link: () => undefined, open: refuse, enter: refuse, show: refuse }}
        >
            <ObjectLayoutContent query={query}>
                <ObjectLayoutDisplay query={query}>
                    <ObjectLayoutList />
                </ObjectLayoutDisplay>
            </ObjectLayoutContent>
        </ObjectNavigationContext>
    );
}
