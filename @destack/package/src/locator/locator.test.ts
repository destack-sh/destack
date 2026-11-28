import { testSimulation } from "@destack/test/world";
import type { FileSystem } from "@destack/environment";
import { join } from "node:path";
import { expect, test } from "@destack/test";
import { PackageLocator } from "./locator.ts";

/** The version this process runs its source at, which unlisted source packages take. */
const SOURCE = import.meta.destack.package.version;

/** The schema every package definition references. */
const SCHEMA = "https://destack.app/schemas/destack.json";

/** Write a Destack package declaring a version, with one module, into a directory. */
async function writePackage(
    files: FileSystem,
    directory: string,
    name: string,
    id: string,
): Promise<void> {
    await files.mkdir(join(directory, "src"), { recursive: true });
    await files.writeTextFile(
        join(directory, "package.json"),
        JSON.stringify({ name, version: "2026.9.0" }),
    );
    await files.writeTextFile(
        join(directory, "destack.json"),
        JSON.stringify({ $schema: SCHEMA, id, role: "library", language: "typescript" }),
    );
    await files.writeTextFile(join(directory, "src", "index.ts"), "export {};\n");
}

test("read a source package at the version its build gives it, else the development one, and an installed one at its own", async () => {
    // write a listed and an unlisted source package, and an installation of the listed name
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const root = await files.makeTemporaryDirectory("locator-");
    const packages = [
        { directory: join(root, "notes"), name: "@example/notes" },
        { directory: join(root, "tasks"), name: "@example/tasks" },
        {
            directory: join(root, "notes", "node_modules", "@example", "notes"),
            name: "@example/notes",
        },
    ];
    for (const [index, { directory, name }] of packages.entries()) {
        await writePackage(
            files,
            directory,
            name,
            `package-01996ab0-0000-7000-8000-00000000000${index + 1}`,
        );
    }
    // find each package with and without given versions
    const versions = { "@example/notes": "2026.10.0" };
    const read = async (locator: PackageLocator) =>
        await Promise.all(
            packages.map(async ({ directory }) => {
                const found = await locator.find(join(directory, "src", "index.ts"));

                return found?.metadata.package.version;
            }),
        );

    expect({
        listed: await read(new PackageLocator(files, SOURCE, versions)),
        declared: await read(new PackageLocator(files, SOURCE)),
    }).toEqual({
        listed: ["2026.10.0", SOURCE, "2026.9.0"],
        declared: [SOURCE, SOURCE, "2026.9.0"],
    });
});

test("find no package for a host's scheme-named modules, and find an npm package Bun also supplies", async () => {
    // install npm packages named bun and ws, and another package, above a module's directory
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const root = await files.makeTemporaryDirectory("locator-");
    for (const name of ["bun", "ws", "left-pad"]) {
        const installed = join(root, "node_modules", name);
        await files.mkdir(installed, { recursive: true });
        await files.writeTextFile(
            join(installed, "package.json"),
            JSON.stringify({ name, version: "1.0.0" }),
        );
    }
    const from = join(root, "src");
    await files.mkdir(from, { recursive: true });

    // look each up: scheme-named modules and bun resolve to none, ws to its installed package
    const locator = new PackageLocator(files, SOURCE);
    const names = ["node:path", "bun:sqlite", "bun", "ws", "left-pad"];
    const found = await Promise.all(names.map((name) => locator.directory(name, from)));

    expect(found).toEqual([
        undefined,
        undefined,
        undefined,
        await files.realPath(join(root, "node_modules", "ws")),
        await files.realPath(join(root, "node_modules", "left-pad")),
    ]);
});

test("pass a manifest the process cannot read while finding an installed package, as Node does", async () => {
    // install a package below a project whose own manifest nobody may read
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const root = await files.makeTemporaryDirectory("locator-");
    const project = join(root, "project");
    const installed = join(project, "build", "node_modules", "@example", "notes");
    await writePackage(
        files,
        installed,
        "@example/notes",
        "package-01996ab0-0000-7000-8000-000000000001",
    );
    await files.writeTextFile(join(project, "package.json"), "{}", { mode: 0o000 });

    // find the installation from inside it, and no other package past the unreadable manifest
    const locator = new PackageLocator(files, SOURCE);
    expect([
        await locator.directory("@example/notes", join(installed, "src")),
        await locator.directory("@example/tasks", join(installed, "src")),
    ]).toEqual([await files.realPath(installed), undefined]);
});
