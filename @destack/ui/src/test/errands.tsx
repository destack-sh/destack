import { type JSX, LayoutCatalog, LayoutQuery, useClient } from "@destack/view";
import { ObjectLayoutDisplay } from "../object-layout/display.tsx";
import { ObjectLayoutContent } from "../object-layout/status.tsx";
import { errand } from "./errand.ts";

/** Render the space's errands on their board. */
export default function Errands(): JSX.Element {
    // follow the errands by their board layout
    const client = useClient({ errand });
    const query = new LayoutQuery(client.errand, {
        catalog: new LayoutCatalog(errand),
        within: {},
    });

    return (
        <ObjectLayoutContent query={query}>
            <ObjectLayoutDisplay query={query} />
        </ObjectLayoutContent>
    );
}
