import { createSignal, For, Loading, useClient, useQuery } from "@destack/view";
import { notebook } from "../object/index.ts";

/** The notebooks by name, and a button that adds one. */
function NotebookList() {
    // follow the notebooks by name
    const client = useClient({ notebook });
    const notebooks = useQuery(() => client.notebook.findMany({ orderBy: { name: "asc" } }));

    // name each added notebook after those listed, in a width that sorts
    const add = () => {
        const name = `Notebook ${String(notebooks().length + 1).padStart(4, "0")}`;
        void client.notebook.create({ name });
    };

    return (
        <>
            <button type="button" onClick={add}>
                Add
            </button>
            <ul>
                <For each={notebooks()}>{(each) => <li>{each.name}</li>}</For>
            </ul>
        </>
    );
}

/** The notebooks' page, and a button that lists them anew. */
export default function Notebooks() {
    const [round, setRound] = createSignal(1);

    return (
        <main>
            <h1>Notebooks</h1>
            <button type="button" onClick={() => setRound((current) => current + 1)}>
                List again
            </button>
            <Loading fallback={<p>Loading</p>}>
                <For each={[round()]}>{() => <NotebookList />}</For>
            </Loading>
        </main>
    );
}
