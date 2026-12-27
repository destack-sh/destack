import { join } from "node:path";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { Workspace } from "./workspace.ts";
import { Bunfig } from "./bunfig.ts";
import { WorkspaceRegistry } from "./registry.ts";
import { testSimulation } from "../test/world.ts";
import { testHost } from "@destack/test/host";
import { present, schema } from "@destack/schema";
import { BunLockfile } from "@destack/check/bun";

test("refuse frozen installs without locks", async () => {
    // write one package with a dependency and one without, neither locked
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-workspace-"));
    const locked = join(root, "notes");
    const bare = join(root, "bare");
    await files.mkdir(locked, { recursive: true });
    await files.mkdir(bare, { recursive: true });
    await files.writeTextFile(
        join(locked, "package.json"),
        JSON.stringify({ name: "@ada/notes", dependencies: { "@destack/object": ">=2026.11.0" } }),
    );
    await files.writeTextFile(join(bare, "package.json"), JSON.stringify({ name: "@ada/bare" }));

    // install both frozen
    const signal = new AbortController().signal;
    const options = {
        isFrozen: true,
        signal,
        registry: new WorkspaceRegistry(() => Promise.reject(new Error("unrouted")), fetch),
    };
    expect({
        locked: await refusal(Workspace.install(locked, environment, options)),
        bare: await Workspace.install(bare, environment, options),
    }).toEqual({
        locked: [
            "BAD_REQUEST",
            "DEPENDENCY_INVALID",
            "dependencies of '@ada/notes' are invalid: missing lockfile, so run bun install and commit bun.lock",
        ],
        bare: undefined,
    });
});

test("install a release without its devDependencies", async () => {
    // write a package with a library of its own, and a sibling app only its checkout has
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-release-"));
    const library = join(root, "library");
    await files.mkdir(library, { recursive: true });
    await files.writeTextFile(
        join(library, "package.json"),
        JSON.stringify({ name: "@ada/library", version: "1.0.0" }),
    );
    const manifest = {
        name: "@ada/calendar",
        dependencies: { "@ada/library": "link:./library" },
        devDependencies: { "@ada/tasks": "link:../tasks" },
    };
    await files.writeTextFile(join(root, "package.json"), JSON.stringify(manifest));
    const lock = {
        lockfileVersion: 2,
        configVersion: 1,
        workspaces: { "": manifest },
        packages: {
            "@ada/library": ["@ada/library@link:./library", {}],
            "@ada/tasks": ["@ada/tasks@link:../tasks", {}],
        },
    };
    await files.writeTextFile(join(root, "bun.lock"), JSON.stringify(lock));

    // install it as a release's build and as a checkout
    const registry = new WorkspaceRegistry(() => Promise.reject(new Error("unrouted")), fetch);
    const { signal } = new AbortController();
    const install = (isFrozen: boolean) =>
        Workspace.install(root, environment, { isFrozen, signal, registry });
    const released = await install(true);
    const installed = await files.readDirectory(join(root, "node_modules", "@ada"));
    const [status, code] = await refusal(install(false));

    // expect the release's library alone, and the checkout's install refused
    expect({ released, installed: installed.map((entry) => entry.name), status, code }).toEqual({
        released: join(root, "bun.lock"),
        installed: ["library"],
        status: "BAD_REQUEST",
        code: "DEPENDENCY_INVALID",
    });
});

test("resolve routed scopes from the registry", async () => {
    // serve a registry that records what Bun asks it for and has nothing
    const asked: string[] = [];
    const server = testHost().server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => {
            asked.push(decodeURIComponent(new URL(request.url).pathname));

            return new Response("{}", { status: 404 });
        },
    });
    onTestFinished(() => server.stop(true));

    // write a package depending on one package of each scope, its bunfig routing both
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-registry-"));
    const dependencies = {
        "@ada/widgets": "1.0.0",
        "@ben/charts": "1.0.0",
    };
    await files.writeTextFile(
        join(root, "package.json"),
        JSON.stringify({ name: "@ada/notes", dependencies }),
    );
    await new Bunfig("").with(["@ada", "@ben"]).write(root, files);
    const routed = await files.readTextFile(join(root, "bunfig.toml"));

    // install it unfrozen with the machine's registry
    const registry = new WorkspaceRegistry(async () => `${server.url.origin}/.npm/`, fetch);
    const signal = new AbortController().signal;
    await refusal(
        Workspace.install(root, environment, {
            isFrozen: false,
            signal,
            registry,
        }),
    );

    // expect each scope asked of the registry, and the bunfig left as it was
    expect({
        asked: [...new Set(asked)].toSorted(),
        bunfig: await files.readTextFile(join(root, "bunfig.toml")),
    }).toEqual({
        asked: ["/.npm/@ada/widgets", "/.npm/@ben/charts"],
        bunfig: routed,
    });
});

