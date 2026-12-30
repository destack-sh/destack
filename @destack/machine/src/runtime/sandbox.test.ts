import { testSimulation } from "@destack/object/test";
import { MemoryBuild } from "@destack/package/manifest";
import { expect, refusal, test } from "@destack/test";
import { channelFiles } from "@destack/db/channel/socket";
import { PackageId, Sandbox } from "@destack/package";
import { ResourceId } from "@destack/resource";
import { Digest, schema } from "@destack/schema";
import type { InstanceSpec } from "./runtime.ts";
import { type WorkloadSandboxOptions, WorkloadSandbox } from "./sandbox.ts";

/** The image of the instance's build, which the test never reads. */
const IMAGE = Digest.parse("1".repeat(64));

/** The world the fixture's builds are hashed in. */
const fixtureWorld = testSimulation().environment("fixture");

/** The package the workload belongs to. */
const PACKAGE = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000f1");

/** The space of the installation. */
const scope = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000f2");

/** An instance of a workload binding one SQLite database, without capabilities. */
const spec: InstanceSpec = {
    code: "image",
    settings: {},
    instanceId: schema
        .identifier("instance")
        .parse("instance-01996ab0-0000-7000-8000-0000000000f3"),
    installationId: schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-0000000000f4"),
    name: "notes",
    scope,
    deploymentId: schema
        .identifier("deployment")
        .parse("deployment-01996ab0-0000-7000-8000-0000000000f5"),
    image: IMAGE,
    build: await MemoryBuild.write(
        new Map(),
        {
            role: "app",
            package: {
                id: PACKAGE,
                name: "@example/indexer",
                version: "2026.10.0",
            },
        },
        fixtureWorld.crypto,
    ),
    output: "bun",
    workload: "indexer",
    kind: "call",
    sandbox: {},
    directories: [],
    served: [],
    installations: [],
    resources: [
        {
            id: ResourceId.parse("resource-01996ab0-0000-7000-8000-0000000000f6"),
            scope,
            kind: "database",
            spec: {},
            reference: "file:///spaces/space-1/main.db",
            packageId: PACKAGE,
            name: "main",
            provider: "sqlite",
        },
        {
            id: ResourceId.parse("resource-01996ab0-0000-7000-8000-0000000000f7"),
            scope,
            kind: "service",
            spec: {},
            reference: "notes",
            packageId: PACKAGE,
            name: "notes",
            provider: "http",
        },
    ],
};

/** What the machine gives the workload's sandbox. */
const host: WorkloadSandboxOptions = {
    executable: "/usr/local/bin/bun",
    directories: {
        build: "/workers/instance-1",
        roots: ["/store/trees/0a1b.bun", "/store/trees/2c3d.bun"],
        data: "/workers/installation-1/data",
        cache: "/workers/installation-1/cache",
    },
    runner: "bun/workload.js",
    runtime: "/run/user/501",
    egress: "http://127.0.0.1:7470/.destack/workload/egress",
    environment: { PATH: "/usr/bin:/bin", GITHUB_TOKEN: "token", HOME: "/Users/person" },
    which: (command) => (command === "git" ? "/opt/homebrew/bin/git" : undefined),
    isPublicOnly: false,
};

test("confine a workload", () => {
    const channels = channelFiles("/spaces/space-1/main.db#log", "/run/user/501");
    expect(new WorkloadSandbox(host).options(spec)).toEqual({
        executable: "/usr/local/bin/bun",
        arguments: ["--no-env-file", "/workers/instance-1/bun/workload.js"],
        directory: "/workers/instance-1",
        environment: {
            BUN_BE_BUN: "1",
            PATH: "/usr/bin:/bin",
            HOME: "/workers/installation-1/data",
            XDG_DATA_HOME: "/workers/installation-1/data",
            XDG_CACHE_HOME: "/workers/installation-1/cache",
            XDG_RUNTIME_DIR: "/run/user/501",
        },
        read: ["/workers/instance-1", "/store/trees/0a1b.bun", "/store/trees/2c3d.bun"],
        write: [
            "/workers/installation-1/data",
            "/workers/installation-1/cache",
            "/spaces/space-1/main.db",
            "/spaces/space-1/main.db-wal",
            "/spaces/space-1/main.db-shm",
            "/spaces/space-1/main.db-journal",
            ...Object.values(channels),
        ],
        network: ["127.0.0.1:7470"],
        sockets: [channels.socket],
        listening: "denied",
        isPublicOnly: false,
    });
});

