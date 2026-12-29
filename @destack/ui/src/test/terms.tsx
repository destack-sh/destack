import { term, type Term } from "./term.ts";
import { For, type JSX, LayoutCatalog, LayoutQuery, useClient } from "@destack/view";
import { Button } from "../button/index.ts";
import {
    ObjectLayoutPicker,
    ObjectLayoutPickerContent,
    ObjectLayoutPickerItem,
    ObjectLayoutPickerTrigger,
    ObjectLayoutSave,
} from "../object-layout/object-layout.tsx";
import { ObjectLayoutContent } from "../object-layout/status.tsx";

/** Render the space's terms, their layouts to pick, and a filter matching none. */
export default function Terms(): JSX.Element {
    // follow the terms by the layout the address picks
    const client = useClient({ term });
    const query = new LayoutQuery<Term>(client.term, {
        catalog: new LayoutCatalog(term),
        within: {},
    });

    return (
        <>
            {/* Saving the layout shown */}
            <ObjectLayoutSave query={query} />

            {/* Layouts as a picker */}
            <ObjectLayoutPicker query={query}>
                <ObjectLayoutPickerTrigger />
                <ObjectLayoutPickerContent>
                    <For each={query.catalog.layouts()}>
                        {(layout) => <ObjectLayoutPickerItem layout={layout} />}
                    </For>
                </ObjectLayoutPickerContent>
            </ObjectLayoutPicker>

            {/* Filter */}
            <Button variant="outline" onClick={() => query.setFilter({ title: "none" })}>
                Filter to none
            </Button>

            {/* Terms, else why there are none */}
            <ObjectLayoutContent query={query}>
                <For each={query.groups().flatMap((group) => group.rows)}>
                    {(row) => (
                        <p>
                            {row.title} · {row.status}
                        </p>
                    )}
                </For>
            </ObjectLayoutContent>
        </>
    );
}
