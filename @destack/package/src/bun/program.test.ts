import { join } from "node:path";
import { testHost } from "@destack/test/host";
import { expect, onTestFinished, test } from "@destack/test";
import { Resolver } from "../resolver/index.ts";
import { Program } from "./program.ts";

/** The program that links its own @destack/schema for the modules it loads. */
const PROGRAM = join(import.meta.dirname, "test", "linked.ts");

test("link the program's module instance", async () => {
    // compile the program and write a module that imports @destack/schema outside any workspace
    const host = testHost();
    const directory = await host.files.makeTemporaryDirectory("link-");
    onTestFinished(() => host.files.remove(directory, { recursive: true, force: true }));
    const outfile = join(directory, "program");
    const command = [
        host.process.executable,
        "build",
        "--compile",
        PROGRAM,
        `--outfile=${outfile}`,
    ];
    const compiled = await host.process.spawn(command).output();
    expect(compiled.code).toEqual(0);
    const loaded = join(directory, "loaded.js");
    await host.files.writeTextFile(loaded, 'export { schema } from "@destack/schema";\n');

    // run it: the loaded module resolves @destack/schema only through the link, to the program's instance
    const ran = await host.process
        .spawn([outfile, loaded], { workingDirectory: directory })
        .output();
    expect(new TextDecoder().decode(ran.stdout)).toEqual(
        `${JSON.stringify({ isShared: true, shares: [true, false] })}\n`,
    );
});

/** Write a package with a module at its root, and exports to more. */
async function writePackage(
    directory: string,
    name: string,
    role: string,
    exports: Readonly<Record<string, string>>,
): Promise<void> {
    const { files } = testHost();
    const root = join(directory, "node_modules", name);
    await files.mkdir(root, { recursive: true });
    await files.writeTextFile(join(root, "index.ts"), "export {};\n");
    await files.writeTextFile(
        join(root, "package.json"),
        JSON.stringify({ name, version: "1.0.0", exports }),
    );
    await files.writeTextFile(
        join(root, "destack.json"),
        JSON.stringify({
            $schema: "https://destack.app/schemas/destack.json",
            id: "package-01996ab0-0000-7000-8000-000000000001",
            language: "typescript",
            role,
            runtimes: ["browser", "bun"],
            exports: { "./page": { runtimes: ["browser"] } },
        }),
    );
}

test("list the modules builtins export for Bun", async () => {
    // write a builtin with a page and a test kit, and a library
    const { files } = testHost();
    const made = await files.makeTemporaryDirectory("modules-");
    onTestFinished(() => files.remove(made, { recursive: true, force: true }));
    const directory = await files.realPath(made);
    const file = "./index.ts";
    const exports = { ".": file, "./object": file, "./page": file, "./test": file };
    await writePackage(directory, "@destack/note", "builtin", exports);
    await writePackage(directory, "@example/note", "library", exports);

    // list the builtin's modules alone, outside its page and its test kit
    const packages = new Map([
        ["@destack/note", directory],
        ["@example/note", directory],
    ]);
    const resolver = new Resolver(files, { source: import.meta.destack.package.version });
    const resolved = join(directory, "node_modules/@destack/note/index.ts");
    expect(await Program.modules(packages, resolver)).toEqual(
        new Map([
            ["@destack/note", resolved],
            ["@destack/note/object", resolved],
        ]),
    );
});

test("refuse a missing module", async () => {
    // write a builtin exporting a file it does not have
    const { files } = testHost();
    const directory = await files.makeTemporaryDirectory("modules-");
    onTestFinished(() => files.remove(directory, { recursive: true, force: true }));
    await writePackage(directory, "@destack/note", "builtin", { "./object": "./object.ts" });

    // refuse it by its specifier
    const resolver = new Resolver(files, { source: import.meta.destack.package.version });
    await expect(
        Program.modules(new Map([["@destack/note", directory]]), resolver),
    ).rejects.toThrow("cannot resolve shared module '@destack/note/object'");
});
