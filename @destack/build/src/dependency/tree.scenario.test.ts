import { testEngine } from "../test/engine.ts";
import type { Environment, FileSystem } from "@destack/environment";
import { testSimulation } from "../test/world.ts";
import { join } from "node:path";
import { BuildImage } from "@destack/package";
import { expect, refusal, test } from "@destack/test";
import { present } from "@destack/schema";
import { Compiler, Workspace, CompilerPool } from "../index.ts";
import { LocalBuildStore } from "../store/local.ts";
import { Toolchain } from "@destack/check/toolchain";
import { linkPackages } from "@destack/check";
import { Resolver } from "@destack/package/resolver";

/** The schema every package definition names. */
const SCHEMA = "https://destack.app/schemas/destack.json";

/** Write a package's manifest, definition and one module into a directory. */
async function writePackage(
    directory: string,
    manifest: Readonly<Record<string, unknown>>,
    definition: {
        readonly id: string;
        readonly runtimes: readonly string[];
        readonly role?: "app" | "library";
        readonly exports?: Readonly<Record<string, unknown>>;
        readonly build?: string;
    },
    module: string,
    files: FileSystem,
): Promise<void> {
    await files.mkdir(join(directory, "src"), { recursive: true });
    await files.writeTextFile(
        join(directory, "package.json"),
        JSON.stringify({ version: "2026.9.0", type: "module", ...manifest }),
    );
    await files.writeTextFile(
        join(directory, "destack.json"),
        JSON.stringify({ $schema: SCHEMA, role: "library", language: "typescript", ...definition }),
    );
    await files.writeTextFile(join(directory, "src", "index.ts"), module);
}

/** A build extension that writes a server entry importing its own package. */
const LAMP_EXTENSION = `
export const lampExtension = {
    compile(compilation) {
        if (compilation.package.name === "@destack/lamp") {
            return [];
        }
        compilation.entry("./lamp", "virtual:@destack/lamp/entry");

        return [
            {
                name: "lamp",
                resolveId: (id) => (id === "virtual:@destack/lamp/entry" ? "\\0" + id : undefined),
                load: (id) =>
                    id === "\\0virtual:@destack/lamp/entry"
                        ? 'export { lamp } from "@destack/lamp";'
                        : undefined,
            },
        ];
    },
};
`;

/** Write an application importing linked dependencies, one undeclared, returning its root. */
async function writeApplication(files: FileSystem): Promise<string> {
    // write a dependency for the server only, one the host images to another release, and one undeclared
    const root = await files.realPath(
        await files.makeTemporaryDirectory("destack-build-resolution-"),
    );
    const names = ["server", "pinned", "undeclared"];
    for (const [index, name] of names.entries()) {
        await writePackage(
            join(root, name),
            {
                name: `@fixture/${name}`,
                exports: { ".": "./src/index.ts", "./test": "./src/index.ts" },
            },
            {
                id: `package-01a10a00-0000-7000-8000-00000000000${index + 1}`,
                runtimes: name === "server" ? ["bun"] : ["browser", "bun"],
            },
            `export const ${name} = "${name}";\n`,
            files,
        );
        await files.mkdir(join(root, "application", "node_modules", "@fixture"), {
            recursive: true,
        });
        await files.symlink(
            join(root, name),
            join(root, "application", "node_modules", "@fixture", name),
        );
    }

    // write the application importing each from a separate module
    await writePackage(
        join(root, "application"),
        {
            name: "@fixture/application",
            exports: { ".": "./src/index.ts" },
            dependencies: { "@fixture/server": "2026.9.0", "@fixture/pinned": "2026.9.0" },
        },
        { id: "package-01a10a00-0000-7000-8000-000000000004", runtimes: ["browser", "bun"] },
        "export {};\n",
        files,
    );
    for (const name of names) {
        await files.writeTextFile(
            join(root, "application", "src", `${name}.ts`),
            `export { ${name} } from "@fixture/${name}";\n`,
        );
    }
    await files.writeTextFile(
        join(root, "application", "src", "kit.ts"),
        'export { pinned as kit } from "@fixture/pinned/test";\n',
    );

    return root;
}

