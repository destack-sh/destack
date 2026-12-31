import { dlopen } from "bun:ffi";
import { type Environment, FileSystemError, type Process } from "@destack/environment";
import { Digest, schema, Uuid } from "@destack/schema";
import { Toolchain } from "@destack/package/toolchain";
import { TelemetryScope } from "@destack/telemetry";
import { verifyApplication } from "../apple/install.ts";
import { ShellPath } from "../install/path.ts";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { Installer, type StagedRelease } from "../install/installer.ts";
import { RELEASE_ROOT, Release, type Profile } from "../release/index.ts";
import { UpdateError } from "../error/index.ts";
import type { DownloadOptions } from "../repository/download.ts";
import type { Updater } from "../update/index.ts";
import { Manifest } from "../manifest/manifest.ts";

/** The permissions of the installation directory and its launchers: the person's alone. */
const PRIVATE_MODE = 0o700;

/** The permissions of a desktop entry, which the desktop environment reads (XDG Desktop Entry). */
const ENTRY_MODE = 0o644;

/** The size of darwin's `struct statvfs`. */
const STATVFS_SIZE = 64;

/** The byte offset of `f_flag` in darwin's `struct statvfs`. */
const STATVFS_FLAG_OFFSET = 48;

/** The `ST_RDONLY` bit of `f_flag`, from darwin's `<sys/statvfs.h>`. */
const ST_RDONLY = 1n;

/** The command's executable inside a native Windows package's application directory. */
const WINDOWS_COMMAND = "helpers/destack.exe";

/** The file in a release's resources with its toolchain's manifest. */
export const TOOLCHAIN_MANIFEST = "toolchain.json";

/** The name of the toolchain directory below a home and beside a distribution build. */
export const TOOLCHAIN_DIRECTORY = "toolchain";

/** The feed every release comes from: the download origin's root. */
const FEED = "https://download.destack.sh/";

/** The checked-out toolchains a checkout keeps: the current one and the one before. */
const KEPT_TOOLCHAINS = 2;

/** The installer responsible for a distribution's files and their removal. */
export const DistributionMethod = schema.enum(["archive", "application", "nsis"]);
/** The installer responsible for a distribution's files and their removal. */
export type DistributionMethod = schema.Infer<typeof DistributionMethod>;

/** How a distribution was installed, read without a later release's fields. */
export const DistributionRecord = schema
    .object({
        /** Installer responsible for this application. */
        method: DistributionMethod,
        /** Absolute path to the installed application bundle or directory. */
        application: schema.string(),
    })
    .strip();
/** How a distribution was installed: its installer and its application. */
export type DistributionRecord = schema.Infer<typeof DistributionRecord>;

/** The native package descriptor an installer writes beside the application. */
const NativeDescriptor = schema.looseObject({
    /** The installer that wrote it. */
    method: schema.string(),
    /** The installed release's version. */
    version: schema.string(),
    /** The installed release's target. */
    target: schema.string(),
});

/** The effects a distribution runs with: the files, the process and the host computer. */
export type InstallEnvironment = Environment<"files" | "process" | "host">;

/** What a distribution is: its location, followed repository and running release. */
export interface InstallOptions {
    /** The home directory, which keeps the distribution files and their registration. */
    readonly home: string;
    /** The signed repository the releases come from. */
    readonly repository: URL;
    /** The root metadata the repository is trusted from. */
    readonly root: string;
    /** The release this executable runs. */
    readonly running: Release;
    /** This executable, inside the Mac application when one bundles it. */
    readonly executable: string;
    /** The directory Mac applications install into. */
    readonly applications: string;
    /** The profile installed, with its commands, application and identifier. */
    readonly profile: Profile;
    /** The clock, network, files and processes updates run on. */
    readonly environment: InstallEnvironment;
}

/** This machine's installed Destack distribution. */
export class Install {
    /** What the distribution is. */
    readonly options: InstallOptions;

    /** Describe an installed distribution. */
    constructor(options: InstallOptions) {
        this.options = options;
    }

