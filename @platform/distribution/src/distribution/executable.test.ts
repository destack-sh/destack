import { Program } from "@destack/package/bun";
import { Resolver } from "@destack/package/resolver";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { Autostart, MachineProcess, START_TIMEOUT_MILLISECONDS } from "@destack/machine/computer";
import { ComputerDevice } from "@destack/machine/device";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildExecutable } from "./executable.ts";

/** The real host the compiled machine registers on. */
const HOST = testHost();

test("list compare modules of builtins", async () => {
    // collect builtin compare modules from the CLI's dependency graph
    const root = fileURLToPath(new URL("../../../..", import.meta.url));
    const host = HOST;
    const resolver = new Resolver(host.files, { source: import.meta.destack.package.version });
    const builtins = await Program.shared(join(root, "@destack/cli"), resolver);
    const compares = await Program.comparisons(builtins, resolver);

    // verify every builtin compare module resolves to an existing file
    const expected = [
        "@destack/db/inspect",
        "@destack/finance/inspect",
        "@destack/object/inspect",
        "@destack/setting/inspect",
        "@destack/telemetry/inspect",
    ];
    expect([...compares.keys()].toSorted()).toEqual(expected);
    for (const file of compares.values()) {
        expect(await host.files.exists(file)).toBe(true);
    }

    // verify a non-builtin package declaring a compare stays out of SHARED_MODULES
    const temporary = await host.files.makeTemporaryDirectory("destack-compare-nonbuiltin-");
    try {
        const externalPackage = join(temporary, "node_modules/@example/custom");
        await host.files.mkdir(externalPackage, { recursive: true });
        await host.files.writeTextFile(
            join(externalPackage, "package.json"),
            JSON.stringify({
                name: "@example/custom",
                version: "1.0.0",
                exports: { "./inspect": "./inspect.ts" },
            }),
        );
        await host.files.writeTextFile(
            join(externalPackage, "destack.json"),
            JSON.stringify({
                $schema: "https://destack.app/schemas/destack.json",
                id: "package-01996ab0-0000-7000-8000-000000000001",
                language: "typescript",
                role: "library",
                declarations: {
                    defineCustom: {
                        describes: [
                            {
                                kind: "custom",
                                function: "./inspect#describeCustom",
                                compare: "./inspect#compareCustom",
                            },
                        ],
                    },
                },
            }),
        );
        await host.files.writeTextFile(join(externalPackage, "inspect.ts"), "export {};\n");
        const found = await Program.comparisons(
            new Map([["@example/custom", temporary]]),
            resolver,
        );
        expect([...found.keys()]).toEqual([]);
    } finally {
        await host.files.remove(temporary, { recursive: true, force: true });
    }
});

test("refuse a missing compare module", async () => {
    // create a builtin package declaring a missing compare subpath
    const host = HOST;
    const resolver = new Resolver(host.files, { source: import.meta.destack.package.version });
    const temporary = await host.files.makeTemporaryDirectory("destack-compare-missing-");
    try {
        const brokenBuiltin = join(temporary, "node_modules/@destack/broken-builtin");
        await host.files.mkdir(brokenBuiltin, { recursive: true });
        await host.files.writeTextFile(
            join(brokenBuiltin, "package.json"),
            JSON.stringify({
                name: "@destack/broken-builtin",
                version: "1.0.0",
                exports: { ".": "./index.ts" },
            }),
        );
        await host.files.writeTextFile(
            join(brokenBuiltin, "destack.json"),
            JSON.stringify({
                $schema: "https://destack.app/schemas/destack.json",
                id: "package-01996ab0-0000-7000-8000-000000000002",
                language: "typescript",
                role: "builtin",
                declarations: {
                    defineBroken: {
                        describes: [
                            {
                                kind: "broken",
                                function: "./missing#describeBroken",
                                compare: "./missing#compareBroken",
                            },
                        ],
                    },
                },
            }),
        );
        await expect(
            Program.comparisons(new Map([["@destack/broken-builtin", temporary]]), resolver),
        ).rejects.toThrow(
            "cannot resolve builtin compare module '@destack/broken-builtin/missing'",
        );
    } finally {
        await host.files.remove(temporary, { recursive: true, force: true });
    }
});

test.skipIf(HOST.host.os !== "darwin" || HOST.process.variables["DESTACK_TEST_AUTOSTART"] !== "1")(
    "start, stop and restart a compiled machine through a temporary LaunchAgent",
    async () => {
        // isolate the native registration and all persistent state
        const root = fileURLToPath(new URL("../../../..", import.meta.url));
        const host = HOST;
        const directory = await host.files.makeTemporaryDirectory("destack-autostart-");
        const registration = await Autostart.of(directory, host);
        const executable = join(directory, "destack");
        try {
            await buildExecutable(
                {
                    root,
                    entrypoint: join(root, "@destack/cli/src/main.ts"),
                    sharing: join(root, "@destack/build"),
                    outfile: executable,
                    maps: join(directory, "maps"),
                    target: "aarch64-apple-darwin",
                    runtime: "bun-darwin-arm64",
                    version: "2026.9.123",
                },
                host,
            );
            await registration.register(executable);
            const machine = new MachineProcess(directory, host);
            await machine.start(
                host.clock.timeout(START_TIMEOUT_MILLISECONDS),
                host.process.script,
                executable,
                true,
            );
            expect((await machine.loopback.computer()).version).toBe("2026.9.123");

            // require shutdown to release discovery before starting the same installed executable
            await machine.stop();
            expect(await ComputerDevice.inspect(directory, host)).toEqual({ kind: "stopped" });
            await machine.start(
                host.clock.timeout(START_TIMEOUT_MILLISECONDS),
                host.process.script,
                executable,
                true,
            );
            expect((await machine.loopback.computer()).version).toBe("2026.9.123");
            await machine.stop();
        } finally {
            await registration.unregister();
            await host.files.remove(directory, { recursive: true, force: true });
        }
    },
);
