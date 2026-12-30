import type { Environment, FileLock } from "@destack/environment";
import { UpdateError } from "../error/error.ts";
import { isAbsolute, join } from "node:path";
import { type InstalledRelease, Installer, type StagedRelease } from "../install/installer.ts";
import { Release, type Target } from "../release/release.ts";
import { type Download, UpdateRepository } from "../repository/repository.ts";
import { Update } from "./update.ts";
import { schema } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";

/** Maximum time allowed for a staged executable to report its version, in milliseconds. */
const VERIFY_TIMEOUT_MILLISECONDS = 60_000;

/** The version report a staged executable prints in update check mode. */
const VersionReport = schema.looseObject({
    /** The calendar version of the executable. */
    version: schema.string(),
});

/** A locked update session for one installed Destack distribution. */
export class Updater implements AsyncDisposable {
    /** Distribution files and activation records. */
    readonly installer: Installer;
    /** Verified update repository. */
    readonly repository: UpdateRepository;
    /** Exclusive metadata and installation lock. */
    readonly lock: FileLock;
    /** Platform and application selected by the caller. */
    private readonly options: UpdaterOptions;
    /** Whether this session has released its lock. */
    private isClosed = false;
    /** Whether an operation is accessing metadata or installation files. */
    private operation: PromiseWithResolvers<void> | undefined;
    /** The update's spans, durations and log records. */
    readonly #scope: TelemetryScope;

    /** Construct an updater after acquiring its installation lock. */
    private constructor(options: UpdaterOptions, lock: FileLock, repository: UpdateRepository) {
        // retain the options, lock and repository
        this.options = { ...options };
        this.lock = lock;
        this.repository = repository;
        this.installer = new Installer(options.directory, options.environment);
        this.#scope = TelemetryScope.of(import.meta.destack.package, options.environment.telemetry);
    }

    /** Lock the installation and open trusted metadata. */
    static async open(options: UpdaterOptions): Promise<Updater> {
        // reject inconsistent installation inputs before opening or recovering state
        if (!isAbsolute(options.directory)) {
            throw UpdateError.of(
                "OPTIONS_INVALID",
                "installation directory is invalid: must be absolute",
            );
        }
        const isMac = options.target.endsWith("apple-darwin");
        if (
            isMac !== (options.application !== undefined) ||
            (isMac &&
                (options.applicationIdentifier === undefined ||
                    options.applicationIdentifier === "")) ||
            (options.application !== undefined && !isAbsolute(options.application))
        ) {
            throw UpdateError.of(
                "OPTIONS_INVALID",
                "macOS release option set is invalid: must have an absolute application destination and identifier",
            );
        }
        if (options.current && options.current.target !== options.target) {
            throw UpdateError.of(
                "TARGET_BLOCKED",
                "cannot update: the running release does not match the installation target",
            );
        }

        // serialize trust updates and installation across CLI and desktop processes
        const { files } = options.environment;
        await files.mkdir(options.directory, { recursive: true, mode: 0o700 });
        const lock = await files.tryLock(`${options.directory}.lock`, "exclusive");
        if (!lock) {
            throw UpdateError.of(
                "UPDATE_CONFLICT",
                "cannot update: another Destack update is running",
            );
        }
        try {
            const repository = await UpdateRepository.open(
                join(options.directory, "update"),
                options.repository,
                options.root,
                options.environment,
            );
            const updater = new Updater(options, lock, repository);
            return updater;
        } catch (error) {
            await lock.close();
            throw error;
        }
    }

    /** Read the installed distribution. */
    async current(): Promise<InstalledRelease | undefined> {
        using operation = this.begin();

        return await this.installer.current();
    }

    /** Read a release prepared by an earlier update session. */
    async staged(): Promise<StagedRelease | undefined> {
        using operation = this.begin();

        return await this.installer.staged();
    }

    /** Check for a newer authenticated release, or a first installation. */
    check(): Promise<Update | undefined> {
        return this.#scope.span("destack.update.check", {}, () => this.#check());
    }

    /** Refresh the feed's metadata and compare its latest release with the installed one. */
    async #check(): Promise<Update | undefined> {
        // read the latest and installed releases on this target
        using operation = this.begin();
        const latest = await this.repository.latest(this.options.target);
        const installed = await this.installer.current();
        let current = installed?.release;
        if (current && current.target !== this.options.target) {
            throw UpdateError.of(
                "PLATFORM_BLOCKED",
                "cannot update: the installed platform cannot change",
            );
        }
        if (
            installed &&
            latest.compare(installed.release) === 0 &&
            this.repository.digest(latest) !== installed.sha256
        ) {
            throw UpdateError.of(
                "RELEASE_CONFLICT",
                "cannot update: the published release changed",
            );
        }

        // include a running distribution opened directly from a downloaded application
        if (this.options.current && (!current || this.options.current.compare(current) > 0)) {
            current = this.options.current;
        }
        if (current && latest.compare(current) < 0) {
            throw UpdateError.of(
                "RELEASE_BLOCKED",
                "cannot update: the published release is older than the installed version",
            );
        }

