import { INDENT } from "../terminal/terminal.ts";
import { join } from "node:path";
import { Application } from "@destack/desktop/workload";
import { Autostart } from "@destack/machine/computer";
import { MachineProcess, START_TIMEOUT_MILLISECONDS, MachineHome } from "@destack/machine/process";
import { Release } from "@destack/update/release";
import { RequestId } from "@destack/sync";
import { present } from "@destack/schema";
import {
    Install,
    type InstalledRelease,
    type Installer,
    type StagedRelease,
    UpdateError,
    type Updater,
} from "@destack/update";
import { verifyApplication } from "@destack/update/apple";
import { Distribution, type DistributionRow } from "@destack/update/object";
import updatePackage from "@destack/update/package";
import { Animation } from "../terminal/animation.ts";
import { Terminal } from "../terminal/index.ts";
import type { CommandEnvironment } from "../command/context.ts";
import { CliError } from "../error/index.ts";

// TODO #Incomplete: measure a restart with the device database's migration and state it as this bound's source
/** How long the machine takes to come back in the activated release, in milliseconds. */
const RESTART_TIMEOUT_MILLISECONDS = 60_000;

/** How often to ask whether the machine came back, in milliseconds, one loopback call each. */
const POLL_MILLISECONDS = 250;

/** How often a download prints its progress: at each tenth. */
const PROGRESS_STEPS = 10;

/** The bytes of a megabyte. */
const MEGABYTE = 1e6;

/** This computer's Destack setup in a universe's home: its machine, OS supervision and desktop. */
export class Setup {
    /** The universe's home the setup installs in, with the machine's state. */
    readonly home: MachineHome;
    /** The machine process of the home's state directory. */
    readonly machine: MachineProcess;
    /** The machine's supervision by the OS at login. */
    readonly autostart: Autostart;
    /** The desktop of the home. */
    readonly desktop: Application;
    /** The environment the setup installs on. */
    readonly environment: CommandEnvironment;
    /** The terminal the setup reports to. */
    readonly terminal: Terminal;

    /** Take the setup of a universe's home in an environment, with its supervision and desktop. */
    constructor(fields: {
        readonly home: MachineHome;
        readonly autostart: Autostart;
        readonly desktop: Application;
        readonly environment: CommandEnvironment;
    }) {
        // set the universe's home, the supervision, the desktop, the environment and its terminal
        this.home = fields.home;
        this.machine = new MachineProcess(fields.home.directory, fields.environment);
        this.autostart = fields.autostart;
        this.desktop = fields.desktop;
        this.environment = fields.environment;
        this.terminal = new Terminal(fields.environment.process, fields.environment);
    }

    /** Read the setup of this universe in an environment. */
    static async current(environment: CommandEnvironment): Promise<Setup> {
        const home = MachineHome.current(environment);
        const autostart = await Autostart.of(home.directory, environment);

        return new Setup({
            home,
            autostart,
            desktop: new Application(home.directory, environment),
            environment,
        });
    }

    /** Install the signed distribution and register a stable command in the user's directory. */
    static async install(environment: CommandEnvironment, source?: string): Promise<void> {
        // require the compiled executable, and a regular user on Linux
        if (!environment.process.runtime.isStandalone) {
            throw CliError.of(
                "INSTALLATION_BLOCKED",
                "cannot install Destack: install using the compiled Destack executable",
            );
        }
        const { os } = environment.host;
        if (os === "linux") {
            Install.requireRegularUser(environment.process);
        }

        // find a native package's installed payload, else the Mac application this executable runs from
        const setup = await Setup.current(environment);
        const isDownloaded = source !== undefined;
        const native =
            !isDownloaded && os !== "darwin" ? await Install.native(environment) : undefined;
        const application =
            !isDownloaded && os === "darwin"
                ? Install.bundle(environment.process.executable)
                : undefined;

        // register a native package from its payload, without consulting the update feed
        if (native !== undefined) {
            await using _lock = await setup.installer().lock();
            const executable = await setup.distribution().link(native, { isShell: true });
            await setup.supervise(present(executable, "the native package's executable"));
        }
        // refuse Windows without its native package
        else if (os === "win32") {
            throw CliError.of(
                "INSTALLATION_BLOCKED",
                "cannot install Destack: install it using Setup.exe",
            );
        }
        // register the Mac application, under the installation lock
        else if (application !== undefined) {
            await using _lock = await setup.installer().lock();
            await setup.#registerApplication(application);
        }
        // install the latest signed release, copying a downloaded one's files
        else {
            await setup.#installRelease(source);
        }

        // report the installation, and the new terminal an archive's command needs
        const isArchive = native === undefined && application === undefined;
        await setup.terminal.print(setup.terminal.line("done", "Destack installed"));
        if (isArchive && !setup.home.isCustom) {
            await setup.terminal.print(
                `${setup.terminal.isTerminal ? INDENT : ""}Open a new terminal to use the command destack.`,
            );
        }
    }

