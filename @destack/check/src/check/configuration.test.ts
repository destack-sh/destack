import { testSimulation } from "@destack/test/world";
import { Resolver } from "@destack/package/resolver";
import type { FileSystem } from "@destack/environment";
import { Simulation } from "@destack/environment/simulation";
import { CatalogSource, Message } from "@destack/locale";
import { expect, refusal, test } from "@destack/test";
import { join, relative } from "node:path";
import { testHost } from "@destack/test/host";
import {
    checkConfiguration,
    configurePackage,
    linkPackages,
    settingsRoot,
    typescriptConfiguration,
    lintSettings,
} from "./configuration.ts";
import { readExpectations, applyExpectations } from "./expectation.ts";
import { applyTranslations } from "./translation.ts";
import { OUTPUT_DIRECTORIES } from "./sources.ts";
import { checkPackageDirectory, Toolchain } from "../toolchain/index.ts";
import { schema } from "@destack/schema";

/** The language libraries every package compiles against. */
const LANGUAGE = [
    "ES2024",
    "ESNext.Array",
    "ESNext.TypedArrays",
    "ES2025.Collection",
    "ES2025.Promise",
    "ES2025.RegExp",
    "ESNext.Disposable",
];

/** Open a world for one test, whose files it removes once disposed. */
function world(): Simulation {
    return testSimulation();
}

/** Write a package with its manifests and sources into a temporary directory. */
async function writePackage(
    files: FileSystem,
    runtimes: string[],
    manifest: Record<string, unknown>,
    sources: Record<string, string>,
): Promise<string> {
    const directory = await files.makeTemporaryDirectory("configuration-");
    const definition = {
        $schema: "https://destack.app/schemas/destack.json",
        id: "package-01a0c80b-614d-75ac-841e-b27280bf3db3",
        role: "library",
        language: "typescript",
        runtimes,
    };
    await files.writeTextFile(join(directory, "destack.json"), JSON.stringify(definition));
    await files.writeTextFile(join(directory, "package.json"), JSON.stringify(manifest));
    for (const [path, source] of Object.entries(sources)) {
        await files.mkdir(join(directory, path, ".."), { recursive: true });
        await files.writeTextFile(join(directory, path), source);
    }

    return directory;
}

/** Build a finding of a rule in a file. */
function finding(filename: string, code: string) {
    return { code, message: "finding", severity: "error" as const, filename, labels: [] };
}

test("compile browser packages", async () => {
    await using simulation = world();
    const { files } = simulation.environment("test");
    const directory = await writePackage(
        files,
        ["browser"],
        { name: "@example/app", dependencies: { "@destack/view": "2026.9.0" } },
        { "src/app.tsx": "export {};\n" },
    );
    expect(
        await typescriptConfiguration(
            directory,
            new Resolver(files, { source: import.meta.destack.package.version }),
        ),
    ).toEqual({
        extends: "@destack/package/typescript.json",
        compilerOptions: {
            incremental: true,
            tsBuildInfoFile: "node_modules/.cache/destack/tsc.tsbuildinfo",
            types: ["@destack/view/client"],
        },
        include: ["**/*"],
        exclude: [...OUTPUT_DIRECTORIES],
    });
});

test("compile Bun-only packages", async () => {
    await using simulation = world();
    const { files } = simulation.environment("test");
    const directory = await writePackage(
        files,
        ["bun"],
        { name: "@example/server", devDependencies: { "@types/bun": "1.4.2" } },
        { "src/index.ts": "export {};\n" },
    );
    const { compilerOptions } = await typescriptConfiguration(
        directory,
        new Resolver(files, { source: import.meta.destack.package.version }),
    );
    expect(compilerOptions).toEqual({
        incremental: true,
        tsBuildInfoFile: "node_modules/.cache/destack/tsc.tsbuildinfo",
        lib: [...LANGUAGE],
        types: ["bun"],
    });
});

test("compile terminal renderer packages", async () => {
    await using simulation = world();
    const { files } = simulation.environment("test");
    const directory = await writePackage(
        files,
        ["bun"],
        {
            name: "@example/terminal",
            dependencies: { "@opentui/solid": "0.1.0" },
            devDependencies: { "@types/bun": "1.4.2" },
        },
        { "src/view.tsx": "export {};\n" },
    );
    const { compilerOptions } = await typescriptConfiguration(
        directory,
        new Resolver(files, { source: import.meta.destack.package.version }),
    );
    expect(compilerOptions).toEqual({
        incremental: true,
        tsBuildInfoFile: "node_modules/.cache/destack/tsc.tsbuildinfo",
        types: ["bun"],
        jsx: "preserve",
        jsxImportSource: "@opentui/solid",
    });
});

