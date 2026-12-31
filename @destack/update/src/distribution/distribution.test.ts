import { Digest } from "@destack/schema";
import { Profile, Release } from "../release/index.ts";
import { testHost } from "@destack/test/host";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, onTestFinished, refusal } from "@destack/test";
import { createRootKey, TestUpdate } from "../test/index.ts";
import { ReleaseRepository, type SigningKey } from "../publish/index.ts";
import { Manifest } from "../manifest/manifest.ts";
import { Install, type InstallEnvironment, TOOLCHAIN_MANIFEST } from "./distribution.ts";
import { testSimulation } from "@destack/object/test";
import { Pipe, Process } from "@destack/environment";

/** Offline signers shared as immutable key material. */
let rootKeys: SigningKey[];
/** The compiled fixture distribution, reporting version 2026.9.1. */
let fixture: string;

beforeAll(async () => {
    rootKeys = await Promise.all(Array.from({ length: 3 }, () => createRootKey(testHost().crypto)));
    fixture = await TestUpdate.compile();
});

afterAll(async () => {
    await testHost().files.remove(fixture, { recursive: true });
});

test("stage a newer release once", async () => {
    // run 2026.9.0 of a distribution following the fixture's repository
    await using repository = await TestUpdate.open(
        fixture,
        rootKeys,
        "2026.9.1",
        TestUpdate.world(),
    );
    const home = await repository.environment.files.makeTemporaryDirectory("destack-distribution-");
    const distribution = new Install({
        home,
        repository: repository.options.repository,
        root: ReleaseRepository.encode(repository.root).toString(),
        running: new Release("2026.9.0", repository.target),
        executable: join(home, "bin", "destack"),
        applications: join(home, "Applications"),
        profile: new Profile("release"),
        environment: repository.environment,
    });
    try {
        // stage the published release, then stage again without a newer one
        const first = await distribution.stage();
        const second = await distribution.stage();

        // expect the release staged both times, and the running one installed
        expect({
            first: first?.release.version,
            second: second?.release.version,
            staged: (await distribution.staged())?.release.version,
            installed: (await distribution.installed()).version,
            application: await distribution.application(),
        }).toEqual({
            first: "2026.9.1",
            second: "2026.9.1",
            staged: "2026.9.1",
            installed: "2026.9.0",
            application: undefined,
        });
    } finally {
        await repository.environment.files.remove(home, { recursive: true });
    }
});

test.each([
    { pack: "whole", missing: 0 },
    { pack: "broken", missing: 40 },
])("check a toolchain out once from a $pack pack", async ({ missing }) => {
    // run a distribution following the fixture's repository, its executable's resources beside it
    await using repository = await TestUpdate.open(
        fixture,
        rootKeys,
        "2026.9.1",
        TestUpdate.world(),
    );
    const { files, process } = repository.environment;
    const runtime = { ...process.runtime, isStandalone: true };
    const environment = { ...repository.environment, process: Process.with(process, { runtime }) };
    const home = await files.realPath(await files.makeTemporaryDirectory("destack-distribution-"));
    const resources = join(home, "bin");
    const link = join(home, "link");
    await files.symlink(home, link);
    const distribution = new Install({
        home: link,
        repository: repository.options.repository,
        root: ReleaseRepository.encode(repository.root).toString(),
        running: new Release("2026.9.0", repository.target),
        executable: join(resources, "destack"),
        applications: join(home, "Applications"),
        profile: new Profile("release"),
        environment,
    });

    // list three toolchains over the published files: both, the command alone, the desktop alone
    const published = await Manifest.read(repository.source, repository.environment);
    const [command, desktop] = published.files;
    if (command === undefined || desktop === undefined) {
        throw new TypeError("the fixture publishes a command and a desktop");
    }
    const toolchains = [[command, desktop], [command], [desktop]].map((listed) =>
        new Manifest(listed, []).encode(),
    );
    const checkout = async (manifest: string) => {
        await files.writeTextFile(join(resources, TOOLCHAIN_MANIFEST), manifest);
        const { directory } = await distribution.toolchain();
        if (directory === undefined) {
            throw new TypeError("a distribution's toolchain has a directory");
        }

        return directory;
    };
    const listed = async (directory: string) =>
        (await files.readDirectory(directory, { recursive: true }))
            .filter((entry) => entry.kind === "file")
            .map((entry) => entry.name)
            .toSorted();
    try {
        // take the three toolchains
        await files.mkdir(resources, { recursive: true });
        const [both, alone, other] = toolchains;
        if (both === undefined || alone === undefined || other === undefined) {
            throw new TypeError("the scenario lists three toolchains");
        }
        // publish the pack of the first toolchain alone
        const packs = join(repository.path, "targets", "packs");
        await files.mkdir(packs, { recursive: true });
        const packed = Pipe.through(
            new Manifest([command, desktop], []).pack(repository.source, files),
            environment.compression.compress("gzip"),
        );
        const name = await Digest.of(both, environment.crypto);
        const bytes = await new Response(packed).bytes();
        await files.writeFile(join(packs, name), bytes.slice(0, bytes.byteLength - missing));

        // check it out by two callers at once, then reuse it
        const [first, joined] = await Promise.all([checkout(both), checkout(both)]);
        const reused = await checkout(both);
        const found = (await distribution.toolchain()).file(command.digest);

        // check the next two out with the feed's blobs gone, copying every file from the first
        await files.remove(join(repository.path, "targets", "blobs"), { recursive: true });
        const second = await checkout(alone);
        const third = await checkout(other);

        // expect each toolchain at its manifest's digest, and only the last two kept
        const root = join(home, "toolchain");
        const { crypto } = repository.environment;
        const directories = await Promise.all(
            [both, alone, other].map(async (text) => join(root, await Digest.of(text, crypto))),
        );
        expect({
            first,
            joined,
            reused,
            found,
            second,
            third,
            kept: (await files.readDirectory(root))
                .map((entry) => join(root, entry.name))
                .toSorted(),
            files: { second: await listed(second), third: await listed(third) },
        }).toEqual({
            first: directories[0],
            joined: directories[0],
            reused: directories[0],
            found: join(first, command.path),
            second: directories[1],
            third: directories[2],
            kept: [second, third].toSorted(),
            files: { second: [command.path], third: [desktop.path] },
        });
    } finally {
        await files.remove(home, { recursive: true });
    }
});