test("open granted capabilities", async () => {
    // grant hosts, directories, variables and a command the machine has, and the one it sets itself
    const sandbox = Sandbox.parse({
        network: { connect: ["api.github.com", "*.githubusercontent.com:443"] },
        server: {},
        files: { access: "write" },
        env: { names: ["GITHUB_TOKEN", "GITLAB_TOKEN", "BUN_BE_BUN"] },
        run: { commands: ["git"] },
    });
    const directories = [
        { path: "/Users/person/Notes", access: "read" as const },
        { path: "/Users/person/Exports", access: "write" as const },
    ];
    const options = new WorkloadSandbox({
        ...host,
        environment: { ...host.environment, BUN_BE_BUN: "0" },
    }).options({ ...spec, sandbox, directories });
    const { files: _files, ...withoutFiles } = sandbox;
    const withheld = new WorkloadSandbox(host).options({
        ...spec,
        sandbox: withoutFiles,
        directories,
    });

    // ignore the capabilities browsers enforce
    const browser = new WorkloadSandbox(host).options({
        ...spec,
        sandbox: { camera: {}, "clipboard-read": {} },
    });

    // refuse a command the machine lacks
    const lacking = { ...sandbox, run: { commands: ["git", "hg"] } };
    const refused = await refusal(
        Promise.try(() =>
            new WorkloadSandbox(host).options({ ...spec, sandbox: lacking, directories }),
        ),
    );

    expect({
        environment: options.environment,
        read: options.read,
        write: options.write.slice(-1),
        network: options.network,
        listening: options.listening,
        withheld: [withheld.read, withheld.write],
        browser,
        refused,
    }).toEqual({
        environment: {
            GITHUB_TOKEN: "token",
            BUN_BE_BUN: "1",
            PATH: "/usr/bin:/bin",
            HOME: "/workers/installation-1/data",
            XDG_DATA_HOME: "/workers/installation-1/data",
            XDG_CACHE_HOME: "/workers/installation-1/cache",
            XDG_RUNTIME_DIR: "/run/user/501",
        },
        read: [
            "/workers/instance-1",
            "/store/trees/0a1b.bun",
            "/store/trees/2c3d.bun",
            "/Users/person/Notes",
            "/opt/homebrew/bin/git",
        ],
        write: ["/Users/person/Exports"],
        network: ["127.0.0.1:7470", "api.github.com", "*.githubusercontent.com:443"],
        listening: "loopback",
        withheld: [
            [
                "/workers/instance-1",
                "/store/trees/0a1b.bun",
                "/store/trees/2c3d.bun",
                "/opt/homebrew/bin/git",
            ],
            options.write.slice(0, -1),
        ],
        browser: new WorkloadSandbox(host).options(spec),
        refused: [
            "INTERNAL_SERVER_ERROR",
            "COMMAND_BROKEN",
            "'notes' runs 'hg', which this machine lacks",
        ],
    });
});

test("refuse any-host sandboxes", async () => {
    const sandbox = Sandbox.parse({
        network: { connect: ["*"] },
    });

    expect(await refusal(() => new WorkloadSandbox(host).options({ ...spec, sandbox }))).toEqual([
        "BAD_REQUEST",
        "ABILITY_INVALID",
        "connect ability is invalid: connecting to any host is not enforced by this machine's sandbox, which allows listed hosts only",
    ]);
});