test("refuse a hand-edited tsconfig.json", async () => {
    await using simulation = world();
    const { files } = simulation.environment("test");
    const directory = await writePackage(files, ["bun"], { name: "@example/server" }, {});
    // accept the written configuration and refuse an edited option
    await configurePackage(directory, Toolchain.workspace(), files);
    await checkConfiguration(directory, await Toolchain.workspace().engine(files));
    const path = join(directory, "tsconfig.json");
    const source = await files.readTextFile(path);
    await files.writeTextFile(path, source.replace('"incremental": true', '"incremental": false'));
    expect(
        await refusal(checkConfiguration(directory, await Toolchain.workspace().engine(files))),
    ).toEqual([
        "BAD_REQUEST",
        "CONFIGURATION_INVALID",
        `'${path}' is invalid: differs from the shared configuration; run fix`,
    ]);
});

test("link the engine's packages and linked devDependencies into an app on the engine", async () => {
    // write an engine of two packages, an app on it with a stale link and a linked fixture, and a package off it
    await using simulation = world();
    const { files } = simulation.environment("test");
    const lamp = await files.makeTemporaryDirectory("lamp-");
    const bulb = await files.makeTemporaryDirectory("bulb-");
    const engine = new Resolver(files, {
        source: import.meta.destack.package.version,
        packages: new Map([
            ["@destack/lamp", lamp],
            ["@destack/bulb", bulb],
        ]),
    });
    const app = await writePackage(
        files,
        ["bun"],
        {
            name: "@example/app",
            engines: { destack: ">=2026.12.0" },
            devDependencies: {
                "@example/fixture": "link:./tests/fixture",
                "@example/kit": "^1.0.0",
            },
        },
        {},
    );
    const scoped = join(app, "node_modules", "@destack");
    await files.mkdir(scoped, { recursive: true });
    await files.symlink(relative(scoped, bulb), join(scoped, "lamp"));
    const server = await writePackage(files, ["bun"], { name: "@example/server" }, {});

    // link both and the fixture into the app, relinking the stale one, leaving the registry one to its installer
    await linkPackages(app, engine);
    await linkPackages(server, engine);
    const examples = join(app, "node_modules", "@example");
    expect({
        lamp: await files.readLink(join(scoped, "lamp")),
        bulb: await files.readLink(join(scoped, "bulb")),
        fixture: await files.readLink(join(examples, "fixture")),
        kit: await files.exists(join(examples, "kit")),
        server: await files.exists(join(server, "node_modules")),
    }).toEqual({
        lamp: relative(scoped, lamp),
        bulb: relative(scoped, bulb),
        fixture: relative(examples, join(app, "tests", "fixture")),
        kit: false,
        server: false,
    });

    // refuse a package installed in place of an engine package
    await files.remove(join(scoped, "bulb"));
    await files.mkdir(join(scoped, "bulb"));
    expect(await refusal(linkPackages(app, engine))).toEqual([
        "BAD_REQUEST",
        "CONFIGURATION_INVALID",
        `'${join(scoped, "bulb")}' is invalid: replaces linked package '@destack/bulb'`,
    ]);
});