test("read registrations with later fields", async () => {
    // register an archive release with a field beside its own
    const environment = testSimulation().environment("test");
    const home = await environment.files.makeTemporaryDirectory("destack-registration-");
    onTestFinished(() => environment.files.remove(home, { recursive: true, force: true }));
    const record = { method: "archive", application: join(home, "Destack") };
    const text = JSON.stringify({ ...record, later: 1 });
    await environment.files.writeTextFile(join(home, "distribution.json"), text);

    expect(await distributionAt(home, "release", environment).record()).toEqual(record);
});

test("link desktop entries", async () => {
    // give a Linux person a home with an activated archive release
    const { files } = testSimulation().environment("setup");
    const directory = await files.makeTemporaryDirectory("destack-menu-");
    onTestFinished(() => files.remove(directory, { recursive: true, force: true }));
    const data = join(directory, "share");
    const simulation = testSimulation({
        seed: 1,
        start: 0,
        host: {
            os: "linux",
            architecture: "x64",
            version: "6.8",
            hostname: "linux",
            home: directory,
        },
        process: {
            arguments: [],
            variables: { XDG_DATA_HOME: data, SHELL: "/bin/bash" },
            workingDirectory: directory,
            id: 1,
            userId: 1000,
            executable: join(directory, "destack"),
            script: join(directory, "destack.js"),
            runtime: { revision: "0".repeat(40), isStandalone: false },
        },
    });
    const environment = simulation.environment("linux");
    const release = join(directory, "release");
    await files.mkdir(join(release, "Destack"), { recursive: true });
    await files.mkdir(join(release, "bin"), { recursive: true });
    await files.mkdir(join(release, "Destack", "helpers"));
    await files.writeTextFile(join(release, "Destack", "helpers", "destack"), "launcher");
    await files.symlink("../Destack/helpers/destack", join(release, "bin", "destack"));
    await files.writeTextFile(
        join(release, "Destack", "icon.svg"),
        '<svg xmlns="http://www.w3.org/2000/svg"/>',
    );

    // link the release and local profiles, the release twice, then unlink the release twice
    const record = { method: "archive" as const, application: join(release, "Destack") };
    const published = distributionAt(join(directory, ".destack"), "release", environment);
    const local = distributionAt(join(directory, ".destack-local"), "local", environment);
    const machine = await published.link(record, { isShell: true });
    await local.link(record, { isShell: true });
    await published.link(record, { isShell: true });
    const entry = await files.readTextFile(join(data, "applications/app.destack.desktop.desktop"));
    const command = join(directory, ".destack", "bin", "destack");
    const linked = {
        target: await files.readLink(command),
        launcher: await files.readTextFile(command),
    };
    await published.unlink({ isShell: true });
    await published.unlink({ isShell: true });

    // keep local's entry and icon, answer the archive's machine, and reach the launcher through the command
    const names = async (path: string) =>
        (await files.readDirectory(join(data, path))).map((found) => found.name);
    expect({
        machine,
        linked,
        entry,
        applications: await names("applications"),
        icons: await names("icons/hicolor/scalable/apps"),
    }).toEqual({
        machine: join(release, "bin", "destack"),
        linked: { target: join(release, "bin", "destack"), launcher: "launcher" },
        entry: `[Desktop Entry]\nType=Application\nName=Destack\nExec="${directory}/.destack/bin/destack" desktop %u\nIcon=app.destack.desktop\nTerminal=false\nCategories=Utility;Development;\nMimeType=x-scheme-handler/destack;\n`,
        applications: ["app.destack.desktop.local.desktop"],
        icons: ["app.destack.desktop.local.svg"],
    });
});

