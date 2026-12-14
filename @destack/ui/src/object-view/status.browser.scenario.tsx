import { t } from "@destack/locale";
import { ObjectView, term, type Term } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import {
    createSignal,
    For,
    type JSX,
    ObjectViewCatalog,
    ObjectViewQuery,
    useClient,
} from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { WIKI_CALLS, wiki } from "../../tests/fixture/wiki.ts";
import { Button } from "../button/index.ts";
import { ObjectViewStatus } from "./status.tsx";

/** The views of the terms: the deprecated ones, and all of them. */
const VIEWS: readonly ObjectView[] = [
    ObjectView.of({
        name: "deprecated",
        title: t.context("title")`Deprecated`,
        where: { status: { in: ["deprecated"] } },
        layout: { kind: "list" },
    }),
    ObjectView.of({ name: "all", title: t.context("title")`All`, layout: { kind: "list" } }),
];

/** A space without terms, offering to make one. */
export const objectViewStatusNone = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "none",
    description: t`A space without terms, offering to make one.`,
    parameters: {},
    render: () => <Terms view="all" />,
    then: [
        { count: { text: "No Terms" }, is: 1 },
        { count: { role: "button", name: "Make a term" }, is: 1 },
    ],
});

/** A view with a condition in a space without terms, offering to make one, not another view. */
export const objectViewStatusNoneNarrowed = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "noneNarrowed",
    description: t`A view of deprecated terms in a space without terms, offering to make one.`,
    parameters: {},
    render: () => <Terms view="deprecated" />,
    then: [
        { count: { text: "No Terms" }, is: 1 },
        { count: { role: "button", name: "Make a term" }, is: 1 },
        { count: { role: "button", name: "All" }, is: 0 },
    ],
});

/** A view whose condition takes none of the terms, offering all of them. */
export const objectViewStatusNarrowed = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "narrowed",
    description: t`A view of deprecated terms while none is deprecated.`,
    parameters: {},
    render: () => <Terms view="deprecated" />,
    when: WIKI_CALLS,
    then: [
        { count: { text: "Nothing in Deprecated" }, is: 1 },
        { count: { role: "button", name: "All" }, is: 1 },
    ],
});

/** Show every term from a view that takes none. */
export const objectViewStatusShowAll = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "showAll",
    description: t`Show every term from a view that takes none.`,
    from: objectViewStatusNarrowed,
    parameters: {},
    when: [{ click: { role: "button", name: "All" } }],
    then: [
        { count: { text: "Incident · accepted" }, is: 1 },
        { count: { text: "Nothing in Deprecated" }, is: 0 },
    ],
});

/** A filter that matches none of the terms, offering to clear it. */
export const objectViewStatusFiltered = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "filtered",
    description: t`A filter that matches none of the terms, offering to clear it.`,
    from: objectViewStatusShowAll,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Filter to none" },
            then: [{ count: { text: "No matches" }, is: 1 }],
        },
        { click: { role: "button", name: "Clear filter" } },
    ],
    then: [{ count: { text: "Incident · accepted" }, is: 1 }],
});

/** Render the space's terms by a view, with a filter matching none. */
function Terms(properties: { readonly view: string }): JSX.Element {
    // follow the terms by the view the person picks
    const client = useClient({ term });
    const [view, setView] = createSignal(properties.view, { ownedWrite: true });
    const query = new ObjectViewQuery<Term>(
        {
            groups: (options) => client.term.groups(options),
            totals: (options) => client.term.totals(options),
        },
        {
            catalog: new ObjectViewCatalog(term, VIEWS),
            get view() {
                return view();
            },
            onView: (name) => void setView(name),
            within: {},
        },
    );

    return (
        <>
            {/* Filter */}
            <Button variant="outline" onClick={() => query.setFilter({ title: "none" })}>
                Filter to none
            </Button>

            {/* Terms, else why there are none */}
            <ObjectViewStatus query={query}>
                <For each={query.groups().flatMap((group) => group.rows)}>
                    {(row) => (
                        <p>
                            {row.title} · {row.status}
                        </p>
                    )}
                </For>
            </ObjectViewStatus>
        </>
    );
}
