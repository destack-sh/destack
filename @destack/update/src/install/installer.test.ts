import { testSimulation } from "@destack/object/test";
import { expect, test, refusal } from "@destack/test";
import { join } from "node:path";
import type { Environment } from "@destack/environment";
import { Installer } from "./installer.ts";
import { Manifest } from "../manifest/manifest.ts";
import type { Download } from "../repository/repository.ts";
import { Release } from "../release/release.ts";
import { Digest } from "@destack/schema";

test("recover interrupted activation", async () => {
    const world = testSimulation().environment("test");
    const directory = await world.files.makeTemporaryDirectory("destack-activation-");
    try {
        // lay out two distributions
        const source = join(directory, "source");
        await world.files.mkdir(source);
        const installer = new Installer(join(directory, "installation"), world);
        const installed = [];
        for (const version of ["2026.9.0", "2026.9.1"]) {
            const files = join(source, version);
            await world.files.mkdir(files);
            await world.files.writeTextFile(join(files, "version"), version);
            const release = new Release(version, "x86_64-unknown-linux-gnu");
            installed.push(
                await installer.stage(await downloaded(release, files, world), async (path) => {
                    expect(await world.files.readTextFile(join(path, "version"))).toBe(version);
                }),
            );
        }

        // interrupt the second activation after persisting its intent
        const [first, second] = installed;
        if (first === undefined || second === undefined) {
            throw new Error("expected two staged distributions");
        }
        await installer.activate(first);
        await world.files.writeTextFile(
            join(installer.directory, "activate.json"),
            JSON.stringify({
                version: second.release.version,
                target: second.release.target,
                sha256: second.sha256,
            }),
        );
        expect(await installer.current()).toEqual(first);
        await installer.recover();

        // require a complete selection and preserve the previous distribution
        expect(await installer.current()).toEqual(second);
        expect(
            (await world.files.readDirectory(join(installer.directory, "versions"))).map(
                (entry) => entry.name,
            ),
        ).toEqual([first.release.directory, second.release.directory]);
        expect(await world.files.exists(join(installer.directory, "activate.json"))).toBe(false);
        await installer.recover();
        expect(await installer.current()).toEqual(second);

        // reject an obsolete journal without changing the selected release
        await world.files.writeTextFile(
            join(installer.directory, "activate.json"),
            JSON.stringify({
                version: first.release.version,
                target: first.release.target,
                sha256: first.sha256,
            }),
        );
        expect(await refusal(installer.recover())).toEqual([
            "PRECONDITION_FAILED",
            "RELEASE_BLOCKED",
            "cannot activate the release: older or incompatible",
        ]);
        expect(await installer.current()).toEqual(second);
    } finally {
        await world.files.remove(directory, { recursive: true });
    }
});

test("read records with later fields and refuse cut ones", async () => {
    const world = testSimulation().environment("test");
    const directory = await world.files.makeTemporaryDirectory("destack-records-");
    try {
        // stage and activate a release
        const source = join(directory, "source");
        await world.files.mkdir(source);
        await world.files.writeTextFile(join(source, "version"), "2026.9.0");
        const installer = new Installer(join(directory, "installation"), world);
        const release = new Release("2026.9.0", "x86_64-unknown-linux-gnu");
        const download = await downloaded(release, source, world);
        const installed = await installer.stage(download, async () => {});
        await installer.remember(installed);
        const { sha256 } = download;
        const record = { version: release.version, target: release.target, sha256, later: 1 };

        // add a field to each record
        const text = JSON.stringify(record);
        await world.files.writeTextFile(join(installed.directory, "receipt.json"), text);
        await world.files.writeTextFile(join(installer.directory, "staged.json"), text);
        await world.files.writeTextFile(join(installer.directory, "activate.json"), text);

        // read them, stage the release again and finish its activation
        const staged = [await installer.staged(), await installer.stage(download, async () => {})];
        await installer.recover();
        await world.files.writeTextFile(join(installer.directory, "current.json"), text);
        expect([...staged, await installer.current()]).toEqual([installed, installed, installed]);

        // refuse to activate and to stage over a cut receipt
        await world.files.writeTextFile(join(installed.directory, "receipt.json"), "{");
        await world.files.writeTextFile(join(installer.directory, "activate.json"), text);
        await world.files.remove(join(installer.directory, "current.json"));
        const stage = installer.stage(download, async () => {});
        expect([await refusal(stage), await refusal(installer.recover())]).toEqual([
            [
                "INTERNAL_SERVER_ERROR",
                "VERIFICATION_BROKEN",
                "could not verify the installed release directory: it has different content",
            ],
            [
                "INTERNAL_SERVER_ERROR",
                "VERIFICATION_BROKEN",
                "could not verify the activation receipt: it does not match the staged release",
            ],
        ]);
    } finally {
        await world.files.remove(directory, { recursive: true });
    }
});