    /** The directory with the versioned releases and their activation records. */
    get directory(): string {
        // read the installer root from `<root>/versions/<version>/bin/<binary>` when standalone
        if (this.options.environment.process.runtime.isStandalone) {
            const binary = dirname(resolve(this.options.executable));
            const versions = dirname(dirname(binary));
            if (basename(binary) === "bin" && basename(versions) === "versions") {
                return dirname(versions);
            }
        }

        return join(this.options.home, "distribution");
    }

    /** Find the installer of the distribution's releases, in its directory. */
    installer(): Installer {
        return new Installer(this.directory, this.options.environment);
    }

    /** Find the Mac application the distribution installs. */
    async application(): Promise<string | undefined> {
        // leave other platforms without a Mac application
        if (!this.options.running.target.endsWith("apple-darwin")) {
            return undefined;
        }
        const registration = await this.record();

        return (
            registration?.application ??
            join(this.options.applications, `${this.options.profile.title}.app`)
        );
    }

    /** Read how the distribution was installed, absent before installation. */
    async record(): Promise<DistributionRecord | undefined> {
        // read the atomic registration document, absent before installation
        const { files } = this.options.environment;
        const path = join(this.options.home, "distribution.json");
        const text = await files.readTextFile(path).catch(FileSystemError.absent);

        return text === undefined ? undefined : this.#validate(JSON.parse(text));
    }

    /** Record a verified application without changing its installer ownership. */
    async register(record: DistributionRecord): Promise<void> {
        // reject implicit conversion between independently managed installations
        this.#validate(record);
        const current = await this.record();
        if (current !== undefined && current.method !== record.method) {
            throw UpdateError.of(
                "INSTALLATION_METHOD_BLOCKED",
                "cannot change the installation method: uninstall the existing installation first",
            );
        }

        // publish the complete registration in one rename
        const { files, random } = this.options.environment;
        await files.mkdir(this.options.home, { recursive: true, mode: PRIVATE_MODE });
        const pending = join(this.options.home, `distribution.${Uuid.v4(random)}.json`);
        await files.writeTextFile(pending, JSON.stringify(record) + "\n", {
            createNew: true,
            mode: 0o600,
        });
        await files.rename(pending, join(this.options.home, "distribution.json"));
    }

    /** Register an installed application and link its command, returning its machine. */
    async link(
        record: DistributionRecord,
        options: {
            /** Whether to add the command to the user's shell and menus. */
            readonly isShell: boolean;
        },
    ): Promise<string | undefined> {
        // leave a mounted or translocated Mac application unregistered
        const { application, method } = record;
        const { profile } = this.options;
        const { files, host } = this.options.environment;
        if (method === "application" && Install.#isTransient(application)) {
            return undefined;
        }

        // verify a Mac application, then record the installation
        if (method === "application") {
            await verifyApplication(
                application,
                profile.applicationIdentifier,
                this.options.environment,
            );
        }
        await this.register(record);

        // link the command into the installation's bin, by the installer's own kind of launcher
        const bin = join(this.options.home, "bin");
        await files.mkdir(bin, { recursive: true, mode: PRIVATE_MODE });
        const executable =
            method === "application"
                ? await this.#linkApplication(application, bin, profile)
                : method === "nsis"
                  ? await this.#linkNsis(bin, profile)
                  : await this.#linkArchive(application, bin, profile);

        // add the command to the user's shell and, on Linux, the archive's desktop to the menus
        if (options.isShell) {
            await new ShellPath(bin, profile, this.options.environment).add();
        }
        if (options.isShell && method === "archive" && host.os === "linux") {
            await this.#addDesktopEntry(profile, join(bin, profile.command), application);
        }

        return executable;
    }

    /** Remove the profile's launcher from the user's shell and menus, keeping the files. */
    async unlink(options: { readonly isShell: boolean }): Promise<void> {
        // remove the exact PATH entries, and the Linux desktop entry and icon
        const { profile } = this.options;
        if (options.isShell) {
            await new ShellPath(
                join(this.options.home, "bin"),
                profile,
                this.options.environment,
            ).remove();
        }
        if (options.isShell && this.options.environment.host.os === "linux") {
            const directory = this.#desktopDirectory();
            const { files } = this.options.environment;
            const identifier = profile.applicationIdentifier;
            await files.remove(join(directory, "applications", `${identifier}.desktop`), {
                force: true,
            });
            await files.remove(
                join(directory, "icons/hicolor/scalable/apps", `${identifier}.svg`),
                {
                    force: true,
                },
            );
        }
    }

