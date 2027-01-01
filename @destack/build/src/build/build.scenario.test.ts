import { testSimulation } from "../test/world.ts";
import { refusal, test, expect } from "@destack/test";
import { join, relative } from "node:path";
import { BuildCopy, CompilerPool, Workspace } from "../index.ts";
import { BuildTree } from "../dependency/tree.ts";
import { COMPILER_CACHE_KEY } from "../cache/fingerprint.ts";
import { present, schema } from "@destack/schema";
import {
    Fixture,
    expectFiles,
    expectManifest,
    exported,
    importBuilt,
    isNoteModule,
    countObjects,
    property,
} from "../../tests/fixture/fixture.ts";
import * as library from "../../tests/fixture/library/request.ts";
import { BuildReader, BuildFileCache, BuildImage, BuildManifest } from "@destack/package/manifest";
import { Catalog } from "@destack/locale";
import { graph, PackageDefinition } from "@destack/package";
import type { Environment, FileSystem } from "@destack/environment";
import { fileURLToPath } from "node:url";
import { LocalBuildStore } from "../store/local.ts";
import { copySource } from "../test/source.ts";
import { Toolchain } from "@destack/check/toolchain";

/** The release the pinned build stamps the library at, apart from the run's source version. */
const PINNED_RELEASE = "2026.1.0";

/** A library module declaring an interaction of greetings and a scenario greeting the world. */
const LIBRARY_SCENARIO = `import { t } from "@destack/locale";
import { defineScenario, type Interaction } from "@destack/scenario";
import { schema } from "@destack/schema";
import { greet } from "./greeting.ts";

/** The interaction of greetings: greeting a name and reading the text. */
export const greetingInteraction: Interaction<{ readonly greet: string }, { readonly text: object }, object> = {
    name: "greeting",
    step: schema.object({ greet: schema.string() }),
    observation: schema.object({ text: schema.object({}) }),
    globals: schema.object({}),
};

/** Greet the world. */
export const world = defineScenario({
    of: greet,
    interaction: greetingInteraction,
    name: "world",
    when: [{ greet: "world" }],
});
`;

/** An application module continuing the library's scenario. */
const APPLICATION_SCENARIO = `import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { world } from "@example/build-member-library";
import { greetWorld } from "./world.ts";

/** Greet the world twice. */
export const twice = defineScenario({
    of: greetWorld,
    from: world,
    name: "twice",
    when: [{ greet: "world" }],
});
`;

/** Write a member's scenario modules, and depend on the packages they import. */
async function writeScenarios(
    directory: string,
    modules: Readonly<Record<string, string>>,
    files: FileSystem,
): Promise<void> {
    // depend on the declaring packages, beside the member's own dependencies
    const manifest = join(directory, "package.json");
    const declared = schema
        .looseObject({ dependencies: schema.record(schema.string(), schema.string()).default({}) })
        .parse(JSON.parse(await files.readTextFile(manifest)));
    await files.writeTextFile(
        manifest,
        JSON.stringify({
            ...declared,
            dependencies: {
                ...declared.dependencies,
                "@destack/locale": "workspace:*",
                "@destack/scenario": "workspace:*",
                "@destack/schema": "workspace:*",
            },
        }),
    );

    // write the modules
    for (const [path, source] of Object.entries(modules)) {
        await files.writeTextFile(join(directory, path), source);
    }
}

test.concurrent("relocate and call a library build", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    await using input = await Fixture.open("library", environment);
    const build = await input.build(library.request);

    // load the complete distribution after removing its source checkout
    const destination = join(input.directory, "build");
    await build.writeDirectory(destination, files);
    await files.remove(input.source, { recursive: true });
    const restored = await BuildCopy.read(destination, environment);
    expect(restored.manifest).toEqual(build.manifest);
    await expectFiles(restored.reader, build);
    await expectManifest(build, destination, environment);

    // reject corrupted description bytes
    const corrupt = new BuildReader(
        build.bytes,
        async (path) => {
            const bytes = new Uint8Array(await files.readFile(join(destination, path)));
            const [first = 0] = bytes;
            bytes[0] = first ^ 1;

            return new Blob([bytes]).stream();
        },
        environment.crypto,
        new BuildFileCache(),
    );
    expect(await refusal(corrupt.files())).toEqual([
        "BAD_REQUEST",
        "FILE_INVALID",
        `file '${build.manifest.lists.files.path}' is invalid: its digest does not match`,
    ]);

    // call the library's exports from the relocated build
    const module = await importBuilt(destination, exported(await build.output("library"), "."));
    if (!isNoteModule(module)) {
        throw new TypeError("the library exports no createNote function");
    }
    expect(module.createNote("A note")).toEqual({ title: "A note", complete: false });
});

