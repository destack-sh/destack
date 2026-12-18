import { term, type Term } from "@destack/object";
import { For, type JSX, LayoutCatalog, LayoutQuery, useClient } from "@destack/view";
import { Button } from "../../src/button/index.ts";
import {
    LayoutPicker,
    LayoutPickerContent,
    LayoutPickerItem,
    LayoutPickerTrigger,
    LayoutTab,
    LayoutTabs,
    LayoutTabsList,
    LayoutTabsSave,
} from "../../src/layout/layout.tsx";
import { LayoutContent } from "../../src/layout/status.tsx";

/** Render the space's terms, their layouts to pick, and a filter matching none. */
export default function Terms(): JSX.Element {
    // follow the terms by the layout the address picks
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
            {/* Layouts as tabs, with saving the layout shown */}
            <LayoutTabs query={query}>
                <LayoutTabsList>
                    <For each={query.catalog.layouts()}>
                        {(layout) => <LayoutTab layout={layout} />}
                    </For>
                </LayoutTabsList>
                <LayoutTabsSave />
            </LayoutTabs>

            {/* Layouts as a picker */}
            <LayoutPicker query={query}>
                <LayoutPickerTrigger />
                <LayoutPickerContent>
                    <For each={query.catalog.layouts()}>
                        {(layout) => <LayoutPickerItem layout={layout} />}
                    </For>
                </LayoutPickerContent>
            </LayoutPicker>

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
