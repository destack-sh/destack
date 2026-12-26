import { type Environment, type FileLock, FileSystemError } from "@destack/environment";
import { Digest, schema, Uuid } from "@destack/schema";
import { UpdateError } from "../error/error.ts";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { type Manifest, RECEIPT } from "../manifest/manifest.ts";
import type { Download } from "../repository/repository.ts";
import { Release } from "../release/release.ts";
import { installApplication } from "../apple/install.ts";

/** The mode of a device's private directories: the owner's alone. */
export const PRIVATE_DIRECTORY_MODE = 0o700;

/** The mode of a device's private files: the owner's alone. */
const PRIVATE_FILE_MODE = 0o600;

/** The persisted record of the current release, read without a later release's fields. */
const CurrentRecord = schema
    .object({
        /** The calendar version. */
        version: schema.string(),
        /** The operating system and architecture. */
        target: schema.string(),
        /** The archive digest. */
        sha256: Digest,
    })
    .strip();

/** The persisted record of a staged release. */
const StagedRecord = CurrentRecord.extend({
    /** The archive digest installed before staging, when present. */
    previous: Digest.exactOptional(),
});

/** The persisted intent to activate a staged release. */
const ActivationRecord = CurrentRecord.extend({
    /** The absolute native application destination, for macOS releases. */
    application: schema.string().exactOptional(),
    /** The native application bundle identifier, for macOS releases. */
    applicationIdentifier: schema.string().exactOptional(),
});

/** The receipt in a verified distribution directory, read without a later release's fields. */
const Receipt = schema
    .object({
        /** The archive digest the distribution was extracted from. */
        sha256: Digest,
    })
    .strip();

/** A complete distribution selected by an atomic installation record. */
export interface InstalledRelease {
    /** Installed calendar release. */
    release: Release;
    /** Immutable archive digest. */
    sha256: string;
    /** Absolute distribution directory. */
    directory: string;
}

/** A verified distribution prepared for activation. */
export interface StagedRelease extends InstalledRelease {
    /** Installed release observed before staging, when present. */
    previous?: string;
}

/** Versioned application files kept separately from user spaces and databases. */
export class Installer {
    /** Directory containing release versions and the current installation record. */
    readonly directory: string;
    /** The files and randomness the installation is kept with. */
    readonly environment: Environment<"files" | "process">;

    /** Select the installation managed by the local host, kept through an environment's files. */
    constructor(directory: string, environment: Environment<"files" | "process">) {
        this.directory = resolve(directory);
        this.environment = environment;
    }

    /** Take the installation lock beside the directory, refusing a concurrent installation. */
    async lock(): Promise<FileLock> {
        // create the private parent directory and take the lock file beside the directory
        const { files } = this.environment;
        await files.mkdir(dirname(this.directory), {
            recursive: true,
            mode: PRIVATE_DIRECTORY_MODE,
        });
        const lock = await files.tryLock(`${this.directory}.lock`, "exclusive");
        if (!lock) {
            throw UpdateError.of(
                "UPDATE_CONFLICT",
                "cannot install: another Destack installation operation is running",
            );
        }

        return lock;
    }

    /** Retain a staged release across updater sessions. */
    async remember(staged: StagedRelease): Promise<void> {
        // write the staged record atomically
        const record = {
            version: staged.release.version,
            target: staged.release.target,
            sha256: staged.sha256,
            previous: staged.previous,
        };
        await this.#replace("staged.json", JSON.stringify(record));
    }

    /** Read the distribution waiting for an explicit restart. */
    async staged(): Promise<StagedRelease | undefined> {
        // read the staged release record, absent when none is staged
        const source = await this.#read("staged.json");
        if (source === undefined) {
            return undefined;
        }

        // validate persisted identifiers before constructing installation paths
        const record = StagedRecord.safeParse(JSON.parse(source));
        if (!record.success) {
            throw UpdateError.of("RECORD_BROKEN", "staged release record does not parse");
        }
        const { version, target, ...digests } = record.data;
        const release = new Release(version, target);

        return { release, ...digests, directory: this.path(release) };
    }