test.concurrent("ship a package's catalogs", async () => {
    // write a German catalog source of the library's messages
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    await using input = await Fixture.open("library", environment);
    const definition = join(input.source, "destack.json");
    const owner = PackageDefinition.read(await files.readTextFile(definition), definition).id;
    const german = {
        package: owner,
        locale: "de",
        messages: { a1: { source: "Note", locations: ["src/note.ts"], translation: "Notiz" } },
    };
    const write = (name: string, catalog: object) =>
        files.writeTextFile(join(input.source, "locale", name), JSON.stringify(catalog));
    await files.mkdir(join(input.source, "locale"));
    await write("de.json", german);

    // read the catalog the build compiles and ships
    const build = await input.build(library.request);
    const shipped = await Catalog.read(build);

    // refuse a catalog named for another locale, then one of another package
    await write("de.json", { ...german, locale: "de-AT" });
    const misnamed = input.build(library.request);
    expect(await refusal(misnamed)).toEqual([
        "BAD_REQUEST",
        "CATALOG_INVALID",
        "catalog 'locale/de.json' is invalid: does not parse",
    ]);
    await write("de.json", { ...german, package: "package-01996ab0-0000-7000-8000-0000000000aa" });
    const foreign = input.build(library.request);
    expect(await refusal(foreign)).toEqual([
        "BAD_REQUEST",
        "CATALOG_INVALID",
        "catalog 'locale/de.json' is invalid: does not parse",
    ]);
    expect(shipped).toEqual([{ package: owner, locale: "de", messages: { a1: "Notiz" } }]);
});

/** One module output per member, its dependencies external. */
const OUTPUTS = { bun: { kind: "module", runtime: "bun" } } as const;

/** The integrity a fixture lockfile records for its npm release, which the build requires. */
const FIXTURE_INTEGRITY = "sha512-fixture";

/** The library member's package name, as the application requires it. */
const LIBRARY = "@example/build-member-library";

/** The application member's package name. */
const APPLICATION = "@example/build-member-application";

/** Copy a member fixture's source into a workspace directory. */
async function copyUnit(name: string, destination: string, files: FileSystem): Promise<void> {
    const source = fileURLToPath(new URL(`../../tests/fixture/${name}/source/`, import.meta.url));
    await copySource(source, destination, files);
}

/** Lay out a git workspace whose application links its library member. */
async function layOut(environment: Environment<"files" | "process">) {
    // copy both members into one workspace
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("destack-build-member-");
    const workspace = join(directory, "workspace");
    const libraryDirectory = join(workspace, "library");
    const application = join(workspace, "application");
    await copyUnit("member-library", libraryDirectory, files);
    await copyUnit("member-application", application, files);

    // link the library into the application, and make the workspace a checkout of both
    await files.mkdir(join(application, "node_modules", "@example"), { recursive: true });
    await files.symlink(libraryDirectory, join(application, "node_modules", LIBRARY));
    await initializeWorkspace(
        workspace,
        { library: LIBRARY, application: APPLICATION },
        environment,
    );

    return { directory, workspace, library: libraryDirectory, application };
}

/** Make a directory a git checkout of a Bun workspace with some members, by path and name. */
async function initializeWorkspace(
    workspace: string,
    members: Readonly<Record<string, string>>,
    environment: Environment<"files" | "process">,
): Promise<void> {
    // write the lockfile listing the members, then initialize the checkout
    const { files, process } = environment;
    const workspaces = Object.fromEntries(
        Object.entries(members).map(([path, name]) => [path, { name }]),
    );
    await files.writeTextFile(
        join(workspace, "bun.lock"),
        JSON.stringify({ lockfileVersion: 2, workspaces, packages: {} }),
    );
    await files.writeTextFile(join(workspace, ".gitignore"), "node_modules/\n");
    expect((await process.spawn(["git", "init", "--quiet", workspace]).output()).code).toBe(0);
}

