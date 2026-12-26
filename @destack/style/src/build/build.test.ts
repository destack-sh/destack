import { testSimulation } from "@destack/test/world";
import type { Environment } from "@destack/environment";
import { present, schema } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, createServer, type InlineConfig, type Plugin, type Rolldown } from "vite";
import { styleExtension } from "./build.ts";
import { Resolver } from "@destack/package/resolver";

/** The rule of the plum style. */
const PLUM = "  .xjjgwud {\n    color: plum;\n  }\n";

/** The rule of the teal style. */
const TEAL = "  .xy1w8w {\n    color: teal;\n  }\n";

/** The package directory, where the fixture modules resolve `@destack/style`. */
const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** Write the expected sheet of some color rules. */
function layered(...rules: readonly string[]): string {
    const layers = Array.from({ length: 16 }, (_, index) => `priority${String(index + 1)}`);

    return [
        `@layer ${["base", "components", ...layers.slice(0, 3)].join(", ")};\n`,
        `@layer priority4 {\n${rules.join("\n")}}\n`,
        `@layer ${layers.slice(4).join(", ")};\n`,
    ].join("\n");
}

/** Serve modules by name: an entry, a lazy page with a stylesheet, and one-color StyleX styles. */
function fixtures(): Plugin {
    return {
        name: "fixtures",
        resolveId: (id) =>
            id.startsWith("/fixture/")
                ? `${ROOT}src/build${id}${id.endsWith(".css") ? "" : ".ts"}`
                : undefined,
        load: (id) => {
            // write an entry with a sheet, and one with an exported style
            if (id.endsWith("/fixture/entry.ts")) {
                return `import "virtual:stylex.css";\nimport "/fixture/teal";\nvoid import("/fixture/page");\n`;
            } else if (id.endsWith("/fixture/bare.ts")) {
                return `export { styles } from "/fixture/plum";\n`;
            } else if (id.endsWith("/fixture/pair.ts")) {
                return `import "/fixture/teal";\nimport "/fixture/plum";\n`;
            } else if (id.endsWith("/fixture/frame-solo.ts")) {
                return `import "virtual:stylex.css";\nimport "/fixture/frame";\n`;
            } else if (id.endsWith("/fixture/room-solo.ts")) {
                return `import "virtual:stylex.css";\nimport { room } from "/fixture/room.stylex";\nexport { room };\n`;
            } else if (id.endsWith("/fixture/solo.ts")) {
                return `import "virtual:stylex.css";\nimport "/fixture/teal";\n`;
            }
            // write two entries sharing the module that loads the sheet and a style
            else if (id.endsWith("/fixture/one.ts") || id.endsWith("/fixture/two.ts")) {
                return `import "/fixture/shared";\nvoid import("/fixture/page");\n`;
            } else if (id.endsWith("/fixture/shared.ts")) {
                return `import "virtual:stylex.css";\nimport "/fixture/teal";\n`;
            }
            // write the lazy page, with a stylesheet of its own and a style
            else if (id.endsWith("/fixture/page.ts")) {
                return `import "/fixture/page.css";\nimport "/fixture/plum";\n`;
            } else if (id.endsWith("/fixture/page.css")) {
                return ".page { margin: 0 }\n";
            }

            // write a module whose style stands under a constant another module defines
            else if (id.endsWith("/fixture/hover.ts")) {
                return `import * as style from "@destack/style";\nimport { media } from "../../stylex/media.stylex.ts";\nexport const styles = style.create({ text: { color: { default: "teal", ":hover": { default: null, [media.hover]: "plum" } } } });\n`;
            }

            // write a module whose styles stand below what has something
            else if (id.endsWith("/fixture/below.ts")) {
                return `import * as style from "@destack/style";\nexport const styles = style.create({ text: { color: { default: null, ":is(nav:has(a) > *)": "teal", ":is(nav:has(a) > :last-child)": "plum", ":is(nav > a)": "navy" }, "::before": { color: { default: null, ":is(nav:has(a) > *)": "red" } } } });\n`;
            } else if (id.endsWith("/fixture/below-solo.ts")) {
                return `import "virtual:stylex.css";\nimport "/fixture/below";\n`;
            }

            // write a module whose style reads a variable a package's source declares
            else if (id.endsWith("/fixture/frame.ts")) {
                return `import * as style from "@destack/style";\nimport { frame } from "@destack/style/frame.stylex";\nexport const styles = style.create({ text: { maxWidth: frame.max } });\n`;
            }

            // write a module that defines a variable with a type
            else if (id.endsWith("/fixture/room.stylex.ts")) {
                return `import { defineVars, types } from "@destack/style";\nexport const room = defineVars({ margin: types.length("0px") });\n`;
            }

            // write a module whose one style sets the color its name gives
            const color = /\/fixture\/([a-z]+)\.ts$/u.exec(id)?.[1];
            if (color === undefined) {
                return undefined;
            }

            return `import * as style from "@destack/style";\nexport const styles = style.create({ text: { color: "${color}" } });\n`;
        },
    };
}