test("write lint and compiler settings", async () => {
    // place a member package inside a workspace root in a separate temporary directory
    await using simulation = world();
    const { files } = simulation.environment("test");
    const workspace = await files.makeTemporaryDirectory("workspace-");
    const member = join(workspace, "member");
    await files.mkdir(member);
    await files.writeTextFile(
        join(workspace, "package.json"),
        JSON.stringify({ workspaces: ["member", "assets"] }),
    );
    await files.writeTextFile(
        join(member, "package.json"),
        JSON.stringify({
            name: "@example/member",
            bin: { member: "./src/main.ts" },
            main: "./src/index.ts",
            scripts: {
                refresh: "bun run scripts/refresh.ts --all",
                lint: "destack-check check src content.ts",
                test: "vitest run",
            },
            exports: { "./preload": "./src/preload.ts" },
            dependencies: { "@example/notes": "2026.9.0", zod: "4.0.0" },
        }),
    );
    await files.writeTextFile(
        join(member, "destack.json"),
        JSON.stringify({
            $schema: "https://destack.app/schemas/destack.json",
            id: "package-01a0c80b-614d-75ac-841e-b27280bf3db3",
            role: "library",
            language: "typescript",
            runtimes: ["bun"],
            entrypoints: ["src/worker.ts"],
        }),
    );

    // configure both, the member taking only its compiler settings
    await configurePackage(member, Toolchain.workspace(), files);
    expect([
        await files.exists(join(member, "tsconfig.json")),
        await files.exists(join(member, ".oxlintrc.json")),
        await files.exists(join(member, ".oxfmtrc.json")),
    ]).toEqual([true, false, false]);

    // read the root's expectations beside the member's, each against its directory
    const expectation = {
        files: ["scripts/release.ts"],
        rules: ["eslint/no-console"],
        reason: "the release script reports to its terminal",
    };
    await files.writeTextFile(
        join(workspace, "destack.json"),
        JSON.stringify({
            $schema: "https://destack.app/schemas/destack.json",
            workspace: { check: { expect: [expectation] } },
        }),
    );
    expect(await readExpectations(workspace, files)).toEqual([
        { directory: workspace, expectation },
    ]);

    // list the modules its bin, declared entrypoints, Bun scripts and preloads run, leaving main and arguments out
    await files.writeTextFile(
        join(member, "bunfig.toml"),
        'preload = ["@example/member/preload", "@example/outside/preload"]\n',
    );
    // add a package of plain files whose script sets a variable and runs a program
    const assets = join(workspace, "assets");
    await files.mkdir(assets);
    await files.writeTextFile(
        join(assets, "package.json"),
        JSON.stringify({
            name: "@example/assets",
            scripts: { generate: "ASSETS_MODE=draft bun run generate.ts" },
        }),
    );
    // install an app and an npm package it depends on, reading the app's role
    const notes = join(workspace, "node_modules", "@example", "notes");
    await files.mkdir(notes, { recursive: true });
    await files.writeTextFile(
        join(notes, "package.json"),
        JSON.stringify({ name: "@example/notes" }),
    );
    await files.writeTextFile(
        join(notes, "destack.json"),
        JSON.stringify({
            $schema: "https://destack.app/schemas/destack.json",
            id: "package-01a0c80b-614d-75ac-841e-b27280bf3db4",
            role: "app",
            language: "typescript",
        }),
    );
    expect(
        await lintSettings(
            workspace,
            new Resolver(files, { source: import.meta.destack.package.version }),
        ),
    ).toEqual({
        packages: [{ directory: "member", name: "@example/member" }],
        roles: { "@example/member": "library", "@example/notes": "app" },
        entrypoints: [
            "member/src/main.ts",
            "member/src/worker.ts",
            "member/scripts/refresh.ts",
            "member/src/preload.ts",
            "assets/generate.ts",
        ],
    });

    // find the workspace's settings from the root, the member and a directory inside it
    expect(
        await Promise.all(
            [workspace, member, join(member, "src")].map((path) => settingsRoot(path, files)),
        ),
    ).toEqual([workspace, workspace, workspace]);
});

test("check expected findings", async () => {
    // expect console use in one file and an unused rule in another
    await using simulation = world();
    const directory = await simulation
        .environment("test")
        .files.makeTemporaryDirectory("expectation-");
    const expectations = [
        {
            directory,
            expectation: {
                files: ["src/log.ts"],
                rules: ["eslint/no-console"],
                reason: "logs to the console",
            },
        },
        {
            directory,
            expectation: {
                files: ["src/quiet.ts"],
                rules: ["eslint/no-console"],
                reason: "no longer logs",
            },
        },
    ];

    // report the unexpected finding and the stale expectation, dropping the expected one
    const applied = applyExpectations(
        [finding("src/log.ts", "eslint(no-console)"), finding("src/log.ts", "eslint(curly)")],
        expectations,
        directory,
        ["src"],
    );
    expect(applied.map((diagnostic) => [diagnostic.code, diagnostic.filename])).toEqual([
        ["eslint(curly)", "src/log.ts"],
        ["destack(unfulfilled-expectation)", "src/quiet.ts"],
    ]);

    // leave expectations over unchecked files alone
    expect(applyExpectations([], expectations, directory, ["tests"])).toEqual([]);
});

/** Write the finding of a catalog's translation that differs from its message. */
function differs(catalog: string, id: string, source: string): string {
    return `notes/locale/${catalog}.json destack(no-stale-translations) '${id}' ('${source}') differs from its message's source, context, note or locations: run destack fix`;
}

/** Write a translation as a catalog source stores it, used in the note's file. */
function entry(source: string, translation: string, context?: "action") {
    return {
        source,
        ...(context === undefined ? {} : { context }),
        locations: ["src/note.ts"],
        translation,
    };
}

/** An untranslated message as a catalog source stores it, used in the note's file. */
const blank = { source: "Blank", locations: ["src/note.ts"] };