    /** Read the native Windows package that installed this executable, absent elsewhere. */
    static async native(environment: InstallEnvironment): Promise<DistributionRecord | undefined> {
        // read nothing outside Windows
        const { files, host } = environment;
        if (host.os !== "win32") {
            return undefined;
        }

        // locate the package descriptor beside the application containing this executable
        const executable = await files.realPath(environment.process.executable);
        const application = dirname(dirname(executable));
        const source = await files
            .readTextFile(join(application, "installation.json"))
            .catch(FileSystemError.absent);
        if (source === undefined) {
            return undefined;
        }

        // accept only a descriptor matching this compiled package, its layout and a command path
        const parsed = NativeDescriptor.safeParse(JSON.parse(source));
        const release = new Release(
            import.meta.destack.package.version,
            Release.target(host.os, host.architecture),
        );
        const command = await files.realPath(join(application, WINDOWS_COMMAND));
        const isMatching =
            parsed.success &&
            parsed.data.method === "nsis" &&
            parsed.data.version === release.version &&
            parsed.data.target === release.target &&
            executable === command;
        if (!isMatching) {
            throw UpdateError.of(
                "INSTALLATION_BLOCKED",
                "cannot install natively: the installation descriptor does not match this executable",
            );
        } else if (/[\r\n"]/u.test(executable)) {
            throw UpdateError.of(
                "INSTALLATION_BLOCKED",
                "cannot install natively: the installation path contains unsupported command characters",
            );
        }

        return { method: "nsis", application };
    }

    /** Require removal of a native package to run from that package's own executable. */
    async requireNative(record: DistributionRecord | undefined): Promise<void> {
        // require this executable to be a native package's
        if ((await Install.native(this.options.environment)) === undefined) {
            throw UpdateError.of(
                "INSTALLATION_BLOCKED",
                "cannot remove natively: removal requires the Windows package executable",
            );
        }

        // require the registered installation to be this native package
        const { files, process } = this.options.environment;
        const command =
            record === undefined ? undefined : join(record.application, WINDOWS_COMMAND);
        if (record !== undefined && record.method !== "nsis") {
            throw UpdateError.of(
                "INSTALLATION_BLOCKED",
                "cannot remove natively: removal cannot remove a different installation method",
            );
        } else if (
            command !== undefined &&
            (await files.realPath(process.executable)) !== (await files.realPath(command))
        ) {
            throw UpdateError.of(
                "INSTALLATION_BLOCKED",
                "cannot remove natively: removal must run from the registered installation",
            );
        }
    }

    /** Require a regular user, refusing privileged installation. */
    static requireRegularUser(process: Process): void {
        if (process.userId === 0) {
            throw UpdateError.of(
                "INSTALLATION_BLOCKED",
                "cannot install: install Destack as your regular user, without sudo",
            );
        }
    }

    /** Locate an executable bundled in a Mac application, in its Contents/Helpers. */
    static bundled(application: string, name: string): string {
        return join(application, "Contents", "Helpers", name);
    }

    /** Parse a record, rejecting unknown installers and relative application locations. */
    #validate(value: unknown): DistributionRecord {
        // validate persisted registration before using it for installation operations
        const record = DistributionRecord.safeParse(value);
        if (!record.success || !isAbsolute(record.data.application)) {
            throw UpdateError.of("RECORD_BROKEN", "application registration does not parse");
        }

        return record.data;
    }

    /** Link a Mac application's command into bin, replacing another link atomically. */
    async #linkApplication(application: string, bin: string, profile: Profile) {
        // link the bundle's command unless the link already points at it
        const { files, random } = this.options.environment;
        const path = join(bin, profile.command);
        const target = Install.bundled(application, Release.executable("darwin"));
        if ((await files.readLink(path).catch(FileSystemError.absent)) !== target) {
            const pending = join(bin, `.destack-${Uuid.v4(random)}`);
            await files.symlink(target, pending);
            await files.rename(pending, path);
        }

