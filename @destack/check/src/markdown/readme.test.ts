import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { Toolchain } from "../toolchain/index.ts";
import { Readme } from "./readme.ts";

test("read TypeScript listings", () => {
    const markdown = [
        "# @destack/mail",
        "",
        "```ts",
        'export const outbound = defineMail({ name: "outbound" });',
        "```",
        "",
        "```sh",
        "destack install @destack/mail",
        "```",
        "",
        "```ts no_run",
        "const smtp = new SmtpTransport(client, { from });",
        "```",
        "",
    ].join("\n");

    expect(Readme.listings(markdown)).toEqual([
        { language: "ts", body: 'export const outbound = defineMail({ name: "outbound" });\n' },
        { language: "ts", body: "const smtp = new SmtpTransport(client, { from });\n" },
    ]);
});

test("require a README of libraries alone", async () => {
    // write an app and a library, neither with a README
    const host = testHost();
    const write = async (role: string) => {
        const directory = await host.files.makeTemporaryDirectory(`readme-${role}-`);
        onTestFinished(() => host.files.remove(directory, { recursive: true }));
        const definition = {
            $schema: "https://destack.app/schemas/2026.9.0/destack.json",
            id: "package-01a20874-9902-72d2-82c8-45c26af8a821",
            role,
            language: "typescript",
            runtimes: ["browser"],
        };
        await host.files.writeTextFile(`${directory}/destack.json`, JSON.stringify(definition));

        return directory;
    };
    const app = await write("app");
    const library = await write("library");

    // check the app's absent listings, and refuse the library
    const checked = await Readme.check(app, Toolchain.workspace(), host);
    const refused = await Readme.check(library, Toolchain.workspace(), host).then(
        () => undefined,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );

    expect({ checked, refused }).toEqual({
        checked: { code: 0, stdout: "", stderr: "" },
        refused: `package '${library}' is invalid: missing README.md`,
    });
});

test("read code names outside listings and the comparison", () => {
    const markdown = [
        "# @example/tally",
        "",
        "## Reference",
        "",
        "`Tally.count` adds marks, and `countTally(tally)` reads them, as `MessageEvent` does.",
        'Press `Control+r` to run `{ name: "Added" }` with `STATUS_ITEMS` and `GET`.',
        "CSS draws `linear-gradient(in oklab, …)`, `steps(4, jump-end)` and `linear(…)` for `Accept-Language`.",
        "",
        "```ts",
        "declare const Declared: number;",
        "```",
        "",
        "`Declared` is a listing's.",
        "",
        "## Comparison",
        "",
        "`Gone` is another product's.",
    ].join("\n");

    // take types, constants and signatures, without members, keys, strings, CSS, headers, listings or the comparison
    expect(Readme.names(markdown)).toEqual([
        { name: "Tally", line: 4 },
        { name: "countTally", line: 4 },
        { name: "MessageEvent", line: 4 },
        { name: "STATUS_ITEMS", line: 5 },
    ]);
});

test("refuse README names that no export or global has", async () => {
    // write a lone package that exports a tally
    const host = testHost();
    const directory = await host.files.makeTemporaryDirectory("readme-names-");
    onTestFinished(() => host.files.remove(directory, { recursive: true }));
    const manifest = { name: "@example/tally", exports: { ".": "./src/index.ts" } };
    const configuration = {
        compilerOptions: {
            module: "Preserve",
            moduleResolution: "Bundler",
            allowImportingTsExtensions: true,
            noEmit: true,
            lib: ["ESNext", "DOM"],
        },
    };
    const readme =
        "# @example/tally\n\n## Reference\n\n`Tally` counts, as `MessageEvent` does.\n`Untold` is gone.\n";
    await host.files.mkdir(`${directory}/src`, { recursive: true });
    await host.files.writeTextFile(`${directory}/package.json`, JSON.stringify(manifest));
    await host.files.writeTextFile(`${directory}/tsconfig.json`, JSON.stringify(configuration));
    await host.files.writeTextFile(`${directory}/src/index.ts`, "export class Tally {}\n");
    await host.files.writeTextFile(`${directory}/README.md`, readme);

    // resolve the export and the global, and refuse the rest
    expect(await Readme.resolve(directory, host)).toEqual([
        {
            code: "markdown(readme-name)",
            message: "name 'Untold' is missing: no export, global or listing has it",
            severity: "error",
            filename: "README.md",
            labels: [{ span: { offset: 0, length: 0, line: 6, column: 1 } }],
        },
    ]);
});
