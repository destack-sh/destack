import { join } from "node:path";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { Workspace } from "./workspace.ts";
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
    const options = { isFrozen: true, signal, registry: undefined };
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

test("resolve scopes from the registry", async () => {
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

    // write a package depending on one package of each scope, declaring another publisher's
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-registry-"));
    const dependencies = {
        "@ada/widgets": "1.0.0",
        "@ben/charts": "1.0.0",
        "@destack/view": "1.0.0",
    };
    await files.writeTextFile(
        join(root, "package.json"),
        JSON.stringify({ name: "@ada/notes", dependencies }),
    );
    await files.writeTextFile(
        join(root, "destack.json"),
        JSON.stringify({
            $schema: "https://destack.app/schemas/destack.json",
            id: "package-01996ab0-0000-7000-8000-000000000001",
            role: "app",
            language: "typescript",
            scopes: ["@ben"],
        }),
    );

    // install it unfrozen with the machine's registry of the builtins' scope
    const registry = { url: `${server.url.origin}/.npm/`, scopes: ["@destack"] };
    const signal = new AbortController().signal;
    await refusal(Workspace.install(root, environment, { isFrozen: false, signal, registry }));

    // expect each scope asked of the registry, and the checkout left without a bunfig
    expect({
        asked: [...new Set(asked)].toSorted(),
        bunfig: await files.exists(join(root, "bunfig.toml")),
    }).toEqual({
        asked: ["/.npm/@ada/widgets", "/.npm/@ben/charts", "/.npm/@destack/view"],
        bunfig: false,
    });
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

    // install it with the machine's registry of the builtins' scope
    const registry = { url: `${server.url.origin}/.npm/`, scopes: ["@destack"] };
    const signal = new AbortController().signal;
    await Workspace.install(join(root, "view"), environment, { isFrozen: false, signal, registry });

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
    "universe-a": { "@destack/view": ["1.0.0", "1.1.0"] },
    "universe-b": { "@destack/view": ["2.0.0"] },
    "universe-c": { "@destack/view": ["2.0.0"] },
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

test("resolve Destack scopes in the universe", async () => {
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
    await files.writeTextFile(
        join(root, "destack.json"),
        JSON.stringify({
            $schema: "https://destack.app/schemas/destack.json",
            id: "package-01996ab0-0000-7000-8000-000000000001",
            role: "app",
            language: "typescript",
        }),
    );
    await files.writeTextFile(
        join(root, "package.json"),
        JSON.stringify({
            name: "@ada/notes",
            dependencies: { "@destack/view": "latest", pinned: "^1.0.0" },
        }),
    );
    await files.writeTextFile(join(root, ".npmrc"), `registry=${server.url.origin}/npm/\n`);
    const signal = new AbortController().signal;
    const registry = (universe: string) => ({
        url: `${server.url.origin}/.npm/${universe}/`,
        scopes: ["@destack"],
    });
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
        view: await version("@destack/view"),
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
        view: await version("@destack/view"),
        pinned: await version("pinned"),
        locked: {
            view: lockfile.packages["@destack/view"]?.[1],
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
            view: await version("@destack/view"),
            registry: (await installed("@destack/view")).registry,
            locked: relocked.packages["@destack/view"]?.[1],
        },
    }).toEqual({
        first: { view: "1.1.0", pinned: "1.0.0", isLockUnchanged: true },
        second: {
            view: "2.0.0",
            pinned: "1.0.0",
            locked: {
                view: `${server.url.origin}/.npm/universe-b/@destack/view/-/view-2.0.0.tgz`,
                pinned: `${server.url.origin}/npm/pinned/-/pinned-1.0.0.tgz`,
            },
        },
        third: {
            view: "2.0.0",
            registry: "universe-c",
            locked: `${server.url.origin}/.npm/universe-c/@destack/view/-/view-2.0.0.tgz`,
        },
    });

    // refuse a frozen install once package.json declares an npm package the lock lacks
    await files.writeTextFile(
        join(root, "package.json"),
        JSON.stringify({
            name: "@ada/notes",
            dependencies: { "@destack/view": "latest", pinned: "^1.0.0", unlocked: "1.0.0" },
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