/** Make a library declare left-pad, installed in its checkout and locked in the workspace. */
async function installLeftPad(
    workspace: string,
    libraryDirectory: string,
    files: FileSystem,
): Promise<void> {
    // make an image of the release beside the members
    const lockfile = join(workspace, "bun.lock");
    const locked = schema.looseObject({}).parse(JSON.parse(await files.readTextFile(lockfile)));
    const packages = { "left-pad": ["left-pad@1.3.0", "", {}, FIXTURE_INTEGRITY] };
    await files.writeTextFile(lockfile, JSON.stringify({ ...locked, packages }));

    // declare it in the library
    const manifest = join(libraryDirectory, "package.json");
    const authored = schema.looseObject({}).parse(JSON.parse(await files.readTextFile(manifest)));
    const dependencies = { "left-pad": "1.3.0" };
    await files.writeTextFile(manifest, JSON.stringify({ ...authored, dependencies }));

    // install it in the library's node_modules
    const installed = join(libraryDirectory, "node_modules", "left-pad");
    await files.mkdir(installed, { recursive: true });
    const release = { name: "left-pad", version: "1.3.0", main: "index.js" };
    await files.writeTextFile(join(installed, "package.json"), JSON.stringify(release));
    await files.writeTextFile(join(installed, "index.js"), "module.exports = () => '';\n");
}

/** Report whether a built export is the greeting function. */
function isGreeter(value: unknown): value is () => unknown {
    return typeof value === "function";
}

test("pin the compiler version", async () => {
    // build the application with its library member and its npm release, then make an image of them at a release
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { application } = await layOut(environment);
    await using store = await LocalBuildStore.temporary(environment);
    const toolchain = Toolchain.workspace(PINNED_RELEASE);
    await using compilers = await CompilerPool.open(store, async () => toolchain);
    const resolver = await toolchain.engine(environment.files);
    const opened = await (
        await Workspace.open(application, compilers, { resolver })
    ).package(application, "release");
    const versions = { [LIBRARY]: PINNED_RELEASE, [APPLICATION]: PINNED_RELEASE };
    const built = await opened.build({ outputs: OUTPUTS });
    const image = await opened.image(await built.digest(), { versions }, "root");

    // pair the version with its image: changed output takes a new COMPILER_CACHE_KEY and this digest
    expect({ version: COMPILER_CACHE_KEY, image }).toEqual({
        version: 63,
        image: "43916e1f1cce12d2bc06a722f8be8981bc748d2c603de4c2d2c79d67878ded9e",
    });
});

test("build members once", async () => {
    // lay out a workspace whose application links its library member
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const {
        directory,
        workspace,
        library: libraryDirectory,
        application,
    } = await layOut(environment);
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const members = await (
        await Workspace.open(application, compilers)
    ).package(application, "release");
    const build = async () => {
        const opened = await (
            await Workspace.open(application, compilers)
        ).package(application, "release");
        const built = await opened.build({ outputs: OUTPUTS });
        const inputs = await opened.storeDependencies({});
        const member = present(inputs[LIBRARY], "the library member");
        const image = await store.image(await opened.image(await built.digest(), {}, "root"));

        return { built, library: member.manifest, image };
    };

    // build both members and make an image of them
    const first = await build();
    const stored = await countObjects(store);
    const restored = await build();
    const unchanged = await countObjects(store);

    // build again once the library's implementation changed
    await files.writeTextFile(
        join(libraryDirectory, "src", "greeting.ts"),
        (await files.readTextFile(join(libraryDirectory, "src", "greeting.ts"))).replace(
            "hello",
            "hi",
        ),
    );
    const edited = await build();

    // run each application output with its library from its image placed beside it
    const greetings: unknown[] = [];
    for (const [index, { built, image }] of [first, restored, edited].entries()) {
        const destination = join(directory, `application-${index}`);
        await built.writeDirectory(destination, files);
        const entries = await store.entriesOf(image);
        const tree = await BuildTree.materialize(
            store,
            [present(entries[LIBRARY], "the library build")],
            () => undefined,
            join(directory, "builds"),
            { kind: "compile" },
            { workspace },
        );
        await tree.link(join(destination, "node_modules"), files);
        const module = await importBuilt(destination, exported(await built.output("bun"), "."));
        const greetWorld = property(module, "greetWorld");
        greetings.push(isGreeter(greetWorld) ? greetWorld() : greetWorld);
    }

    // keep one application build under every image
    const libraries = [first, restored, edited].map(({ image }) =>
        BuildImage.resolve(image, image.root, LIBRARY),
    );
    expect({
        members: members.members.map((member) => member.name),
        written: unchanged - stored,
        roots: [restored.image.root, edited.image.root],
        libraries,
        greetings,
        imports: (await first.built.output("bun")).exports["."]?.imports,
        requires: first.built.manifest.requires,
    }).toEqual({
        members: [LIBRARY, APPLICATION],
        written: 0,
        roots: [first.image.root, first.image.root],
        libraries: [first.library, first.library, edited.library],
        greetings: [
            { name: "world", text: "hello world" },
            { name: "world", text: "hello world" },
            { name: "world", text: "hi world" },
        ],
        imports: [LIBRARY],
        requires: { [LIBRARY]: "workspace:*" },
    });
});

