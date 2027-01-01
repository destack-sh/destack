import { createResolvedAddressGuard } from "@anthropic-ai/sandbox-runtime/dist/sandbox/resolved-address-guard.js";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { dirname, join } from "node:path";
import { SandboxCgroup } from "../sandbox/cgroup.ts";
import { SandboxOptions } from "../sandbox/message.ts";
import { SyscallFilter } from "./filter.ts";
import {
    launcherNetworkConfiguration,
    nestedFolders,
    relayWait,
    writeBubblewrap,
} from "./launcher.ts";

/** The heading of the kernel's socket tables. */
const HEADING = "  sl  local_address rem_address   st tx_queue rx_queue";

/** Write a row of the kernel's socket tables. */
function row(port: string, state: string): string {
    return `   0: 00000000:${port} 00000000:0000 ${state} 00000000:00000000`;
}

/** Make a temporary folder on the host, removed after the test. */
async function temporary(): Promise<string> {
    const { files } = testHost();
    const directory = await files.realPath(await files.makeTemporaryDirectory("destack-launcher-"));
    onTestFinished(() => files.remove(directory, { recursive: true }));

    return directory;
}

test("wait until both relays listen", async () => {
    // list a listening relay and a connection of the other, each in a table of its own
    const { files, process } = testHost();
    const directory = await temporary();
    const tables = [join(directory, "tcp"), join(directory, "tcp6")] as const;
    await files.writeTextFile(tables[0], `${HEADING}\n${row("0C38", "0A")}\n`);
    await files.writeTextFile(tables[1], `${HEADING}\n${row("0438", "01")}\n`);
    const run = async (checks: number) => {
        const command = `${relayWait({ tables, checks })}echo started`;
        const { code, stdout, stderr } = await process.run(["/bin/sh", "-c", command]);
        const decoder = new TextDecoder();

        return { code, stdout: decoder.decode(stdout), stderr: decoder.decode(stderr) };
    };

    // fail while the other relay does not listen, then start once it does
    const refused = await run(2);
    const waiting = run(1000);
    await files.writeTextFile(tables[1], `${HEADING}\n${row("0438", "0A")}\n`);
    expect([refused, await waiting]).toEqual([
        { code: 1, stdout: "", stderr: "sandbox relays do not listen\n" },
        { code: 0, stdout: "started\n", stderr: "" },
    ]);
});

test("run bubblewrap with the filter", async () => {
    // stand in for bubblewrap with a program that prints its arguments and copies the filter
    const environment = testHost();
    const { files, host, process } = environment;
    const directory = join(await temporary(), "it's here");
    await files.mkdir(directory);
    const bubblewrap = join(directory, "bubblewrap");
    const script = `#!/bin/sh\nprintf '%s\\n' "$@"\n/bin/cat <&8 > "\${0%/*}/copy"\n`;
    await files.writeTextFile(bubblewrap, script, { mode: 0o700 });

    // run it with arguments of its own
    const program = await writeBubblewrap(bubblewrap, directory, environment);
    const { code, stdout } = await process.run([program, "--new-session", "--", "echo", "a b"]);

    expect({
        code,
        printed: new TextDecoder().decode(stdout),
        filter: await files.readFile(join(directory, "copy")),
    }).toEqual({
        code: 0,
        printed: "--seccomp\n8\n--new-session\n--\necho\na b\n",
        filter: new SyscallFilter(host.architecture).encode(),
    });
});

test("deny the folders of nested writable paths", async () => {
    // write a folder and a file below a readable folder, and a folder beside it
    const environment = testHost();
    const { files } = environment;
    const directory = await temporary();
    const notes = join(directory, "notes");
    const cache = join(notes, "cache");
    const data = join(notes, "data");
    const beside = join(directory, "beside");
    for (const folder of [cache, data, beside]) {
        await files.mkdir(folder, { recursive: true });
    }
    const database = join(data, "notes.db");
    await files.writeTextFile(database, "");

    // deny the folder and the folder around the file, leaving the others and a missing file
    const write = [cache, database, `${database}-wal`, beside];
    expect(await nestedFolders([notes], write, environment)).toEqual([cache, data]);

    // refuse a file in the readable folder itself
    const refused = nestedFolders([notes, data], [database], environment);
    expect(await refusal(refused)).toEqual([
        "INTERNAL_SERVER_ERROR",
        "START_BROKEN",
        `cannot write file '${database}' in the readable folder '${data}' on Linux`,
    ]);
});

