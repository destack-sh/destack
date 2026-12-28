import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BunEnvironment } from "@destack/environment/bun";
import { registerAfterTransform } from "@destack/package/bun/plugin";
import { readFont } from "../build/font.ts";
import { ViewModule } from "../bun/module.ts";
import { TransformMode, ViewTransform } from "../bun/transform.ts";

/** Compile the package's views and serve the assets they import. */
async function registerDomTransforms(): Promise<void> {
    // read what the tests' modules compile for, and load the console and window hooks of a page
    const environment = BunEnvironment.system;
    const { variables } = environment.process;
    const mode = TransformMode.parse(variables["DESTACK_TEST_TRANSFORM_MODE"] ?? "dom");
    const isPage = mode === "dom" || mode === "hydration";
    if (mode !== "bun") {
        await import("./console.ts");
    }
    if (isPage) {
        await import("./window.ts");
    }

    // resolve the framework, ignore CSS imports and compile `?font` imports as fontPlugin does
    await environment.process.runtime.plugin({
        name: "destack-dom-assets",
        setup(build) {
            // resolve the framework from this installation, as an app's folder has none
            build.onResolve({ filter: /^(?:solid-js|@solidjs\/web)(?:\/|$)/u }, ({ path }) => ({
                path: fileURLToPath(import.meta.resolve(path)),
            }));

            // load styles as nothing and fonts as their metrics
            build.onLoad({ filter: /\.css$/u }, () => ({ contents: "", loader: "js" }));
            build.onResolve({ filter: /\?font$/u }, ({ path, importer }) => {
                const specifier = path.slice(0, -"?font".length);
                const resolved = specifier.startsWith(".")
                    ? resolve(dirname(importer), specifier)
                    : createRequire(importer).resolve(specifier);

                return { path: resolved, namespace: "destack-font" };
            });
            build.onLoad({ filter: /.*/u, namespace: "destack-font" }, async ({ path }) => {
                const bytes = await environment.files.readFile(path);
                const font = await readFont(bytes);

                return {
                    contents: `export default { ...${JSON.stringify(font)}, url: ${JSON.stringify(`/@fs${path}`)} };\n`,
                    loader: "js",
                };
            });
        },
    });

    // compile the views, with a page's asset addresses on the origin serving them
    const transform = await ViewTransform.open({
        mode,
        directory: environment.process.workingDirectory,
        environment,
    });

    // load the compilers before a page's addresses replace those of their modules
    if (isPage) {
        await transform.load();
    }
    registerAfterTransform(async (code, path) => {
        // skip a module with neither a view nor an address
        const hasAddress = isPage && code.includes("import.meta.url");
        const isCompiled = ViewModule.isCompiled(code, path);
        if (!hasAddress && !isCompiled) {
            return undefined;
        }

        // compile it with its address
        const address = JSON.stringify(`http://localhost/@fs${path}`);
        const served = hasAddress ? code.replaceAll("import.meta.url", address) : code;

        return {
            contents: isCompiled ? await transform.compile(served, path) : served,
            loader: "ts",
        };
    });
}

await registerDomTransforms();