        return target;
    }

    /** Write a native package's command shim into bin, following the activated Windows release. */
    async #linkNsis(bin: string, profile: Profile) {
        // write a shim calling this executable, renamed into place
        const { files, process, random } = this.options.environment;
        const executable = await files.realPath(process.executable);
        const pending = join(bin, `.${profile.command}-${Uuid.v4(random)}.cmd`);
        const escaped = executable.replaceAll("%", "%%");
        await files.writeTextFile(
            pending,
            `@echo off\r\nsetlocal DisableDelayedExpansion\r\n"${escaped}" %*\r\n`,
            { createNew: true },
        );
        await files.rename(pending, join(bin, `${profile.command}.cmd`));

        return executable;
    }

    /** Link an activated archive's command into bin, replacing another link atomically. */
    async #linkArchive(application: string, bin: string, profile: Profile) {
        // link the release's command by its path, as it is a relative link to its launcher
        const { files, host, random } = this.options.environment;
        const release = dirname(application);
        const path = join(bin, profile.command);
        const target = join(release, "bin", Release.executable(host.os));
        if ((await files.readLink(path).catch(FileSystemError.absent)) !== target) {
            const pending = join(bin, `.destack-${Uuid.v4(random)}`);
            await files.symlink(target, pending);
            await files.rename(pending, path);
        }

        return target;
    }

    /** Register the desktop in the user's menu and as its profile's link handler. */
    async #addDesktopEntry(profile: Profile, launcher: string, application: string) {
        // require a launcher path a desktop entry accepts
        if (!isAbsolute(launcher) || /[\r\n]/u.test(launcher)) {
            throw UpdateError.of(
                "ENVIRONMENT_INVALID",
                "desktop launcher is invalid: must be an absolute single-line path",
            );
        }

        // copy the icon under the XDG data directory
        const { files, random } = this.options.environment;
        const directory = this.#desktopDirectory();
        const identifier = profile.applicationIdentifier;
        const icons = join(directory, "icons/hicolor/scalable/apps");
        const applications = join(directory, "applications");
        await files.mkdir(icons, { recursive: true });
        await files.mkdir(applications, { recursive: true });
        await files.copyFile(join(application, "icon.svg"), join(icons, `${identifier}.svg`));

        // escape for the Exec field's quoting and then for the desktop-entry string value
        const command = launcher
            .replaceAll("\\", "\\\\")
            .replaceAll('"', '\\"')
            .replaceAll("`", "\\`")
            .replaceAll("$", "\\$")
            .replaceAll("%", "%%")
            .replaceAll("\\", "\\\\");

        // write the entry atomically, routing the profile's link scheme to the desktop
        const source = `[Desktop Entry]\nType=Application\nName=${profile.title}\nExec="${command}" desktop %u\nIcon=${identifier}\nTerminal=false\nCategories=Utility;Development;\nMimeType=x-scheme-handler/${profile.command};\n`;
        const pending = join(applications, `.${identifier}-${Uuid.v4(random)}`);
        await files.writeTextFile(pending, source, { mode: ENTRY_MODE, createNew: true });
        await files.rename(pending, join(applications, `${identifier}.desktop`));
    }

    /** Resolve the per-user desktop integration directory, as XDG sets it. */
    #desktopDirectory(): string {
        // take XDG_DATA_HOME, else the default under the home, refusing a relative or multi-line one
        const { process, host } = this.options.environment;
        const directory = process.variables["XDG_DATA_HOME"] ?? join(host.home, ".local/share");
        if (!isAbsolute(directory) || /[\r\n]/u.test(directory)) {
            throw UpdateError.of(
                "ENVIRONMENT_INVALID",
                "XDG_DATA_HOME is invalid: must be an absolute single-line path",
            );
        }

        return directory;
    }

    /** Report whether a Mac application runs from a read-only volume or a translocated download. */
    static #isTransient(application: string): boolean {
        // treat a translocated download as transient without reading its volume
        if (application.includes("/AppTranslocation/")) {
            return true;
        }

        // read the volume's status into darwin's statvfs layout
        const system = dlopen("/usr/lib/libSystem.B.dylib", {
            statvfs: { args: ["buffer", "buffer"], returns: "i32" },
        });
        try {
            const status = new Uint8Array(STATVFS_SIZE);
            if (
                system.symbols.statvfs(new TextEncoder().encode(application + "\0"), status) !== 0
            ) {
                throw UpdateError.of(
                    "FILE_SYSTEM_BROKEN",
                    `cannot read the filesystem status of '${application}'`,
                );
            }
            const flag = new DataView(status.buffer).getBigUint64(STATVFS_FLAG_OFFSET, true);

            return (flag & ST_RDONLY) !== 0n;
        } finally {
            system.close();
        }
    }

    /** Read the root metadata every release bundles, which the feed is trusted from. */
    static root(): string {
        return JSON.stringify(RELEASE_ROOT);
    }

    /** The feed every release comes from: the download origin's root. */
    static feed(): URL {
        return new URL(FEED);
    }

    /** Find the Mac application containing an executable, absent outside one. */
    static bundle(executable: string): string | undefined {
        let directory = dirname(resolve(executable));
        while (dirname(directory) !== directory) {
            if (basename(directory).endsWith(".app")) {
                return directory;
            }
            directory = dirname(directory);
        }

        return undefined;
    }

    /** Find an executable's resources: its Mac application's, else the executable's directory. */
    static resources(executable: string): string {
        const application = Install.bundle(executable);

        return application === undefined
            ? dirname(resolve(executable))
            : join(application, "Contents", "Resources");
    }

    /** Find the directory with the native libraries an executable loads. */
    static libraries(executable: string): string {
        const application = Install.bundle(executable);

        return application === undefined
            ? dirname(resolve(executable))
            : join(application, "Contents", "Frameworks");
    }

    /** Find the previous installed release's resources directory, absent when none exists. */
    async previousResources(): Promise<string | undefined> {
        // read the previous installed release, absent before an update
        const previous = await this.installer().previous();
        if (previous === undefined) {
            return undefined;
        }

        // locate its resources using the same layout as this host
        const { host, files } = this.options.environment;
        const executable =
            host.os === "darwin" && (await this.record())?.method === "application"
                ? Install.bundled(
                      join(previous.directory, `${this.options.profile.title}.app`),
                      Release.executable("darwin"),
                  )
                : join(previous.directory, "bin", Release.executable(host.os));
        const resources = Install.resources(executable);

        return (await files.exists(resources)) ? resources : undefined;
    }

    /** Find the toolchain: the source workspace's, else the release's, checked out once. */
    async toolchain(resources?: string): Promise<Toolchain> {
        // take the workspace's when running from source
        const { environment, executable, home } = this.options;
        if (!environment.process.runtime.isStandalone) {
            return Toolchain.workspace();
        }

        // read the toolchain's manifest from the resources
        const { files, crypto } = environment;
        const text = await files.readTextFile(
            join(resources ?? Install.resources(executable), TOOLCHAIN_MANIFEST),
        );
        const manifest = Manifest.parse(text);
        const paths = new Map(manifest.files.map((file) => [file.digest, file.path]));

        // find its directory by its digest, resolving links as its modules load by their real paths
        await files.mkdir(join(home, TOOLCHAIN_DIRECTORY), { recursive: true });
        const root = await files.realPath(join(home, TOOLCHAIN_DIRECTORY));
        const directory = join(root, await Digest.of(text, crypto));

        // reuse a checked-out toolchain
        if (await files.exists(directory)) {
            return Toolchain.at(directory, undefined, paths);
        }

        // check the manifest out under a lock, unless another process did while it waited
        await using lock = await files.lock(`${root}.lock`, "exclusive");
        void lock;
        if (await files.exists(directory)) {
            return Toolchain.at(directory, undefined, paths);
        }

        // check out into a temporary directory beside the others, copying their unchanged files, then move it in
        const others = await Install.#toolchains(root, files);
        const staging = await files.makeTemporaryDirectory(".toolchain-", { directory: root });
        try {
            const sources = others.map(({ path }) => path);
            await this.#checkout(manifest, staging, sources);
            await files.rename(staging, directory);
        } finally {
            await files.remove(staging, { recursive: true, force: true });
        }

        // remove every toolchain but this one and the latest before it
        const removed = others
            .toSorted((left, right) => right.modifiedAt - left.modifiedAt)
            .slice(KEPT_TOOLCHAINS - 1);
        for (const { path } of removed) {
            await files.remove(path, { recursive: true });
        }

        return Toolchain.at(directory, undefined, paths);
    }

    /** Check a toolchain out: the first from its pack, a later one over the files of others. */
    async #checkout(
        manifest: Manifest,
        directory: string,
        sources: readonly string[],
    ): Promise<void> {
        // copy the files of others
        const { environment, repository } = this.options;
        const blobs = Manifest.blobs(repository);
        if (sources.length > 0) {
            await manifest.checkout(directory, { blobs, sources }, environment);

            return;
        }

        // unpack the first one
        const { files, telemetry } = environment;
        try {
            await manifest.unpack(directory, repository, environment);
        } catch (error) {
            // fetch what a broken pack lacks file by file
            const scope = TelemetryScope.of(import.meta.destack.package, telemetry);
            scope.captureException(error, { isEscaped: false });
            const pack = `${directory}-pack`;
            await files.rename(directory, pack);

            // copy the files that arrived
            try {
                await files.mkdir(directory);
                await manifest.checkout(directory, { blobs, sources: [pack] }, environment);
            } finally {
                await files.remove(pack, { recursive: true, force: true });
            }
        }
    }

    /** List the checked-out toolchains below a directory, with when each last changed. */
    static async #toolchains(
        root: string,
        files: InstallEnvironment["files"],
    ): Promise<{ readonly path: string; readonly modifiedAt: number }[]> {
        // take the directories named by a digest, passing over checkouts in progress
        const entries = await files.readDirectory(root);
        const named = entries.filter(
            (entry) => entry.kind === "directory" && Digest.safeParse(entry.name).success,
        );

        return await Promise.all(
            named.map(async (entry) => {
                const path = join(root, entry.name);

                return { path, modifiedAt: (await files.stat(path)).modifiedAt };
            }),
        );
    }

    /** Open a locked update session, refusing an installation that changed under it. */
    async open(isInstalling = false): Promise<Updater> {
        // read how the distribution was installed, and where its Mac application lives
        const registration = await this.record();
        const application = await this.application();
        const { running } = this.options;

        // open the update client, loading it and its TUF library on first use
        const { Updater } = await this.options.environment.scheduler.run(
            () => import("../update/updater.ts"),
        );
        const updater = await Updater.open({
            directory: this.directory,
            repository: this.options.repository,
            root: this.options.root,
            target: running.target,
            ...(isInstalling ? {} : { current: running }),
            ...(application === undefined ? {} : { application }),
            applicationIdentifier: this.options.profile.applicationIdentifier,
            environment: this.options.environment,
        });

        // refuse an installation another installer changed before the lock was taken
        try {
            const locked = await this.record();
            if (JSON.stringify(locked) !== JSON.stringify(registration)) {
                throw UpdateError.of(
                    "INSTALLATION_CONFLICT",
                    "cannot update the installation: changed, so retry the operation",
                );
            } else if (running.target.includes("windows") && registration?.method !== "nsis") {
                throw UpdateError.of(
                    "INSTALLATION_METHOD_BLOCKED",
                    "cannot update: install Destack using Setup.exe first",
                );
            }

            return updater;
        } catch (error) {
            await updater[Symbol.asyncDispose]();
            throw error;
        }
    }

    /** Download and stage the latest release when it is newer than the installed one. */
    async stage(options: DownloadOptions = {}): Promise<StagedRelease | undefined> {
        // keep a release staged earlier until a newer one arrives
        await using updater = await this.open();
        const available = await updater.check();
        if (available === undefined) {
            return updater.staged();
        }
        const download = await available.download(options);

        return updater.stage(download);
    }

    /** Read the installed release, the running one before the first activation. */
    async installed(): Promise<Release> {
        // take the recorded release once it is newer than the running one
        await using updater = await this.open();
        const recorded = (await updater.current())?.release;
        const { running } = this.options;

        return recorded !== undefined && recorded.compare(running) > 0 ? recorded : running;
    }

    /** Read the release staged for activation, absent when none is. */
    async staged(): Promise<StagedRelease | undefined> {
        await using updater = await this.open();

        return updater.staged();
    }
}
