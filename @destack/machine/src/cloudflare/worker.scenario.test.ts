import { BUNDLE_FORMAT, type BuildBundleManifest } from "@destack/build/bundle";
import { DISTRIBUTION_MODULE, OriginPath } from "@destack/package";
import {
    BuildLayerTable,
    LAYER_BLOBS,
    LAYER_CACHE_KEY,
    LAYER_FILES,
    LAYER_INDEX,
    LAYER_REFERENCES,
} from "@destack/package/manifest";
import { WORKERD_COMPATIBILITY_DATE, WORKERD_COMPATIBILITY_FLAGS } from "@destack/package/runtime";
import { Digest } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { Miniflare, type Request, Response } from "miniflare";
import machinePackage from "../package.ts";
import { bundleWorker } from "./test/bundle.ts";

/** The code of the platform's one chunk. */
const CODE = "export const shared = 1;\n";

test("serve chunks after an aborted request", async () => {
    // lay out a platform bundle of one chunk
    const { crypto } = testHost();
    const chunk = await Digest.of(new TextEncoder().encode(CODE), crypto);
    const manifest: BuildBundleManifest = {
        format: BUNDLE_FORMAT.tag,
        runtime: "browser",
        linkage: "static",
        images: [chunk],
        chunks: { [chunk]: { code: chunk, imports: [], dynamicImports: [], assets: [] } },
        exports: {},
        imports: {},
        assets: {},
    };
    const text = JSON.stringify(manifest);
    const bundle = await Digest.of(new TextEncoder().encode(text), crypto);
    const files = [
        { digest: chunk, size: CODE.length },
        { digest: bundle, size: text.length },
    ];
    const blobs = new Map<string, string | Uint8Array<ArrayBuffer>>([
        [`/${LAYER_BLOBS}/${chunk}`, CODE],
        [`/${LAYER_BLOBS}/${bundle}`, text],
        [`/${LAYER_FILES}`, BuildLayerTable.encode(files)],
        [`/${LAYER_REFERENCES}`, new Uint8Array()],
        [
            `/${LAYER_INDEX}`,
            JSON.stringify({
                cacheKey: LAYER_CACHE_KEY,
                releases: [],
                images: {},
                host: { builds: {}, links: {} },
                bundles: [
                    { digest: bundle, runtime: "browser", linkage: "static", images: [chunk] },
                ],
                history: [],
                attachments: {},
                builds: {},
                sizes: {},
                machine: "cloud",
            }),
        ],
    ]);

    // supply a distribution of the machine alone
    const { id, name, version } = machinePackage;
    const distribution = {
        releases: [{ package: { id, name, version }, role: "host", images: { workerd: chunk } }],
        isLayered: true,
    };
    const script = await bundleWorker(new URL("./test/machine.ts", import.meta.url), {
        [DISTRIBUTION_MODULE]: `export default ${JSON.stringify(distribution)};`,
    });

    // serve the machine over the layer
    const worker = new Miniflare({
        modules: [{ type: "ESModule", path: "index.js", contents: script }],
        compatibilityDate: WORKERD_COMPATIBILITY_DATE,
        compatibilityFlags: [...WORKERD_COMPATIBILITY_FLAGS],
        durableObjects: { PARTITION: { className: "Partition", useSQLite: true } },
        bindings: {
            DESTACK_JURISDICTION: "none",
            DESTACK_MACHINE_ID: "machine-01996ab0-0000-7000-8000-00000000f001",
            DESTACK_ORIGIN: "https://machine.example",
            DESTACK_PEERS: "{}",
            DESTACK_SPACE_DOMAIN: "space.example",
            DESTACK_UNIVERSE: JSON.stringify({
                origin: "https://universe.example",
                domains: {
                    machine: "machine.example",
                    site: "site.example",
                    space: "space.example",
                },
            }),
        },
        serviceBindings: {
            RELEASES: async (request: Request) => {
                const blob = blobs.get(new URL(request.url).pathname);

                return new Response(blob, { status: blob === undefined ? 404 : 200 });
            },
            UNIVERSE: async () => new Response(null, { status: 404 }),
        },
    });
    onTestFinished(() => worker.dispose());

    // abort a request for the chunk, then ask for it at once and again
    const address = `https://ada.space.example${OriginPath.chunk}/${chunk}.js`;
    const first = await worker.dispatchFetch(`${address}?abort`);
    const aborted = await first.text();
    const ask = async () => {
        const response = await worker.dispatchFetch(address);

        return [response.status, await response.text()];
    };
    const together = await Promise.all([ask(), ask(), ask()]);
    const later = await ask();

    // answer each with the chunk
    expect({ aborted, together, later }).toEqual({
        aborted: "aborted",
        together: [
            [200, CODE],
            [200, CODE],
            [200, CODE],
        ],
        later: [200, CODE],
    });
});
