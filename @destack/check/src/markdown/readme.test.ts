import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { Toolchain } from "../toolchain/index.ts";
import { Readme } from "./readme.ts";

test("read TypeScript listings by section", () => {
    const markdown = [
        "# @destack/email",
        "",
        "## Overview",
        "",
        "```ts",
        'export const outbound = defineMail({ name: "outbound" });',
        "```",
        "",
        "```sh",
        "## destack install @destack/email",
        "```",
        "",
        "### Transports",
        "",
        "#### SmtpTransport",
        "",
        "```ts no_run",
        "const smtp = new SmtpTransport(client, { from });",
        "```",
        "",
    ].join("\n");

    expect(Readme.listings(markdown)).toEqual([
        {
            section: "Overview",
            language: "ts",
            body: 'export const outbound = defineMail({ name: "outbound" });\n',
        },
        {
            section: "Transports",
            language: "ts",
            body: "const smtp = new SmtpTransport(client, { from });\n",
        },
    ]);
});

test("read excerpts apart from listings", () => {
    const markdown = [
        "## Reference",
        "",
        "```ts excerpt src/tally.ts",
        "export class Tally {}",
        "```",
        "",
        "```ts",
        "const tally = new Tally();",
        "```",
    ].join("\n");

    expect({ excerpts: Readme.excerpts(markdown), listings: Readme.listings(markdown) }).toEqual({
        excerpts: [{ path: "src/tally.ts", body: "export class Tally {}\n", line: 2 }],
        listings: [{ section: "Reference", language: "ts", body: "const tally = new Tally();\n" }],
    });
});

test("compare excerpt members with the quoted file", async () => {
    // write a package whose tally has a field, methods, a private member, schema fields,
    //  a type and a value of one name, and a function
    const host = testHost();
    const directory = await host.files.makeTemporaryDirectory("readme-excerpts-");
    onTestFinished(() => host.files.remove(directory, { recursive: true }));
    const source = [
        "export class Tally {",
        "    /** The marks. */",
        "    readonly marks: number = 0;",
        "    /** The secret. */",
        "    #secret = 1;",
        "    /** Add marks. */",
        "    add(",
        "        count: number = 1,",
        "    ): Tally {",
        "        return this;",
        "    }",
        "    /** Read the marks. */",
        "    read(): number {",
        "        return this.marks;",
        "    }",
        "    /** Read a tally's marks. */",
        "    static read(tally: Tally): number {",
        "        return tally.marks;",
        "    }",
        "}",
        "export const TallyOptions = schema",
        "    .object({",
        "        /** The first count. */",
        "        start: schema.number(),",
        "    })",
        '    .meta({ id: "tally.options" });',
        "export type TallyPost = { readonly tally: Tally } & (",
        "    | { /** The marks to add. */ readonly marks: number }",
        "    | { readonly reset: true }",
        ");",
        "export const Tallies = Object.assign(TallyOptions, {",
        "    /** Count every tally. */",
        "    count(tallies: Tally[]): number {",
        "        return tallies.length;",
        "    },",
        "});",
        "export interface Tallies {",
        "    /** Count the tallies of a kind. */",
        "    count(kind: string): number;",
        "}",
        "/** Start a tally. */",
        "export function tally(start: number = 0): Tally {",
        "    return new Tally();",
        "}",
    ].join("\n");
    const readme = [
        "## Reference",
        "",
        "```ts excerpt src/tally.ts",
        "export class Tally {",
        "    /** The marks. */",
        "    readonly marks: number;",
        "    /** Add marks. */",
        "    add(count: number = 1): Tally;",
        "    /** Read a tally's marks. */",
        "    static read(tally: Tally): number;",
        "    /** Read the marks. */",
        "    read(): string;",
        "    /** Reset the marks. */",
        "    reset(): void;",
        "}",
        "export const TallyOptions = schema.object({",
        "    /** The first count. */",
        "    start: schema.number(),",
        "});",
        "export type TallyPost = (",
        "    | { /** The marks to add. */ readonly marks: number }",
        ");",
        "declare const Tallies: {",
        "    /** Count every tally. */",
        "    count(tallies: Tally[]): number;",
        "};",
        "/** Start a tally. */",
        "export function tally(start: number): Tally;",
        "```",
        "",
        "```ts excerpt src/gone.ts",
        "export class Gone {}",
        "```",
        "",
        "```ts excerpt src/tally.ts",
        'export const TallyKinds = schema.union([schema.literal("a")]);',
        "```",
    ].join("\n");
    await host.files.mkdir(`${directory}/src`, { recursive: true });
    await host.files.writeTextFile(`${directory}/tsconfig.json`, "{}");
    await host.files.writeTextFile(`${directory}/src/tally.ts`, source);
    await host.files.writeTextFile(`${directory}/README.md`, readme);

    // match formatting apart, and refuse changed members, a missing member and file,
    //  and an excerpt without members
    expect(await Readme.compare(directory, host)).toEqual([
        {
            code: "markdown(readme-excerpt)",
            message:
                "member 'Tally.read' differs from 'src/tally.ts': '/** Read the marks. */ read(): number'",
            severity: "error",
            filename: "README.md",
            labels: [{ span: { offset: 0, length: 0, line: 3, column: 1 } }],
        },
        {
            code: "markdown(readme-excerpt)",
            message: "member 'Tally.reset' is missing: 'src/tally.ts' does not declare it",
            severity: "error",
            filename: "README.md",
            labels: [{ span: { offset: 0, length: 0, line: 3, column: 1 } }],
        },
        {
            code: "markdown(readme-excerpt)",
            message:
                "member 'tally' differs from 'src/tally.ts': '/** Start a tally. */ export function tally(start: number = 0): Tally'",
            severity: "error",
            filename: "README.md",
            labels: [{ span: { offset: 0, length: 0, line: 3, column: 1 } }],
        },
        {
            code: "markdown(readme-excerpt)",
            message: "excerpt 'src/gone.ts' is invalid: no such file",
            severity: "error",
            filename: "README.md",
            labels: [{ span: { offset: 0, length: 0, line: 31, column: 1 } }],
        },
        {
            code: "markdown(readme-excerpt)",
            message: "excerpt 'src/tally.ts' is invalid: no members to compare",
            severity: "error",
            filename: "README.md",
            labels: [{ span: { offset: 0, length: 0, line: 35, column: 1 } }],
        },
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