test("refuse a Destack scope the bunfig sends to npm", async () => {
    // serve a registry holding @ada/widgets alone
    const server = testHost().server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) =>
            decodeURIComponent(new URL(request.url).pathname) === "/.npm/@ada/widgets"
                ? Response.json({ name: "@ada/widgets", versions: {} })
                : new Response("{}", { status: 404 }),
    });
    onTestFinished(() => server.stop(true));

    // write a package depending on it, its bunfig routing another scope
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-registry-"));
    await files.writeTextFile(
        join(root, "package.json"),
        JSON.stringify({ name: "@ada/notes", dependencies: { "@ada/widgets": "1.0.0" } }),
    );
    await new Bunfig("").with(["@ben"]).write(root, files);

    // install it with the machine's registry
    const registry = new WorkspaceRegistry(async () => `${server.url.origin}/.npm/`, fetch);
    const signal = new AbortController().signal;
    expect(
        await refusal(
            Workspace.install(root, environment, {
                isFrozen: false,
                signal,
                registry,
            }),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "DEPENDENCY_INVALID",
        "dependency '@ada/widgets' is invalid: bunfig.toml sends its scope to npm, so add it with destack add",
    ]);
});

test("pass on why the registry refuses a package", async () => {
    // serve a refusal as the forge answers it, then a failure of another server
    const answers = [
        Response.json(
            {
                defined: true,
                code: "PRECONDITION_FAILED",
                status: 412,
                message: "cannot install package '@ada/engine' from npm: comes with the engine",
                domain: "@destack/forge",
                reason: "PACKAGE_BLOCKED",
            },
            { status: 412 },
        ),
        new Response("<h1>Bad Gateway</h1>", { status: 502 }),
    ];
    const registry = new WorkspaceRegistry(
        async () => "https://forge.test/.npm/",
        async () => present(answers.shift(), "an answer"),
    );

    // refuse with the forge's reason, else with the status, instead of leaving the scope to npm
    const refusals = [
        await refusal(registry.serves("@ada/engine")),
        await refusal(registry.serves("@ada/engine")),
    ];
    expect(refusals).toEqual([
        [
            "BAD_REQUEST",
            "DEPENDENCY_INVALID",
            "dependency '@ada/engine' is invalid: cannot install package '@ada/engine' from npm: comes with the engine",
        ],
        [
            "BAD_REQUEST",
            "DEPENDENCY_INVALID",
            "dependency '@ada/engine' is invalid: the universe's registry answered status 502",
        ],
    ]);
});

