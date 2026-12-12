import { testEngine, testResolver } from "../test/engine.ts";
import type { FileSystem } from "@destack/environment";
import type { BuildReader } from "@destack/package/manifest";
import { Resolver } from "@destack/package/resolver";
import { testSimulation } from "../test/world.ts";
import { BuildTree } from "../dependency/index.ts";
import { join } from "node:path";
import { present, schema } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { Compiler, Workspace, CompilerPool } from "../index.ts";
import { loadExtensions } from "./extension.ts";
import { readPackageJson } from "../source/index.ts";
import { copySource } from "../test/source.ts";
import { LocalBuildStore } from "../store/local.ts";
import { Toolchain } from "@destack/check/toolchain";

/** The schema every package definition names. */
const SCHEMA = "https://destack.app/schemas/destack.json";

/** The extension the leaf package declares, rewriting a marker in every module it transforms. */
const LEAF_EXTENSION = `/** Rewrite the marker in each module. */
export const leafExtension = {
    transform: () => [
        {
            name: "@fixture/leaf",
            transform: (code) => ({ code: code.replaceAll("unchanged", "transformed"), map: null }),
        },
    ],
};
`;

/** The leaf's extension, emitting a generated entry that imports the leaf. */
const BARREL_EXTENSION = `/** Emit the generated barrel as an entry of each compilation. */
export const leafExtension = {
    compile: (compilation: { entry(name: string, id: string): void }) => {
        compilation.entry("barrel", "virtual:@fixture/leaf/barrel");

        return [
            {
                name: "@fixture/leaf",
                resolveId: (id: string) => (id === "virtual:@fixture/leaf/barrel" ? "\\0" + id : null),
                load: (id: string) =>
                    id === "\\0virtual:@fixture/leaf/barrel" ? 'export * from "@fixture/leaf";' : null,
            },
        ];
    },
};
`;

/** Write a package's manifest, definition and modules into a directory. */
async function writePackage(
    directory: string,
    manifest: Readonly<Record<string, unknown>>,
    definition: Readonly<Record<string, unknown>>,
    modules: Readonly<Record<string, string>>,
    files: FileSystem,
): Promise<void> {
    await files.mkdir(join(directory, "src"), { recursive: true });
    await files.writeTextFile(
        join(directory, "package.json"),
        JSON.stringify({ version: "2026.9.0", type: "module", ...manifest }),
    );
    await files.writeTextFile(
        join(directory, "destack.json"),
        JSON.stringify({
            $schema: SCHEMA,
            role: "library",
            language: "typescript",
            runtimes: ["bun"],
            ...definition,
        }),
    );
    for (const [path, text] of Object.entries(modules)) {
        await files.writeTextFile(join(directory, "src", path), text);
    }
}

/** Write a workspace's lockfile, listing its members by their directory names. */
async function writeLockfile(
    root: string,
    members: readonly string[],
    files: FileSystem,
): Promise<void> {
    const workspaces = Object.fromEntries(
        members.map((name) => [name, { name: `@fixture/${name}` }]),
    );
    await files.writeTextFile(
        join(root, "bun.lock"),
        JSON.stringify({ lockfileVersion: 2, workspaces, packages: {} }),
    );
}

/** Link a package into a dependent's node_modules, as a workspace installs it. */
async function link(
    root: string,
    dependent: string,
    name: string,
    files: FileSystem,
): Promise<void> {
    await files.mkdir(join(root, dependent, "node_modules", "@fixture"), { recursive: true });
    await files.symlink(join(root, name), join(root, dependent, "node_modules", "@fixture", name));
}

/** Run an entry of a build's Bun output written into a directory, reading its exports. */
async function readEntry(
    build: BuildReader,
    name: string,
    files: FileSystem,
): Promise<Record<string, unknown>> {
    // write the build, then import the entry
    const path = present((await build.output("bun")).exports[name]?.path, `entry ${name}`);
    const directory = join(await files.makeTemporaryDirectory("destack-entry-"), "build");
    await build.writeDirectory(directory, files);

    return schema
        .record(schema.string(), schema.unknown())
        .parse(await import(join(directory, path)));
}