test("declare a scenario starting in a library", async () => {
    // lay out the members, the library declaring a scenario and the application continuing it
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const { library: libraryDirectory, application } = await layOut(environment);
    await writeScenarios(libraryDirectory, { "src/greeting.scenario.ts": LIBRARY_SCENARIO }, files);
    await files.writeTextFile(
        join(libraryDirectory, "src/index.ts"),
        `${await files.readTextFile(join(libraryDirectory, "src/index.ts"))}export { world } from "./greeting.scenario.ts";\n`,
    );
    await writeScenarios(application, { "src/world.scenario.ts": APPLICATION_SCENARIO }, files);

    // build the application and index it with its declarations
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const opened = await (
        await Workspace.open(application, compilers)
    ).package(application, "release");
    const built = await opened.build({ outputs: OUTPUTS });
    const declared = {
        declarations: [...(await built.declarations()), ...(await built.members())],
        relationships: await built.relationships(),
    };
    const modules = await opened.index({ runtime: "bun" }, declared);

    // declare the application's scenario, covering the application's function
    const module = present(
        modules.find((each) => each.path === "src/world.scenario.ts"),
        "the scenario module's graph",
    );
    const owner = BuildManifest.package(built.manifest).id;
    expect({
        declarations: module.declarations.map(({ moniker, kind, name }) => [moniker, kind, name]),
        edges: graph.Module.edges(module)
            .filter((edge) => edge.kind === "covers")
            .map((edge) => [edge.from, edge.kind, edge.to]),
    }).toEqual({
        declarations: [
            [
                `${owner}/src/world.scenario.ts#twice:scenario:greetWorld.twice`,
                "scenario",
                "greetWorld.twice",
            ],
        ],
        edges: [
            [
                `${owner}/src/world.scenario.ts#twice:scenario:greetWorld.twice`,
                "covers",
                `${owner}/src/world.ts#greetWorld`,
            ],
        ],
    });
});

test("leave builtins out of an app's image", async () => {
    // lay out a workspace whose application, made an app, links its library member, made a builtin
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const { library: libraryDirectory, application } = await layOut(environment);
    const roles = [
        [libraryDirectory, '"builtin"'],
        [application, '"app"'],
    ] as const;
    for (const [directory, role] of roles) {
        const declaration = join(directory, "destack.json");
        const text = await files.readTextFile(declaration);
        await files.writeTextFile(declaration, text.replace('"library"', role));
    }
    const manifest = join(application, "package.json");
    const text = await files.readTextFile(manifest);
    await files.writeTextFile(manifest, text.replace('".": ', '"./package": '));
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());

    // make an image of the application
    const opened = await (
        await Workspace.open(application, compilers)
    ).package(application, "release");
    const built = await opened.build({ outputs: OUTPUTS });
    const image = await store.image(await opened.image(await built.digest(), {}, "root"));

    // hold the application's build alone, listing the builtin for the host
    expect({ builds: image.builds, builtins: image.builtins }).toEqual({
        builds: { [image.root]: {} },
        builtins: [LIBRARY],
    });
});