test("refuse private resolved addresses on servers", () => {
    // build launcher network configs through the real production helper for server vs personal computer
    const serverConfiguration = launcherNetworkConfiguration(
        {
            network: ["127.0.0.1:7470", "api.example.com:443", "db.internal.example"],
            sockets: [],
            listening: "denied",
            isPublicOnly: true,
        },
        "linux",
        "/tmp/sandbox",
    );
    const computerConfiguration = launcherNetworkConfiguration(
        {
            network: ["127.0.0.1:7470", "nas.local"],
            sockets: [],
            listening: "denied",
            isPublicOnly: false,
        },
        "darwin",
        "/tmp/sandbox",
    );
    const serverGuard = createResolvedAddressGuard({
        allowedDomains: serverConfiguration.allowedDomains,
        deniedDomains: serverConfiguration.deniedDomains,
        ...(serverConfiguration.deniedResolvedAddresses === undefined
            ? {}
            : { deniedResolvedAddresses: serverConfiguration.deniedResolvedAddresses }),
        localAddresses: () => [],
    });
    const computerGuard = createResolvedAddressGuard({
        allowedDomains: computerConfiguration.allowedDomains,
        deniedDomains: computerConfiguration.deniedDomains,
        ...(computerConfiguration.deniedResolvedAddresses === undefined
            ? {}
            : { deniedResolvedAddresses: computerConfiguration.deniedResolvedAddresses }),
        localAddresses: () => [],
    });

    expect({
        serverAllowedDomains: serverConfiguration.allowedDomains,
        serverHasPrivateList: serverConfiguration.deniedResolvedAddresses !== undefined,
        computerHasPrivateList: computerConfiguration.deniedResolvedAddresses !== undefined,
        serverPrivate: serverGuard.permits("db.internal.example", "10.10.0.5", 5432),
        serverLinkLocal: serverGuard.permits("db.internal.example", "169.254.169.254", 80),
        serverPublic: serverGuard.permits("db.internal.example", "93.184.216.34", 443),
        computerPrivate: computerGuard.permits("nas.local", "10.10.0.5", 80),
        computerLinkLocal: computerGuard.permits("nas.local", "169.254.169.254", 80),
    }).toEqual({
        serverAllowedDomains: ["127.0.0.1:7470", "api.example.com:443", "db.internal.example"],
        serverHasPrivateList: true,
        computerHasPrivateList: false,
        serverPrivate: false,
        serverLinkLocal: false,
        serverPublic: true,
        computerPrivate: true,
        computerLinkLocal: false,
    });
});

test("refuse wildcard network entries", () => {
    // SandboxOptions.network must reject '*' and '*:port' at the entrance
    const base = {
        executable: "/usr/bin/env",
        arguments: [],
        directory: "/tmp",
        environment: {},
        read: [],
        write: [],
        sockets: [],
        listening: "denied" as const,
        isPublicOnly: true,
    };
    const bare = SandboxOptions.safeParse({ ...base, network: ["*"] });
    const withPort = SandboxOptions.safeParse({ ...base, network: ["*:443"] });

    expect({
        bareSuccess: bare.success,
        bareMessage: bare.success ? "" : bare.error.issues[0]?.message,
        withPortSuccess: withPort.success,
        withPortMessage: withPort.success ? "" : withPort.error.issues[0]?.message,
    }).toEqual({
        bareSuccess: false,
        bareMessage:
            "network entry '*' is not allowed: must name a host, '*.domain', or IP address",
        withPortSuccess: false,
        withPortMessage:
            "network entry '*:443' is not allowed: must name a host, '*.domain', or IP address",
    });
});