/** Write an application whose two packages require one extension leaf, returning its root. */
async function writeApplication(files: FileSystem): Promise<string> {
    // write the leaf declaring the extension, and two packages requiring it
    const root = await files.realPath(
        await files.makeTemporaryDirectory("destack-build-extension-"),
    );
    await writeLockfile(root, ["leaf", "middle", "other", "application"], files);
    await writePackage(
        join(root, "leaf"),
        { name: "@fixture/leaf", exports: { ".": "./src/index.ts", "./build": "./src/build.ts" } },
        {
            id: "package-01a10b00-0000-7000-8000-000000000001",
            exports: { "./build": { runtimes: ["bun"] } },
            build: "./build#leafExtension",
        },
        { "index.ts": "export {};\n", "build.ts": LEAF_EXTENSION },
        files,
    );
    for (const [index, name] of ["middle", "other"].entries()) {
        await writePackage(
            join(root, name),
            {
                name: `@fixture/${name}`,
                exports: { ".": "./src/index.ts" },
                dependencies: { "@fixture/leaf": "2026.9.0" },
            },
            { id: `package-01a10b00-0000-7000-8000-00000000000${index + 2}` },
            { "index.ts": "export {};\n" },
            files,
        );
        await link(root, name, "leaf", files);
    }

    // write the application requiring both packages but not the leaf
    await writePackage(
        join(root, "application"),
        {
            name: "@fixture/application",
            exports: { ".": "./src/index.ts" },
            dependencies: { "@fixture/middle": "2026.9.0", "@fixture/other": "2026.9.0" },
        },
        { id: "package-01a10b00-0000-7000-8000-000000000004" },
        {
            "index.ts": 'export * from "./marker.ts";\n',
            "marker.ts":
                '/** The marker the leaf rewrites. */\nexport const marker = "unchanged";\n',
        },
        files,
    );
    await link(root, "application", "middle", files);
    await link(root, "application", "other", files);

    return root;
}

/** Declare a dependency of a fixture package in one of its package.json groups. */
async function declare(
    directory: string,
    group: "dependencies" | "devDependencies",
    name: string,
    files: FileSystem,
): Promise<void> {
    const manifest = join(directory, "package.json");
    const declared = schema.looseObject({}).parse(JSON.parse(await files.readTextFile(manifest)));
    const existing = schema.record(schema.string(), schema.string()).parse(declared[group] ?? {});
    const updated = { ...existing, [name]: "2026.9.0" };
    await files.writeTextFile(manifest, JSON.stringify({ ...declared, [group]: updated }));
}

/** List the packages whose extensions compile a fixture package in its destack.json. */
async function listExtensions(
    directory: string,
    extensions: readonly string[],
    files: FileSystem,
): Promise<void> {
    const path = join(directory, "destack.json");
    const definition = schema.looseObject({}).parse(JSON.parse(await files.readTextFile(path)));
    await files.writeTextFile(path, JSON.stringify({ ...definition, extensions }));
}

test("apply dependency extensions", async () => {
    // load the application's extensions and build its server module while only its dependencies require the leaf
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await writeApplication(files);
    const directory = join(root, "application");
    const outputs = { bun: { kind: "module", runtime: "bun" } } as const;
    const loaded = await loadExtensions(
        directory,
        await readPackageJson(directory, testResolver(files)),
        await BuildTree.read({}, files),
        new Resolver(files, { source: import.meta.destack.package.version }),
        new Map(),
    );
    await using store = await LocalBuildStore.temporary(environment);
    await using compiler = await Compiler.start(directory, {
        store,
        toolchain: async () => Toolchain.workspace(),
    });
    const { build: transformed } = await compiler.build({
        directory,
        dependencies: {},
        links: {},
        engine: await testEngine(),
        mode: "release",
        outputs,
    });
    expect([
        loaded.map((entry) => entry.directory),
        await readEntry(transformed, ".", files),
    ]).toEqual([[await files.realPath(join(root, "leaf"))], { marker: "transformed" }]);
});

