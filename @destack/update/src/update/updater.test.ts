import { testHost } from "@destack/test/host";
import { afterAll, beforeAll, expect, test, refusal } from "@destack/test";
import { join } from "node:path";
import { Digest } from "@destack/schema";
import { Pipe } from "@destack/environment";
import { Metadata, MetadataKind, Timestamp } from "@tufjs/models";
import { COMMIT, TestUpdate, createRootKey } from "../test/index.ts";
import { Updater } from "./updater.ts";
import type { Update } from "./update.ts";
import type { StagedRelease } from "../install/installer.ts";
import { parseObject } from "../publish/json.ts";
import { Release } from "../release/release.ts";
import { ReleaseRepository, SigningKey, TrustedRoot } from "../publish/index.ts";

/** Native executable filename the fixture release contains. */
const COMMAND = testHost().host.os === "win32" ? "destack.exe" : "destack";

/** Offline signers shared as immutable key material. */
let rootKeys: SigningKey[];
/** Compiled executable used by the signed release scenarios. */
let fixture: string;

beforeAll(async () => {
    // generate offline signers once for the entire fixture
    rootKeys = await Promise.all(Array.from({ length: 3 }, () => createRootKey(testHost().crypto)));

    // compile the native fixture before measuring update operations
    fixture = await TestUpdate.compile();
});

afterAll(async () => {
    await testHost().files.remove(fixture, { recursive: true });
});

/** Hash complete executable contents without retaining the runtime binary in memory. */
async function digest(path: string): Promise<string> {
    // stream each executable through SHA-256 once
    const { crypto, files } = testHost();
    await using file = await files.open(path, { read: true });
    const hash = await crypto.digest("SHA-256", file.readable());

    return Buffer.from(hash).toString("hex");
}

/** Check for an update, failing when none is available. */
async function checkUpdate(updater: Updater): Promise<Update> {
    const update = await updater.check();
    if (update === undefined) {
        throw new Error("expected an available update");
    }

    return update;
}

/** Read the staged release, failing when none is staged. */
async function readStaged(updater: Updater): Promise<StagedRelease> {
    const staged = await updater.staged();
    if (staged === undefined) {
        throw new Error("expected a staged release");
    }

    return staged;
}

test("retain staging safely", async () => {
    // open an independent signed repository and installation
    await using repository = await TestUpdate.open(
        fixture,
        rootKeys,
        "2026.9.1",
        TestUpdate.world(),
    );
    const { options, target } = repository;

    // stage the complete release under an exclusive updater session
    {
        await using updater = await Updater.open(options);
        expect(await refusal(Updater.open(options))).toEqual([
            "CONFLICT",
            "UPDATE_CONFLICT",
            "cannot update: another Destack update is running",
        ]);

        // serialize operations within the same session
        const checking = updater.check();
        expect(await refusal(updater.check())).toEqual([
            "CONFLICT",
            "UPDATE_CONFLICT",
            "cannot update: an update operation is already running",
        ]);
        const update = await checking;
        expect(update?.release).toEqual(new Release("2026.9.1", target));
        if (update === undefined) {
            throw new Error("expected an available update");
        }

        // retain the complete executable without selecting it
        const download = await update.download();
        const installed = await updater.stage(download);
        expect(await updater.current()).toBeUndefined();
        expect(await updater.staged()).toEqual(installed);
        expect(await digest(join(installed.directory, "bin", COMMAND))).toBe(
            await digest(join(fixture, COMMAND)),
        );
    }

    // a directly launched newer executable must not activate an older staged distribution
    {
        await using updater = await Updater.open({
            ...options,
            current: new Release("2026.9.2", target),
        });
        const staged = await readStaged(updater);
        expect(await refusal(updater.activate(staged))).toEqual([
            "PRECONDITION_FAILED",
            "RELEASE_BLOCKED",
            "cannot activate the release: older than the running version",
        ]);
        expect(await updater.current()).toBeUndefined();
        expect(await updater.staged()).toEqual(staged);
    }

    // activate only after reopening the persisted staged release
    {
        await using updater = await Updater.open(options);
        const staged = await readStaged(updater);
        const installed = await updater.activate(staged);
        expect(await updater.current()).toEqual(installed);
        expect(await updater.staged()).toBeUndefined();
        expect(await updater.check()).toBeUndefined();
    }
});
test("retry and verify downloads", async () => {
    // open an independent signed repository and installation
    await using repository = await TestUpdate.open(
        fixture,
        rootKeys,
        "2026.9.1",
        TestUpdate.world(),
    );
    const { options, environment } = repository;

    // reject cancellation before the download starts
    await using updater = await Updater.open(options);
    const update = await checkUpdate(updater);
    const cancelled = new AbortController();
    cancelled.abort(new Error("cancelled download"));
    await expect(update.download({ signal: cancelled.signal })).rejects.toThrow(
        new Error("cancelled download"),
    );

    // refuse a blob whose bytes differ from the signed digest, then restore it
    const desktop = await environment.files.readTextFile(
        join(repository.source, "Destack/desktop"),
    );
    const blob = join(
        repository.path,
        "targets/blobs",
        await Digest.of("desktop", environment.crypto),
    );
    const original = await environment.files.readFile(blob);
    await environment.files.writeFile(blob, await gzip("Desktop"));
    const tampered = await refusal(update.download());
    await environment.files.writeFile(blob, original);

    // cancel after bytes arrive and require the next attempt to download successfully
    const interrupted = new AbortController();
    await expect(
        update.download({
            signal: interrupted.signal,
            onProgress: () => interrupted.abort(new Error("interrupted download")),
        }),
    ).rejects.toThrow(new Error("interrupted download"));
    expect(await updater.current()).toBeUndefined();
    expect(await updater.staged()).toBeUndefined();

    // continue the interrupted download and compare the complete download progress
    const progress: { received: number; total: number }[] = [];
    const download = await update.download({
        onProgress: (value) => progress.push(value),
    });
    const length = download.manifest.files.reduce((sum, file) => sum + file.size, 0);

    // fetch a downloaded file changed on disk again by its digest, staging the signed bytes
    await environment.files.writeTextFile(join(download.directory, "Destack/desktop"), "changed");
    const staged = await updater.stage(download);
    expect({
        tampered,
        progress: progress.at(-1),
        desktop: await environment.files.readTextFile(join(staged.directory, "Destack/desktop")),
        staged: await updater.staged(),
        current: await updater.current(),
        isDownloadKept: await environment.files.exists(download.directory),
    }).toEqual({
        tampered: [
            "INTERNAL_SERVER_ERROR",
            "VERIFICATION_BROKEN",
            "could not verify blob 'Destack/desktop': its digest does not match",
        ],
        progress: { received: length, total: length },
        desktop,
        staged,
        current: undefined,
        isDownloadKept: false,
    });
});

