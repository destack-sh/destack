import { fileURLToPath } from "node:url";
import { modulePlugin } from "@destack/package/vite";
import { ModuleTransformer } from "@destack/package/transform";
import { Resolver } from "@destack/package/resolver";
import { testHost } from "@destack/test/host";
import { rolldown } from "rolldown";

/** Bundle a module and the modules its deploy supplies for workerd, as one ES module. */
export async function bundleWorker(
    module: URL,
    supplied: Readonly<Record<string, string>> = {},
): Promise<string> {
    // bundle the module for the Workers runtime, leaving its built-in modules to it
    const bundle = await rolldown({
        input: fileURLToPath(module),
        platform: "browser",
        resolve: { conditionNames: ["workerd", "worker", "browser"] },
        external: [/^node:/u, /^cloudflare:/u],
        plugins: [
            {
                name: "supplied",
                resolveId: (specifier) =>
                    Object.hasOwn(supplied, specifier) ? specifier : undefined,
                load: (id) => supplied[id],
            },
            modulePlugin(
                new ModuleTransformer({
                    resolver: new Resolver(testHost().files, {
                        source: import.meta.destack.package.version,
                    }),
                }),
            ),
        ],
    });
    const { output } = await bundle.generate({ format: "esm", codeSplitting: false });
    const [chunk] = output;

    return chunk.code;
}
