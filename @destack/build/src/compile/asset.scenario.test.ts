import { Toolchain } from "@destack/check/toolchain";
import { ViewDescription } from "@destack/package/manifest";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { join } from "node:path";
import { CompilerPool, Workspace } from "../index.ts";
import { LocalBuildStore } from "../store/local.ts";
import { testSimulation } from "../test/world.ts";

/** The schema every package definition names. */
const SCHEMA = "https://destack.app/schemas/destack.json";

test("publish public files unchanged in browser outputs alone", async () => {
    // write a package for the browser and bun, with a public file at the root and one nested
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-build-public-"));
    const directory = join(root, "site");
    await files.mkdir(join(directory, "src"), { recursive: true });
    await files.mkdir(join(directory, "public", "font"), { recursive: true });
    await files.writeTextFile(
        join(root, "bun.lock"),
        JSON.stringify({
            lockfileVersion: 2,
            workspaces: { site: { name: "@fixture/site" } },
            packages: {},
        }),
    );
    await files.writeTextFile(
        join(directory, "package.json"),
        JSON.stringify({
            name: "@fixture/site",
            version: "2026.9.0",
            type: "module",
            exports: { ".": "./src/index.ts" },
        }),
    );
    await files.writeTextFile(
        join(directory, "destack.json"),
        JSON.stringify({
            $schema: SCHEMA,
            id: "package-01a10b00-0000-7000-8000-000000000031",
            role: "library",
            language: "typescript",
            runtimes: ["browser", "bun"],
        }),
    );
    await files.writeTextFile(join(directory, "src", "index.ts"), "export const site = true;\n");
    await files.writeTextFile(join(directory, "public", "sky.svg"), "<svg/>\n");
    await files.writeTextFile(join(directory, "public", "font", "sans.txt"), "sans\n");
    const initialized = await environment.process.spawn(["git", "init", "--quiet", root]).output();
    expect(initialized.code).toBe(0);

    // build both outputs, as a release and in development
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const outputs = {
        browser: { kind: "module", runtime: "browser" },
        bun: { kind: "module", runtime: "bun" },
    } as const;
    const builds = [];
    for (const mode of ["release", "development"] as const) {
        const workspace = await (
            await Workspace.open(directory, compilers)
        ).package(directory, mode);
        builds.push(await workspace.build({ outputs }));
    }

    // find each public file below the browser output's public directory, and none in bun's
    const found = await Promise.all(
        builds.map(async (build) => {
            const { manifest } = build;
            const described = Object.values(manifest.outputs);
            const published = (await build.files())
                .map((file) => file.path)
                .filter((path) =>
                    described.some((output) =>
                        path.startsWith(`${ViewDescription.public(output)}/`),
                    ),
                )
                .toSorted();
            const browser = ViewDescription.public(
                present(manifest.outputs["browser"], "browser output"),
            );
            const text = new TextDecoder().decode(await build.load(`${browser}/sky.svg`));

            return { published, text };
        }),
    );
    const browser = "output/browser/public";
    const expected = {
        published: [`${browser}/font/sans.txt`, `${browser}/sky.svg`],
        text: "<svg/>\n",
    };
    expect(found).toEqual([expected, expected]);
});