test("require only the packages the outputs import", async () => {
    // lay out a library declaring left-pad, which none of its modules imports
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { workspace, library: libraryDirectory, application } = await layOut(environment);
    await installLeftPad(workspace, libraryDirectory, environment.files);
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());

    // build the library as the application's member
    const opened = await (
        await Workspace.open(application, compilers)
    ).package(application, "release");
    const inputs = await opened.storeDependencies({});
    const built = present(inputs[LIBRARY], "the library member");

    // leave left-pad out, as no running module asks for it
    expect((await store.get(built.manifest)).requires).toEqual({});
});

test("list the packages an export imports on demand", async () => {
    // lay out an application whose entry imports its library member when called
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { application } = await layOut(environment);
    const entry = join(application, "src/world.ts");
    const source = `/** Load the library. */\nexport const greetWorld = async (): Promise<unknown> => await import("${LIBRARY}");\n`;
    await environment.files.writeTextFile(entry, source);
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());

    // build it
    const opened = await (
        await Workspace.open(application, compilers)
    ).package(application, "release");
    const built = await opened.build({ outputs: OUTPUTS });

    expect((await built.output("bun")).exports["."]?.imports).toEqual([LIBRARY]);
});

test("refuse stale caches", async () => {
    // commit the workspace, open it, then edit a committed library file
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, process } = environment;
    const { workspace, library: libraryDirectory, application } = await layOut(environment);
    const git = async (...arguments_: string[]) =>
        (await process.spawn(["git", "-C", workspace, ...arguments_]).output()).code;
    const committed = [
        await git("add", "."),
        await git(
            "-c",
            "user.name=test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "--quiet",
            "-m",
            "fixture",
        ),
    ];
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const stale = await (
        await Workspace.open(application, compilers)
    ).package(application, "release");
    const greeting = join(libraryDirectory, "src", "greeting.ts");
    const edited = (await files.readTextFile(greeting)).replace("hello", "hi");
    await files.writeTextFile(greeting, edited);

    // build from the stale listing, then from a fresh one
    const refused = await refusal(stale.build({ outputs: OUTPUTS }));
    const fresh = await (
        await Workspace.open(application, compilers)
    ).package(application, "release");
    const built = await fresh.build({ outputs: OUTPUTS });
    const image = await store.image(await fresh.image(await built.digest(), {}, "root"));
    const dependency = present(BuildImage.resolve(image, image.root, LIBRARY), "the library build");
    const source = await (await store.contents(dependency)).load("src/greeting.ts");

    // refuse the stale build, and build the edited source once listed again
    expect({
        committed,
        refused,
        source: new TextDecoder().decode(source),
    }).toEqual({
        committed: [0, 0],
        refused: [
            "CONFLICT",
            "SOURCE_CONFLICT",
            `cannot build '${LIBRARY}': changed while it built`,
        ],
        source: edited,
    });
});