test("retain rotated trust", async () => {
    // retain the original timestamp before the repository rotates
    await using repository = await TestUpdate.open(
        fixture,
        rootKeys,
        "2026.9.1",
        TestUpdate.world(),
    );
    const { options, target, source } = repository;

    const firstTimestamp = await repository.environment.files.readTextFile(
        join(repository.path, "metadata/timestamp.json"),
    );

    // persist initial trust before rotating the repository
    {
        await using updater = await Updater.open(options);
        expect((await updater.check())?.release).toEqual(new Release("2026.9.1", target));
    }

    // rotate both offline and online signing roles
    repository.keys = {
        targets: await SigningKey.generate("ed25519", repository.environment.crypto),
        snapshot: await SigningKey.generate("ed25519", repository.environment.crypto),
        timestamp: await SigningKey.generate("ed25519", repository.environment.crypto),
    };
    const replacement = await Promise.all(
        Array.from({ length: 3 }, () =>
            SigningKey.generate("ed25519", repository.environment.crypto),
        ),
    );
    repository.root = TrustedRoot.create(
        2,
        replacement.map((key) => key.public),
        {
            targets: repository.keys.targets.public,
            snapshot: repository.keys.snapshot.public,
            timestamp: repository.keys.timestamp.public,
        },
        new Date(repository.environment.clock.now() + 365 * 86_400_000).toISOString(),
        repository.environment,
    );
    for (const key of [...rootKeys.slice(0, 2), ...replacement.slice(0, 2)]) {
        await key.sign(repository.root);
    }
    await ReleaseRepository.create(
        repository.path,
        2,
        repository.root,
        repository.keys,
        [
            {
                kind: "release",
                target,
                version: "2026.9.1",
                commit: COMMIT,
                directory: source,
                formats: { database: { current: 3, oldest: 3 } },
            },
        ],
        repository.environment,
    );

    // retain rotated trust across independent updater sessions
    {
        await using updater = await Updater.open(options);
        expect((await updater.check())?.release).toEqual(new Release("2026.9.1", target));
    }

    // reject signed expired metadata without selecting or staging another release
    const timestampPath = join(repository.path, "metadata/timestamp.json");
    const timestamp = new Metadata(
        Timestamp.fromJSON({
            ...Metadata.fromJSON(
                MetadataKind.Timestamp,
                parseObject(await repository.environment.files.readTextFile(timestampPath)),
            ).signed.toJSON(),
            version: 3,
            expires: "2000-01-01T00:00:00Z",
        }),
    );
    await repository.keys.timestamp.sign(timestamp);
    await repository.environment.files.writeFile(
        timestampPath,
        ReleaseRepository.encode(timestamp),
    );
    {
        await using updater = await Updater.open(options);
        await expect(updater.check()).rejects.toThrow("Final timestamp.json is expired");
        expect(await updater.current()).toBeUndefined();
    }

    // a valid signature must not permit rollback of persisted metadata
    const rollback = new Metadata(
        Metadata.fromJSON(MetadataKind.Timestamp, parseObject(firstTimestamp)).signed,
    );
    await repository.keys.timestamp.sign(rollback);
    await repository.environment.files.writeFile(timestampPath, ReleaseRepository.encode(rollback));
    {
        await using updater = await Updater.open(options);
        await expect(updater.check()).rejects.toThrow(
            "New timestamp version 1 is less than current version 2",
        );
        expect(await updater.current()).toBeUndefined();
        expect(await updater.staged()).toBeUndefined();
    }
});

