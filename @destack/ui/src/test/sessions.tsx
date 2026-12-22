import { type JSX, LayoutCatalog, LayoutQuery, useClient } from "@destack/view";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { ObjectLayoutCalendar, ObjectLayoutDisplay } from "../object-layout/display.tsx";
import { ObjectLayoutContent } from "../object-layout/status.tsx";
import { session, type Session } from "./session.ts";

/** Refuse opening an object, as the wiki has no page of one. */
function refuse(): never {
    throw new TypeError("the wiki opens no objects");
}

/** Render the space's sessions on their calendar. */
export default function Sessions(): JSX.Element {
    // follow the sessions by their calendar layout
    const client = useClient({ session });
    const query = new LayoutQuery<Session>(client.session, {
        catalog: new LayoutCatalog(session),
        within: {},
    });

    return (
        <ObjectNavigationContext
            value={{ link: () => undefined, open: refuse, enter: refuse, show: refuse }}
        >
            <ObjectLayoutContent query={query}>
                <ObjectLayoutDisplay query={query} scroll="page">
                    <ObjectLayoutCalendar />
                </ObjectLayoutDisplay>
            </ObjectLayoutContent>
        </ObjectNavigationContext>
    );
}