        return current && latest.compare(current) === 0
            ? undefined
            : new Update(latest, this.repository, installed?.directory, () => this.begin());
    }

    /** Verify and stage a downloaded distribution while the current release remains active. */
    stage(download: Download): Promise<StagedRelease> {
        const attributes = { "destack.update.version": download.release.version };

        return this.#scope.span("destack.update.stage", attributes, () => this.#stage(download));
    }

    /** Authenticate a download again, then stage and remember its verified release. */
    async #stage(download: Download): Promise<StagedRelease> {
        // require the downloaded release for this target
        using operation = this.begin();
        if (download.release.target !== this.options.target) {
            throw UpdateError.of(
                "TARGET_BLOCKED",
                "cannot update: the downloaded release does not match the installation target",
            );
        }
        if (this.options.current && download.release.compare(this.options.current) < 0) {
            throw UpdateError.of(
                "RELEASE_BLOCKED",
                "cannot stage the release: older than the running version",
            );
        }

        // authenticate the manifest again before checking out or executing its files
        const verified = await this.repository.download(download.release, [download.directory]);
        const previous = await this.installer.current();
        const installed = await this.installer.stage(verified, (directory) =>
            this.#verify(directory, verified.release),
        );
        const staged = {
            ...installed,
            ...(previous === undefined ? {} : { previous: previous.sha256 }),
        };
        await this.installer.remember(staged);

        // discard the downloaded copy, which the staged release now has
        await this.repository.discard(verified);

        return staged;
    }

    /** Activate a staged distribution after callers have stopped affected processes. */
    async activate(staged: StagedRelease): Promise<InstalledRelease> {
        // activate in a span, then log the release now installed
        const attributes = { "destack.update.version": staged.release.version };
        const installed = await this.#scope.span("destack.update.activate", attributes, () =>
            this.#activate(staged),
        );
        this.#scope.log.info("destack.update.activated", {
            ...attributes,
            "destack.update.target": installed.release.target,
        });

        return installed;
    }

    /** Check a staged release against the feed and the installation, then switch to it. */
    async #activate(staged: StagedRelease): Promise<InstalledRelease> {
        // refuse a release older than the running version
        using operation = this.begin();
        if (this.options.current && staged.release.compare(this.options.current) < 0) {
            throw UpdateError.of(
                "RELEASE_BLOCKED",
                "cannot activate the release: older than the running version",
            );
        }

        // refresh trust after staging may have waited outside an update session
        const latest = await this.repository.latest(this.options.target);
        if (
            latest.compare(staged.release) !== 0 ||
            latest.target !== staged.release.target ||
            this.repository.digest(latest) !== staged.sha256
        ) {
            throw UpdateError.of(
                "RELEASE_CONFLICT",
                "cannot activate the release: staged release not published",
            );
        }
        const current = await this.installer.current();
        if (current?.sha256 !== staged.previous && current?.sha256 !== staged.sha256) {
            throw UpdateError.of(
                "INSTALLATION_CONFLICT",
                "cannot activate the release: the installation changed after staging",
            );
        }

        // verify the staged files where they lie, then switch to them
        const { manifest } = await this.repository.manifest(latest);
        await this.installer.verify(staged, manifest);
        const { release, sha256, directory } = staged;
        const installed = { release, sha256, directory };
        await this.installer.activate(
            installed,
            this.options.application,
            this.options.applicationIdentifier,
        );
        await this.#clean([release, current?.release, this.options.current]);

        return installed;
    }

    /** Switch back to the previous release after verifying its receipt and manifest formats. */
    async rollback(): Promise<InstalledRelease> {
        using operation = this.begin();

        return await this.#scope.span("destack.update.rollback", {}, () =>
            this.installer.rollback(this.options.application, this.options.applicationIdentifier),
        );
    }

    /** Activate a staged release, restart `service`, wait for readiness, and roll back. */
    async deploy(
        staged: StagedRelease,
        service: {
            readonly restart: () => Promise<void>;
            readonly waitReady: () => Promise<void>;
            readonly restore?: () => Promise<void>;
        },
    ): Promise<{ readonly release: InstalledRelease; readonly warnings: readonly string[] }> {
        // check format raises, activate the release, restart, and roll back on any failure
        let changes: Awaited<ReturnType<Installer["formatChanges"]>> = [];
        let activated: InstalledRelease | undefined;
        try {
            const { manifest } = await this.repository.manifest(staged.release);
            changes = await this.installer.formatChanges(manifest);
            const warnings = changes.map(
                ({ name, from, to }) =>
                    `release ${staged.release.version} raises '${name}' from ${from ?? "none"} to ${to}: there is no way back`,
            );
            for (const warning of warnings) {
                this.options.environment.process.stderr.writeSync(`${warning}\n`);
            }
            activated = await this.activate(staged);
            await service.restart();
            await service.waitReady();

            return { release: activated, warnings };
        } catch (deployError) {
            // restore caller files if failure happened before activation
            if (activated === undefined) {
                await service.restore?.();
                throw deployError;
            }
            const detail = deployError instanceof Error ? deployError.message : String(deployError);
            if (changes.length > 0) {
                const raised = changes
                    .map(({ name, from, to }) => `${name} (${from ?? "none"} -> ${to})`)
                    .join(", ");
                throw UpdateError.of(
                    "UPDATE_CONFLICT",
                    `cannot deploy release '${activated.release.version}': failed (${detail}) and stays because it raised '${raised}'`,
                    { cause: deployError },
                );
            }
            let restored: InstalledRelease;
            try {
                restored = await this.rollback();
                await service.restore?.();
                await service.restart();
                await service.waitReady();
            } catch (rollbackError) {
                const rollbackDetail =
                    rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
                throw UpdateError.of(
                    "UPDATE_CONFLICT",
                    `cannot deploy release '${activated.release.version}': failed (${detail}) and stays (${rollbackDetail})`,
                    { cause: rollbackError },
                );
            }
            throw UpdateError.of(
                "UPDATE_CONFLICT",
                `cannot deploy release '${activated.release.version}': failed readiness and rolled back to '${restored.release.version}'`,
                { cause: deployError },
            );
        }
    }

    /** Remove the downloads and all but kept releases, preserving previous for rollback. */
    async #clean(releases: readonly (Release | undefined)[]): Promise<void> {
        try {
            await this.repository.clear();
            const previous = (await this.installer.previous())?.release;
            await this.installer.prune(
                [...releases, previous].filter((each) => each !== undefined),
            );
        } catch (error) {
            this.#scope.captureException(error);
        }
    }

    /** Run a staged release's executable to check its version, in a span. */
    #verify(directory: string, release: Release): Promise<void> {
        const attributes = { "destack.update.version": release.version };

        return this.#scope.span("destack.update.verify", attributes, () =>
            verifyRelease(directory, release, this.options.environment),
        );
    }

    /** Release the installation lock. */
    async [Symbol.asyncDispose](): Promise<void> {
        this.isClosed = true;
        await this.operation?.promise;
        await this.lock.close();
    }

    /** Serialize operations and retain the lock until in-progress work finishes. */
    private begin(): Disposable {
        if (this.isClosed) {
            throw UpdateError.of("SESSION_UNAVAILABLE", "update session is unavailable: closed");
        }
        if (this.operation) {
            throw UpdateError.of(
                "UPDATE_CONFLICT",
                "cannot update: an update operation is already running",
            );
        }
        const operation = Promise.withResolvers<void>();
        this.operation = operation;

        return {
            [Symbol.dispose]: () => {
                this.operation = undefined;
                operation.resolve();
            },
        };
    }
}