/** Configure a package that uses `@destack/style`, the fixtures' by default. */
function configure(environment: Environment<"files">, directory: string = ROOT): InlineConfig {
    return {
        root: directory,
        configFile: false,
        logLevel: "silent",
        resolve: {
            alias: [{ find: /^@destack\/style$/u, replacement: `${ROOT}src/stylex/style.ts` }],
        },
        plugins: [
            fixtures(),
            styleExtension.transform({
                directory,
                dependencies: {},
                runtime: "browser",
                server: false,
                mode: "release",
                resolver: new Resolver(environment.files, {
                    source: import.meta.destack.package.version,
                }),
                environment,
            }),
        ],
    };
}

/** Build entries with styles compiled as a package that uses `@destack/style` does. */
async function bundle(
    environment: Environment<"files">,
    entry: string | readonly string[],
): ReturnType<typeof build> {
    return await build({
        ...configure(environment),
        build: {
            write: false,
            minify: false,
            rolldownOptions: { input: [entry].flat(), preserveEntrySignatures: "strict" },
        },
    });
}

/** Build entries and read each stylesheet by the names of the chunks that load it. */
async function stylesheets(
    environment: Environment<"files">,
    entry: string | readonly string[],
): Promise<Record<string, string>> {
    // build the entries
    const output = await bundle(environment, entry);
    const results = Array.isArray(output) ? output : [output];
    const files = results.flatMap(
        (result): readonly (Rolldown.OutputChunk | Rolldown.OutputAsset)[] =>
            "output" in result ? result.output : [],
    );

    return Object.fromEntries(
        files
            .filter(
                (file): file is Rolldown.OutputAsset =>
                    file.type === "asset" && file.fileName.endsWith(".css"),
            )
            .map((file): [string, string] => [file.names.join(", "), String(file.source)]),
    );
}

test("write rules per build", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    expect(await stylesheets(environment, "/fixture/entry")).toEqual({
        "page.css": ".page { margin: 0 }\n",
        "stylex.css": layered(PLUM, TEAL),
    });
});

test("share a chunk's stylesheet", async () => {
    // read the sheets whatever the bundler names the shared chunk
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const sheets = await stylesheets(environment, ["/fixture/one", "/fixture/two"]);

    expect(Object.values(sheets).toSorted()).toEqual([
        ".page { margin: 0 }\n",
        layered(PLUM, TEAL),
    ]);
});

test("link a chunk with styles to its stylesheet", async () => {
    // read the stylesheets of each chunk
    await using simulation = testSimulation();
    const result = await bundle(simulation.environment("test"), "/fixture/bare");
    const outputs = (Array.isArray(result) ? result : [result]).flatMap((each) =>
        "output" in each ? each.output : [],
    );
    const sheet = outputs.find((each) => each.type === "asset" && each.names[0] === "stylex.css");
    const linked = outputs.flatMap((each) =>
        each.type === "chunk"
            ? [[each.name, each.viteMetadata?.importedCss.has(sheet?.fileName ?? "")] as const]
            : [],
    );

    // expect the sheet on the chunk
    expect(Object.fromEntries(linked)).toEqual({ bare: true });
});

test("keep constants for dependents", async () => {
    // read the constants file
    await using simulation = testSimulation();
    const result = await bundle(simulation.environment("test"), "/fixture/hover");
    const outputs = (Array.isArray(result) ? result : [result]).flatMap((each) =>
        "output" in each ? each.output : [],
    );
    const kept = outputs.find((each) => each.fileName === "stylex.json");
    const files = schema
        .array(
            schema.tuple([
                schema.string(),
                schema.array(
                    schema.tuple([
                        schema.string(),
                        schema.looseObject({ constKey: schema.string().exactOptional() }),
                        schema.number(),
                    ]),
                ),
            ]),
        )
        .parse(JSON.parse(kept?.type === "asset" ? String(kept.source) : "[]"));

    // expect the constants without other rules
    expect(
        files.map(([module, rules]) => [
            module,
            rules.every(([key, rule]) => rule.constKey === key),
        ]),
    ).toEqual([["src/stylex/media.stylex.ts", true]]);
});

test("sort rules by module", async () => {
    // build teal before plum
    await using simulation = testSimulation();
    const sheets = await stylesheets(simulation.environment("test"), "/fixture/pair");

    // expect plum before teal
    expect(sheets).toEqual({ "stylex.css": layered(PLUM, TEAL) });
});

test("add the variables of a source dependency", async () => {
    // build a style reading frame.max, whose import StyleX inlines
    await using simulation = testSimulation();
    const sheets = await stylesheets(simulation.environment("test"), "/fixture/frame-solo");

    // expect the frame's defaults beside the style
    expect(sheets).toEqual({
        "stylex.css":
            "@layer base, components;\n\n@layer priority1 {\n  :root, .xbr9v0v {\n    --x1ahd47n: 4;\n    --xz4nddh: 16px;\n    --xjh51rp: 16px;\n    --xsz97al: 80rem;\n  }\n\n  @media (width >= 64rem) {\n    :root, .xbr9v0v {\n      --x1ahd47n: 12;\n    }\n  }\n\n  @media (width >= 40rem) {\n    :root, .xbr9v0v {\n      --x1ahd47n: 8;\n      --xz4nddh: 24px;\n      --xjh51rp: 24px;\n    }\n  }\n}\n\n@layer priority2, priority3, priority4;\n\n@layer priority5 {\n  .x18cpx1y {\n    max-width: var(--xsz97al);\n  }\n}\n\n@layer priority6, priority7, priority8, priority9, priority10, priority11, priority12, priority13, priority14, priority15, priority16;\n",
    });
});

