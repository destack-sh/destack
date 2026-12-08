import { expect, test } from "@destack/test";
import { isRuntimeModule } from "./module.ts";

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