    /** Read the current release without modifying application files. */
    async current(): Promise<InstalledRelease | undefined> {
        // read the current release record, absent before installation
        const source = await this.#read("current.json");
        if (source === undefined) {
            return undefined;
        }

        // validate the persisted release before constructing its path
        const record = CurrentRecord.safeParse(JSON.parse(source));
        if (!record.success) {
            throw UpdateError.of("RECORD_BROKEN", "installed release record does not parse");
        }
        const release = new Release(record.data.version, record.data.target);

        return { release, sha256: record.data.sha256, directory: this.path(release) };
    }

    /** Check a download's executables, then keep it as a version before activation. */
    async stage(
        download: Download,
        check: (directory: string) => Promise<void>,
    ): Promise<InstalledRelease> {
        // reject downgrades and reuse only an identical authenticated release
        const current = await this.current();
        if (current && current.release.target !== download.release.target) {
            throw UpdateError.of(
                "PLATFORM_BLOCKED",
                "cannot install: the installed platform cannot change",
            );
        }
        if (current && download.release.compare(current.release) < 0) {
            throw UpdateError.of(
                "RELEASE_BLOCKED",
                "cannot install: the release is older than the installed one",
            );
        }
        if (current && download.release.compare(current.release) === 0) {
            if (current.sha256 !== download.sha256) {
                throw UpdateError.of(
                    "RELEASE_CONFLICT",
                    "cannot install: the published release changed",
                );
            }
            await check(current.directory);
            return current;
        }

        // keep the release that an earlier session staged
        const { files } = this.environment;
        const directory = this.path(download.release);
        const installed = { release: download.release, sha256: download.sha256, directory };
        if (await files.exists(directory)) {
            if ((await this.#receipt(directory)) !== download.sha256) {
                throw UpdateError.of(
                    "VERIFICATION_BROKEN",
                    "could not verify the installed release directory: it has different content",
                );
            }
            await check(directory);

            return installed;
        }

        // check the download, then move it beside the active version with its receipt
        await check(download.directory);
        await files.mkdir(dirname(directory), { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
        const receipt = JSON.stringify({ sha256: download.sha256 });
        await files.writeTextFile(join(download.directory, RECEIPT), receipt, {
            mode: PRIVATE_FILE_MODE,
        });
        await files.rename(download.directory, directory);

        return installed;
    }

    /** Verify a staged release's files where they lie, removing a release whose files changed. */
    async verify(staged: InstalledRelease, manifest: Manifest): Promise<void> {
        // compare its files with the signed manifest
        if (await manifest.isAt(staged.directory, this.environment)) {
            return;
        }

        // remove a changed one, for the next update to stage again, unless it is the installed one
        if ((await this.current())?.directory !== staged.directory) {
            const { files } = this.environment;
            await files.remove(join(this.directory, "staged.json"), { force: true });
            await files.remove(staged.directory, { recursive: true });
        }
        throw UpdateError.of(
            "VERIFICATION_BROKEN",
            "cannot activate the release: its files changed after staging, so update again",
        );
    }

    /** Remove every version but some, with what an interrupted staging left. */
    async prune(releases: readonly Release[]): Promise<void> {
        // remove each entry of no release given
        const { files } = this.environment;
        const names = new Set(releases.map(({ directory }) => directory));
        const versions = join(this.directory, "versions");
        for (const entry of await files.readDirectory(versions)) {
            if (!names.has(entry.name)) {
                await files.remove(join(versions, entry.name), { recursive: true });
            }
        }
    }

    /** Record activation before replacing application files so interrupted updates can resume. */
    async activate(
        installed: InstalledRelease,
        application?: string,
        applicationIdentifier?: string,
    ): Promise<void> {
        // reject stale activation before recording its intent
        await this.checkActivation(installed.release, installed.sha256);

        // require a destination for native macOS bundles
        const isMac = installed.release.target.endsWith("apple-darwin");
        const isIdentified = applicationIdentifier !== undefined && applicationIdentifier !== "";
        if (isMac !== (application !== undefined) || (isMac && !isIdentified)) {
            throw UpdateError.of(
                "OPTIONS_INVALID",
                "macOS release option set is invalid: must have an application destination and identifier",
            );
        }

        // persist the intended release before changing either active location
        const record = {
            version: installed.release.version,
            target: installed.release.target,
            sha256: installed.sha256,
            application,
            applicationIdentifier,
        };
        await this.#replace("activate.json", JSON.stringify(record));
        try {
            await this.recover();
        } catch (error) {
            throw UpdateError.of(
                "ACTIVATION_BROKEN",
                "activation did not finish; retry `destack self activate` before restarting applications",
                { cause: error },
            );
        }
    }

    /** Complete a recorded activation after affected processes have stopped. */
    async recover(): Promise<void> {
        // read only activations that were committed to the installation directory
        const { files } = this.environment;
        const source = await this.#read("activate.json");
        if (source === undefined) {
            return;
        }

        // verify the staged receipt before replacing the native application
        const parsed = ActivationRecord.safeParse(JSON.parse(source));
        if (!parsed.success) {
            throw UpdateError.of("RECORD_BROKEN", "activation record does not parse");
        }
        const record = parsed.data;
        const release = new Release(record.version, record.target);
        const directory = this.path(release);
        if ((await this.#receipt(directory)) !== record.sha256) {
            throw UpdateError.of(
                "VERIFICATION_BROKEN",
                "could not verify the activation receipt: it does not match the staged release",
            );
        }
        await this.checkActivation(release, record.sha256);
        if (release.target.endsWith("apple-darwin")) {
            const { application, applicationIdentifier } = record;
            if (
                application === undefined ||
                !isAbsolute(application) ||
                applicationIdentifier === undefined ||
                applicationIdentifier === ""
            ) {
                throw UpdateError.of(
                    "RECORD_BROKEN",
                    "missing absolute application destination or identifier",
                );
            }
            await installApplication(
                join(directory, "Destack.app"),
                application,
                applicationIdentifier,
                this.environment,
            );
        }

        // select the release only after platform installation succeeds
        const current =
            JSON.stringify({
                version: release.version,
                target: release.target,
                sha256: record.sha256,
            }) + "\n";
        await this.#replace("current.json", current);
        await files.remove(join(this.directory, "staged.json"), { force: true });
        await files.remove(join(this.directory, "activate.json"));
    }

    /** Read the archive digest in a distribution's receipt, absent for a broken receipt. */
    async #receipt(directory: string): Promise<Digest | undefined> {
        // read the receipt, which staging wrote
        const text = await this.environment.files.readTextFile(join(directory, RECEIPT));

        // take a cut file as a broken receipt
        try {
            return Receipt.safeParse(JSON.parse(text)).data?.sha256;
        } catch {
            return undefined;
        }
    }

    /** Read a record of the installation directory, absent when none was published. */
    async #read(name: string): Promise<string | undefined> {
        const { files } = this.environment;

        return await files.readTextFile(join(this.directory, name)).catch(FileSystemError.absent);
    }

    /** Replace a record of the installation directory whole, written aside and renamed in. */
    async #replace(name: string, text: string): Promise<void> {
        // write it under a fresh name, then rename it into place
        const { files, random } = this.environment;
        const pending = join(this.directory, `${name}.${Uuid.v4(random)}`);
        await files.writeTextFile(pending, text, { createNew: true, mode: PRIVATE_FILE_MODE });
        await files.rename(pending, join(this.directory, name));
    }

    /** Resolve a validated release beneath the installation directory. */
    private path(release: Release): string {
        return join(this.directory, "versions", release.directory);
    }

    /** Reject activation that would replace a newer or different installed release. */
    private async checkActivation(release: Release, sha256: string): Promise<void> {
        const current = await this.current();
        if (
            current &&
            (current.release.target !== release.target || current.release.compare(release) > 0)
        ) {
            throw UpdateError.of(
                "RELEASE_BLOCKED",
                "cannot activate the release: older or incompatible",
            );
        }
        if (current && current.release.compare(release) === 0 && current.sha256 !== sha256) {
            throw UpdateError.of(
                "RELEASE_CONFLICT",
                "cannot install: the published release changed",
            );
        }
    }
}