test("build against outside releases", async () => {
    // build the library as a release in a workspace of its own
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("destack-build-release-");
    const libraryDirectory = join(directory, "library", "library");
    const application = join(directory, "application", "application");
    await copyUnit("member-library", libraryDirectory, files);
    await initializeWorkspace(join(directory, "library"), { library: LIBRARY }, environment);
    await using store = await LocalBuildStore.temporary(environment);
    const compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const releasing = await (
        await Workspace.open(libraryDirectory, compilers)
    ).package(libraryDirectory, "release");
    const released = await releasing.build({ outputs: OUTPUTS });
    const manifest = await released.digest();
    const release = await releasing.image(manifest, {}, "root");

    // install a copy of it into an application whose workspace has no library member
    await copyUnit("member-application", application, files);
    const installed = join(application, "node_modules", LIBRARY);
    await copyUnit("member-library", installed, files);

    // write the release's version into the copy, as an install does
    const packageJson = schema
        .looseObject({})
        .parse(JSON.parse(await files.readTextFile(join(installed, "package.json"))));
    const { version } = released.manifest.package;
    await files.writeTextFile(
        join(installed, "package.json"),
        JSON.stringify({ ...packageJson, version }),
    );
    await initializeWorkspace(
        join(directory, "application"),
        { application: APPLICATION },
        environment,
    );

    // refuse it without a resolver, then build it against the resolved release
    const refused = await refusal(
        (
            await (await Workspace.open(application, compilers)).package(application, "release")
        ).build({
            outputs: OUTPUTS,
        }),
    );
    const asked: string[] = [];
    const pull = async (dependency: { readonly name: string }) => {
        asked.push(dependency.name);

        return release;
    };
    const resolving = await (
        await Workspace.open(application, compilers, { pull })
    ).package(application, "release");
    const built = await resolving.build({ outputs: OUTPUTS });

    // require the release's range
    const image = await store.image(await resolving.image(await built.digest(), {}, "root"));
    expect({
        refused,
        asked,
        requires: built.manifest.requires,
        image,
    }).toEqual({
        refused: [
            "BAD_REQUEST",
            "DEPENDENCY_INVALID",
            `workspace is invalid: missing registry for Destack packages '${LIBRARY}'`,
        ],
        asked: [LIBRARY],
        requires: { [LIBRARY]: "workspace:*" },
        image: BuildImage.of(await built.digest(), {
            [await built.digest()]: { [LIBRARY]: manifest },
            [manifest]: {},
        }),
    });
});

test("require declared releases nothing imports", async () => {
    // build the library as a release in a workspace of its own
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("destack-build-declared-");
    const libraryDirectory = join(directory, "library", "library");
    const application = join(directory, "application", "application");
    await copyUnit("member-library", libraryDirectory, files);
    await initializeWorkspace(join(directory, "library"), { library: LIBRARY }, environment);
    await using store = await LocalBuildStore.temporary(environment);
    const compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const releasing = await (
        await Workspace.open(libraryDirectory, compilers)
    ).package(libraryDirectory, "release");
    const released = await releasing.build({ outputs: OUTPUTS });
    const manifest = await released.digest();
    const release = await releasing.image(manifest, {}, "root");

    // install it into an application that declares it but never imports it
    await copyUnit("member-application", application, files);
    await files.writeTextFile(
        join(application, "src", "world.ts"),
        'export const world = "world";\n',
    );
    const installed = join(application, "node_modules", LIBRARY);
    await copyUnit("member-library", installed, files);
    const packageJson = schema
        .looseObject({})
        .parse(JSON.parse(await files.readTextFile(join(installed, "package.json"))));
    const { version } = released.manifest.package;
    await files.writeTextFile(
        join(installed, "package.json"),
        JSON.stringify({ ...packageJson, version }),
    );
    await initializeWorkspace(
        join(directory, "application"),
        { application: APPLICATION },
        environment,
    );
    const resolving = await (
        await Workspace.open(application, compilers, {
            pull: async () => release,
        })
    ).package(application, "release");
    const built = await resolving.build({ outputs: OUTPUTS });

    // require and link the declared release
    const root = await built.digest();
    expect({
        requires: built.manifest.requires,
        image: await store.image(await resolving.image(root, {}, "root")),
    }).toEqual({
        requires: { [LIBRARY]: "workspace:*" },
        image: BuildImage.of(root, { [root]: { [LIBRARY]: manifest }, [manifest]: {} }),
    });
});

test("require declared members nothing imports", async () => {
    // lay out an application that declares its library but never imports it
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { application } = await layOut(environment);
    await environment.files.writeTextFile(
        join(application, "src", "world.ts"),
        'export const world = "world";\n',
    );
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());

    // require the declared member
    const opened = await (
        await Workspace.open(application, compilers)
    ).package(application, "release");
    const built = await opened.build({ outputs: OUTPUTS });
    expect(built.manifest.requires).toEqual({ [LIBRARY]: "workspace:*" });
});

