import { BuildBundle } from "@destack/build/bundle";
import { OriginPath } from "@destack/package";
import { Digest } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { BundleFiles } from "./file.ts";

test("answer a bundle's chunks and no other request", async () => {
    // link a chunk and a published asset
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto } = environment;
    const code = "export const shared = 1;\n";
    const digest = await Digest.of(new TextEncoder().encode(code), crypto);
    const published = BuildBundle.published("icon.svg");
    const bundle = await BuildBundle.of(
        {
            runtime: "browser",
            linkage: "static",
            images: [digest],
            chunks: new Map([[digest, { code, imports: [], dynamicImports: [], assets: [] }]]),
            exports: new Map(),
            imports: new Map(),
            assets: new Map([[published, new TextEncoder().encode("<svg/>")]]),
        },
        crypto,
    );

    // ask for the chunk, for others and in other ways, counting the opened bundles
    let opened = 0;
    const files = new BundleFiles(environment);
    const ask = async (path: string, init: RequestInit = {}) => {
        const request = new Request(`https://home.destack.test${path}`, init);
        const response = await files.chunk(request, async () => {
            opened += 1;

            return bundle;
        });

        return response === undefined
            ? undefined
            : [
                  response.status,
                  await response.text(),
                  response.headers.get("cache-control"),
                  response.headers.get("access-control-allow-origin"),
              ];
    };
    const immutable = "public, max-age=31536000, immutable";
    expect({
        read: await ask(`${OriginPath.chunk}/${digest}.js`),
        head: await ask(`${OriginPath.chunk}/${digest}.js`, { method: "HEAD" }),
        missing: await ask(`${OriginPath.chunk}/${"0".repeat(64)}.js`),
        post: await ask(`${OriginPath.chunk}/${digest}.js`, { method: "POST" }),
        published: await ask(`${OriginPath.chunk}/${published}`),
        host: await ask(`${OriginPath.chunk}/${BuildBundle.hostModule("solid-js")}`),
        page: await ask("/"),
        opened,
    }).toEqual({
        read: [200, code, immutable, "*"],
        head: [200, "", immutable, "*"],
        missing: undefined,
        post: undefined,
        published: undefined,
        host: undefined,
        page: undefined,
        opened: 3,
    });
});

test("address the service worker", () => {
    const module = BuildBundle.hostModule("@destack/view/service");

    expect(OriginPath.service).toBe(`${OriginPath.chunk}/${module}`);
});
