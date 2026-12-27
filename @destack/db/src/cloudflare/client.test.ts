import { WORKERD_COMPATIBILITY_DATE } from "@destack/package/runtime";
import { Miniflare } from "miniflare";
import { fileURLToPath } from "node:url";
import { modulePlugin } from "@destack/package/vite";
import { ModuleTransformer } from "@destack/package/transform";
import { Resolver } from "@destack/package/resolver";
import { rolldown } from "rolldown";
import { testHost } from "@destack/test/host";
import { expect, onTestFinished, testOn } from "@destack/test";

/** Test against SQLite alone, as the file tests its own connector or host. */
const onSqlite = testOn("sqlite");

/** Run the scenario in the Workers runtime with one Durable Object, disposed after the test. */
async function start(): Promise<Miniflare> {
    // bundle the scenario with its declarations' module metadata
    const bundle = await rolldown({
        input: fileURLToPath(new URL("./test/scenario.ts", import.meta.url)),
        platform: "browser",
        resolve: { conditionNames: ["workerd", "worker", "browser"] },
        external: [/^node:/u, /^cloudflare:/u],
        plugins: [
            modulePlugin(
                new ModuleTransformer({
                    resolver: new Resolver(testHost().files, {
                        source: import.meta.destack.package.version,
                    }),
                }),
            ),
        ],
    });
    const { output } = await bundle.generate({ format: "esm" });
    const [chunk] = output;

    // run it with one Durable Object
    const worker = new Miniflare({
        modules: true,
        script: chunk.code,
        compatibilityDate: WORKERD_COMPATIBILITY_DATE,
        compatibilityFlags: ["nodejs_compat"],
        durableObjects: { NOTES: { className: "NoteStore", useSQLite: true } },
    });
    onTestFinished(() => worker.dispose());

    return worker;
}

onSqlite(
    "migrate, write and read a Durable Object's SQLite storage, rolling back only a failed nested transaction",
    async () => {
        const worker = await start();

        // commit the written and the outer rows, without the nested one
        const response = await worker.dispatchFetch("https://notes.test/");
        expect(await answer(response)).toEqual([
            200,
            [
                { id: "a", title: "Changed" },
                { id: "b", title: "Outer" },
            ],
        ]);
    },
);

onSqlite(
    "search the rows of a Durable Object's namespaces, indexed by a migration and as they change",
    async () => {
        const worker = await start();

        // find each namespace's own cards by a word, a pair of characters and several words
        const response = await worker.dispatchFetch("https://notes.test/search");
        expect(await answer(response)).toEqual([
            200,
            ["first", "second"].map(() => ({
                filled: [
                    [300, 8],
                    [300, 6],
                    [11, 6],
                ],
                changed: [
                    [300, 8],
                    [0, null],
                ],
                terms: [{ term: "lodz", rows: 300 }],
            })),
        ]);
    },
);

onSqlite(
    "keep the rows referencing a rebuilt table in a Durable Object, whose storage always enforces foreign keys",
    async () => {
        const worker = await start();

        // rebuild the folders, keeping the document and the page, which still cascade after
        const response = await worker.dispatchFetch("https://notes.test/rebuild");
        expect(await answer(response)).toEqual([
            200,
            {
                folders: [{ id: "f" }],
                documents: [{ id: "d", folderId: "f" }],
                pages: [{ id: "p", documentId: "d" }],
                left: 0,
            },
        ]);
    },
);

onSqlite(
    "store two databases of one declaration in a Durable Object's storage, each namespace with separate rows, index entries, log and plan",
    async () => {
        const worker = await start();

        // read each namespace's row, its playlist's indexed track, its logged insert, and a plan touching only its tables
        const response = await worker.dispatchFetch("https://notes.test/namespaces");
        expect(await answer(response)).toEqual([
            200,
            [1, 2].map((index) => {
                const namespace = index === 1 ? "first" : "second";

                return {
                    rows: [{ id: "a", title: `Entry ${index}` }],
                    tracks: [{ row: "p", position: 0, title: `Track ${index}` }],
                    changes: [["insert", `space-${index}`, { id: "a", title: `Entry ${index}` }]],
                    steps: [
                        `table/${namespace}.destack__durable_scenario__note`,
                        `table/${namespace}.destack__durable_scenario__entry`,
                    ],
                };
            }),
        ]);
    },
);

onSqlite(
    "provision, plan, apply, measure and destroy a workload's database in a Durable Object, opening it through the workload's connector",
    async () => {
        const worker = await start();

        // set up the database in its object, then write, measure and drop its relations
        const response = await worker.dispatchFetch("https://notes.test/host");
        expect(await answer(response)).toEqual([
            200,
            {
                reference: "durable-object:database-01996ab0-0000-7000-8000-00000000d002",
                steps: [
                    "table/database-01996ab0-0000-7000-8000-00000000d002.destack__durable_scenario__entry",
                ],
                rows: [{ id: "a", title: "Kept" }],
                isMeasured: true,
                remaining: [{ count: 0 }],
            },
        ]);
    },
);