test("trace member builds", async () => {
    // lay out a workspace, then build its application twice
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { application } = await layOut(environment);
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const build = async () => {
        const opened = await (
            await Workspace.open(application, compilers)
        ).package(application, "release");
        await opened.build({ outputs: OUTPUTS });
    };
    await build();
    await build();

    // read how often each of the build's spans ran, a member's build by its cache answer, and its own counts
    const names = simulation.telemetry.spans
        .filter((span) => span.instrumentationScope.name === "@destack/build")
        .map((span) => {
            const cache = span.attributes["destack.workspace.build.cache"];

            return typeof cache === "string" ? `${span.name}[${cache}]` : span.name;
        });
    const spans = Object.fromEntries(
        [...new Set(names)]
            .toSorted()
            .map((name) => [name, names.filter((each) => each === name).length]),
    );
    const counts = Object.fromEntries(
        Object.entries(await simulation.telemetry.counts()).filter(
            ([key]) =>
                /^destack\.(build|compiler|workspace)\./u.test(key) && !key.endsWith(".seconds"),
        ),
    );

    // expect each member compiled and indexed once on one compiler lease, then taken from the cache
    expect({ spans, counts }).toEqual({
        spans: {
            "destack.build.move": 2,
            "destack.build.write": 2,
            "destack.compiler.build": 2,
            "destack.compiler.compile": 2,
            "destack.compiler.evaluate": 2,
            "destack.compiler.load": 1,
            "destack.compiler.open": 2,
            "destack.compiler.start": 1,
            "destack.dependency.install": 2,
            "destack.dependency.place": 2,
            "destack.dependency.read": 2,
            "destack.dependency.root": 1,
            "destack.evaluate.kinds": 2,
            "destack.workspace.build[hit]": 2,
            "destack.workspace.build[miss]": 2,
            "destack.workspace.open": 2,
        },
        counts: {
            "destack.build.move.duration.count": 2,
            "destack.build.write.duration.count": 2,
            "destack.compiler.build.duration.count": 2,
            "destack.compiler.compile.duration.count": 2,
            "destack.compiler.count": 1,
            "destack.compiler.evaluate.duration.count": 2,
            "destack.compiler.load.duration.count": 1,
            "destack.compiler.open.duration.count": 2,
            "destack.compiler.start.duration.count": 1,
            "destack.compiler.wait_time.count": 2,
            "destack.workspace.build.duration.count": 4,
            "destack.workspace.open.duration.count": 2,
        },
    });
});

test("reuse member builds across versions", async () => {
    // build an application at one release, then at the next
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { application } = await layOut(environment);
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const build = async (version: string) => {
        const opened = await (
            await Workspace.open(application, compilers, { version })
        ).package(application, "release");
        await opened.build({ outputs: OUTPUTS });
    };
    await build("2026.11.0");
    await build("2026.11.1");

    // read each member build's cache answer: compiled at the first release, then taken at the next
    const answers = simulation.telemetry.spans
        .filter((span) => span.name === "destack.workspace.build")
        .map((span) => span.attributes["destack.workspace.build.cache"]);
    expect(answers).toEqual(["miss", "miss", "hit", "hit"]);
});

test("stamp a development build at the version given", async () => {
    // build an application in development, then make its image at a release
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { application } = await layOut(environment);
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const opened = await (
        await Workspace.open(application, compilers)
    ).package(application, "development");
    const built = await opened.build({ outputs: OUTPUTS });
    const versions = { [APPLICATION]: "2026.11.0", [LIBRARY]: "2026.11.0" };
    const image = await store.image(await opened.image(await built.digest(), { versions }, "root"));

    // stamp the application and its library at the release, the mode deciding the bundles alone
    const stamped = await Promise.all(
        [image.root, present(BuildImage.resolve(image, image.root, LIBRARY), "the library")].map(
            async (each) => BuildManifest.package(await store.get(each)).version,
        ),
    );
    expect(stamped).toEqual(["2026.11.0", "2026.11.0"]);
});