test("refuse private and link-local hosts on a public-only server", async () => {
    const privateHost = Sandbox.parse({ network: { connect: ["10.10.0.5:5432"] } });
    const linkLocal = Sandbox.parse({ network: { connect: ["169.254.169.254"] } });
    const loopback = Sandbox.parse({ network: { connect: ["localhost:8080"] } });
    const publicName = Sandbox.parse({ network: { connect: ["api.github.com"] } });
    const localName = Sandbox.parse({ network: { connect: ["nas.local"] } });

    const server = new WorkloadSandbox({ ...host, isPublicOnly: true });
    const personal = new WorkloadSandbox({ ...host, isPublicOnly: false });

    expect({
        serverPrivate: await refusal(() => server.options({ ...spec, sandbox: privateHost })),
        serverLinkLocal: await refusal(() => server.options({ ...spec, sandbox: linkLocal })),
        serverLoopback: await refusal(() => server.options({ ...spec, sandbox: loopback })),
        serverPublicFlag: server.options({ ...spec, sandbox: publicName }).isPublicOnly,
        personalPrivate: personal.options({ ...spec, sandbox: privateHost }).network,
        personalLocalName: personal.options({ ...spec, sandbox: localName }).network,
        personalPublicFlag: personal.options({ ...spec, sandbox: localName }).isPublicOnly,
    }).toEqual({
        serverPrivate: [
            "BAD_REQUEST",
            "ABILITY_INVALID",
            "connect ability is invalid: '10.10.0.5:5432' is not a public address",
        ],
        serverLinkLocal: [
            "BAD_REQUEST",
            "ABILITY_INVALID",
            "connect ability is invalid: '169.254.169.254' is not a public address",
        ],
        serverLoopback: [
            "BAD_REQUEST",
            "ABILITY_INVALID",
            "connect ability is invalid: 'localhost:8080' is not a public address",
        ],
        serverPublicFlag: true,
        personalPrivate: ["127.0.0.1:7470", "10.10.0.5:5432"],
        personalLocalName: ["127.0.0.1:7470", "nas.local"],
        personalPublicFlag: false,
    });
});

test("refuse private hosts in any notation on a public-only server", async () => {
    // check dotted, shorthand, octal, localhost, and private IP:port entries on a public-only server
    const server = new WorkloadSandbox({ ...host, isPublicOnly: true });
    const check = async (entry: string) => {
        const parsed = Sandbox.safeParse({ network: { connect: [entry] } });
        if (!parsed.success) {
            return { stage: "parse", message: parsed.error.issues[0]?.message };
        }
        try {
            const options = server.options({ ...spec, sandbox: parsed.data });

            return { stage: "allowed", network: options.network };
        } catch (error) {
            return { stage: "options", refusal: await refusal(() => Promise.reject(error)) };
        }
    };

    expect({
        dottedImds: await check("169.254.169.254"),
        shorthandImds: await check("169.254.43518"),
        octalImds: await check("0251.0376.0251.0376"),
        localhost: await check("localhost"),
        privatePort: await check("10.0.0.5:5432"),
    }).toEqual({
        dottedImds: {
            stage: "options",
            refusal: [
                "BAD_REQUEST",
                "ABILITY_INVALID",
                "connect ability is invalid: '169.254.169.254' is not a public address",
            ],
        },
        shorthandImds: {
            stage: "options",
            refusal: [
                "BAD_REQUEST",
                "ABILITY_INVALID",
                "connect ability is invalid: '169.254.43518' is not a public address",
            ],
        },
        octalImds: {
            stage: "options",
            refusal: [
                "BAD_REQUEST",
                "ABILITY_INVALID",
                "connect ability is invalid: '0251.0376.0251.0376' is not a public address",
            ],
        },
        localhost: {
            stage: "options",
            refusal: [
                "BAD_REQUEST",
                "ABILITY_INVALID",
                "connect ability is invalid: 'localhost' is not a public address",
            ],
        },
        privatePort: {
            stage: "options",
            refusal: [
                "BAD_REQUEST",
                "ABILITY_INVALID",
                "connect ability is invalid: '10.0.0.5:5432' is not a public address",
            ],
        },
    });
});