/** Make the application and its dependencies the members of one git checkout. */
async function checkOut(
    root: string,
    environment: Environment<"files" | "process">,
): Promise<void> {
    // list the members in a lockfile, and initialise the repository
    const members = ["server", "pinned", "undeclared", "application"];
    const workspaces = Object.fromEntries(
        members.map((name) => [name, { name: `@fixture/${name}` }]),
    );
    await environment.files.writeTextFile(
        join(root, "bun.lock"),
        JSON.stringify({ lockfileVersion: 2, workspaces, packages: {} }),
    );
    await environment.files.writeTextFile(join(root, ".gitignore"), "node_modules/\n");
    const initialised = await environment.process.spawn(["git", "init", "--quiet", root]).output();
    expect(initialised.code).toBe(0);
}

test("refuse invalid dependencies", async () => {
    // let the dependencies beside the application be the members of one checkout
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await writeApplication(files);
    const directory = join(root, "application");
    await using store = await LocalBuildStore.temporary(environment);
    await checkOut(root, environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const opened = await (await Workspace.open(directory, compilers)).package(directory, "release");
    const dependencies = await opened.storeDependencies({});
    const engine = await testEngine();

    // build a module importing an undeclared dependency, then one importing a test kit outside tests
    const refusals = [];
    for (const name of ["undeclared", "kit"]) {
        await files.writeTextFile(
            join(directory, "src", "index.ts"),
            `export * from "./${name}.ts";\n`,
        );
        refusals.push(
            await refusal(
                compilers.use(directory, (compiler) =>
                    compiler.build({
                        directory,
                        dependencies,
                        links: {},
                        engine,
                        mode: "release",
                        outputs: { bun: { kind: "module", runtime: "bun" } },
                    }),
                ),
            ),
        );
    }

    // refuse both at the module import
    expect(refusals).toEqual([
        [
            "BAD_REQUEST",
            "DEPENDENCY_INVALID",
            `runtime dependency '@fixture/undeclared' of '${join(directory, "src", "undeclared.ts")}' is invalid: undeclared`,
        ],
        [
            "BAD_REQUEST",
            "DEPENDENCY_INVALID",
            "'@fixture/application' is invalid: imports '@fixture/pinned/test' outside its tests",
        ],
    ]);
});

test("refuse unsupported dependencies", async () => {
    // let the dependencies beside the application be the members of one checkout
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await writeApplication(files);
    await checkOut(root, environment);

    // build the module importing a dependency for the server only, for the server and for the browser
    const directory = join(root, "application");
    await files.writeTextFile(
        join(directory, "src", "index.ts"),
        'export { server } from "./server.ts";\n',
    );
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const workspacePackage = await (
        await Workspace.open(directory, compilers)
    ).package(directory, "release");
    const build = await workspacePackage.build({
        outputs: { bun: { kind: "module", runtime: "bun" } },
    });
    expect({
        outputs: Object.keys(build.manifest.outputs),
        server: build.manifest.requires["@fixture/server"],
    }).toEqual({ outputs: ["bun"], server: "2026.9.0" });
    const dependencies = await workspacePackage.storeDependencies({});
    const engine = await testEngine();
    expect(
        await refusal(
            compilers.use(directory, (compiler) =>
                compiler.build({
                    directory,
                    dependencies,
                    links: {},
                    engine,
                    mode: "release",
                    outputs: { browser: { kind: "module", runtime: "browser" } },
                }),
            ),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "RUNTIME_MODULE_INVALID",
        `dependency '@fixture/server' of '${join(await files.realPath(directory), "src", "server.ts")}' is invalid: missing 'browser' module`,
    ]);
});

test("build browser re-exports", async () => {
    // write a Bun package with a browser export that re-exports a sibling module
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-build-export-"));
    const workspaces = {
        library: { name: "@fixture/library" },
        application: { name: "@fixture/application" },
    };
    await files.writeTextFile(
        join(root, "bun.lock"),
        JSON.stringify({ lockfileVersion: 2, workspaces, packages: {} }),
    );
    await files.writeTextFile(join(root, ".gitignore"), "node_modules/\n");
    const library = join(root, "library");
    await writePackage(
        library,
        {
            name: "@fixture/library",
            exports: { ".": "./src/index.ts", "./release": "./src/release/index.ts" },
        },
        { id: "package-01a10a00-0000-7000-8000-000000000011", runtimes: ["bun"] },
        "export const server = true;\n",
        files,
    );
    await files.writeTextFile(
        join(library, "destack.json"),
        JSON.stringify({
            $schema: SCHEMA,
            role: "library",
            language: "typescript",
            id: "package-01a10a00-0000-7000-8000-000000000011",
            runtimes: ["bun"],
            exports: { "./release": { runtimes: ["browser", "bun"] } },
        }),
    );
    await files.mkdir(join(library, "src", "release"), { recursive: true });
    await files.writeTextFile(
        join(library, "src", "release", "index.ts"),
        'export * from "./release.ts";\n',
    );
    await files.writeTextFile(
        join(library, "src", "release", "release.ts"),
        'export const channel = "stable";\n',
    );

    // build an application importing the export for the browser
    const directory = join(root, "application");
    await writePackage(
        directory,
        {
            name: "@fixture/application",
            exports: { ".": "./src/index.ts" },
            dependencies: { "@fixture/library": "2026.9.0" },
        },
        { id: "package-01a10a00-0000-7000-8000-000000000012", runtimes: ["browser", "bun"] },
        'export { channel } from "@fixture/library/release";\n',
        files,
    );
    await files.mkdir(join(directory, "node_modules", "@fixture"), { recursive: true });
    await files.symlink(library, join(directory, "node_modules", "@fixture", "library"));
    expect((await environment.process.spawn(["git", "init", "--quiet", root]).output()).code).toBe(
        0,
    );
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const workspacePackage = await (
        await Workspace.open(directory, compilers)
    ).package(directory, "release");
    const build = await workspacePackage.build({
        outputs: { browser: { kind: "module", runtime: "browser" } },
    });

    // load the library's browser export from its own browser output
    expect({
        outputs: Object.keys(build.manifest.outputs),
        library: build.manifest.requires["@fixture/library"],
    }).toEqual({ outputs: ["browser"], library: "2026.9.0" });
});

test("link the engine packages an engine app imports", async () => {
    // write an engine of one library, and an app on it under the engine's handle importing the library
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-build-engine-"));
    const lamp = join(root, "engine", "lamp");
    await writePackage(
        lamp,
        { name: "@destack/lamp", exports: { ".": "./src/index.ts" } },
        { id: "package-01a10a00-0000-7000-8000-000000000031", runtimes: ["bun"] },
        "export const lamp = true;\n",
        files,
    );
    const workspaces = { app: { name: "@destack/app" } };
    await files.writeTextFile(
        join(root, "bun.lock"),
        JSON.stringify({ lockfileVersion: 2, workspaces, packages: {} }),
    );
    const directory = join(root, "app");
    await writePackage(
        directory,
        {
            name: "@destack/app",
            exports: { ".": "./src/index.ts" },
            engines: { destack: ">=2026.9.0" },
        },
        { id: "package-01a10a00-0000-7000-8000-000000000032", runtimes: ["bun"] },
        'export { lamp } from "@destack/lamp";\n',
        files,
    );
    await files.writeTextFile(join(root, ".gitignore"), "node_modules/\n");
    expect((await environment.process.spawn(["git", "init", "--quiet", root]).output()).code).toBe(
        0,
    );

    // image the library as the host's builtin, on an engine of it and the package toolchain
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const engine = await testEngine();
    const resolver = new Resolver(files, {
        source: import.meta.destack.package.version,
        packages: new Map([
            [
                "@destack/package",
                present(engine.packages["@destack/package"], "the engine's package"),
            ],
            ["@destack/lamp", lamp],
        ]),
    });
    await linkPackages(directory, resolver);
    const outputs = { bun: { kind: "module", runtime: "bun" } } as const;
    const library = await (
        await Workspace.open(lamp, compilers, { resolver })
    ).package(lamp, "release");
    const builtin = await store.image(
        await library.image(await (await library.build({ outputs })).digest(), {}, "root"),
    );

    // build and image the app as a machine builds a checkout, its own account's members alone
    const workspace = await Workspace.open(directory, compilers, {
        resolver,
        selection: "account",
        host: async (name) => (name === "@destack/lamp" ? builtin : undefined),
    });
    const app = await workspace.package(workspace.directory, "release");
    const image = await store.image(
        await app.image(await (await app.build({ outputs })).digest(), {}, "root"),
    );

    // compile the app alone, linking the engine's library, which the app's runtime tree places
    expect({
        members: app.members.map((member) => member.name),
        links: Object.keys(BuildImage.links(image, image.root)),
    }).toEqual({ members: ["@destack/app"], links: ["@destack/lamp"] });
});

test("link the engine packages whose extensions write into an app", async () => {
    // write an engine whose library's extension writes an entry, and an app on it that does not import the library
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-build-engine-"));
    const lamp = join(root, "engine", "lamp");
    await writePackage(
        lamp,
        { name: "@destack/lamp", exports: { ".": "./src/index.ts", "./build": "./src/build.ts" } },
        {
            id: "package-01a10a00-0000-7000-8000-000000000041",
            runtimes: ["bun"],
            exports: { "./build": { runtimes: ["bun"], internal: true } },
            build: "./build#lampExtension",
        },
        "export const lamp = true;\n",
        files,
    );
    await files.writeTextFile(join(lamp, "src", "build.ts"), LAMP_EXTENSION);
    const workspaces = { app: { name: "@destack/app" } };
    await files.writeTextFile(
        join(root, "bun.lock"),
        JSON.stringify({ lockfileVersion: 2, workspaces, packages: {} }),
    );
    const directory = join(root, "app");
    await writePackage(
        directory,
        {
            name: "@destack/app",
            exports: { ".": "./src/index.ts" },
            engines: { destack: ">=2026.9.0" },
        },
        { id: "package-01a10a00-0000-7000-8000-000000000042", runtimes: ["bun"] },
        "export const isOn = true;\n",
        files,
    );
    await files.writeTextFile(join(root, ".gitignore"), "node_modules/\n");
    expect((await environment.process.spawn(["git", "init", "--quiet", root]).output()).code).toBe(
        0,
    );

    // image the library as the host's builtin, on an engine of it and the package toolchain
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const engine = await testEngine();
    const resolver = new Resolver(files, {
        source: import.meta.destack.package.version,
        packages: new Map([
            [
                "@destack/package",
                present(engine.packages["@destack/package"], "the engine's package"),
            ],
            ["@destack/lamp", lamp],
        ]),
    });
    await linkPackages(directory, resolver);
    const outputs = { bun: { kind: "module", runtime: "bun" } } as const;
    const library = await (
        await Workspace.open(lamp, compilers, { resolver })
    ).package(lamp, "release");
    const builtin = await store.image(
        await library.image(await (await library.build({ outputs })).digest(), {}, "root"),
    );

    // build and image the app as a machine builds a checkout, its own account's members alone
    const workspace = await Workspace.open(directory, compilers, {
        resolver,
        selection: "account",
        host: async (name) => (name === "@destack/lamp" ? builtin : undefined),
    });
    const app = await workspace.package(workspace.directory, "release");
    const image = await store.image(
        await app.image(await (await app.build({ outputs })).digest(), {}, "root"),
    );

    // link the library, which the written entry imports
    expect({
        members: app.members.map((member) => member.name),
        links: Object.keys(BuildImage.links(image, image.root)),
    }).toEqual({ members: ["@destack/app"], links: ["@destack/lamp"] });
});

test("require the engine that releases an app", async () => {
    // write an engine of one library, and an app on it under the engine's handle importing the library
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-build-engine-"));
    const lamp = join(root, "engine", "lamp");
    await writePackage(
        lamp,
        { name: "@destack/lamp", exports: { ".": "./src/index.ts" } },
        { id: "package-01a10a00-0000-7000-8000-000000000031", runtimes: ["bun"] },
        "export const lamp = true;\n",
        files,
    );
    const workspaces = { app: { name: "@destack/app" } };
    await files.writeTextFile(
        join(root, "bun.lock"),
        JSON.stringify({ lockfileVersion: 2, workspaces, packages: {} }),
    );
    const directory = join(root, "app");
    await writePackage(
        directory,
        {
            name: "@destack/app",
            exports: { ".": "./src/index.ts" },
            engines: { destack: ">=2026.9.0" },
        },
        { id: "package-01a10a00-0000-7000-8000-000000000032", runtimes: ["bun"] },
        'export { lamp } from "@destack/lamp";\n',
        files,
    );
    await files.writeTextFile(join(root, ".gitignore"), "node_modules/\n");
    expect((await environment.process.spawn(["git", "init", "--quiet", root]).output()).code).toBe(
        0,
    );

    // image the library as the host's builtin, on an engine of it and the package toolchain
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const engine = await testEngine();
    const engineAt = (version: string) =>
        new Resolver(files, {
            source: import.meta.destack.package.version,
            versions: { "@destack/lamp": version },
            packages: new Map([
                [
                    "@destack/package",
                    present(engine.packages["@destack/package"], "the engine's package"),
                ],
                ["@destack/lamp", lamp],
            ]),
        });
    await linkPackages(directory, engineAt("2026.12.5"));
    const outputs = { bun: { kind: "module", runtime: "bun" } } as const;

    // release the same sources on a later engine, then on an earlier one
    const ranges: unknown[] = [];
    for (const version of ["2026.12.9", "2026.12.5"]) {
        const resolver = engineAt(version);
        const library = await (
            await Workspace.open(lamp, compilers, { resolver })
        ).package(lamp, "release");
        const builtin = await store.image(
            await library.image(await (await library.build({ outputs })).digest(), {}, "root"),
        );
        const workspace = await Workspace.open(directory, compilers, {
            resolver,
            selection: "account",
            host: async (name) => (name === "@destack/lamp" ? builtin : undefined),
        });
        const app = await workspace.package(workspace.directory, "release");
        const built = await (await app.build({ outputs })).digest();
        const released = await store.root(await app.image(built, {}, "root"));
        ranges.push(released.manifest.requires);
    }

    // require the engine of each release, though both share one compiled build
    expect(ranges).toEqual([
        { "@destack/lamp": ">=2026.12.9" },
        { "@destack/lamp": ">=2026.12.5" },
    ]);
});

test("place fixture apps in development builds alone", async () => {
    // write a package developing against a fixture app it links as a devDependency, as Home links Notes
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-build-fixture-"));
    const workspaces = { application: { name: "@fixture/application" } };
    await files.writeTextFile(
        join(root, "bun.lock"),
        JSON.stringify({ lockfileVersion: 2, workspaces, packages: {} }),
    );
    await files.writeTextFile(join(root, ".gitignore"), "node_modules/\n");
    const notes = join(root, "notes");
    await writePackage(
        notes,
        { name: "@fixture/notes", exports: { ".": "./src/index.ts" } },
        { id: "package-01a10a00-0000-7000-8000-000000000041", runtimes: ["browser"], role: "app" },
        "export const notes = 1;\n",
        files,
    );
    const directory = join(root, "application");
    await writePackage(
        directory,
        {
            name: "@fixture/application",
            exports: { ".": "./src/index.ts" },
            devDependencies: { "@fixture/notes": "link:../notes" },
        },
        { id: "package-01a10a00-0000-7000-8000-000000000042", runtimes: ["browser"] },
        "export const application = true;\n",
        files,
    );
    await files.mkdir(join(directory, "node_modules", "@fixture"), { recursive: true });
    await files.symlink(notes, join(directory, "node_modules", "@fixture", "notes"));
    expect((await environment.process.spawn(["git", "init", "--quiet", root]).output()).code).toBe(
        0,
    );

    // build it for a release, then again once the fixture changes, then open it for development
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const outputs = { browser: { kind: "module", runtime: "browser" } } as const;
    const release = await (
        await Workspace.open(directory, compilers)
    ).package(directory, "release");
    const first = await (await release.build({ outputs })).digest();
    await files.writeTextFile(join(notes, "src", "index.ts"), "export const notes = 2;\n");
    const again = await (await Workspace.open(directory, compilers)).package(directory, "release");
    const second = await (await again.build({ outputs })).digest();
    const development = await (
        await Workspace.open(directory, compilers)
    ).package(directory, "development");

    // keep the fixture out of the release and its digest, and compile it for development
    expect({
        release: release.members.map((member) => member.name),
        isUnchanged: first === second,
        development: development.members.map((member) => member.name),
    }).toEqual({
        release: ["@fixture/application"],
        isUnchanged: true,
        development: ["@fixture/notes", "@fixture/application"],
    });
});

test("walk a package's Destack peers and leave its npm peers to the host", async () => {
    // write a package depending on a member and an npm package, with a peer of each kind
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-build-peer-"));
    const workspaces = {
        application: { name: "@fixture/application" },
        library: { name: "@fixture/library" },
        platform: { name: "@fixture/platform" },
    };
    await files.writeTextFile(
        join(root, "bun.lock"),
        JSON.stringify({ lockfileVersion: 2, workspaces, packages: {} }),
    );
    await files.writeTextFile(join(root, ".gitignore"), "node_modules/\n");
    const members = [
        ["library", "package-01a10a00-0000-7000-8000-000000000043"],
        ["platform", "package-01a10a00-0000-7000-8000-000000000044"],
    ] as const;
    for (const [name, id] of members) {
        await writePackage(
            join(root, name),
            { name: `@fixture/${name}`, exports: { ".": "./src/index.ts" } },
            { id, runtimes: ["browser"] },
            `export const ${name} = 1;\n`,
            files,
        );
    }
    for (const name of ["parser", "bundler"]) {
        await files.mkdir(join(root, "npm", name), { recursive: true });
        await files.writeTextFile(
            join(root, "npm", name, "package.json"),
            JSON.stringify({ name, version: "1.0.0", main: "index.js" }),
        );
        await files.writeTextFile(join(root, "npm", name, "index.js"), "export default 1;\n");
    }
    const directory = join(root, "application");
    await writePackage(
        directory,
        {
            name: "@fixture/application",
            exports: { ".": "./src/index.ts" },
            dependencies: { "@fixture/library": "link:../library", parser: "1.0.0" },
            peerDependencies: { "@fixture/platform": "link:../platform", bundler: "1.0.0" },
        },
        { id: "package-01a10a00-0000-7000-8000-000000000045", runtimes: ["browser"] },
        "export const application = true;\n",
        files,
    );

    // link all four into the package's installs
    const installs = join(directory, "node_modules");
    await files.mkdir(join(installs, "@fixture"), { recursive: true });
    for (const [name] of members) {
        await files.symlink(join(root, name), join(installs, "@fixture", name));
    }
    for (const name of ["parser", "bundler"]) {
        await files.symlink(join(root, "npm", name), join(installs, name));
    }
    expect((await environment.process.spawn(["git", "init", "--quiet", root]).output()).code).toBe(
        0,
    );

    // read its members for a release
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const release = await (
        await Workspace.open(directory, compilers)
    ).package(directory, "release");

    // compile both members, and install its npm dependency alone
    expect(
        release.members.map((member) => ({ name: member.name, npm: [...member.npm.keys()] })),
    ).toEqual([
        { name: "@fixture/library", npm: [] },
        { name: "@fixture/platform", npm: [] },
        { name: "@fixture/application", npm: ["parser"] },
    ]);
});

test("stamp the toolchain's version only within its closure", async () => {
    // write a package outside the toolchain's closure
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-build-stamp-"));
    const workspaces = { library: { name: "@fixture/library" } };
    await files.writeTextFile(
        join(root, "bun.lock"),
        JSON.stringify({ lockfileVersion: 2, workspaces, packages: {} }),
    );
    const directory = join(root, "library");
    await writePackage(
        directory,
        { name: "@fixture/library", exports: { ".": "./src/index.ts" } },
        { id: "package-01a10a00-0000-7000-8000-000000000021", runtimes: ["bun"] },
        "export const library = true;\n",
        files,
    );
    expect((await environment.process.spawn(["git", "init", "--quiet", root]).output()).code).toBe(
        0,
    );

    // build it with a version for the toolchain too, as a release keeping the toolchain's does
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const workspacePackage = await (
        await Workspace.open(directory, compilers)
    ).package(directory, "release");
    const versions = { "@destack/build": "2026.12.1", "@fixture/library": "2026.10.0" };
    const build = await workspacePackage.build({
        outputs: { bun: { kind: "module", runtime: "bun" } },
    });
    const image = await workspacePackage.image(await build.digest(), { versions }, "root");
    const { manifest } = await store.root(image);

    // record the running toolchain's version, as the package builds on none of the toolchain's
    expect({ version: manifest.package.version, destack: manifest.destack }).toEqual({
        version: "2026.10.0",
        destack: import.meta.destack.package.version,
    });
});

test("refuse star export cycles", async () => {
    // write a package whose modules star-export each other
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-build-cycle-"));
    await files.writeTextFile(
        join(root, "bun.lock"),
        JSON.stringify({ lockfileVersion: 1, workspaces: {}, packages: {} }),
    );
    const directory = join(root, "cycle");
    await writePackage(
        directory,
        { name: "@fixture/cycle", exports: { ".": "./src/index.ts" } },
        { id: "package-01a10a00-0000-7000-8000-000000000013", runtimes: ["bun"] },
        'export * from "./left.ts";\n',
        files,
    );
    await files.writeTextFile(
        join(directory, "src", "left.ts"),
        'export * from "./right.ts";\nexport const left = 1;\n',
    );
    await files.writeTextFile(
        join(directory, "src", "right.ts"),
        'export * from "./left.ts";\nexport const right = 2;\n',
    );
    await using store = await LocalBuildStore.temporary(environment);
    await using compiler = await Compiler.start(directory, {
        store,
        toolchain: async () => Toolchain.workspace(),
    });
    expect(
        await refusal(
            compiler.index(
                {
                    directory,
                    runtime: "bun",
                    dependencies: {},
                    links: {},
                    engine: await testEngine(),
                },
                { declarations: [], relationships: [] },
            ),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "INSPECTION_INVALID",
        "export * chain 'src/left.ts -> src/right.ts -> src/left.ts' is invalid: a cycle",
    ]);
});