test("install a workspace by its lock, linking its own members", async () => {
    // serve a registry that records what Bun asks it for and has nothing
    const asked: string[] = [];
    const server = testHost().server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => {
            asked.push(decodeURIComponent(new URL(request.url).pathname));

            return new Response("{}", { status: 404 });
        },
    });
    onTestFinished(() => server.stop(true));

    // lock a workspace whose root holds settings alone and depends on its own @destack member
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-registry-"));
    const dependencies = { "@destack/view": "workspace:*" };
    await files.writeTextFile(
        join(root, "package.json"),
        JSON.stringify({ name: "workspace", workspaces: ["view"], dependencies }),
    );
    await files.writeTextFile(
        join(root, "destack.json"),
        JSON.stringify({ $schema: "https://destack.app/schemas/destack.json", workspace: {} }),
    );
    await files.mkdir(join(root, "view"), { recursive: true });
    await files.writeTextFile(
        join(root, "view/package.json"),
        JSON.stringify({ name: "@destack/view", version: "1.0.0" }),
    );
    await environment.process.run([environment.process.executable, "install"], {
        workingDirectory: root,
    });

    const locked = await files.readTextFile(join(root, "bun.lock"));

    // install it with the machine's registry
    const registry = new WorkspaceRegistry(async () => `${server.url.origin}/.npm/`, fetch);
    const signal = new AbortController().signal;
    await Workspace.install(join(root, "view"), environment, {
        isFrozen: false,
        signal,
        registry,
    });

    // expect the member linked, the lock kept, and nothing asked of the registry
    const link = await files.realPath(join(root, "node_modules/@destack/view"));
    expect({
        asked,
        link,
        isLockKept: (await files.readTextFile(join(root, "bun.lock"))) === locked,
    }).toEqual({ asked: [], link: join(root, "view"), isLockKept: true });
});

/** The version of an installed package, as its package.json records it. */
const InstalledPackage = schema.looseObject({
    version: schema.string(),
    registry: schema.string(),
});

/** The releases each fake registry serves, by package: three universes' and npm's. */
const REGISTRIES: Record<string, Record<string, readonly string[]>> = {
    "universe-a": { "@ben/charts": ["1.0.0", "1.1.0"] },
    "universe-b": { "@ben/charts": ["2.0.0"] },
    "universe-c": { "@ben/charts": ["2.0.0"] },
    npm: { pinned: ["1.0.0", "1.1.0"] },
};

