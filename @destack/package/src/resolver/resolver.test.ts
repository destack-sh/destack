import { testSimulation } from "@destack/test/world";
import type { FileSystem } from "@destack/environment";
import { join } from "node:path";
import { expect, test } from "@destack/test";
import { present, Version } from "@destack/schema";
import { Resolver } from "./resolver.ts";
import { PackageName } from "../definition/package.ts";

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

test("find the engine's packages before installed ones", async () => {
    // lay out a workspace of an engine library with a pattern export, an engine app and another account's library
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const root = await files.makeTemporaryDirectory("resolver-");
    await files.writeTextFile(
        join(root, "package.json"),
        JSON.stringify({ name: "root", workspaces: ["packages/*"] }),
    );
    const members = [
        { name: "@destack/notes", role: "library" },
        { name: "@destack/home", role: "app" },
        { name: "@example/kit", role: "library" },
    ];
    for (const [index, { name, role }] of members.entries()) {
        const directory = join(root, "packages", PackageName.split(name).local);
        await files.mkdir(join(directory, "src", "icon"), { recursive: true });
        await files.writeTextFile(
            join(directory, "package.json"),
            JSON.stringify({
                name,
                exports: { ".": "./src/index.ts", "./icon/*": "./src/icon/*.ts" },
            }),
        );
        const id = `package-01996ab0-0000-7000-8000-00000000001${index}`;
        const definition = { $schema: SCHEMA, id, role, language: "typescript" };
        await files.writeTextFile(join(directory, "destack.json"), JSON.stringify(definition));
        for (const file of ["index.ts", "icon/pen.ts", "secret.ts"]) {
            await files.writeTextFile(join(directory, "src", file), "export {};\n");
        }
    }

    // install a copy of each into an app
    const app = join(root, "app");
    for (const { name } of members) {
        const installed = join(app, "node_modules", name);
        await files.mkdir(installed, { recursive: true });
        await files.writeTextFile(
            join(installed, "package.json"),
            JSON.stringify({ name, exports: { ".": "./index.js" } }),
        );
        await files.writeTextFile(join(installed, "index.js"), "export {};\n");
    }

    // open the engine of the workspace from inside a member, and resolve from the app
    const notes = join(root, "packages", "notes");
    const listed = present(await Resolver.members(join(notes, "src"), files), "the workspace");
    const resolver = await Resolver.engine(listed, files, SOURCE);

    // expect the engine library from the workspace for every importer, and the rest as installed
    const real = (name: string) => files.realPath(join(app, "node_modules", name));
    expect({
        engine: [...resolver.packages],
        resolved: [
            await resolver.resolve("@destack/notes", app),
            await resolver.resolve("@destack/notes/icon/pen", app),
            await resolver.directory("@destack/home", app),
            await resolver.directory("@example/kit", app),
        ],
    }).toEqual({
        engine: [["@destack/notes", notes]],
        resolved: [
            join(notes, "src", "index.ts"),
            join(notes, "src", "icon", "pen.ts"),
            await real("@destack/home"),
            await real("@example/kit"),
        ],
    });

    // refuse a subpath the package leaves unexported, as Node does
    const refused = await resolver.resolve("@destack/notes/src/secret.ts", app).then(
        () => undefined,
        (error: unknown) => error,
    );
    expect(refused).toMatchObject({
        code: "MODULE_NOT_FOUND",
        message: `Cannot find module '@destack/notes/src/secret.ts'\nRequire stack:\n- ${join(notes, "package.json")}`,
    });
});

test("skip scheme modules", async () => {
    // install npm packages named bun and ws, and another package, above a module's directory
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const root = await files.makeTemporaryDirectory("resolver-");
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
    const resolver = new Resolver(files, { source: SOURCE });
    const names = ["node:path", "bun:sqlite", "bun", "ws", "left-pad"];
    const found = await Promise.all(names.map((name) => resolver.directory(name, from)));

    expect(found).toEqual([
        undefined,
        undefined,
        undefined,
        await files.realPath(join(root, "node_modules", "ws")),
        await files.realPath(join(root, "node_modules", "left-pad")),
    ]);
});

test("pass unreadable manifests", async () => {
    // install a package below a project whose own manifest nobody may read
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const root = await files.makeTemporaryDirectory("resolver-");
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
    const resolver = new Resolver(files, { source: SOURCE });
    expect([
        await resolver.directory("@example/notes", join(installed, "src")),
        await resolver.directory("@example/tasks", join(installed, "src")),
    ]).toEqual([await files.realPath(installed), undefined]);
});

test("resolve source packages at a distribution's versions, else the source's", async () => {
    // lay out two source packages outside any installation
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const root = await files.makeTemporaryDirectory("resolver-");
    const notes = join(root, "notes");
    const tasks = join(root, "tasks");
    await writePackage(
        files,
        notes,
        "@destack/notes",
        "package-01996ab0-0000-7000-8000-000000000001",
    );
    await writePackage(
        files,
        tasks,
        "@destack/tasks",
        "package-01996ab0-0000-7000-8000-000000000002",
    );

    // give notes a version, as a distribution ships each package at its own
    const version = Version.parse("2026.12.0");
    const resolver = new Resolver(files, {
        versions: { "@destack/notes": version },
        source: SOURCE,
    });
    const versions = await Promise.all(
        [notes, tasks].map(async (directory) => (await resolver.package(directory))?.version),
    );

    // expect notes at its version, and tasks at the source's
    expect(versions).toEqual([version, SOURCE]);
});

test("resolve an installed engine at a distribution's versions, else at its own", async () => {
    // install an engine package, and a release of an app below another package
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const root = await files.realPath(await files.makeTemporaryDirectory("resolver-"));
    const theme = join(root, "toolchain", "node_modules", "@destack", "theme");
    const tasks = join(root, "app", "node_modules", "@destack", "tasks");
    for (const [directory, name] of [
        [theme, "@destack/theme"],
        [tasks, "@destack/tasks"],
    ] as const) {
        await files.mkdir(directory, { recursive: true });
        await files.writeTextFile(
            join(directory, "package.json"),
            JSON.stringify({ name, version: "2026.12.3" }),
        );
    }

    // ship both at another version than their installations wrote
    const version = Version.parse("2026.12.1");
    const packages = new Map([["@destack/theme", theme]]);
    const versions = { "@destack/theme": version, "@destack/tasks": version };
    const read = async (resolver: Resolver) =>
        await Promise.all(
            [theme, tasks].map(async (each) => (await resolver.package(each))?.version),
        );

    // expect the engine at the distribution's version, and the app's release at its own
    expect({
        shipped: await read(new Resolver(files, { packages, versions, source: SOURCE })),
        alone: await read(new Resolver(files, { packages, source: SOURCE })),
    }).toEqual({ shipped: [version, "2026.12.3"], alone: ["2026.12.3", "2026.12.3"] });
});