test("skip development extensions", async () => {
    // write a package requiring the leaf in development only
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await writeApplication(files);
    const directory = join(root, "solo");
    await writePackage(
        directory,
        {
            name: "@fixture/solo",
            exports: { ".": "./src/index.ts" },
            devDependencies: { "@fixture/leaf": "2026.9.0" },
        },
        { id: "package-01a10b00-0000-7000-8000-000000000007" },
        {
            "index.ts": 'export * from "./marker.ts";\n',
            "marker.ts":
                '/** The marker the leaf rewrites. */\nexport const marker = "unchanged";\n',
        },
        files,
    );
    await link(root, "solo", "leaf", files);
    await writeLockfile(root, ["leaf", "middle", "other", "application", "solo"], files);
    const outputs = { bun: { kind: "module", runtime: "bun" } } as const;
    const extensions = async () =>
        (
            await loadExtensions(
                directory,
                await readPackageJson(directory, testResolver(files)),
                await BuildTree.read({}, files),
                new Resolver(files, { source: import.meta.destack.package.version }),
                new Map(),
            )
        ).map((entry) => entry.directory);
    // build without the development dependency's extension
    const developed = await extensions();
    await using store = await LocalBuildStore.temporary(environment);
    await using compiler = await Compiler.start(directory, {
        store,
        toolchain: async () => Toolchain.workspace(),
    });
    const { build: untouched } = await compiler.build({
        directory,
        dependencies: {},
        links: {},
        engine: await testEngine(),
        mode: "release",
        outputs,
    });

    // list the leaf's extension, then build again through it
    await listExtensions(directory, ["@fixture/leaf"], files);
    const listed = await extensions();
    const { build: transformed } = await compiler.build({
        directory,
        dependencies: {},
        links: {},
        engine: await testEngine(),
        mode: "release",
        outputs,
    });
    expect([
        developed,
        await readEntry(untouched, ".", files),
        listed,
        await readEntry(transformed, ".", files),
    ]).toEqual([
        [],
        { marker: "unchanged" },
        [await files.realPath(join(root, "leaf"))],
        { marker: "transformed" },
    ]);
});

test("load listed extensions", async () => {
    // write a tool requiring the leaf and declaring an extension, which the site requires in development
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await writeApplication(files);
    await writePackage(
        join(root, "tool"),
        {
            name: "@fixture/tool",
            exports: { ".": "./src/index.ts", "./build": "./src/build.ts" },
            dependencies: { "@fixture/leaf": "2026.9.0" },
        },
        {
            id: "package-01a10b00-0000-7000-8000-000000000005",
            exports: { "./build": { runtimes: ["bun"] } },
            build: "./build#toolExtension",
        },
        { "index.ts": "export {};\n", "build.ts": "export const toolExtension = {};\n" },
        files,
    );
    await link(root, "tool", "leaf", files);
    await writePackage(
        join(root, "site"),
        {
            name: "@fixture/site",
            exports: { ".": "./src/index.ts" },
            devDependencies: { "@fixture/other": "2026.9.0", "@fixture/tool": "2026.9.0" },
        },
        { id: "package-01a10b00-0000-7000-8000-000000000006" },
        { "index.ts": "export {};\n" },
        files,
    );
    await link(root, "site", "other", files);
    await link(root, "site", "tool", files);
    await writeLockfile(root, ["leaf", "middle", "other", "application", "tool", "site"], files);
    expect((await environment.process.spawn(["git", "init", "--quiet", root]).output()).code).toBe(
        0,
    );
    const directory = join(root, "site");
    const extensions = async () =>
        await loadExtensions(
            directory,
            await readPackageJson(directory, testResolver(files)),
            await BuildTree.read({}, files),
            new Resolver(files, { source: import.meta.destack.package.version }),
            new Map(),
        );
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const members = async () =>
        (
            await (await Workspace.open(directory, compilers)).package(directory, "release")
        ).members.map((member) => member.name);
    // build the development dependencies as no members
    const developed = await members();

    // refuse a listed package declaring no extension
    await listExtensions(directory, ["@fixture/other"], files);
    expect(await refusal(extensions())).toEqual([
        "BAD_REQUEST",
        "EXTENSION_INVALID",
        "extension '@fixture/other' listed by '@fixture/site' is invalid: missing build extension",
    ]);

    // refuse a lockfile member whose directory is missing
    await writeLockfile(
        root,
        ["leaf", "middle", "other", "application", "tool", "site", "gone"],
        files,
    );
    expect(await refusal(members())).toEqual([
        "NOT_FOUND",
        "MEMBER_NOT_FOUND",
        `workspace member '@fixture/gone' at '${join(root, "gone")}' not found`,
    ]);
    await writeLockfile(root, ["leaf", "middle", "other", "application", "tool", "site"], files);

    // refuse a listed extension that is not installed
    await listExtensions(directory, ["@fixture/absent"], files);
    expect(await refusal(members())).toEqual([
        "BAD_REQUEST",
        "DEPENDENCY_INVALID",
        "dependency '@fixture/absent' of '@fixture/site' is invalid: missing",
    ]);

    // load the tool's extension, not the leaf's it requires, and build the tool's closure first
    await listExtensions(directory, ["@fixture/tool"], files);
    const loaded = await extensions();
    const listed = await members();

    // build no member of a package installed as a copy, which the lockfile does not list as a member
    await writeLockfile(root, ["leaf", "middle", "other", "application", "site"], files);
    const installed = join(root, "site", "node_modules", "@fixture", "tool");
    await files.remove(installed);
    await copySource(join(root, "tool"), installed, files);
    const released = await members();
    expect({
        developed,
        loaded: loaded.map((entry) => entry.directory),
        listed,
        released,
    }).toEqual({
        developed: ["@fixture/site"],
        loaded: [await files.realPath(join(root, "tool"))],
        listed: ["@fixture/leaf", "@fixture/tool", "@fixture/site"],
        released: ["@fixture/site"],
    });
});