/** Pack a registry's package of a name and version into an npm tarball, with its integrity. */
async function pack(
    name: string,
    version: string,
    registry: string,
    environment: ReturnType<ReturnType<typeof testSimulation>["environment"]>,
): Promise<{ readonly bytes: Uint8Array<ArrayBuffer>; readonly integrity: string }> {
    // write the package below a directory named as npm packs it
    const { files, process, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("destack-pack-");
    await files.mkdir(join(directory, "package"), { recursive: true });
    await files.writeTextFile(
        join(directory, "package", "package.json"),
        JSON.stringify({ name, version, registry }),
    );

    // pack it and hash it
    const archive = join(directory, "package.tgz");
    await process.run(["tar", "-czf", archive, "-C", directory, "package"]);
    const bytes = new Uint8Array(await files.readFile(archive));
    const digest = new Uint8Array(await crypto.digest("SHA-512", bytes));

    return { bytes, integrity: `sha512-${digest.toBase64()}` };
}

test("resolve routed scopes in the universe", async () => {
    // serve two universes' npm addresses, each with its own Destack releases, and npm's at `/npm/`
    await using simulation = testSimulation();
    const retired = new Set<string>();
    let isReleased = false;
    const environment = simulation.environment("test");
    const { files } = environment;
    const tarballs = new Map<string, Awaited<ReturnType<typeof pack>>>();
    for (const [registry, releases] of Object.entries(REGISTRIES)) {
        for (const [name, versions] of Object.entries(releases)) {
            for (const version of versions) {
                tarballs.set(
                    `${registry}:${name}@${version}`,
                    await pack(name, version, registry, environment),
                );
            }
        }
    }
    const server = testHost().server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => {
            // answer a listing or a tarball of the universe the path names
            const url = new URL(request.url);
            const [, universe, rest = ""] =
                /^\/(?:\.npm\/(universe-[^/]+)|npm)\/(.+)$/u.exec(
                    decodeURIComponent(url.pathname),
                ) ?? [];
            const registry = universe ?? "npm";
            const releases = retired.has(registry) ? {} : (REGISTRIES[registry] ?? {});
            const [, tarballName, tarballVersion] =
                /^(.+)\/-\/.+-(\d[^/]*)\.tgz$/u.exec(rest) ?? [];
            if (tarballName !== undefined && tarballVersion !== undefined) {
                const packed = tarballs.get(`${registry}:${tarballName}@${tarballVersion}`);

                return packed === undefined ||
                    !(releases[tarballName] ?? []).includes(tarballVersion)
                    ? new Response(null, { status: 404 })
                    : new Response(packed.bytes);
            }
            const versions = releases[rest]?.filter(
                (version) =>
                    isReleased ||
                    registry === "universe-b" ||
                    registry === "universe-c" ||
                    version === "1.0.0",
            );
            if (versions === undefined) {
                return new Response("{}", { status: 404 });
            }
            const base =
                universe === undefined ? `${url.origin}/npm/` : `${url.origin}/.npm/${universe}/`;
            const listed = Object.fromEntries(
                versions.map((version) => {
                    const file = `${rest.split("/").at(-1)}-${version}.tgz`;
                    const { integrity } = tarballs.get(`${registry}:${rest}@${version}`) ?? {
                        integrity: "",
                    };

                    return [
                        version,
                        {
                            name: rest,
                            version,
                            dist: { tarball: `${base}${rest}/-/${file}`, integrity },
                        },
                    ];
                }),
            );

            return Response.json({
                name: rest,
                "dist-tags": { latest: versions.at(-1) },
                versions: listed,
            });
        },
    });
    onTestFinished(() => server.stop(true));

    // lock a package in universe a
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-universes-"));
    await new Bunfig("").with(["@ben"]).write(root, files);
    await files.writeTextFile(
        join(root, "package.json"),
        JSON.stringify({
            name: "@ada/notes",
            dependencies: { "@ben/charts": "latest", pinned: "^1.0.0" },
        }),
    );
    await files.writeTextFile(join(root, ".npmrc"), `registry=${server.url.origin}/npm/\n`);
    const signal = new AbortController().signal;
    const registry = (universe: string) =>
        new WorkspaceRegistry(async () => `${server.url.origin}/.npm/${universe}/`, fetch);
    await Workspace.install(root, environment, {
        isFrozen: false,
        signal,
        registry: registry("universe-a"),
    });

    const locked = await files.readTextFile(join(root, "bun.lock"));
    const installed = async (name: string) =>
        InstalledPackage.parse(
            JSON.parse(await files.readTextFile(join(root, "node_modules", name, "package.json"))),
        );
    const version = async (name: string) => (await installed(name)).version;

    // release newer packages in a, and install it there again
    isReleased = true;
    await files.remove(join(root, "node_modules"), { recursive: true });
    await Workspace.install(root, environment, {
        isFrozen: true,
        signal,
        registry: registry("universe-a"),
    });
    const first = {
        charts: await version("@ben/charts"),
        pinned: await version("pinned"),
        isLockUnchanged: (await files.readTextFile(join(root, "bun.lock"))) === locked,
    };

    // install it in universe b once universe a is gone, as after a reset
    retired.add("universe-a");
    await files.remove(join(root, "node_modules"), { recursive: true });
    await Workspace.install(root, environment, {
        isFrozen: true,
        signal,
        registry: registry("universe-b"),
    });
    const lockfile = present(await BunLockfile.read(root, files), "the lockfile");
    const second = {
        charts: await version("@ben/charts"),
        pinned: await version("pinned"),
        locked: {
            charts: lockfile.packages["@ben/charts"]?.[1],
            pinned: lockfile.packages["pinned"]?.[1],
        },
    };

    // install it over b's installation in universe c, which builds the same version anew
    retired.add("universe-b");
    await Workspace.install(root, environment, {
        isFrozen: true,
        signal,
        registry: registry("universe-c"),
    });
    const relocked = present(await BunLockfile.read(root, files), "the lockfile");

    // float the Destack package over the npm pin in a, move it to b keeping the npm pin, then to c
    expect({
        first,
        second,
        third: {
            charts: await version("@ben/charts"),
            registry: (await installed("@ben/charts")).registry,
            locked: relocked.packages["@ben/charts"]?.[1],
        },
    }).toEqual({
        first: { charts: "1.1.0", pinned: "1.0.0", isLockUnchanged: true },
        second: {
            charts: "2.0.0",
            pinned: "1.0.0",
            locked: {
                charts: `${server.url.origin}/.npm/universe-b/@ben/charts/-/charts-2.0.0.tgz`,
                pinned: `${server.url.origin}/npm/pinned/-/pinned-1.0.0.tgz`,
            },
        },
        third: {
            charts: "2.0.0",
            registry: "universe-c",
            locked: `${server.url.origin}/.npm/universe-c/@ben/charts/-/charts-2.0.0.tgz`,
        },
    });

    // refuse a frozen install once package.json declares an npm package the lock lacks
    await files.writeTextFile(
        join(root, "package.json"),
        JSON.stringify({
            name: "@ada/notes",
            dependencies: { "@ben/charts": "latest", pinned: "^1.0.0", unlocked: "1.0.0" },
        }),
    );
    expect(
        await refusal(
            Workspace.install(root, environment, {
                isFrozen: true,
                signal,
                registry: registry("universe-c"),
            }),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "DEPENDENCY_INVALID",
        "dependencies 'unlocked' are invalid: missing from bun.lock, so run bun install and commit bun.lock",
    ]);
});