/** Describe a profile's Linux distribution in a home. */
function distributionAt(
    home: string,
    profile: "release" | "local",
    environment: InstallEnvironment,
): Install {
    return new Install({
        home,
        repository: new URL("https://download.destack.test/"),
        root: Install.root(),
        running: new Release("2026.9.0", "x86_64-unknown-linux-gnu"),
        executable: join(home, "bin", "destack"),
        applications: join(home, "Applications"),
        profile: new Profile(profile),
        environment,
    });
}

test("keep the distribution record", async () => {
    // keep the record apart from the executable distribution, in a home of its own
    const environment = testSimulation().environment("test");
    const directory = await environment.files.makeTemporaryDirectory("destack-registration-");
    try {
        const distribution = stableDistribution(directory, environment);
        expect(await distribution.record()).toBeUndefined();
        const original = {
            method: "application" as const,
            application: join(directory, "Destack.app"),
        };
        await distribution.register(original);
        expect(await stableDistribution(directory, environment).record()).toEqual(original);

        // keep the same installer when the person moves the application
        const moved = { ...original, application: join(directory, "Applications/Destack.app") };
        await distribution.register(moved);
        await distribution.register(moved);
        expect(await stableDistribution(directory, environment).record()).toEqual(moved);

        // refuse another installer in the same home, keeping the record
        expect(await refusal(distribution.register({ ...moved, method: "nsis" }))).toEqual([
            "PRECONDITION_FAILED",
            "INSTALLATION_METHOD_BLOCKED",
            "cannot change the installation method: uninstall the existing installation first",
        ]);
        expect(await distribution.record()).toEqual(moved);
    } finally {
        await environment.files.remove(directory, { recursive: true });
    }
});

test("install a Mac application", async () => {
    // run the command inside a downloaded application, as the install script does
    const environment = testSimulation().environment("test");
    const directory = await environment.files.makeTemporaryDirectory("destack-application-");
    try {
        const download = join(directory, "download/Destack.app");
        const distribution = new Install({
            home: directory,
            repository: new URL("https://download.destack.test/stable/"),
            root: Install.root(),
            running: new Release("2026.9.0", "aarch64-apple-darwin"),
            executable: join(download, "Contents/Helpers/destack"),
            applications: join(directory, "Applications"),
            profile: new Profile("release"),
            environment,
        });
        const unregistered = await distribution.application();

        // follow the application to where the person moved it once registered
        const moved = join(directory, "Moved/Destack.app");
        await distribution.register({ method: "application", application: moved });

        // expect the Applications folder before registration, never the downloaded bundle
        expect({ unregistered, registered: await distribution.application() }).toEqual({
            unregistered: join(directory, "Applications/Destack.app"),
            registered: moved,
        });
    } finally {
        await environment.files.remove(directory, { recursive: true });
    }
});

test("find a server's previous release", async () => {
    // lay out an installer root separate from the device home, as a server runs
    const base = testSimulation().environment("test");
    const environment: InstallEnvironment = {
        ...base,
        process: {
            ...base.process,
            runtime: { ...base.process.runtime, isStandalone: true },
        },
    };
    const directory = await environment.files.makeTemporaryDirectory("destack-install-");
    try {
        const root = join(directory, "opt", "destack");
        const home = join(directory, "var", "lib", "destack");
        const previous = join(root, "versions", "2026.12.227-aarch64-unknown-linux-gnu", "bin");
        const current = join(root, "versions", "2026.12.228-aarch64-unknown-linux-gnu", "bin");
        await environment.files.mkdir(previous, { recursive: true });
        await environment.files.mkdir(current, { recursive: true });
        await environment.files.writeTextFile(
            join(root, "current.json"),
            JSON.stringify({
                version: "2026.12.228",
                target: "aarch64-unknown-linux-gnu",
                sha256: "b".repeat(64),
                previous: {
                    version: "2026.12.227",
                    target: "aarch64-unknown-linux-gnu",
                    sha256: "a".repeat(64),
                },
            }),
        );
        const install = new Install({
            home,
            repository: new URL("https://download.destack.test/stable/"),
            root: Install.root(),
            running: new Release("2026.12.228", "aarch64-unknown-linux-gnu"),
            executable: join(current, "destack"),
            applications: join(home, "Applications"),
            profile: new Profile("release"),
            environment,
        });

        expect({
            directory: install.directory,
            previous: await install.previousResources(),
        }).toEqual({
            directory: root,
            previous,
        });
    } finally {
        await environment.files.remove(directory, { recursive: true });
    }
});

/** Describe the stable distribution in a home, as a person's device keeps it. */
function stableDistribution(home: string, environment: InstallEnvironment): Install {
    return new Install({
        home,
        repository: new URL("https://download.destack.test/stable/"),
        root: Install.root(),
        running: new Release("2026.9.0", "aarch64-apple-darwin"),
        executable: join(home, "bin", "destack"),
        applications: join(home, "Applications"),
        profile: new Profile("release"),
        environment,
    });
}
