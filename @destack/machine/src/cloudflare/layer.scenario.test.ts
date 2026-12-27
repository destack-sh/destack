import {
    BuildLayerTable,
    LAYER_BLOBS,
    LAYER_CACHE_KEY,
    LAYER_FILES,
    LAYER_INDEX,
    LAYER_REFERENCES,
} from "@destack/package/manifest";
import { WORKERD_COMPATIBILITY_DATE, WORKERD_COMPATIBILITY_FLAGS } from "@destack/package/runtime";
import { Digest, schema } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { Miniflare, type Request, Response } from "miniflare";
import { bundleWorker } from "./test/bundle.ts";

/**
 * The rounds the objects read.
 *
 * With a shared promise workerd ran an object's code as another one only once warm:
 * first in round 86, then in every round from 175.
 */
const ROUNDS = 200;

/** The files of a round, enough for several waits of each object at once. */
const FILES = 40;

test("use an object's own storage after a shared layer's read", async () => {
    // lay out the files, each the text of its number
    const { crypto } = testHost();
    const texts = Array.from({ length: ROUNDS * FILES }, (_, index) => `file ${index}`);
    const files = await Promise.all(
        texts.map(async (text) => ({ digest: await Digest.of(text, crypto), size: text.length })),
    );
    const blobs = new Map<string, string | Uint8Array<ArrayBuffer>>([
        ...files.map(
            ({ digest }, index) => [`/${LAYER_BLOBS}/${digest}`, texts[index] ?? ""] as const,
        ),
        [`/${LAYER_FILES}`, BuildLayerTable.encode(files)],
        [`/${LAYER_REFERENCES}`, new Uint8Array()],
        [
            `/${LAYER_INDEX}`,
            JSON.stringify({
                cacheKey: LAYER_CACHE_KEY,
                releases: [],
                images: {},
                host: { builds: {}, links: {} },
                bundles: [],
                history: [],
                attachments: {},
                builds: {},
                sizes: {},
                machine: "cloud",
            }),
        ],
    ]);

    // serve them to a Worker of five objects sharing the layer
    const worker = new Miniflare({
        modules: true,
        script: await bundleWorker(new URL("./test/layer.ts", import.meta.url)),
        compatibilityDate: WORKERD_COMPATIBILITY_DATE,
        compatibilityFlags: [...WORKERD_COMPATIBILITY_FLAGS],
        durableObjects: { READER: { className: "LayerReader", useSQLite: true } },
        serviceBindings: {
            RELEASES: (request: Request) => {
                const blob = blobs.get(new URL(request.url).pathname);

                return new Response(blob, { status: blob === undefined ? 404 : 200 });
            },
        },
    });
    onTestFinished(() => worker.dispose());

    // read new files in each round, as only a file's first read is waited on
    const failures = new Set<string>();
    for (let round = 0; round < ROUNDS; round += 1) {
        const read = files.slice(round * FILES, (round + 1) * FILES).map(({ digest }) => digest);
        const answer = await worker.dispatchFetch("https://layer/", {
            method: "POST",
            body: JSON.stringify({ files: read }),
        });
        for (const failure of schema.array(schema.string()).parse(await answer.json())) {
            failures.add(`round ${round}: ${failure}`);
        }
    }

    expect([...failures]).toEqual([]);
});