    /** The universe's installed distribution in the home. */
    distribution(): Install {
        return this.home.distribution(this.environment).distribution;
    }

    /** Find the distribution files of the home, apart from the device's user databases. */
    installer(): Installer {
        return this.home.distribution(this.environment).distribution.installer();
    }

    /** Read the release version the running machine runs, absent when no machine answers. */
    async version(signal?: AbortSignal): Promise<string | undefined> {
        const computer = await this.machine.loopback.computer(signal).catch((error: unknown) => {
            if (!MachineProcess.isUnavailable(error)) {
                throw error;
            }

            return undefined;
        });

        return computer?.version;
    }

    /** Stage the profile's latest release through this computer's distribution. */
    async update(options: { readonly isStaging: boolean; readonly json: boolean }): Promise<void> {
        // find this computer's distribution, which development builds have none of
        const { device: deviceId } = await this.machine.loopback.read();
        const client = this.machine.loopback.connect(updatePackage);
        const [row, other] = await client.distribution.findMany({ scope: deviceId });
        if (row === undefined) {
            throw CliError.of(
                "DISTRIBUTION_BLOCKED",
                "cannot find the Destack distribution: not installed",
            );
        } else if (other !== undefined) {
            throw CliError.of(
                "INSTALLATION_BLOCKED",
                "cannot use the Destack distribution: this computer records several, so reinstall Destack",
            );
        }

        // have the machine stage the latest release, and report a current or staged one
        const call = () => ({
            deviceId,
            requestId: RequestId.create(this.environment),
            id: row.id,
        });
        await client.distribution.stage(call());
        const staged = await this.#waitCheck(async () => {
            const [current] = await client.distribution.findMany({ scope: deviceId });

            return present(current, "this computer's distribution");
        }, options.json);
        if (staged.staged === null || options.isStaging) {
            await this.terminal.print(options.json ? JSON.stringify(staged) : this.#staged(staged));

            return;
        }

        // restart into it, and wait for the machine running it
        await client.distribution.activate(call());
        await this.#waitRestart(staged.staged);
        await this.terminal.print(
            options.json
                ? JSON.stringify({ version: staged.staged })
                : this.terminal.line("done", "Destack updated", staged.staged),
        );
    }

    /** Write a distribution after a check: up to date, or the update and how to finish it. */
    #staged({ installed, staged }: DistributionRow): string {
        const { terminal } = this;

        return staged === null
            ? terminal.line("done", "Destack is up to date", installed)
            : [
                  terminal.line("done", "The update is ready", staged),
                  terminal.next("destack self update"),
              ].join("\n");
    }

    /** Follow a check the machine runs until it ends, printing how much arrived. */
    async #waitCheck(
        read: () => Promise<DistributionRow>,
        json: boolean,
    ): Promise<DistributionRow> {
        // turn the work in place for a person, else print a line for each part that arrived
        const { terminal } = this;
        const isMoving = terminal.isTerminal && !json;
        let work: readonly [sentence: string, detail?: string] = ["Checking for updates"];
        let printed = 0;
        await using animation = new Animation(
            terminal.live(json),
            this.environment.clock,
            (ticks) => ({
                text: terminal.line("running", work[0], work[1], ticks),
                isMoving,
            }),
        );

        // read the row until the check ends
        let row = await read();
        while (row.checkStartedAt !== null) {
            // fail with the reason of a failed check, which the machine repeats
            const failure = Distribution.failure(row);
            if (failure !== undefined) {
                throw CliError.of(
                    "RELEASE_UNREACHABLE",
                    `could not update Destack, which this computer tries again: '${failure}'`,
                );
            }

            // read how much of the release arrived
            const { received, total } = row.progress ?? { received: 0, total: 0 };
            if (total > 0) {
                work = ["Downloading Destack", `${megabytes(received)} of ${megabytes(total)} MB`];
            }

            // draw it, or print each further tenth
            const tenths = total === 0 ? 0 : Math.floor((received * PROGRESS_STEPS) / total);
            if (isMoving) {
                animation.show();
            } else if (tenths > printed) {
                printed = tenths;
                await terminal.printDiagnostic(terminal.line("running", ...work));
            }
            await this.environment.clock.sleep(POLL_MILLISECONDS);
            row = await read();
        }
        await animation.clear();

        return row;
    }

    /** Activate the staged release of this universe's distribution. */
    async activate(): Promise<void> {
        // open the installed distribution and require a staged release
        const distribution = this.distribution();
        await using updater = await distribution.open();
        const staged = await updater.staged();
        if (staged === undefined) {
            throw UpdateError.of("RELEASE_NOT_FOUND", "staged Destack release not found");
        }

        // restart into it, and register the Mac application at its location
        const application = await distribution.application();
        const installed = await this.restart(updater, staged, application);
        if (application !== undefined) {
            await this.#registerApplication(application);
        }
        await this.terminal.print(
            this.terminal.line("done", "Destack updated", installed.release.version),
        );
    }

    /** Activate a staged release, stopping the programs and starting them again in it. */
    async restart(
        updater: Pick<Updater, "current" | "activate">,
        staged: StagedRelease,
        application: string | undefined,
    ): Promise<InstalledRelease> {
        // read what runs, as stopping the supervision ends its machine too
        const previous = await updater.current();
        const isDesktop = await this.desktop.isRunning();
        const isRunning = (await this.version()) !== undefined;

        // stop the supervision and the machine, and wait for the desktop to quit with it
        if (await this.autostart.isRegistered()) {
            await this.autostart.stop();
        }
        await this.stop();
        if (isDesktop) {
            await this.desktop.untilQuit();
        }

        // switch releases, leaving the programs stopped when the files may disagree with their record
        let failure: { readonly error: unknown } | undefined;
        let installed: InstalledRelease | undefined;
        try {
            installed = await updater.activate(staged);
        } catch (error) {
            if (UpdateError.is(error, "ACTIVATION_BROKEN")) {
                throw error;
            }
            failure = { error };
        }

        // start the selected release's programs again, without rolling back database migrations
        const selected = (await updater.current()) ?? previous;
        try {
            await this.#resume(isRunning, selected, application);
            if (isDesktop) {
                await this.desktop.launch(
                    application ??
                        (selected === undefined
                            ? this.desktop.locate()
                            : this.desktop.locateIn(selected.directory)),
                    null,
                );
            }
        } catch (error) {
            if (failure !== undefined) {
                throw new AggregateError([failure.error, error], "update and restart failed", {
                    cause: error,
                });
            }
            throw error;
        }
        if (failure !== undefined) {
            throw failure.error;
        }

        return present(installed, "the activated release");
    }

    /** Remove the application and its registration, leaving the device's state. */
    async uninstall(options: { readonly isNative: boolean }): Promise<void> {
        // require an installed executable, and Windows' removal there
        const { isNative } = options;
        if (!this.environment.process.runtime.isStandalone) {
            throw CliError.of(
                "INSTALLATION_BLOCKED",
                "cannot uninstall Destack: uninstall using the installed Destack executable",
            );
        }
        const { os } = this.environment.host;
        if (os === "win32" && !isNative) {
            throw CliError.of(
                "INSTALLATION_BLOCKED",
                "cannot uninstall Destack: uninstall it through Windows installed applications",
            );
        }

        // take the installation lock and read how Destack was installed
        const installer = this.installer();
        await using _lock = await installer.lock();
        const distribution = this.distribution();
        const registration = await distribution.record();
        if (!isNative && registration?.method === "nsis") {
            throw CliError.of(
                "INSTALLATION_BLOCKED",
                "cannot uninstall Destack: uninstall it through the operating system's installed applications",
            );
        }

        // remove only what the native package registered, reporting nothing registered
        if (isNative) {
            await distribution.requireNative(registration);
            if (registration === undefined) {
                await this.terminal.print(
                    this.terminal.line("waiting", "Destack is not installed"),
                );

                return;
            }
        }

        // find the installed distribution and verify the Mac application's identity before stopping anything
        const installed = await installer.current();
        const application =
            os === "darwin"
                ? (registration?.application ?? Install.bundle(this.environment.process.executable))
                : undefined;
        if (installed === undefined && application === undefined && !isNative) {
            throw CliError.of(
                "DISTRIBUTION_BLOCKED",
                "cannot find the Destack distribution: not installed",
            );
        }
        if (application !== undefined) {
            await verifyApplication(
                application,
                this.home.profile.applicationIdentifier,
                this.environment,
            );
        }

        // stop the programs, then remove the files
        await this.#quit();
        await this.#remove(
            [installer.directory, ...(application === undefined ? [] : [application])],
            isNative,
        );
        await this.terminal.print(
            [
                this.terminal.line("done", "Destack uninstalled"),
                `${this.terminal.isTerminal ? INDENT : ""}Your files stay in ${this.home.directory}.`,
            ].join("\n"),
        );
    }

    /** Supervise the installed machine at login for the current OS user, and start it. */
    async supervise(executable: string): Promise<void> {
        // leave explicitly isolated installations independent of user login configuration
        if (this.home.isCustom || (await this.autostart.matches(executable))) {
            return;
        }

        // stop a detached or supervised process before changing its launch configuration
        await this.stop();
        await this.autostart.register(executable);
        if (this.environment.host.os === "win32") {
            const child = this.environment.process.spawn([executable, "self", "start"], {
                stdin: "ignore",
                stdout: "ignore",
                stderr: "pipe",
                signal: this.environment.clock.timeout(START_TIMEOUT_MILLISECONDS),
            });
            const [code, error] = await Promise.all([
                child.exited,
                new Response(child.stderr).text(),
            ]);
            if (code !== 0) {
                throw CliError.of(
                    "MACHINE_START_BROKEN",
                    `machine startup failed: '${error.trim()}'`,
                );
            }
        } else {
            await this.start(executable, true);
        }
    }

    /** Start the machine from an executable, reusing a running one. */
    async start(executable: string, isStandalone: boolean): Promise<void> {
        const deadline = this.environment.clock.timeout(START_TIMEOUT_MILLISECONDS);
        await this.machine.start(
            deadline,
            this.environment.process.script,
            executable,
            isStandalone,
        );
    }

    /** Stop the running machine, reporting whether one ran. */
    async stop(): Promise<boolean> {
        // stop a machine that answers, which may stop between the two calls
        if ((await this.version()) === undefined) {
            return false;
        }
        await this.machine.stop().catch((error: unknown) => {
            if (!MachineProcess.isUnavailable(error)) {
                throw error;
            }
        });

        return true;
    }

    /** Stop the machine or end one that does not answer, reporting whether there was one. */
    async halt(): Promise<boolean> {
        return (await this.stop()) || (await this.machine.end());
    }

    /** Download, stage and activate the universe's latest release, and register it. */
    async #installRelease(source: string | undefined): Promise<void> {
        // open the first installation, refusing to replace a native package with an archive
        const distribution = this.distribution();
        await using updater = await distribution.open(true);
        const application = await distribution.application();
        const registration = await distribution.record();
        if (
            application === undefined &&
            registration !== undefined &&
            registration.method !== "archive"
        ) {
            throw CliError.of(
                "INSTALLATION_BLOCKED",
                "cannot install an archive: uninstall the native package first",
            );
        }

        // register the installed release again when it is the latest
        const available = await updater.check();
        const current = await updater.current();
        if (available === undefined && current !== undefined) {
            await (application === undefined
                ? this.#registerArchive(current)
                : this.#registerApplication(application));

            return;
        }
        // refuse the latest release running from a download while none is installed
        else if (available === undefined) {
            throw UpdateError.of(
                "RELEASE_EXISTS",
                "an installation of the latest Destack release already exists",
            );
        }

        // stage the latest release, copying the downloaded one's files
        const download = await available.download(source === undefined ? {} : { source });
        const staged = await updater.stage(download);

        // activate it and register the application or the archive
        const installed = await this.restart(updater, staged, application);
        if (application !== undefined) {
            await this.#registerApplication(application);
        } else {
            await this.#registerArchive(installed);
        }
    }

    /** Register a Mac application at its location, and supervise its machine when installed. */
    async #registerApplication(application: string): Promise<void> {
        const executable = await this.distribution().link(
            { method: "application", application },
            { isShell: !this.home.isCustom },
        );
        if (executable !== undefined) {
            await this.supervise(executable);
        }
    }

    /** Register an activated archive under its installation lock. */
    async #registerArchive(installed: InstalledRelease): Promise<void> {
        // register and link the archive in the home, then supervise its machine, under the lock
        const record = {
            method: "archive" as const,
            application: join(installed.directory, "Destack"),
        };
        const executable = await this.distribution().link(record, {
            isShell: !this.home.isCustom,
        });
        await this.supervise(present(executable, "the archive's machine"));
    }

    /** Start the machine that ran in the selected release, requiring it to run that release. */
    async #resume(
        isRunning: boolean,
        selected: InstalledRelease | undefined,
        application: string | undefined,
    ): Promise<void> {
        // supervise the selected release's machine
        const { os } = this.environment.host;
        const machine = Release.executable(os);
        const executable = selected
            ? join(selected.directory, "bin", machine)
            : this.environment.process.executable;
        if (os !== "win32" && (await this.autostart.isRegistered())) {
            const program =
                os === "darwin" && application !== undefined
                    ? Install.bundled(application, machine)
                    : executable;
            await this.autostart.register(program);
        }

        // start the machine, requiring the selected release
        if (isRunning) {
            await this.start(
                executable,
                selected !== undefined || this.environment.process.runtime.isStandalone,
            );
            const version = await this.version();
            if (selected && version !== selected.release.version) {
                throw CliError.of(
                    "INSTALLATION_BLOCKED",
                    "cannot update Destack: the restarted machine does not match the installed release",
                );
            }
        }
    }

    /** Wait until the machine answers again running a version. */
    async #waitRestart(version: string): Promise<void> {
        // ask until the deadline, as the machine stops answering while it restarts
        const { clock } = this.environment;
        const deadline = clock.timeout(RESTART_TIMEOUT_MILLISECONDS);
        try {
            while ((await this.version(deadline)) !== version) {
                await clock.sleep(POLL_MILLISECONDS, deadline);
            }
        } catch (error) {
            // refuse a machine that did not come back in time
            if (deadline.aborted) {
                throw CliError.of(
                    "RESTART_UNREACHABLE",
                    `could not restart the machine into '${version}': see '${this.machine.log}'`,
                    { cause: error },
                );
            }
            throw error;
        }
    }

    /** Remove OS supervision and stop the machine, and wait for the desktop to quit with it. */
    async #quit(): Promise<void> {
        // remove supervision and stop the machine
        const isDesktop = await this.desktop.isRunning();
        await this.autostart.unregister();
        await this.halt();

        // wait for the desktop, which quits once its machine stops
        if (isDesktop) {
            await this.desktop.untilQuit();
        }
    }

    /** Remove the profile's launcher, the distribution files and the application. */
    async #remove(paths: readonly string[], isNative: boolean): Promise<void> {
        // unregister the launcher from the shell and the Linux desktop
        const { home, environment } = this;
        const { profile } = home;
        const bin = join(home.directory, "bin");
        const launcher = join(bin, isNative ? `${profile.command}.cmd` : profile.command);
        await this.distribution().unlink({ isShell: !home.isCustom });

        // remove the closed files and the registration
        for (const path of [launcher, ...paths]) {
            await environment.files.remove(path, { recursive: true, force: true });
        }
        await environment.files.remove(join(this.home.directory, "distribution.json"), {
            force: true,
        });
    }
}

/** Write bytes as whole megabytes. */
function megabytes(bytes: number): string {
    return String(Math.round(bytes / MEGABYTE));
}
