import type { Environment, OperatingSystem } from "@destack/environment";
import { testHost } from "@destack/test/host";
import { testSimulation } from "../test/world.ts";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { Workspace, CompilerPool } from "../index.ts";
import type { BuildReader } from "@destack/package/manifest";
import { LocalBuildStore } from "../store/local.ts";
import { writeThing } from "../../tests/fixture/fixture.ts";
import { Toolchain } from "@destack/check/toolchain";
import { schema } from "@destack/schema";

/** One Bun module output of the app. */
const OUTPUTS = { bun: { kind: "module", runtime: "bun" } } as const;

/** The error a denied read reports: Seatbelt refuses it, bubblewrap hides the file. */
const DENIED_READ: Partial<Record<OperatingSystem, string>> = { darwin: "EPERM", linux: "ENOENT" };

/** Write the thing kind's package and an app module into a fresh workspace, answering the app. */
async function thingPackage(
    app: string,
    environment: Environment<"files" | "process">,
): Promise<string> {
    const { files } = environment;
    const directory = await files.realPath(
        await files.makeTemporaryDirectory("destack-build-thing-"),
    );

    return await writeThing(directory, app, environment);
}

/** Read the names of a build's things. */
async function thingNames(build: BuildReader): Promise<unknown[]> {
    const declarations = await build.declarations();

    return declarations.map((declaration) => declaration.description["name"]);
}

test("evaluate without the host", async () => {
    // write a host file outside the package and serve a host server
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const server = testHost().server.http({ port: 0, fetch: () => new Response("answered") });
    onTestFinished(() => server.stop(true));
    const outside = await files.realPath(
        await files.makeTemporaryDirectory("destack-build-sandbox-"),
    );
    const secret = join(outside, "secret.txt");
    await files.writeTextFile(secret, "secret");

    // name a thing by what package code observes of the host while the build evaluates it
    const directory = await thingPackage(
        'import { defineThing } from "@example/owner";\nimport { observed } from "./probe.ts";\n\nexport const greeting = defineThing({ name: observed });\n',
        environment,
    );
    const probe = join(directory, "src/probe.ts");
    await files.writeTextFile(
        probe,
        `/** The host process, as Bun provides it. */
declare const process: Readonly<Record<string, Readonly<Record<string, string>> | undefined>>;
/** Bun's file reader. */
declare const Bun: { file(path: string): { text(): Promise<string> } };

/** The host's user, the host file's text or its refusal, and the host server's reply. */
export const observed = [
    process["env"]?.["USER"],
    await read(${JSON.stringify(secret)}),
    (await fetch(${JSON.stringify(server.url.href)})).status,
].join("_");

/** Read a file's text, or the code of the error refusing it. */
async function read(path: string): Promise<string> {
    try {
        return await Bun.file(path).text();
    } catch (error) {
        return error instanceof Error && "code" in error ? String(error.code) : String(error);
    }
}
`,
    );

    // see no user, a refused file and the sandbox proxy's refusal
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const build = await (
        await (await Workspace.open(directory, compilers)).package(directory, "release")
    ).build({ outputs: OUTPUTS });
    expect(await thingNames(build)).toEqual([
        `_${DENIED_READ[environment.host.os] ?? "unsupported"}_403`,
    ]);
});

test("declare constructed values", async () => {
    // export a list of two things beside both and a third outside the list
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await thingPackage(
        `import { defineThing } from "@example/owner";

export const first = defineThing({ name: "first" });
export const second = defineThing({ name: "second" });
export const third = defineThing({ name: "third" });
export const THINGS = [first, second];
`,
        environment,
    );

    // declare all three things once
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const build = await (
        await (await Workspace.open(directory, compilers)).package(directory, "release")
    ).build({ outputs: OUTPUTS });
    expect(await thingNames(build)).toEqual(["first", "second", "third"]);
});

test("declare beside a host module exporting a constructor", async () => {
    // name a thing by a builtin whose namespace exports process's bound constructor
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await thingPackage(
        `import { defineThing } from "@example/owner";
import { pid } from "node:process";

export const process = defineThing({ name: typeof pid });
`,
        environment,
    );

    // declare the thing
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const build = await (
        await (await Workspace.open(directory, compilers)).package(directory, "release")
    ).build({ outputs: OUTPUTS });
    expect(await thingNames(build)).toEqual(["number"]);
});