test("check translations", async () => {
    // write a package with catalogs of a language, its region and another, and a test's own package
    await using simulation = world();
    const { files } = simulation.environment("test");
    const root = await files.makeTemporaryDirectory("translation-");
    const write = async (
        tag: string,
        messages: Readonly<Record<string, ReturnType<typeof entry> | typeof blank>>,
        directory = "notes",
    ) => {
        await files.mkdir(join(root, directory, "locale"), { recursive: true });
        const catalog = {
            package: "package-01996ab0-0000-7000-8000-0000000000e1",
            locale: tag,
            messages,
        };
        await files.writeTextFile(
            join(root, directory, `locale/${tag}.json`),
            JSON.stringify(catalog),
        );
    };
    const saved = Message.identify("Saved", "");
    const menu = Message.identify("Saved", "action");
    const lost = Message.identify("one {{Lost}}\n* {{Lost}}", "");
    const count = Message.identify("{$p0} notes", "");
    await write("de", {
        [saved]: entry("Saved", "Gespeichert"),
        gone: entry("Gone", "Weg"),
        blank,
        [count]: entry("{$p0} notes", "{$p0} Notizen"),
        [lost]: entry("one {{Lost}}\n* {{Lost}}", "one {{Verloren}}\n* {{Verloren}}"),
    });
    await write("de-CH", { [saved]: entry("Saved", "Gspeicheret") });
    await write("de", { gone: entry("Gone", "Weg") }, "notes/tests/fixture/list");
    await write("fr", { [count]: entry("{$p1} notes", "{$p1} notes") });
    await files.mkdir(join(root, "tasks"), { recursive: true });
    await files.writeTextFile(
        join(root, "tasks/destack.json"),
        JSON.stringify({ id: "package-01996ab0-0000-7000-8000-0000000000e2" }),
    );
    const done = Message.identify("Done", "");
    const settings = {
        packages: [
            { directory: "notes", name: "@example/notes" },
            { directory: "tasks", name: "@example/tasks" },
            { directory: "notes/tests/fixture/list", name: "@example/list" },
        ],
        roles: {},
        entrypoints: [],
    };
    const found = (filename: string, source: string, context = "", note = "") => ({
        ...finding(filename, "destack(no-missing-translations)"),
        message: `${context}\u0000${note}\u0000${source}`,
    });
    const diagnostics = [
        found("notes/src/note.ts", "Saved"),
        found("notes/src/note.ts", "Saved", "action"),
        found("notes/src/note.ts", "one {{Lost}}\n* {{Lost}}"),
        found("notes/src/note.ts", "{$p0} notes"),
        found("notes/src/menu.ts", "Saved"),
        found("tasks/src/task.ts", "Done"),
        finding("notes/src/note.ts", "eslint(curly)"),
    ];
    const apply = async (selection: readonly string[], isFix = false) =>
        (
            await applyTranslations(diagnostics, {
                directory: root,
                root,
                settings,
                selection,
                files,
                isFix,
                toolchain: Toolchain.workspace(),
            })
        ).map(({ code, filename, message }) => `${filename} ${code} ${message}`);
    const missing = [
        "notes/src/note.ts eslint(curly) finding",
        `notes/src/note.ts destack(no-missing-translations) translate 'Saved' ('${saved}') into fr`,
        `notes/src/note.ts destack(no-missing-translations) translate 'Saved' in 'action' ('${menu}') into de, fr`,
        `notes/src/note.ts destack(no-missing-translations) translate 'one {{Lost}} * {{Lost}}' ('${lost}') into fr`,
        `notes/src/note.ts destack(no-missing-translations) translate '{$p0} notes' ('${count}') with '$p0' in fr`,
        `notes/src/menu.ts destack(no-missing-translations) translate 'Saved' ('${saved}') into fr`,
    ];
    const stale = differs("fr", count, "{$p0} notes");
    const gone =
        "notes/locale/de.json destack(no-unused-translations) 'gone' ('Gone') translates no message: move its translation to the message that replaced it, or remove it";
    const unwritten =
        "notes/locale/de.json destack(no-stale-translations) write each text of several lines as its lines: run destack fix";
    const uncatalogued =
        "tasks/src/task.ts destack(no-missing-translations) write the package's catalogs: run destack fix";
    const untranslated = `tasks/src/task.ts destack(no-missing-translations) translate 'Done' ('${done}') into de, es, fr, it, nl, pt`;

    // refuse what each selection finds, then fix the stale source and the unused entries
    const file = await apply(["notes/src/note.ts"]);
    const all = await apply(["notes/src", "notes/tests", "tasks"]);
    await apply(["notes/src", "notes/tests", "tasks"], true);
    const fixed = await apply(["notes/src", "notes/tests", "tasks"]);
    const stored: unknown = JSON.parse(
        await files.readTextFile(join(root, "notes/locale/de.json")),
    );
    const german = CatalogSource.parse(stored);
    const written = await files.readDirectory(join(root, "tasks/locale"));

    expect({
        file,
        all,
        fixed,
        written: written.map(({ name }) => name).toSorted(),
        german: Object.entries(german.messages).map(([id, { locations }]) => [id, locations]),
        untranslated: Object.entries(german.messages).flatMap(([id, { translation }]) =>
            translation === undefined ? [id] : [],
        ),
        lines: schema
            .looseObject({
                messages: schema.record(
                    schema.string(),
                    schema.looseObject({ translation: schema.json().exactOptional() }),
                ),
            })
            .parse(stored).messages[lost]?.translation,
    }).toEqual({
        file: [...missing, stale, unwritten, uncatalogued],
        all: [
            ...missing,
            differs("de-CH", saved, "Saved"),
            differs("de", saved, "Saved"),
            stale,
            gone,
            "notes/locale/de.json destack(no-unused-translations) 'blank' ('Blank') translates no message: run destack fix",
            unwritten,
            uncatalogued,
        ],
        // mark the unused translation stale for a person to move or remove, and drop the blank entry
        fixed: [...missing, gone, untranslated],
        // write a catalog for each language of a package without them
        written: ["de.json", "es.json", "fr.json", "it.json", "nl.json", "pt.json"],
        german: [
            [saved, ["src/menu.ts", "src/note.ts"]],
            [lost, ["src/note.ts"]],
            [count, ["src/note.ts"]],
            ["gone", []],
            [menu, ["src/note.ts"]],
        ],
        untranslated: [menu],
        lines: ["one {{Verloren}}", "* {{Verloren}}"],
    });
});

