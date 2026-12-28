import { fileURLToPath } from "node:url";
import { type AfterTransform, registerAfterTransform } from "@destack/package/bun/plugin";
import { ViewModule } from "./module.ts";
import type { ViewTransform } from "./transform.ts";

/** Compile the views a Bun process renders to text. */
function compileViews(): AfterTransform {
    let opening: Promise<ViewTransform> | undefined;

    return async (code, path) => {
        if (!ViewModule.isCompiled(code, path)) {
            return undefined;
        }

        // open the compilers at the first view, so a process without one starts without them
        opening ??= openTransform();
        const transform = await opening;

        return { contents: await transform.compile(code, path), loader: "ts" };
    };
}

/** Open the compilers for the views of this process. */
async function openTransform(): Promise<ViewTransform> {
    const { BunEnvironment } = await import("@destack/environment/bun");
    const { ViewTransform } = await import("./transform.ts");

    return await ViewTransform.open({
        mode: "bun",
        directory: fileURLToPath(new URL("../..", import.meta.url)),
        environment: BunEnvironment.system,
    });
}

registerAfterTransform(compileViews());