test("add and remove a Destack dependency, routing its scope", async () => {
    // serve a universe holding @ben/charts 1.0.0, and an empty npm at `/npm/`
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const packed = await pack("@ben/charts", "1.0.0", "universe", environment);
    const server = testHost().server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => {
            // answer the listing and the tarball, nothing else
            const url = new URL(request.url);
            const path = decodeURIComponent(url.pathname);
            const tarball = `${url.origin}/.npm/universe/@ben/charts/-/charts-1.0.0.tgz`;
            if (path === "/.npm/universe/@ben/charts") {
                return Response.json({
                    name: "@ben/charts",
                    "dist-tags": { latest: "1.0.0" },
                    versions: {
                        "1.0.0": {
                            name: "@ben/charts",
                            version: "1.0.0",
                            dist: { tarball, integrity: packed.integrity },
                        },
                    },
                });
            } else if (path === "/.npm/universe/@ben/charts/-/charts-1.0.0.tgz") {
                return new Response(packed.bytes);
            } else {
                return new Response("{}", { status: 404 });
            }
        },
    });
    onTestFinished(() => server.stop(true));

    // write a package without dependencies, its own scope routed and npm sent to the empty registry
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-add-"));
    await files.writeTextFile(join(root, "package.json"), JSON.stringify({ name: "@ada/notes" }));
    await files.writeTextFile(join(root, ".npmrc"), `registry=${server.url.origin}/npm/\n`);
    const own = '"@ada" = { url = "$DESTACK_REGISTRY" }\n';
    await files.writeTextFile(join(root, "bunfig.toml"), `[install.scopes]\n${own}`);
    const registry = new WorkspaceRegistry(
        async () => `${server.url.origin}/.npm/universe/`,
        fetch,
    );
    const signal = new AbortController().signal;
    const engine = new Set(["@destack/object"]);
    const manifest = schema.looseObject({
        dependencies: schema.record(schema.string(), schema.string()).exactOptional(),
    });
    const read = async () => ({
        dependencies: manifest.parse(
            JSON.parse(await files.readTextFile(join(root, "package.json"))),
        ).dependencies,
        bunfig: await files.readTextFile(join(root, "bunfig.toml")),
    });

    // add it, refuse an engine package, then remove it
    await Workspace.add(root, ["@ben/charts"], environment, {
        registry,
        engine,
        signal,
    });
    const added = await read();
    const refused = await refusal(
        Workspace.add(root, ["@destack/object"], environment, {
            registry,
            engine,
            signal,
        }),
    );
    await Workspace.remove(root, ["@ben/charts"], environment, {
        registry,
        signal,
    });

    // expect the scope routed while the package depends on it, its own always, the engine's refused
    expect({ added, refused, removed: await read() }).toEqual({
        added: {
            dependencies: { "@ben/charts": "^1.0.0" },
            bunfig: `[install.scopes]\n${own}"@ben" = { url = "$DESTACK_REGISTRY" }\n`,
        },
        refused: [
            "BAD_REQUEST",
            "DEPENDENCY_INVALID",
            "dependencies '@destack/object' are invalid: the engine provides them",
        ],
        removed: { dependencies: undefined, bunfig: `[install.scopes]\n${own}` },
    });
});