test("refuse undeclared generated imports", async () => {
    // let the leaf's listed extension, a development dependency, emit a generated entry importing the leaf
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await writeApplication(files);
    const directory = join(root, "application");
    await files.writeTextFile(join(root, "leaf", "src", "build.ts"), BARREL_EXTENSION);
    await files.writeTextFile(
        join(root, "leaf", "src", "index.ts"),
        'export const exported = "exported";\n',
    );
    await declare(directory, "devDependencies", "@fixture/leaf", files);
    await listExtensions(directory, ["@fixture/leaf"], files);
    await link(root, "application", "leaf", files);
    // refuse the generated import as an authored one
    const request = {
        directory,
        dependencies: {},
        links: {},
        engine: await testEngine(),
        mode: "release",
        outputs: { bun: { kind: "module", runtime: "bun" } },
    } as const;
    await using refusing = await LocalBuildStore.temporary(environment);
    await using compiler = await Compiler.start(directory, {
        store: refusing,
        toolchain: async () => Toolchain.workspace(),
    });
    expect(await refusal(compiler.build(request))).toEqual([
        "BAD_REQUEST",
        "DEPENDENCY_INVALID",
        "runtime dependency '@fixture/leaf' of '\0virtual:@fixture/leaf/barrel' is invalid: undeclared",
    ]);

    // build the application on the leaf's build once it declares the leaf at runtime
    await declare(directory, "dependencies", "@fixture/leaf", files);
    await files.writeTextFile(join(root, ".gitignore"), "node_modules/\n");
    expect((await environment.process.spawn(["git", "init", "--quiet", root]).output()).code).toBe(
        0,
    );
    await using store = await LocalBuildStore.temporary(environment);
    const compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const workspacePackage = await (
        await Workspace.open(directory, compilers)
    ).package(directory, "release");
    const build = await workspacePackage.build({ outputs: request.outputs });

    // run the generated entry with the leaf's build from its image placed beside it
    const image = await workspacePackage.image(await build.digest(), {}, "root");
    const entries = await store.entriesOf(await store.image(image));
    const leaf = present(entries["@fixture/leaf"], "the leaf build");
    const destination = join(root, "deployed");
    await build.writeDirectory(destination, files);
    const tree = await BuildTree.materialize(store, [leaf], () => undefined, join(root, "builds"), {
        kind: "compile",
    });
    await tree.link(join(destination, "node_modules"), files);
    const barrel = present((await build.output("bun")).exports["barrel"]?.path, "the barrel entry");
    expect({ ...(await import(join(destination, barrel))) }).toEqual({ exported: "exported" });
});