test("preserve the installed release", async () => {
    // open an independent signed repository and installation
    await using repository = await TestUpdate.open(
        fixture,
        rootKeys,
        "2026.9.1",
        TestUpdate.world(),
    );
    const { options, target, source } = repository;
    let installed: Awaited<ReturnType<Updater["activate"]>>;

    // establish an active release before publishing inconsistent replacements
    {
        await using updater = await Updater.open(options);
        const update = await checkUpdate(updater);
        installed = await updater.activate(await updater.stage(await update.download()));
    }

    // a signed release with the wrong executable version must leave the installation unchanged
    await ReleaseRepository.create(
        repository.path,
        3,
        repository.root,
        repository.keys,
        [
            {
                kind: "release",
                target,
                version: "2026.9.2",
                commit: COMMIT,
                directory: source,
                formats: { database: { current: 3, oldest: 3 } },
            },
        ],
        repository.environment,
    );
    {
        await using updater = await Updater.open(options);
        const update = await checkUpdate(updater);
        const download = await update.download();
        expect(await refusal(updater.stage(download))).toEqual([
            "INTERNAL_SERVER_ERROR",
            "VERIFICATION_BROKEN",
            "could not verify the downloaded CLI: its version does not match the signed release",
        ]);
        expect(await updater.current()).toEqual(installed);
        expect(await updater.staged()).toBeUndefined();
    }

    // reject changed bytes published under the installed version across sessions
    await repository.environment.files.writeTextFile(
        join(source, "Destack/changed"),
        "changed release contents",
    );
    await ReleaseRepository.create(
        repository.path,
        4,
        repository.root,
        repository.keys,
        [
            {
                kind: "release",
                target,
                version: "2026.9.1",
                commit: COMMIT,
                directory: source,
                formats: { database: { current: 3, oldest: 3 } },
            },
        ],
        repository.environment,
    );
    {
        await using updater = await Updater.open(options);
        expect(await refusal(updater.check())).toEqual([
            "CONFLICT",
            "RELEASE_CONFLICT",
            "cannot update: the published release changed",
        ]);
        expect(await updater.current()).toEqual(installed);
        expect(await updater.staged()).toBeUndefined();
    }

    // refuse a correctly signed dev build in the feed
    await ReleaseRepository.create(
        repository.path,
        5,
        repository.root,
        repository.keys,
        [
            {
                kind: "release",
                target,
                version: "2026.9.3-dev",
                commit: COMMIT,
                directory: source,
                formats: { database: { current: 3, oldest: 3 } },
            },
        ],
        repository.environment,
    );
    {
        await using updater = await Updater.open(options);
        expect(await refusal(updater.check())).toEqual([
            "INTERNAL_SERVER_ERROR",
            "RELEASE_BROKEN",
            "could not use a dev build from the feed",
        ]);
        expect(await updater.current()).toEqual(installed);
        expect(await updater.staged()).toBeUndefined();
    }
});

/** Publish a version whose command reports it, as a revision of the feed. */
async function publish(repository: TestUpdate, revision: number, version: string): Promise<void> {
    // write the command, and a file that changes with each version
    const { environment, source, target } = repository;
    const report = JSON.stringify({ version });
    const command = `#!/bin/sh\nprintf '%s\\n' '${report}'\n`;
    await environment.files.writeTextFile(join(source, "bin", COMMAND), command, { mode: 0o755 });
    await environment.files.writeTextFile(join(source, "Destack/desktop"), version);

    // publish it over the release before
    await ReleaseRepository.create(
        repository.path,
        revision,
        repository.root,
        repository.keys,
        [
            {
                kind: "release",
                target,
                version,
                commit: COMMIT,
                directory: source,
                formats: { database: { current: 3, oldest: 3 } },
            },
        ],
        environment,
    );
}