onSqlite(
    "drop a namespace whose tables reference each other, in any order, leaving none of its relations",
    async () => {
        const worker = await start();

        // drop a folder before the document, page and memo referencing it, twice over their rows
        const response = await worker.dispatchFetch("https://notes.test/drop");
        expect(await answer(response)).toEqual([200, { first: [], second: [] }]);
    },
);

onSqlite("keep memory databases apart and drop each as it closes", async () => {
    const worker = await start();

    // open two memory databases of one table at once, each holding only its own row, and
    //  neither showing among the storage's own tables
    const response = await worker.dispatchFetch("https://notes.test/memory");
    expect(await answer(response)).toEqual([
        200,
        { rows: [[{ id: "folder-0" }], [{ id: "folder-1" }]], own: [], left: [] },
    ]);
});

onSqlite(
    "write and read rows in statements binding more values than a Durable Object's storage takes at once, or integers it cannot bind",
    async () => {
        const worker = await start();

        // write 80 rows in one statement of 160 values and read them back intact in one
        const response = await worker.dispatchFetch("https://notes.test/parameters");
        expect(await answer(response)).toEqual([
            200,
            {
                isEqual: true,
                stored: { size: "4611686018427387904" },
                bound: { boolean: "real" },
            },
        ]);
    },
);

onSqlite(
    "check emptiness past 100 tables, filter by 150 predicates and a repeated value, log a 70-column row and insert 300 kilobytes within Durable Object SQLite's limits",
    async () => {
        const worker = await start();

        // answer 119 empty tables, the one matching note, the logged row with its 71 fields, and 301 notes
        const response = await worker.dispatchFetch("https://notes.test/limits");
        expect(await answer(response)).toEqual([
            200,
            {
                empty: 119,
                matched: [{ id: "n149", title: "Last" }],
                repeated: [{ id: "n149", title: "Last" }],
                logged: [71],
                notes: 301,
            },
        ]);
    },
);

onSqlite(
    "refuse a transaction's client used past it, even while a later transaction is open",
    async () => {
        const worker = await start();

        // commit only the later transaction's write
        const response = await worker.dispatchFetch("https://notes.test/leaked");
        expect(await answer(response)).toEqual([
            200,
            {
                refused: "the transaction has finished",
                rows: [
                    { id: "a", title: "Kept" },
                    { id: "b", title: "Later" },
                ],
            },
        ]);
    },
);

onSqlite(
    "count the rows a Durable Object's statements read and write, each in the one measure following them",
    async () => {
        const worker = await start();

        // count the insert's rows with key index entries, then the three notes read back
        const response = await worker.dispatchFetch("https://notes.test/rows");
        expect(await answer(response)).toEqual([
            200,
            {
                counts: [
                    [0, 6],
                    [3, 0],
                    [0, 0],
                ],
                notes: 3,
            },
        ]);
    },
);

onSqlite(
    "read another object's database through its reader, refusing other operations and undoing a statement that writes",
    async () => {
        const worker = await start();

        // read a note, a file and a namespace's note, and refuse a measure and a delete
        const response = await worker.dispatchFetch("https://notes.test/reader");
        expect(await answer(response)).toEqual([
            200,
            {
                found: { id: "b", title: "Note b" },
                named: { id: "n", title: "Spaced" },
                measured: "operation 'measure' is invalid: this object only accepts reads",
                files: [["f", "9007199254740991", "0001feff"]],
                stored: ["0001feff"],
                deleted: "read is invalid: a read of another object wrote rows",
                kept: ["a", "b"],
            },
        ]);
    },
);

onSqlite(
    "wake a reader in another object waiting for a row once the object commits it, before its wait ends",
    async () => {
        const worker = await start();
        const objects = await worker.getDurableObjectNamespace("NOTES");
        const response = await objects
            .get(objects.idFromName("waited"))
            .fetch("https://object.test/reader-wait");

        // find the row, woken by the commit rather than the wait's end
        expect(await response.json()).toEqual({ isWoken: true });
    },
);

onSqlite(
    "fail a reader's wait for a database its object never opened, before the wait ends",
    async () => {
        const worker = await start();
        const objects = await worker.getDurableObjectNamespace("NOTES");
        const response = await objects
            .get(objects.idFromName("refused"))
            .fetch("https://object.test/reader-refused");

        // fail with the object's refusal rather than wait in silence
        expect(await response.json()).toEqual({
            failure:
                "connection to database 'unopened' is unavailable: this object has not opened it",
            isAborted: false,
        });
    },
);

/** Read a worker's answer as its status and JSON body, else its text, so a failure shows it. */
async function answer(response: Pick<Response, "status" | "text">): Promise<[number, unknown]> {
    // read the body, then parse it as JSON when it is
    const text = await response.text();
    try {
        return [response.status, JSON.parse(text)];
    } catch {
        return [response.status, text];
    }
}
