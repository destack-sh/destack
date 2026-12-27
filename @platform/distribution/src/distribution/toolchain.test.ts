import { schema } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { toolchainPlugin } from "./toolchain.ts";

/** A function that a page gets as text, with names of the module around it. */
const ONCE = `function once(key) {
    return key in seen ? seen[key] : (seen[key] = import.meta.url);
}`;

/** An arrow function that a page gets as text, whose name is an error elsewhere. */
const FAIL = `(reason) => {
    throw new Error(reason);
}`;

/** A module that reads both as text, and an error of the same name. */
const MODULE = `const seen = {};
${ONCE}
const fail = ${FAIL};
const describe = (fail) => fail.toString();
export const value = once("a");
export const page = [once.toString(), fail.toString()];
export const message = describe(new Error("lost"));
`;

/** What the module exports. */
const Exported = schema.object({
    value: schema.string(),
    page: schema.array(schema.string()),
    message: schema.string(),
});

test("read functions as text in a minified bundle", async () => {
    // install a package with the module
    const { files } = testHost();
    const directory = await files.makeTemporaryDirectory("destack-toolchain-");
    onTestFinished(() => files.remove(directory, { recursive: true, force: true }));
    const installed = join(directory, "node_modules", "vite");
    await files.mkdir(installed, { recursive: true });
    await files.writeTextFile(join(installed, "package.json"), '{"type":"module"}');
    await files.writeTextFile(join(installed, "index.js"), MODULE);
    const entrypoint = join(directory, "main.js");
    await files.writeTextFile(entrypoint, 'export * from "vite";\n');

    // bundle it minified, as an executable's modules are
    const outdir = join(directory, "out");
    // oxlint-disable-next-line destack/no-ambient-effect -- the plugin is one of Bun's bundler
    const built = await Bun.build({
        entrypoints: [entrypoint],
        outdir,
        target: "bun",
        minify: true,
        plugins: [toolchainPlugin("aarch64-apple-darwin", files)],
        define: { "process.env.DESTACK_TOOLCHAIN": JSON.stringify("/toolchain") },
    });
    expect(built.success).toBe(true);

    // expect its URL in the toolchain, both texts as written, and the error's own text
    const exported: unknown = await import(pathToFileURL(join(outdir, "main.js")).href);
    expect(Exported.parse({ ...Object(exported) })).toEqual({
        value: "file:///toolchain/node_modules/vite/index.js",
        page: [ONCE, FAIL],
        message: "Error: lost",
    });
});