/** Stage and activate the latest release in one session, as the running release. */
async function advance({ options, target }: TestUpdate, running?: string): Promise<void> {
    await using updater = await Updater.open({
        ...options,
        ...(running === undefined ? {} : { current: new Release(running, target) }),
    });
    await updater.activate(await updater.stage(await (await checkUpdate(updater)).download()));
}

/** List the versions an installation keeps, and the directories below its downloads. */
async function kept({ options, environment, target }: TestUpdate): Promise<string[][]> {
    const list = async (path: string) =>
        (await environment.files.readDirectory(join(options.directory, path)))
            .filter((entry) => entry.kind === "directory")
            .map((entry) => entry.name.replace(`-${target}`, ""))
            .toSorted();

    return [await list("versions"), await list("update/downloads")];
}

test.skipIf(testHost().host.os === "win32")("keep one earlier version", async () => {
    // install a release, and leave what earlier updaters left beside a file of the person
    await using repository = await TestUpdate.open(
        fixture,
        rootKeys,
        "2026.9.1",
        TestUpdate.world(),
    );
    const { options, environment, target } = repository;
    const { files } = environment;
    await advance(repository);
    const left = ["versions/.install-left", `versions/2026.8.1-${target}`, "update/downloads/left"];
    for (const path of left) {
        await files.mkdir(join(options.directory, path));
        await files.writeTextFile(join(options.directory, path, "file"), "left");
    }
    const beside = join(repository.directory, "beside");
    await files.writeTextFile(beside, "mine");

    // update three times, reading what lies there after each
    const after: string[][][] = [];
    for (const [revision, version] of [
        [2, "2026.9.2"],
        [3, "2026.9.3"],
        [4, "2026.9.4"],
    ] as const) {
        await publish(repository, revision, version);
        await advance(repository);
        after.push(await kept(repository));
    }

    expect({ after, beside: await files.readTextFile(beside) }).toEqual({
        after: [
            [["2026.9.1", "2026.9.2"], []],
            [["2026.9.2", "2026.9.3"], []],
            [["2026.9.3", "2026.9.4"], []],
        ],
        beside: "mine",
    });
});

test.skipIf(testHost().host.os === "win32")("keep the running version", async () => {
    // update twice while the machine still runs the first version
    await using repository = await TestUpdate.open(
        fixture,
        rootKeys,
        "2026.9.1",
        TestUpdate.world(),
    );
    await advance(repository);
    await publish(repository, 2, "2026.9.2");
    await advance(repository, "2026.9.1");
    await publish(repository, 3, "2026.9.3");
    await advance(repository, "2026.9.1");

    // remove it once the machine runs the last one
    const running = await kept(repository);
    await publish(repository, 4, "2026.9.4");
    await advance(repository, "2026.9.3");
    expect([running, await kept(repository)]).toEqual([
        [["2026.9.1", "2026.9.2", "2026.9.3"], []],
        [["2026.9.3", "2026.9.4"], []],
    ]);
});

test.skipIf(testHost().host.os === "win32")("update again after a broken one", async () => {
    // install a release, and stage the next
    await using repository = await TestUpdate.open(
        fixture,
        rootKeys,
        "2026.9.1",
        TestUpdate.world(),
    );
    const { options, environment } = repository;
    await advance(repository);
    await publish(repository, 2, "2026.9.2");
    await using updater = await Updater.open(options);
    const staged = await updater.stage(await (await checkUpdate(updater)).download());

    // change a staged file, which activation refuses, keeping the installed release
    await environment.files.writeTextFile(join(staged.directory, "Destack/desktop"), "changed");
    const refused = await refusal(updater.activate(staged));
    const broken = [await kept(repository), (await updater.current())?.release.version];

    // break a download off, then stage and activate the release from the start
    const interrupted = new AbortController();
    const release = await checkUpdate(updater);
    await expect(
        release.download({
            signal: interrupted.signal,
            onProgress: () => interrupted.abort(new Error("interrupted download")),
        }),
    ).rejects.toThrow(new Error("interrupted download"));
    await updater.activate(await updater.stage(await release.download()));
    expect({
        refused,
        broken,
        staged: await updater.staged(),
        kept: await kept(repository),
    }).toEqual({
        refused: [
            "INTERNAL_SERVER_ERROR",
            "VERIFICATION_BROKEN",
            "cannot activate the release: its files changed after staging, so update again",
        ],
        broken: [[["2026.9.1"], []], "2026.9.1"],
        staged: undefined,
        kept: [["2026.9.1", "2026.9.2"], []],
    });
});

/** Compress a text with gzip, as the feed stores a blob. */
async function gzip(text: string): Promise<Uint8Array<ArrayBuffer>> {
    const { compression } = testHost();
    const stream = Pipe.through(new Blob([text]).stream(), compression.compress("gzip"));

    return await new Response(stream).bytes();
}