test("wrap linux command with delegated cgroup path", () => {
    const cgroup = new SandboxCgroup(
        "/sys/fs/cgroup/system.slice/destack-server.service/sandbox-1",
    );
    expect({
        limited: SandboxCgroup.command("exec bun", cgroup),
        unlimited: SandboxCgroup.command("exec bun"),
    }).toEqual({
        limited: [
            "/bin/sh",
            "-c",
            'printf "%s\\n" "$$" > "$1/cgroup.procs" && exec /bin/sh -c "$2"',
            "sh",
            "/sys/fs/cgroup/system.slice/destack-server.service/sandbox-1",
            "exec bun",
        ],
        unlimited: ["/bin/sh", "-c", "exec bun"],
    });
});

test("limit all sandboxes together", async () => {
    // simulate a delegated cgroup parent with /server subgroup on a host of 4 GiB
    const host = testHost();
    const root = await host.files.makeTemporaryDirectory("destack-cgroup-");
    onTestFinished(() => host.files.remove(root, { recursive: true, force: true }));
    const unitDirectory = join(root, "system.slice/destack-server.service");
    await host.files.mkdir(unitDirectory, { recursive: true });
    const removedPaths: string[] = [];
    const environment = {
        ...host,
        host: { ...host.host, memory: 4 * 1024 ** 3 },
        files: {
            ...host.files,
            readTextFile: async (path: string) =>
                path === "/proc/self/cgroup"
                    ? "0::/system.slice/destack-server.service/server\n"
                    : await host.files.readTextFile(path),
            remove: async (
                path: string,
                options?: { readonly recursive?: boolean; readonly force?: boolean },
            ) => {
                removedPaths.push(path);
                // real Linux cgroupfs allows rmdir on a directory with kernel control files; simulate that on tmpfs
                await host.files.remove(path, { ...options, recursive: true });
            },
        },
    };
    const limits = { memoryBytes: 536_870_912, cpuPercent: 100, maxTasks: 64 };
    const created = await SandboxCgroup.create(limits, environment, root);
    const pool = join(unitDirectory, "sandboxes");
    const written = {
        parent: dirname(created.directory),
        poolMax: await host.files.readTextFile(join(pool, "memory.max")),
        poolSubtree: await host.files.readTextFile(join(pool, "cgroup.subtree_control")),
        subtree: await host.files.readTextFile(join(unitDirectory, "cgroup.subtree_control")),
        memoryMax: await host.files.readTextFile(join(created.directory, "memory.max")),
        swapMax: await host.files.readTextFile(join(created.directory, "memory.swap.max")),
        cpuMax: await host.files.readTextFile(join(created.directory, "cpu.max")),
        pidsMax: await host.files.readTextFile(join(created.directory, "pids.max")),
    };
    await host.files.writeTextFile(join(created.directory, "cgroup.procs"), "");
    await created.remove(environment);
    const existsAfterRemove = await host.files.exists(created.directory);

    // prune the folder a stopped launcher left
    await SandboxCgroup.create(limits, environment, root);
    const pruned = await SandboxCgroup.pruneOrphans(environment, undefined, root);

    // refuse when /proc/self/cgroup is missing (never run without limits)
    const missingCgroupEnvironment = {
        ...host,
        files: {
            ...host.files,
            readTextFile: async () => {
                throw new Error("missing /proc/self/cgroup");
            },
        },
    };
    const missingCgroup = await refusal(
        SandboxCgroup.create(limits, missingCgroupEnvironment, root),
    );

    expect({
        written,
        existsAfterRemove,
        pruned,
        removedCount: removedPaths.length,
        missingCgroup,
    }).toEqual({
        written: {
            parent: pool,
            poolMax: `${2.5 * 1024 ** 3}\n`,
            poolSubtree: "+memory +cpu +pids",
            subtree: "+memory +cpu +pids",
            memoryMax: "536870912\n",
            swapMax: "0\n",
            cpuMax: "100000 100000\n",
            pidsMax: "64\n",
        },
        existsAfterRemove: false,
        pruned: 1,
        removedCount: 2,
        missingCgroup: [
            "INTERNAL_SERVER_ERROR",
            "START_BROKEN",
            "cannot apply sandbox limits: Linux cgroup v2 hierarchy is unavailable",
        ],
    });
});