test("layer a variable with a type like any other", async () => {
    // build the variable, whose type StyleX leaves out of the layers
    await using simulation = testSimulation();
    const sheets = await stylesheets(simulation.environment("test"), "/fixture/room-solo");

    // expect its type and its default in the first layer
    expect(sheets).toEqual({
        "stylex.css":
            '@layer base, components;\n\n@layer priority1 {\n  @property --xyc52t6 {\n    syntax: "<length>";\n    inherits: true;\n    initial-value: 0;\n  }\n\n  :root, .xj4qhx9 {\n    --xyc52t6: 0px;\n  }\n}\n\n@layer priority2, priority3, priority4, priority5, priority6, priority7, priority8, priority9, priority10, priority11, priority12, priority13, priority14, priority15, priority16;\n',
    });
});

test("end a selector in its own class", async () => {
    // build styles below any element that has a link
    await using simulation = testSimulation();
    const sheets = await stylesheets(simulation.environment("test"), "/fixture/below-solo");

    // expect the rule's class in place of any element, and a tag as it stands
    expect(sheets).toEqual({
        "stylex.css": [
            "@layer base, components, priority1, priority2, priority3;\n",
            "@layer priority4 {",
            "  .x1mlpmhs:is(nav > a) {\n    color: navy;\n  }\n",
            "  .x20oj9l:is(nav:has(a) > :where(.x20oj9l):last-child) {\n    color: plum;\n  }\n",
            "  .x145a53i:is(nav:has(a) > :where(.x145a53i)) {\n    color: teal;\n  }\n}\n",
            "@layer priority5, priority6, priority7, priority8;\n",
            "@layer priority9 {",
            "  .xzfqs2e:is(nav:has(a) > :where(.xzfqs2e)):before {\n    color: red;\n  }\n}\n",
            "@layer priority10, priority11, priority12, priority13, priority14, priority15, priority16;\n",
        ].join("\n"),
    });
});

test("reset between builds", async () => {
    // build a bundle using plum and teal, then one using teal alone
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await bundle(environment, "/fixture/entry");
    const sheets = await stylesheets(environment, "/fixture/solo");

    expect(sheets).toEqual({
        "stylex.css": layered(TEAL),
    });
});

/** Serve a package on a development server, and read the sheet that a module imports. */
async function serve(environment: Environment<"files">, directory?: string) {
    const server = await createServer({
        ...configure(environment, directory),
        server: { middlewareMode: true, ws: false },
        optimizeDeps: { noDiscovery: true },
    });
    onTestFinished(() => server.close());
    const { client } = server.environments;

    return async (path: string) => {
        // read the sheet that the module imports
        const module = await client.transformRequest(path);
        const sheet = /["']([^"']*virtual:stylex\.css\?rules=[0-9a-f]{64})["']/u.exec(
            present(module, `module '${path}'`).code,
        )?.[1];

        return await client.pluginContainer.load(
            present(
                await client.pluginContainer.resolveId(
                    present(sheet, "its sheet").replace(/^.*?virtual:/u, "virtual:"),
                ),
                "the sheet",
            ).id,
        );
    };
}

test("serve each module's own styles on a development server", async () => {
    // serve the teal and the plum module
    await using simulation = testSimulation();
    const sheet = await serve(simulation.environment("test"));

    expect([await sheet("/fixture/teal"), await sheet("/fixture/plum")]).toEqual([
        layered(TEAL),
        layered(PLUM),
    ]);
});

test("serve the constants of a package on a development server", async () => {
    // write a package with a constant, a style of it, and a style beside code that reads it
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("ink-");
    const write = (name: string, text: string) => files.writeTextFile(join(directory, name), text);
    const ink = (color: string) =>
        write(
            "ink.stylex.ts",
            `import { defineConsts } from "@destack/style";\nexport const ink = defineConsts({ text: "${color}" });\n`,
        );
    const label = `import * as style from "@destack/style";\nimport { ink } from "./ink.stylex";\nexport const styles = style.create({ text: { color: ink.text } });\n`;
    await write("package.json", `{ "name": "@example/ink" }`);
    await write("label.ts", label);
    await write("title.ts", `${label}export const text = ink.text;\n`);
    await ink("teal");

    // read the sheet of each style
    const sheet = await serve(environment, directory);
    const sheets = () => Promise.all([sheet("/label.ts"), sheet("/title.ts")]);
    const teal = layered("  .xbfi8fv {\n    color: teal;\n  }\n");
    expect(await sheets()).toEqual([teal, teal]);

    // change the constant, which gives both another sheet
    await ink("plum");
    const plum = layered("  .xbfi8fv {\n    color: plum;\n  }\n");
    await expect.poll(sheets).toEqual([plum, plum]);
});