test("remove unused translations once every source parses", async () => {
    // write a package whose catalog translates a message of a file the linter could not parse
    await using simulation = world();
    const { files } = simulation.environment("test");
    const root = await files.makeTemporaryDirectory("translation-");
    const saved = Message.identify("Saved", "");
    const catalog = {
        package: "package-01996ab0-0000-7000-8000-0000000000e1",
        locale: "de",
        messages: { [saved]: entry("Saved", "Gespeichert") },
    };
    const path = join(root, "notes/locale/de.json");
    await files.mkdir(join(root, "notes/locale"), { recursive: true });
    await files.writeTextFile(path, JSON.stringify(catalog));

    // check and fix the whole package with the parse failure alone
    const { code: _code, ...unparsed } = finding("notes/src/note.ts", "parse");
    const options = {
        directory: root,
        root,
        settings: {
            packages: [{ directory: "notes", name: "@example/notes" }],
            roles: {},
            entrypoints: [],
        },
        selection: ["notes/src"],
        files,
        toolchain: Toolchain.workspace(),
    };
    const checked = await applyTranslations([unparsed], { ...options, isFix: false });
    await applyTranslations([unparsed], { ...options, isFix: true });
    const stored = CatalogSource.parse(JSON.parse(await files.readTextFile(path)));

    // expect the parse failure alone, and the catalog unchanged
    expect({ checked, translation: stored.messages[saved]?.translation }).toEqual({
        checked: [unparsed],
        translation: "Gespeichert",
    });
});

test("write AGENTS.md", async () => {
    // configure a workspace root, then edit its standard part
    const { files } = testHost();
    const workspace = await files.makeTemporaryDirectory("agents-");
    await files.writeTextFile(join(workspace, "package.json"), JSON.stringify({ workspaces: [] }));
    await configurePackage(workspace, Toolchain.workspace(), files);
    const written = await files.readTextFile(join(workspace, "AGENTS.md"));
    await checkConfiguration(workspace, await Toolchain.workspace().engine(files));
    await files.writeTextFile(join(workspace, "AGENTS.md"), `Edited.\n${written}`);
    const refused = await refusal(
        checkConfiguration(workspace, await Toolchain.workspace().engine(files)),
    );
    await files.remove(workspace, { recursive: true });

    // expect the standard, and the edit refused
    const standard = await files.readTextFile(join(checkPackageDirectory(), "AGENTS.md"));
    expect({ written, refused }).toEqual({
        written: standard,
        refused: [
            "BAD_REQUEST",
            "CONFIGURATION_INVALID",
            "'AGENTS.md' is invalid: differs from the toolchain's standard; run fix",
        ],
    });
});