/** Inputs for one distribution's update session. */
export interface UpdaterOptions {
    /** Absolute directory containing versioned distributions and persisted trust. */
    directory: string;
    /** TUF repository containing metadata and targets. */
    repository: URL;
    /** Initial public root metadata bundled with the executable. */
    root: string;
    /** Platform of the distribution to install. */
    target: Target;
    /** Running release, including applications launched outside a managed installation. */
    current?: Release;
    /** Absolute macOS application destination. */
    application?: string;
    /** Expected macOS bundle identifier, required when an application destination is supplied. */
    applicationIdentifier?: string;
    /** The clock, network, files and processes the update runs on. */
    environment: Environment<"files" | "process">;
}

/** Check staged executable identity and the presence of its desktop application. */
async function verifyRelease(
    directory: string,
    release: Release,
    environment: Environment<"files" | "process">,
): Promise<void> {
    // execute only an archive previously authenticated by the update repository
    const { clock, files, process } = environment;
    const name = Release.executable(Release.system(release.target));
    const child = process.spawn([join(directory, "bin", name), "--version", "--json"], {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        signal: clock.timeout(VERIFY_TIMEOUT_MILLISECONDS),
    });
    // run the check to its exit
    const [exit, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
    ]);
    if (exit !== 0) {
        throw UpdateError.of(
            "VERIFICATION_BROKEN",
            `could not verify the downloaded CLI: it exited with '${exit}': '${stderr.trim()}'`,
        );
    }

    // reject incomplete distributions before changing the active release
    const report = VersionReport.safeParse(JSON.parse(stdout));
    if (!report.success || report.data.version !== release.version) {
        throw UpdateError.of(
            "VERIFICATION_BROKEN",
            "could not verify the downloaded CLI: its version does not match the signed release",
        );
    }
    const desktop = release.target.endsWith("apple-darwin") ? "Destack.app" : "Destack";
    if ((await files.stat(join(directory, desktop))).kind !== "directory") {
        throw UpdateError.of(
            "VERIFICATION_BROKEN",
            "could not verify the downloaded desktop: it is missing",
        );
    }
}
