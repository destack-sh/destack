import { t } from "@destack/locale";
import { term, type Term } from "@destack/object";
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

/** A space without terms, offering to make one. */
export const objectViewStatusNone = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "none",
    description: t`A space without terms, offering to make one.`,
    parameters: {},
    render: () => <Terms view="dictionary" />,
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
    description: t`A view of proposed terms in a space without terms, offering to make one.`,
    parameters: {},
    render: () => <Terms view="proposed" />,
    then: [
        { count: { text: "No Terms" }, is: 1 },
        { count: { role: "button", name: "Make a term" }, is: 1 },
        { count: { role: "button", name: "Dictionary" }, is: 0 },
    ],
});

/** A view whose condition takes none of the terms, offering the dictionary. */
export const objectViewStatusNarrowed = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "narrowed",
    description: t`A view of proposed terms while none is proposed.`,
    parameters: {},
    render: () => <Terms view="proposed" />,
    when: WIKI_CALLS,
    then: [
        { count: { text: "Nothing in Proposed" }, is: 1 },
        { count: { role: "button", name: "Dictionary" }, is: 1 },
    ],
});

/** Show the dictionary from a view that takes none of the terms. */
export const objectViewStatusShowAll = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "showAll",
    description: t`Show the dictionary from a view that takes none of the terms.`,
    from: objectViewStatusNarrowed,
    parameters: {},
    when: [{ click: { role: "button", name: "Dictionary" } }],
    then: [
        { count: { text: "Incident · accepted" }, is: 1 },
        { count: { text: "Nothing in Proposed" }, is: 0 },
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
            catalog: new ObjectViewCatalog(term),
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
