import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { createSignal } from "@destack/view";
import { Tree, TreeItem } from "./tree.tsx";

/** Notebooks and their notes as a tree, opening a note on selection. */
export const treeNotebooks = defineScenario({
    of: Tree,
    name: "notebooks",
    description: t`Notebooks and their notes as a tree, opening a note on selection.`,
    render: () => {
        const [note, setNote] = createSignal<string>();

        return (
            <Tree aria-label="Notebooks" value={note()} onValueChange={setNote}>
                <TreeItem value="trips" label="Trips" defaultExpanded>
                    <TreeItem value="lisbon" label="Lisbon" />
                    <TreeItem value="porto" label="Porto" />
                </TreeItem>
                <TreeItem value="recipes" label="Recipes" />
            </Tree>
        );
    },
});

/** Notebooks as a tree with trips collapsed and work expanded. */
export const treeWorkExpanded = defineScenario({
    of: Tree,
    name: "workExpanded",
    description: t`Notebooks as a tree with trips collapsed and work expanded, reporting the item a person selects.`,
    render: () => {
        const [selected, setSelected] = createSignal("");

        return (
            <>
                <Tree aria-label="Notebooks" onValueChange={setSelected}>
                    <TreeItem value="trips" label="Trips">
                        <TreeItem value="lisbon" label="Lisbon" />
                        <TreeItem value="porto" label="Porto" />
                    </TreeItem>
                    <TreeItem value="work" label="Work" defaultExpanded>
                        <TreeItem value="plans" label="Plans" />
                    </TreeItem>
                    <TreeItem value="recipes" label="Recipes" />
                </Tree>
                <output>{selected()}</output>
            </>
        );
    },
});

/** Notebooks as a tree with the Lisbon note selected inside its expanded notebook. */
export const treeLisbonSelected = defineScenario({
    of: Tree,
    name: "lisbonSelected",
    description: t`Notebooks as a tree with the Lisbon note selected inside its expanded notebook.`,
    render: (properties) => (
        <Tree {...properties}>
            <TreeItem value="trips" label="Trips" defaultExpanded>
                <TreeItem value="lisbon" label="Lisbon" />
                <TreeItem value="porto" label="Porto" />
            </TreeItem>
            <TreeItem value="recipes" label="Recipes" />
        </Tree>
    ),
    when: [
        {
            set: {
                "aria-label": "Notebooks",
                defaultValue: "lisbon",
            },
        },
    ],
});
