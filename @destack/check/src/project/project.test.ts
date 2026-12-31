import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Process } from "@destack/environment";
import { expect, onTestFinished, test } from "@destack/test";
import { TestCode } from "@destack/test/config";
import { testHost } from "@destack/test/host";
import { Toolchain } from "../toolchain/index.ts";
import { Project } from "./project.ts";

/** The workspace's installed packages, which a scratch package links to resolve its types. */
const MODULES = fileURLToPath(new URL("../../../../node_modules/", import.meta.url));

/** Write a scratch package of files in the workspace, removed after the test. */
async function scratchPackage(
    sources: Readonly<Record<string, string>>,
    options: { readonly engines?: Readonly<Record<string, string>> } = {},
): Promise<string> {
    // make the package's directory, linking the workspace's installed packages when off the engine
    const { files } = testHost();
    const directory = await files.makeTemporaryDirectory("project-");
    onTestFinished(() => files.remove(directory, { recursive: true }));
    if (options.engines === undefined) {
        await files.symlink(MODULES, join(directory, "node_modules"));
    }

    // write its manifest, definition, README and sources
    const manifest = {
        name: "@example/scratch",
        description: "Check a scratch package.",
        type: "module",
        ...(options.engines === undefined ? {} : { engines: options.engines }),
    };
    const definition = [
        "{",
        '    "$schema": "https://destack.app/schemas/destack.json",',
        '    "id": "package-01996ab0-0000-7000-8000-000000000001",',
        '    "role": "library",',
        '    "language": "typescript",',
        '    "runtimes": ["bun"]',
        "}",
        "",
    ].join("\n");
    await files.writeTextFile(
        join(directory, "package.json"),
        `${JSON.stringify(manifest, null, 4)}\n`,
    );
    await files.writeTextFile(join(directory, "destack.json"), definition);
    await files.writeTextFile(
        join(directory, "README.md"),
        "# @example/scratch\n\nCheck a scratch package.\n",
    );
    for (const [path, source] of Object.entries(sources)) {
        await files.mkdir(join(directory, path, ".."), { recursive: true });
        await files.writeTextFile(join(directory, path), source);
    }

    return directory;
}

test("report diagnostics as one list", async () => {
    // check a package with an unformatted, mistyped and undocumented export
    const directory = await scratchPackage({
        "src/count.ts": "export const count: number =  'one'\n",
    });
    const project = await Project.open(directory, testHost(), Toolchain.workspace());
    await project.configure();
    const { diagnostics } = await project.check();

    // expect the formatter's file, the compiler's error and the missing documentation
    expect(diagnostics.map((each) => [each.filename, each.code])).toEqual([
        ["src/count.ts", "format"],
        ["src/count.ts", "TS2322"],
        ["src/count.ts", "destack(require-jsdoc)"],
    ]);
});

test("format and leave findings", async () => {
    // fix a package with an unformatted, undocumented export
    const directory = await scratchPackage({ "src/count.ts": "export const count =  1\n" });
    const project = await Project.open(directory, testHost(), Toolchain.workspace());
    const { diagnostics } = await project.fix();
    const { files } = testHost();

    // expect the source formatted, and the missing documentation left
    expect({
        source: await files.readTextFile(join(directory, "src/count.ts")),
        codes: diagnostics.map((each) => each.code),
    }).toEqual({ source: "export const count = 1;\n", codes: ["destack(require-jsdoc)"] });
});

test("link engine packages before checking an app on the engine", async () => {
    // configure an app on the engine, then clear its linked packages as on a fresh checkout
    const { files } = testHost();
    const directory = await scratchPackage(
        { "src/count.ts": "/** The count. */\nexport const count = 1;\n" },
        { engines: { destack: ">=2026.12.0" } },
    );
    const project = await Project.open(directory, testHost(), Toolchain.workspace());
    await project.configure();
    await files.remove(join(directory, "node_modules"), { recursive: true });

    // expect the parallel checks to link once and report no findings
    const { diagnostics } = await project.check();
    expect(diagnostics).toEqual([]);
});

test("refuse a package declaration a host cannot load", async () => {
    // check an app on the engine whose declaration fails to load
    const directory = await scratchPackage(
        { "src/package.ts": 'throw new TypeError("the declaration is invalid");\n' },
        { engines: { destack: ">=2026.12.0" } },
    );
    const project = await Project.open(directory, testHost(), Toolchain.workspace());
    await project.configure();
    const { diagnostics } = await project.check();

    // expect the missing package export, and the host's refusal at the declaration
    expect(diagnostics.map((each) => [each.filename, each.code, each.message])).toEqual([
        [
            "src/package.ts",
            "destack(valid-package-handle)",
            "export default definePackage(...) from src/package.ts",
        ],
        ["src/package.ts", "declaration", "the declaration is invalid"],
    ]);
});

test("tell a pattern without a test from a passed run", async () => {
    // write a package with one test
    const directory = await scratchPackage({
        "src/count.test.ts": countTest(1),
    });
    const project = await Project.open(directory, testHost(), Toolchain.workspace());

    // run it by a pattern that matches, then by one that does not
    expect([await project.test({ grep: "count" }), await project.test({ grep: "add" })]).toEqual([
        TestCode.passed,
        TestCode.unmatched,
    ]);
});

/** Write a test that passes for one. */
function countTest(count: number): string {
    return [
        'import { expect, test } from "bun:test";',
        "",
        'test("count one", () => {',
        `    expect(1).toBe(${count});`,
        "});",
        "",
    ].join("\n");
}

test("run tests by file and folder", async () => {
    // write a passing and a failing test
    const directory = await scratchPackage({
        "src/count.test.ts": countTest(1),
        "src/add/add.test.ts": countTest(2),
    });
    const project = await Project.open(directory, testHost(), Toolchain.workspace());
    const run = async (...files: readonly string[]) =>
        await project.test({ files }).catch((error: unknown) => String(error));

    // expect the failure, and an error for an unknown path
    const missing = "path 'src/other.test.ts' is invalid: no selected test is there";
    expect([
        await run("src/count.test.ts"),
        await run("src/count.test.ts", "src/add"),
        await run("src/other.test.ts"),
        await run("src/count.test.ts", "src/other.test.ts"),
    ]).toEqual([0, 1, `FamilyError: ${missing}`, `FamilyError: ${missing}`]);
});

test("record the passing files of a failed run", async () => {
    // write a passing and a failing test in a locked workspace
    const directory = await scratchPackage({
        "bun.lock": JSON.stringify({ lockfileVersion: 1, workspaces: {}, packages: {} }),
        "src/count.test.ts": countTest(1),
        "src/add/add.test.ts": countTest(2),
    });

    // take the writes to the shared store
    const host = testHost();
    const written: string[] = [];
    const fetch = async (input: URL | Request | string) => {
        const { method, url } = input instanceof Request ? input : new Request(String(input));
        if (method === "PUT") {
            written.push(new URL(url).pathname);
        }

        return new Response(null, { headers: { etag: '"1"' } });
    };
    const variables = {
        ...host.process.variables,
        DESTACK_CI_STORE: "https://store.example.com/ci",
        DESTACK_CI_STORE_KEY_ID: "key",
        DESTACK_CI_STORE_TOKEN: "token",
    };
    const environment = {
        ...host,
        network: { ...host.network, fetch },
        process: Process.with(host.process, { variables }),
    };
    const project = await Project.open(directory, environment, Toolchain.workspace());

    // expect the setup and the passing file
    expect([await project.test(), written.toSorted()]).toEqual([
        1,
        ["/ci/tests/files/src/count.test.ts.json", "/ci/tests/setup.json"],
    ]);
});