test("reinspect edited modules", async () => {
    // declare a thing whose name a title module returns, and write a noisy module beside it
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await thingPackage(
        'import { defineThing } from "@example/owner";\nimport { title } from "./title.ts";\n\nexport const greeting = defineThing({ name: title() });\n',
        environment,
    );
    const title = join(directory, "src/title.ts");
    const original =
        '/** Return the thing\'s name. */\nexport function title(): string {\n    return "title";\n}\n';
    await files.writeTextFile(title, original);
    await files.writeTextFile(
        join(directory, "src/noisy.ts"),
        '/** Log a name and return it. */\nexport function noisy(name: string): string {\n    console.info("inspecting", name);\n\n    return name;\n}\n',
    );
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const build = async () =>
        await (
            await (await Workspace.open(directory, compilers)).package(directory, "release")
        ).build({ outputs: OUTPUTS });
    const first = await build();

    // make the title call the noisy module, which writes to standard output, then restore it
    await files.writeTextFile(
        title,
        'import { noisy } from "./noisy.ts";\n\n/** Return the thing\'s name. */\nexport function title(): string {\n    return noisy("heading");\n}\n',
    );
    const edited = await build();
    await files.writeTextFile(title, original);
    const restored = await build();

    // describe the edited name, and restore the first manifest and every distributed file
    expect({
        names: [await thingNames(first), await thingNames(edited)],
        restored: restored.manifest,
        files: await restored.references(),
    }).toEqual({
        names: [["title"], ["heading"]],
        restored: first.manifest,
        files: await first.references(),
    });
});

test("list the provided types", async () => {
    // let the thing kind provide the type of each thing's name
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await thingPackage(
        'import { defineThing } from "@example/owner";\n\nexport const greeting = defineThing({ name: "greeting" });\n',
        environment,
    );
    const owner = join(directory, "../owner");
    const definition = join(owner, "destack.json");
    const text = await files.readTextFile(definition);
    const describe = '"function":"./inspect#describe"';
    await files.writeTextFile(
        definition,
        text.replace(describe, `${describe},"provides":"./inspect#provides"`),
    );
    const inspect = join(owner, "inspect.ts");
    await files.writeTextFile(
        inspect,
        `${await files.readTextFile(inspect)}
/** List the type of a thing. */
export function provides(thing: { name: string }) {
    return [{ packageId: "package-01996ab0-0000-7000-8000-0000000000aa", name: thing.name }];
}
`,
    );

    // read them from the built declaration
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const workspacePackage = await (
        await Workspace.open(directory, compilers)
    ).package(directory, "release");
    const build = await workspacePackage.build({ outputs: OUTPUTS });
    const declarations = await build.declarations();
    expect(declarations.map(({ provides }) => provides)).toEqual([
        [{ packageId: "package-01996ab0-0000-7000-8000-0000000000aa", name: "greeting" }],
    ]);
});

test("refuse unexported kinds", async () => {
    // declare the thing kind's vocabulary at an export its module lacks
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await thingPackage(
        'import { defineThing } from "@example/owner";\n\nexport const greeting = defineThing({ name: "greeting" });\n',
        environment,
    );
    const definition = join(directory, "../owner/destack.json");
    const text = await files.readTextFile(definition);
    const describe = '"function":"./inspect#describe"';
    expect(text.includes(describe)).toBe(true);
    await files.writeTextFile(
        definition,
        text.replace(describe, `${describe},"vocabulary":"./inspect#missing"`),
    );

    // refuse the build while it evaluates the declaration
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const workspacePackage = await (
        await Workspace.open(directory, compilers)
    ).package(directory, "release");

    expect(await refusal(workspacePackage.build({ outputs: OUTPUTS }))).toEqual([
        "BAD_REQUEST",
        "INSPECTION_INVALID",
        "declaration evaluation of '@example/owner' is invalid: failed with '@example/owner/inspect#missing is not an exported function'",
    ]);
});

test("refuse a shared module outside the peers", async () => {
    // declare a thing named by the compiler's own vite, a plain dependency of the app
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await thingPackage(
        'import { defineThing } from "@example/owner";\nimport { version } from "vite";\n\nexport const greeting = defineThing({ name: version });\n',
        environment,
    );
    const manifest = join(directory, "package.json");
    const declared = schema
        .looseObject({ dependencies: schema.record(schema.string(), schema.string()).default({}) })
        .parse(JSON.parse(await files.readTextFile(manifest)));
    const dependencies = { ...declared.dependencies, vite: "8.4.1" };
    await files.writeTextFile(manifest, JSON.stringify({ ...declared, dependencies }));
    const vite = dirname(fileURLToPath(import.meta.resolve("vite/package.json")));
    await files.symlink(vite, join(directory, "node_modules/vite"));

    // refuse the build while it evaluates the declaration, as the compiler's vite replaces the app's
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const workspacePackage = await (
        await Workspace.open(directory, compilers)
    ).package(directory, "release");

    expect(await refusal(workspacePackage.build({ outputs: OUTPUTS }))).toEqual([
        "BAD_REQUEST",
        "INSPECTION_INVALID",
        "declaration evaluation of '@example/app' is invalid: failed with 'dependency 'vite' of '@example/app' is invalid: the compiler shares it, so declare it as a peer'",
    ]);
});