test("refuse invalid Mac activations", async () => {
    // stage a Mac release in a world on a Mac
    const world = testSimulation().environment("test");
    const directory = await world.files.makeTemporaryDirectory("destack-mac-activation-");
    try {
        const source = join(directory, "source");
        await world.files.mkdir(join(source, "Destack.app"), { recursive: true });
        await world.files.writeTextFile(join(source, "Destack.app", "Info.plist"), "plist");
        const installer = new Installer(join(directory, "installation"), world);
        const release = new Release("2026.9.1", "aarch64-apple-darwin");
        const download = await downloaded(release, source, world);
        const { sha256 } = download;
        const staged = await installer.stage(download, async () => {});

        // refuse activating it without a destination or an identifier
        const refused = [
            await refusal(installer.activate(staged)),
            await refusal(installer.activate(staged, "/Applications/Destack.app")),
        ];

        // refuse recovering a recorded activation with a relative destination
        const record = { version: release.version, target: release.target, sha256 };
        await world.files.writeTextFile(
            join(installer.directory, "activate.json"),
            JSON.stringify({ ...record, application: "Destack.app", applicationIdentifier: "app" }),
        );
        refused.push(await refusal(installer.recover()));
        expect(refused).toEqual([
            [
                "BAD_REQUEST",
                "OPTIONS_INVALID",
                "macOS release option set is invalid: must have an application destination and identifier",
            ],
            [
                "BAD_REQUEST",
                "OPTIONS_INVALID",
                "macOS release option set is invalid: must have an application destination and identifier",
            ],
            [
                "INTERNAL_SERVER_ERROR",
                "RECORD_BROKEN",
                "missing absolute application destination or identifier",
            ],
        ]);
    } finally {
        await world.files.remove(directory, { recursive: true });
    }
});

test("roll back to the previous release and refuse incompatible formats", async () => {
    // stage and activate two sequential Linux releases
    const world = testSimulation().environment("test");
    const directory = await world.files.makeTemporaryDirectory("destack-rollback-");
    try {
        const installer = new Installer(join(directory, "installation"), world);
        const install = async (
            version: string,
            body: string,
            formats?: Readonly<
                Record<string, { readonly current: number; readonly oldest: number }>
            >,
        ) => {
            const source = join(directory, `source-${version}`);
            await world.files.mkdir(join(source, "bin"), { recursive: true });
            await world.files.writeTextFile(join(source, "bin", "destack"), body);
            const release = new Release(version, "aarch64-unknown-linux-gnu");
            const download = await downloaded(release, source, world, formats);
            const staged = await installer.stage(download, async () => {});
            await installer.activate(staged);

            return staged;
        };
        const baseFormats = { database: { current: 3, oldest: 3 } };
        const readCurrentLink = () => world.files.readLink(join(installer.directory, "current"));
        const first = await install("2026.12.1", "v1", baseFormats);
        const linkAfterInstall = await readCurrentLink();
        const currentMode =
            (await world.files.stat(join(installer.directory, "current.json"))).mode & 0o777;

        // refuse rollback when no previous release is recorded
        const none = await refusal(installer.rollback());
        const second = await install("2026.12.2", "v2", baseFormats);
        const linkAfterUpdate = await readCurrentLink();

        // simulate a crash after current.json was written before activate.json was removed
        await world.files.writeTextFile(
            join(installer.directory, "activate.json"),
            JSON.stringify({
                version: second.release.version,
                target: second.release.target,
                sha256: second.sha256,
            }),
        );
        await installer.recover();
        const preservedPrevious = await installer.previous();
        const linkAfterCrash = await readCurrentLink();

        // roll back cleanly when formats match, then refuse a second rollback
        const restored = await installer.rollback();
        const after = await installer.current();
        const linkAfterRollback = await readCurrentLink();
        const repeated = await refusal(installer.rollback());

        // refuse rollback when the current release has no recorded formats
        await install("2026.12.3", "v3");
        const missingFormats = await refusal(installer.rollback());

        expect({
            none,
            currentMode,
            preservedPrevious,
            restored,
            after,
            repeated,
            missingFormats,
            links: {
                install: linkAfterInstall,
                update: linkAfterUpdate,
                crash: linkAfterCrash,
                rollback: linkAfterRollback,
            },
        }).toEqual({
            none: [
                "PRECONDITION_FAILED",
                "RELEASE_BLOCKED",
                "cannot roll back: no previous release is recorded",
            ],
            currentMode: 0o644,
            preservedPrevious: first,
            restored: first,
            after: first,
            repeated: [
                "PRECONDITION_FAILED",
                "RELEASE_BLOCKED",
                "cannot roll back: no previous release is recorded",
            ],
            missingFormats: [
                "PRECONDITION_FAILED",
                "RELEASE_BLOCKED",
                "cannot roll back to '2026.12.1': current release '2026.12.3' has no recorded formats",
            ],
            links: {
                install: join("versions", first.release.directory),
                update: join("versions", second.release.directory),
                crash: join("versions", second.release.directory),
                rollback: join("versions", first.release.directory),
            },
        });
    } finally {
        await world.files.remove(directory, { recursive: true });
    }
});

/** Describe a directory's files as a release's download, named by its manifest's digest. */
async function downloaded(
    release: Release,
    directory: string,
    environment: Environment<"files">,
    formats?: Readonly<Record<string, { readonly current: number; readonly oldest: number }>>,
): Promise<Download> {
    const manifest = await Manifest.read(directory, environment, formats);
    const sha256 = await Digest.of(manifest.encode(), environment.crypto);

    return { release, manifest, blobs: new URL("http://127.0.0.1/blobs/"), directory, sha256 };
}
