import { term, type Term } from "@destack/object";
import { For, type JSX, LayoutCatalog, LayoutQuery, useClient } from "@destack/view";
import { Button } from "../../src/button/index.ts";
import { LayoutContent } from "../../src/layout/status.tsx";

/** Render the space's terms by the address's view, with a filter matching none. */
export default function Terms(): JSX.Element {
    // follow the terms by the view the address picks
    const client = useClient({ term });
    const query = new LayoutQuery<Term>(
        {
            groups: (options) => client.term.groups(options),
            totals: (options) => client.term.totals(options),
        },
        { catalog: new LayoutCatalog(term), within: {} },
    );

    return (
        <>
            {/* Filter */}
            <Button variant="outline" onClick={() => query.setFilter({ title: "none" })}>
                Filter to none
            </Button>

            {/* Terms, else why there are none */}
            <LayoutContent query={query}>
                <For each={query.groups().flatMap((group) => group.rows)}>
                    {(row) => (
                        <p>
                            {row.title} · {row.status}
                        </p>
                    )}
                </For>
            </LayoutContent>
        </>
    );
}