test("refuse a declaration stamped with a bare package name", async () => {
    // stamp each thing with its package's name in place of its package
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await thingPackage(
        'import { defineThing } from "@example/owner";\n\nexport const greeting = defineThing({ name: "greeting" });\n',
        environment,
    );
    const owner = join(directory, "../owner/index.ts");
    const text = await files.readTextFile(owner);
    expect(text.includes("package: module!.package }")).toBe(true);
    await files.writeTextFile(
        owner,
        text
            .replace("package: object", "package: { name: string }")
            .replace("package: module!.package }", "package: module!.package.name }"),
    );

    // refuse the build by the declaration and the package it has
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const workspacePackage = await (
        await Workspace.open(directory, compilers)
    ).package(directory, "release");

    expect(await refusal(workspacePackage.build({ outputs: OUTPUTS }))).toEqual([
        "BAD_REQUEST",
        "INSPECTION_INVALID",
        `declaration 'greeting' is invalid: its package "@example/app" is no package version`,
    ]);
});

test("report syntax errors at their place in either mode", async () => {
    // declare a thing in a module with a syntax error
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await thingPackage(
        'import { defineThing } from "@example/owner";\n\nexport const = defineThing({ name: "greeting" });\n',
        environment,
    );

    // refuse the build while it evaluates the declaration, once bundled and on a warm bundle alike
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const refusals = [];
    for (const mode of ["release", "development"] as const) {
        const workspacePackage = await (
            await Workspace.open(directory, compilers)
        ).package(directory, mode);
        refusals.push(await refusal(workspacePackage.build({ outputs: OUTPUTS })));
    }

    const refused = [
        "BAD_REQUEST",
        "INSPECTION_INVALID",
        "declaration evaluation of '@example/app' is invalid: failed with 'src/app.ts:3:14: Unexpected token'",
    ];
    expect(refusals).toEqual([refused, refused]);
});

test("report a call across lines whole", async () => {
    // call a missing method at the end of a chain the engine prints across lines
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await thingPackage(
        'import { defineThing } from "@example/owner";\n\nexport const greeting = defineThing({\n    name: "greeting",\n    first: { second: { third: [1, 2, 3] } },\n    fourth: { fifth: [4, 5, 6] },\n}).missing();\n',
        environment,
    );

    // refuse the build with the whole message, as its first line alone names nothing
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const workspacePackage = await (
        await Workspace.open(directory, compilers)
    ).package(directory, "release");

    expect(await refusal(workspacePackage.build({ outputs: OUTPUTS }))).toEqual([
        "BAD_REQUEST",
        "INSPECTION_INVALID",
        `declaration evaluation of '@example/app' is invalid: failed with 'defineThing({ name: "greeting", first: { second: { third: [ 1, 2, 3 ] } }, fourth: { fifth: [ 4, 5, 6 ] } }, __destackModule).missing is not a function. (In 'defineThing({ name: "greeting", first: { second: { third: [ 1, 2, 3 ] } }, fourth: { fifth: [ 4, 5, 6 ] } }, __destackModule).missing()', 'defineThing({ name: "greeting", first: { second: { third: [ 1, 2, 3 ] } }, fourth: { fifth: [ 4, 5, 6 ] } }, __destackModule).missing' is undefined)'`,
    ]);
});

test("report why a declaration cannot be described", async () => {
    // let the thing kind's describe function refuse every thing
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await thingPackage(
        'import { defineThing } from "@example/owner";\n\nexport const greeting = defineThing({ name: "greeting" });\n',
        environment,
    );
    await environment.files.writeTextFile(
        join(directory, "../owner/inspect.ts"),
        'export function describe(): never {\n    throw new TypeError("a thing cannot be described");\n}\n',
    );

    // refuse the build with the declaration and the reason its description failed
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const workspacePackage = await (
        await Workspace.open(directory, compilers)
    ).package(directory, "release");

    expect(await refusal(workspacePackage.build({ outputs: OUTPUTS }))).toEqual([
        "BAD_REQUEST",
        "INSPECTION_INVALID",
        "declaration thing 'greeting' in 'src/app.ts' is invalid: a thing cannot be described",
    ]);
});

