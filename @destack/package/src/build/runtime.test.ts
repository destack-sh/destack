import { expect, test } from "@destack/test";
import { BASELINE } from "@destack/environment/browser";
import shared from "../../typescript.json" with { type: "json" };
import {
    BROWSER_TARGETS,
    DOM_LIBRARIES,
    isRuntimeModule,
    runtimeCss,
    runtimeTarget,
    TYPESCRIPT_LIBRARIES,
    TYPESCRIPT_OPTIONS,
} from "./runtime.ts";

test("supply host modules per runtime", () => {
    const specifiers = [
        "node:crypto",
        "crypto",
        "node:stream/web",
        "node:fs",
        "node:tty",
        "node:sqlite",
        "bun:sqlite",
    ];
    expect(
        Object.fromEntries(
            (["bun", "workerd", "browser"] as const).map((runtime) => [
                runtime,
                specifiers.filter((specifier) => isRuntimeModule(specifier, runtime)),
            ]),
        ),
    ).toEqual({
        bun: specifiers,
        workerd: ["node:crypto", "crypto", "node:stream/web", "node:fs", "node:tty", "node:sqlite"],
        browser: [],
    });
});

test("compile to baseline or current syntax", () => {
    expect({
        browser: runtimeTarget("browser"),
        bun: runtimeTarget("bun"),
        workerd: runtimeTarget("workerd"),
        css: runtimeCss("browser"),
        serverCss: runtimeCss("bun"),
    }).toEqual({
        browser: ["chrome124", "edge124", "firefox125", "safari17.4"],
        bun: ["esnext"],
        workerd: ["esnext"],
        // each version as Lightning CSS packs it, the major in the third byte and the minor in the second
        css: {
            transformer: "lightningcss",
            lightningcss: {
                targets: {
                    chrome: 124 << 16,
                    edge: 124 << 16,
                    firefox: 125 << 16,
                    safari: (17 << 16) | (4 << 8),
                },
                // light-dark() stays native, as Lightning CSS's lowering needs a color-scheme rule
                exclude: 1 << 20,
            },
        },
        serverCss: {},
    });
});

test("keep needed baseline shims", () => {
    // read each target browser and its version, as esbuild names them
    const targets = BROWSER_TARGETS.map((target) => {
        const [, browser = "", version = ""] = /^([a-z]+)([\d.]+)$/u.exec(target) ?? [];

        return { browser, version: Number(version) };
    });

    // list the shims whose member every target browser ships, which retire
    const retired = BASELINE.filter((shim) =>
        targets.every(({ browser, version }) => {
            const native = Object.entries(shim.native).find(([name]) => name === browser)?.[1];

            return native !== undefined && version >= native;
        }),
    );

    expect(retired.map((shim) => shim.feature)).toEqual([]);
});

test("state the compiler options in the shared configuration", () => {
    expect(shared).toEqual({
        files: ["./src/definition/import-meta.ts"],
        compilerOptions: {
            ...TYPESCRIPT_OPTIONS,
            lib: [...TYPESCRIPT_LIBRARIES, ...DOM_LIBRARIES],
            jsx: "preserve",
            jsxImportSource: "@destack/view",
        },
    });
});
