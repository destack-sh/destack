import { expect, test } from "@destack/test";
import { bundleFailureOf } from "./error.ts";

test("read a bundle failure's place, module and hook", () => {
    // aggregate a located Error as Rolldown throws it, an error of a module's hook, and the bundle's
    const failure = Object.assign(new Error("build failed with 3 errors"), {
        errors: [
            Object.assign(new Error(), {
                message: "Unexpected token",
                id: "/release/src/index.ts",
                plugin: undefined,
                loc: { file: "/release/src/index.ts", line: 2, column: 4 },
            }),
            {
                message: "Operation not permitted (os error 1)",
                id: "/release/src/view/grants/root.tsx",
                plugin: "destack:transform",
                hook: "load",
            },
            { message: "Could not resolve entry" },
        ],
    });

    // expect each error's file, or its module and hook, before its reason
    expect(bundleFailureOf(failure, "/release").message).toEqual(
        [
            "src/index.ts:2:5: Unexpected token",
            "src/view/grants/root.tsx: destack:transform: load: Operation not permitted (os error 1)",
            "Could not resolve entry",
        ].join("\n"),
    );
});
