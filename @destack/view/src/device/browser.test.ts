import { fileURLToPath } from "node:url";
import { expect, test } from "@destack/test";
import { rolldown } from "rolldown";

// @vitest-environment node

/** The packages that draw a page. */
const DRAWING = ["@solidjs/signals", "@solidjs/web", "solid-js"];

test("leave the drawing packages out of the device worker", async () => {
    // bundle the worker and a module that draws
    const [worker, component] = await Promise.all(
        ["./browser.ts", "../solid/component.ts"].map(async (path) => {
            await using bundle = await rolldown({
                input: fileURLToPath(new URL(path, import.meta.url)),
                platform: "browser",
                logLevel: "silent",
            });
            const { output } = await bundle.generate();
            const modules = output.flatMap((file) => (file.type === "chunk" ? file.moduleIds : []));

            return DRAWING.filter((name) =>
                modules.some((module) => module.includes(`node_modules/${name}/`)),
            );
        }),
    );

    // expect them in the drawing module alone
    expect({ worker, component }).toEqual({ worker: [], component: DRAWING });
});