/** The owner's extension, emitting an entry per own thing each output declares. */
const THING_EXTENSION = `/** Emit an empty entry per own thing the compilation declares. */
export const thingExtension = {
    compile: (compilation: {
        package: { id: string };
        declarations: { kind: string; name: string; symbol: { package: { id: string } } }[];
        entry(name: string, id: string): void;
    }) => {
        const things = compilation.declarations.filter(
            (declared) => declared.kind === "thing" && declared.symbol.package.id === compilation.package.id,
        );
        for (const thing of things) {
            compilation.entry(\`./thing/\${thing.name}\`, "virtual:@fixture/owner/thing");
        }

        return [
            {
                name: "@fixture/owner",
                resolveId: (id: string) => (id === "virtual:@fixture/owner/thing" ? "\\\\0" + id : null),
                load: (id: string) => (id === "\\\\0virtual:@fixture/owner/thing" ? "export {};" : null),
            },
        ];
    },
};
`;

test("compile outputs separately", async () => {
    // write the thing kind's owner, whose extension emits an entry per declared thing
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-build-own-"));
    await writeLockfile(root, ["owner", "app"], files);
    await writePackage(
        join(root, "owner"),
        {
            name: "@fixture/owner",
            exports: {
                ".": "./src/index.ts",
                "./inspect": "./src/inspect.ts",
                "./build": "./src/build.ts",
            },
        },
        {
            id: "package-01a10b00-0000-7000-8000-000000000011",
            runtimes: ["bun", "workerd"],
            exports: { "./build": { runtimes: ["bun"] } },
            build: "./build#thingExtension",
            declarations: {
                defineThing: { describes: [{ kind: "thing", function: "./inspect#describe" }] },
            },
            stamps: { defineThing: { module: 1 } },
        },
        {
            "index.ts":
                "export function defineThing(definition: { name: string }, module?: { package: object }) {\n    return { ...definition, package: module!.package };\n}\n",
            "inspect.ts":
                "export function describe(value: { name: string }) {\n    return { name: value.name };\n}\n",
            "build.ts": THING_EXTENSION,
        },
        files,
    );

    // write an app declaring one thing in its shared export and one in its bun export alone
    const directory = join(root, "app");
    await writePackage(
        directory,
        {
            name: "@fixture/app",
            exports: { ".": "./src/index.ts", "./server": "./src/server.ts" },
            dependencies: { "@fixture/owner": "2026.9.0" },
        },
        {
            id: "package-01a10b00-0000-7000-8000-000000000012",
            runtimes: ["bun", "workerd"],
            exports: { "./server": { runtimes: ["bun"] } },
        },
        {
            "index.ts":
                'import { defineThing } from "@fixture/owner";\n\nexport const greeting = defineThing({ name: "greeting" });\n',
            "server.ts":
                'import { defineThing } from "@fixture/owner";\n\nexport const secret = defineThing({ name: "secret" });\n',
        },
        files,
    );

    // link the owner, and keep the workspace in git as builds read it
    await link(root, "app", "owner", files);
    await files.writeTextFile(join(root, ".gitignore"), "node_modules/\n");
    const initialized = await environment.process.spawn(["git", "init", "--quiet", root]).output();
    expect(initialized.code).toBe(0);

    // build both outputs
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const build = await (
        await (await Workspace.open(directory, compilers)).package(directory, "release")
    ).build({
        outputs: {
            bun: { kind: "module", runtime: "bun" },
            workerd: { kind: "module", runtime: "workerd" },
        },
    });

    // emit the bun-only thing in the bun output alone
    const things = async (output: string) =>
        Object.keys((await build.output(output)).exports)
            .filter((name) => name.startsWith("./thing/"))
            .toSorted();
    expect({ bun: await things("bun"), workerd: await things("workerd") }).toEqual({
        bun: ["./thing/greeting", "./thing/secret"],
        workerd: ["./thing/greeting"],
    });
});
