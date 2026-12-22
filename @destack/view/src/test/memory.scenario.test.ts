import { afterAll, beforeAll, expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { CompilerPool, type LocalBuildStore } from "@destack/build";
import { testStore } from "@destack/build/test";
import { Toolchain } from "@destack/check/toolchain";
import { OriginPath } from "@destack/package";
import { Digest, present, schema } from "@destack/schema";
import { fileURLToPath } from "node:url";
import { CONTEXT_ELEMENT } from "../declare/context.ts";
import { ScenarioOrigin, ScenarioServer } from "./memory.ts";

// @vitest-environment node

/** The notes app, which declares a notebooks view. */
const NOTES = fileURLToPath(new URL("../../tests/fixture/notes/", import.meta.url));

/** The origin the requests name, which the server answers whatever its host. */
const ORIGIN = "http://notes.localhost";

/** The page's context script, with the digest of its image. */
const CONTEXT = new RegExp(
    `<script type="application/json" id="${CONTEXT_ELEMENT}">(.*?)</script>`,
    "su",
);

/** The checkout's test store. */
let store: LocalBuildStore;
/** The compilers building into the store. */
let compilers: CompilerPool;
/** The notes app's scenario server, built once. */
let server: ScenarioServer;

beforeAll(async () => {
    store = await testStore();
    compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    server = await ScenarioServer.open(
        NOTES,
        store,
        compilers,
        true,
        undefined,
        false,
        undefined,
        testHost(),
    );
});

afterAll(async () => {
    await compilers[Symbol.asyncDispose]();
    await store[Symbol.asyncDispose]();
});

/** Answer a request for a path of the scenario page. */
async function answer(path: string): Promise<Response> {
    return await server.answer(new Request(`${ORIGIN}${path}`));
}

test("refuse paths the scenario page does not serve", async () => {
    // read a build of the page's image, through the image its context names
    const page = await (await answer(OriginPath.scenario)).text();
    const context = schema
        .looseObject({ build: Digest })
        .parse(JSON.parse(present(CONTEXT.exec(page)?.[1], "the page's context")));
    const image = schema
        .looseObject({ builds: schema.record(schema.string(), schema.unknown()) })
        .parse(await (await answer(`${OriginPath.build}/${context.build}`)).json());
    const [build] = Object.keys(image.builds);

    // refuse a chunk outside the bundle, a file outside a build, and a path outside the page
    expect([
        await refusal(() => answer(`${OriginPath.chunk}/missing.js`)),
        await refusal(() => answer(`${OriginPath.build}/${build}/missing.txt`)),
        await refusal(() => answer("/command/")),
    ]).toEqual([
        ["NOT_FOUND", "VIEW_NOT_FOUND", "chunk 'missing.js' of the scenario page not found"],
        ["NOT_FOUND", "VIEW_NOT_FOUND", "file 'missing.txt' of the build not found"],
        [
            "NOT_FOUND",
            "VIEW_NOT_FOUND",
            "path '/command/' of the scenario page not found: it is outside its page, builds and site",
        ],
    ]);
});

test("list the packages a page is built from", async () => {
    // build the page, and take two of the packages behind it with its own
    await server.ensure();
    const expected = ["@destack/object", "@destack/view"].map((name) =>
        fileURLToPath(new URL(`../../../${name.split("/")[1]}`, import.meta.url)),
    );
    const { directories } = server;

    expect([
        directories.at(-1),
        expected.filter((directory) => directories.includes(directory)),
    ]).toEqual([NOTES.slice(0, -1), expected]);
});

test("refuse a package of another engine", async () => {
    // copy the name of an engine package into another folder
    const host = testHost();
    const root = await host.files.realPath(await host.files.makeTemporaryDirectory("engine-"));
    const manifest = new TextEncoder().encode('{ "name": "@destack/ui" }');
    await host.files.writeFile(`${root}/package.json`, manifest);
    const own = fileURLToPath(new URL("../../../ui", import.meta.url));

    // open its page
    const opened = refusal(() =>
        ScenarioOrigin.open({ root, store, compilers, environment: host, isOpen: true }),
    );

    expect(await opened).toEqual([
        "BAD_REQUEST",
        "SOURCE_INVALID",
        `source '${root}' is invalid: the running engine has '@destack/ui' at '${own}'`,
    ]);
});
