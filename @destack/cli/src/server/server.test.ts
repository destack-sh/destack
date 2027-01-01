import { resolve } from "node:path";
import { expect, test } from "@destack/test";

/** Heavy packages the headless serving machine must not load at startup. */
const FORBIDDEN_AT_START = [
    "playwright",
    "rolldown",
    "@anthropic-ai/sandbox-runtime",
    "node-forge",
    "better-auth",
    "@simplewebauthn/server",
] as const;

test("start a server without build and browser packages", async () => {
    // bundle the headless server with code splitting as production does
    const entry = resolve(import.meta.dirname, "server.ts");
    // oxlint-disable-next-line destack/no-ambient-effect -- inspect the real server bundle graph with Bun.build
    const built = await Bun.build({
        entrypoints: [entry],
        target: "bun",
        format: "esm",
        splitting: true,
        metafile: true,
        external: ["bun:*"],
    });
    expect(built.success).toBe(true);

    // walk only the static import graph of the entry chunk
    const outputs = built.metafile?.outputs ?? {};
    const entryOutput = Object.keys(outputs).find(
        (key) => outputs[key]?.entryPoint?.endsWith("server.ts") === true,
    );
    expect(entryOutput).toBeDefined();
    const visited = new Set<string>();
    const queue = entryOutput === undefined ? [] : [entryOutput];
    while (queue.length > 0) {
        const current = queue.shift();
        if (current === undefined || visited.has(current)) {
            continue;
        }
        visited.add(current);
        for (const imported of outputs[current]?.imports ?? []) {
            if (imported.kind === "import-statement" && outputs[imported.path] !== undefined) {
                queue.push(imported.path);
            }
        }
    }

    // collect the input modules loaded at startup and every reachable module
    const staticInputs = [...visited].flatMap((chunk) => Object.keys(outputs[chunk]?.inputs ?? {}));
    const allInputs = Object.keys(built.metafile?.inputs ?? {});
    const foundAtStart = FORBIDDEN_AT_START.filter((pattern) =>
        staticInputs.some((file) => file.includes(pattern)),
    );
    const hasPlaywrightAnywhere = allInputs.some((file) => file.includes("playwright"));

    expect({ foundAtStart, hasPlaywrightAnywhere }).toEqual({
        foundAtStart: [],
        hasPlaywrightAnywhere: false,
    });
});
