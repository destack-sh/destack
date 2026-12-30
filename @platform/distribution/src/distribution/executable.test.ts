import { FileSystemError } from "@destack/environment";
import { DependencyName } from "@destack/package";
import { present, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { Autostart, MachineProcess, START_TIMEOUT_MILLISECONDS } from "@destack/machine/computer";
import { ComputerDevice } from "@destack/machine/device";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildExecutable, sharedModules } from "./executable.ts";

/** The real host the compiled machine registers on. */
const HOST = testHost();

/** The exports of a package.json. */
const Manifest = schema
    .object({ name: schema.string(), exports: schema.record(schema.string(), schema.unknown()) })
    .strip();

/** The role and the runtimes of a destack.json. */
const Settings = schema
    .object({
        role: schema.string().default(""),
        runtimes: schema.array(schema.string()).default([]),
        exports: schema
            .record(
                schema.string(),
                schema.object({ runtimes: schema.array(schema.string()).exactOptional() }).strip(),
            )
            .default({}),
    })
    .strip();

/** List the modules the builtins of the checkout export for Bun. */
async function builtinModules(root: string): Promise<string[]> {
    const modules: string[] = [];
    for (const { name: directory } of await HOST.files.readDirectory(join(root, "@destack"))) {
        // read the package, skipping a directory without a definition
        const [manifest, definition] = await Promise.all(
            ["package.json", "destack.json"].map((file) =>
                HOST.files
                    .readTextFile(join(root, "@destack", directory, file))
                    .catch(FileSystemError.absent),
            ),
        );
        if (manifest === undefined || definition === undefined) {
            continue;
        }

        // add each export of a builtin that Bun runs, outside its test kits
        const { name, exports } = Manifest.parse(JSON.parse(manifest));
        const { role, runtimes, exports: settings } = Settings.parse(JSON.parse(definition));
        for (const subpath of role === "builtin" ? Object.keys(exports) : []) {
            const compiled = settings[subpath]?.runtimes ?? runtimes;
            if (compiled.includes("bun") && !subpath.split("/").includes("test")) {
                modules.push(`${name}${subpath.slice(1)}`);
            }
        }
    }

    return modules;
}

test("share every module of the builtins", async () => {
    // list what the compiled command line shares
    const root = fileURLToPath(new URL("../../../..", import.meta.url));
    const entrypoint = join(root, "@destack/cli/src/main.ts");
    const shared = await sharedModules({ root, entrypoint }, HOST);
    const specifiers = [...present(shared, "the table of the command line").keys()];

    // compare the builtins' modules with their packages, and the others with the compiler's singletons
    const expected = new Set(await builtinModules(root));
    const others = specifiers.filter((specifier) => !expected.has(specifier));
    expect({
        builtins: specifiers.filter((specifier) => expected.has(specifier)).toSorted(),
        singletons: [
            ...new Set(others.map((specifier) => DependencyName.of(specifier))),
        ].toSorted(),
    }).toEqual({
        builtins: [...expected].toSorted(),
        singletons: ["@destack/build", "rolldown", "vite"],
    });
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