/** Write a part kind's package beside the thing kind's, which reads a thing's part as its value. */
async function partPackage(app: string, environment: Environment<"files" | "process">) {
    // declare the part kind by its own package's constructor, linked into the thing kind's
    const { files } = environment;
    const directory = await thingPackage(app, environment);
    const parts = join(directory, "../parts");
    await files.mkdir(parts, { recursive: true });
    await files.writeTextFile(
        join(parts, "package.json"),
        JSON.stringify({
            name: "@example/parts",
            version: "2026.9.0",
            type: "module",
            exports: { ".": "./index.ts", "./inspect": "./inspect.ts" },
        }),
    );
    await files.writeTextFile(
        join(parts, "index.ts"),
        "export function definePart(definition: { part: string }) {\n    return definition;\n}\n",
    );
    await files.writeTextFile(
        join(parts, "destack.json"),
        JSON.stringify({
            $schema: "https://destack.app/schemas/destack.json",
            id: "package-01996ab0-0000-7000-8000-00000000000d",
            role: "library",
            language: "typescript",
            runtimes: ["bun"],
            declarations: {
                definePart: { describes: [{ kind: "part", function: "./inspect#describe" }] },
            },
        }),
    );
    await files.writeTextFile(
        join(parts, "inspect.ts"),
        "export function describe(value: { part: string }) {\n    return { name: value.part };\n}\n",
    );
    await files.writeTextFile(
        join(directory, "../bun.lock"),
        JSON.stringify({
            lockfileVersion: 2,
            workspaces: {
                owner: { name: "@example/owner" },
                parts: { name: "@example/parts" },
                app: { name: "@example/app" },
            },
            packages: {},
        }),
    );
    await files.mkdir(join(directory, "../owner/node_modules/@example"), { recursive: true });
    await files.symlink(parts, join(directory, "../owner/node_modules/@example/parts"));
    await files.symlink(parts, join(directory, "node_modules/@example/parts"));

    // let a thing declare a part first, reading none from a thing without one
    const owner = join(directory, "../owner");
    await files.writeTextFile(
        join(owner, "destack.json"),
        JSON.stringify({
            $schema: "https://destack.app/schemas/destack.json",
            id: "package-01996ab0-0000-7000-8000-00000000000a",
            role: "library",
            language: "typescript",
            runtimes: ["bun"],
            declarations: {
                defineThing: {
                    describes: [
                        { kind: "part", package: "@example/parts", member: "part" },
                        { kind: "thing", function: "./inspect#describe" },
                    ],
                },
            },
            stamps: { defineThing: { module: 1 } },
        }),
    );
    await files.writeTextFile(
        join(owner, "package.json"),
        JSON.stringify({
            name: "@example/owner",
            version: "2026.9.0",
            type: "module",
            exports: { ".": "./index.ts", "./inspect": "./inspect.ts" },
            dependencies: { "@example/parts": "2026.9.0" },
        }),
    );
    await files.writeTextFile(
        join(owner, "index.ts"),
        `import { definePart } from "@example/parts";

export function defineThing(definition: { name: string; part?: string }, module?: { package: object }) {
    return { ...definition, package: module!.package, part: definition.part === undefined ? undefined : definePart({ part: definition.part }) };
}
`,
    );
    await files.writeTextFile(
        join(owner, "inspect.ts"),
        `export function describe(value: { name: string }) {
    return { name: value.name };
}
`,
    );

    return directory;
}

test("declare dependency kinds", async () => {
    // declare a thing with a part and one without
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await partPackage(
        `import { defineThing } from "@example/owner";

export const plain = defineThing({ name: "plain" });
export const wheeled = defineThing({ name: "wheeled", part: "wheel" });
`,
        environment,
    );

    // describe the part of the thing with one alone
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const build = await (
        await (await Workspace.open(directory, compilers)).package(directory, "release")
    ).build({ outputs: OUTPUTS });
    const declarations = await build.declarations();

    expect(declarations.map((each) => [each.kind, each.description["name"]])).toEqual([
        ["thing", "plain"],
        ["part", "wheel"],
        ["thing", "wheeled"],
    ]);
});

test("identify unexported declarations", async () => {
    // declare a thing without a part outside the module's exports
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await partPackage(
        `import { defineThing } from "@example/owner";

const hidden = defineThing({ name: "hidden" });
export const greeting = defineThing({ name: "greeting" });
void hidden;
`,
        environment,
    );

    // refuse it by the thing kind's name, the part kind reading none
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const workspacePackage = await (
        await Workspace.open(directory, compilers)
    ).package(directory, "release");

    expect(await refusal(workspacePackage.build({ outputs: OUTPUTS }))).toEqual([
        "BAD_REQUEST",
        "DECLARATION_INVALID",
        "declared 'hidden' is invalid: missing export in '@example/app'",
    ]);
});