test("reuse application trees", async () => {
    // build an application on its workspace library, counting the trees its compilers install
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const { application, workspace } = await layOut(environment);
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const count = (name: string) =>
        simulation.telemetry.spans.filter((span) => span.name === name).length;
    const counts = () => [count("destack.compiler.build"), count("destack.dependency.install")];
    const build = async (edit: string) => {
        await files.writeTextFile(
            join(application, "src", "edit.ts"),
            `export const edit = "${edit}";\n`,
        );
        const opened = await (
            await Workspace.open(application, compilers)
        ).package(application, "release");
        await opened.build({ outputs: OUTPUTS });

        return counts();
    };
    const first = await build("first");

    // edit the application, then remove the store's roots and edit it again
    const edited = await build("second");
    for (const entry of await files.readDirectory(store.trees)) {
        await files.remove(join(store.trees, entry.name), { recursive: true });
    }
    const removed = await build("third");

    // change the workspace's lockfile, as an install does, and edit it once more
    const lockfile = join(workspace, "bun.lock");
    await files.writeTextFile(lockfile, `${await files.readTextFile(lockfile)}\n`);
    const relocked = await build("fourth");

    // expect each build compiled, the edit reusing the tree, and the removed roots and changed lockfile installing it again
    expect([
        edited.map((each, index) => each - (first[index] ?? 0)),
        removed.map((each, index) => each - (edited[index] ?? 0)),
        relocked.map((each, index) => each - (removed[index] ?? 0)),
    ]).toEqual([
        [1, 0],
        [1, 1],
        [1, 1],
    ]);
});

test("run an application on a library linked from another checkout", async () => {
    // lay out a library that imports its npm package in one checkout
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const first = await layOut(environment);
    await installLeftPad(first.workspace, first.library, files);
    await files.writeTextFile(
        join(first.library, "src", "index.ts"),
        `export * from "./greeting.ts";\nimport * as leftPad from "left-pad";\n\n/** The npm package. */\nexport const pad: unknown = leftPad;\n`,
    );

    // declare it a member of a second checkout's workspace, as a dependent's checkout uses a platform's source
    const second = await layOut(environment);
    await files.remove(second.library, { recursive: true });
    await files.writeTextFile(
        join(second.workspace, "bun.lock"),
        JSON.stringify({
            lockfileVersion: 2,
            workspaces: {
                application: { name: APPLICATION },
                [relative(second.workspace, first.library)]: { name: LIBRARY },
            },
            packages: {},
        }),
    );
    for (const directory of [second.application, second.workspace]) {
        const link = join(directory, "node_modules", LIBRARY);
        await files.remove(link, { force: true });
        await files.mkdir(join(directory, "node_modules", "@example"), { recursive: true });
        await files.symlink(first.library, link);
    }

    // build the application's image and realize the tree it runs with
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const opened = await (
        await Workspace.open(second.application, compilers)
    ).package(second.application, "release");
    const built = await opened.build({ outputs: OUTPUTS });
    const image = await store.image(await opened.image(await built.digest(), {}, "root"));
    const tree = await store.tree(image, "bun");

    // expect the library's npm package placed in its tree, where the library resolves it
    const directory = present(tree.directories[LIBRARY], "the library's directory");
    const placed = join(directory, "..", "..", "left-pad", "package.json");
    expect(await files.exists(placed)).toBe(true);
});

test("materialize library trees", async () => {
    // lay out two checkouts of one workspace, each installing the library's npm package
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const first = await layOut(environment);
    const second = await layOut(environment);
    for (const { workspace, library: libraryDirectory } of [first, second]) {
        await installLeftPad(workspace, libraryDirectory, files);
    }

    // build the library from the first checkout into one store
    await using store = await LocalBuildStore.temporary(environment);
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const opened = await (
        await Workspace.open(first.application, compilers)
    ).package(first.application, "release");
    const inputs = await opened.storeDependencies({});
    const built = present(inputs[LIBRARY], "the library member");

    // materialize its tree for each checkout into the store's shared trees
    const linked: string[] = [];
    for (const { workspace } of [first, second]) {
        const tree = await BuildTree.materialize(
            store,
            [built],
            () => undefined,
            store.trees,
            { kind: "compile" },
            { workspace },
        );
        const directory = present(tree.directories[LIBRARY], "the library's directory");
        linked.push(await files.realPath(join(directory, "node_modules", "left-pad")));
    }

    // link each tree to its own checkout's install
    expect(linked).toEqual([
        await files.realPath(join(first.library, "node_modules", "left-pad")),
        await files.realPath(join(second.library, "node_modules", "left-pad")),
    ]);
});
